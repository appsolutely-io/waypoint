import { FAST } from "../support/conformance";
import { it, expect } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import type {
  Conversation,
  FrameMessageEnd,
  Negotiated,
} from "../../src/protocol/generated";

it("a real Stop publishes the negotiated terminal status to each live reader and keeps its text", async () => {
  const host = await createFixtureServer({ testMode: true });
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 15000);
  try {
    const sessionResponse = await fetch(host.url + "/__conformance/session", {
      method: "POST",
      signal: abort.signal,
    });
    expect(sessionResponse.status).toBe(200);
    const session = (await sessionResponse.json()) as {
      session: string;
      csrf: string;
    };
    const auth = {
      Cookie: `waypoint=${session.session}`,
      "X-CSRF-Token": session.csrf,
    };
    async function post<T>(
      route: string,
      body: object,
      agreement?: string,
    ): Promise<T> {
      const response = await fetch(host.url + route, {
        method: "POST",
        signal: abort.signal,
        headers: {
          ...auth,
          "Content-Type": "application/json",
          ...(agreement && { "Waypoint-Agreement": agreement }),
        },
        body: JSON.stringify({ protocol: "1.0", ...body }),
      });
      expect(response.ok).toBe(true);
      return response.json() as Promise<T>;
    }
    const withStop = await post<Negotiated>("/negotiate", {
      supported: ["1.0"],
      offer: { capabilities: ["reply-stop"] },
    });
    const withoutStop = await post<Negotiated>("/negotiate", {
      supported: ["1.0"],
      offer: { capabilities: [] },
    });
    expect(withStop.agreementId).toBeTypeOf("string");
    expect(withoutStop.agreementId).toBeTypeOf("string");
    const conversation = await post<Conversation>("/conversations", {
      title: "Chat",
    });
    const route = `/conversations/${conversation.id}`;
    async function read(agreementId: string): Promise<Conversation> {
      const response = await fetch(host.url + route, {
        headers: { ...auth, "Waypoint-Agreement": agreementId },
        signal: abort.signal,
      });
      expect(response.status).toBe(200);
      return response.json() as Promise<Conversation>;
    }
    async function subscribe(agreementId: string) {
      const response = await fetch(host.url + route + "/stream", {
        headers: {
          ...auth,
          Accept: "text/event-stream",
          "Waypoint-Agreement": agreementId,
        },
        signal: abort.signal,
      });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      const initial = await reader.read();
      const end = (async (): Promise<FrameMessageEnd> => {
        let buffer = decoder.decode(initial.value, { stream: true });
        for (;;) {
          let boundary: number;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const event = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const data = event
              .split("\n")
              .find((line) => line.startsWith("data: "));
            if (data) {
              const frame = JSON.parse(data.slice(6)) as { type: string };
              if (frame.type === "message.end") return frame as FrameMessageEnd;
            }
          }
          const next = await reader.read();
          if (next.done) throw new Error("stream ended before terminal reply");
          buffer += decoder.decode(next.value, { stream: true });
        }
      })();
      void end.catch(() => {});
      return { end };
    }
    const stopped = await subscribe(withStop.agreementId!);
    const failed = await subscribe(withoutStop.agreementId!);
    await post("/__conformance/script", {
      turns: [{ chunks: ["Partial answer"], interval: 0, ending: "held" }],
    });
    await post(
      route + "/messages",
      { clientMessageId: "question", content: "Question" },
      withStop.agreementId,
    );
    let writer = (await read(withStop.agreementId!)).messages.at(-1);
    for (
      let attempt = 0;
      attempt < 50 && writer?.content !== "Partial answer";
      attempt++
    )
      writer = (await read(withStop.agreementId!)).messages.at(-1);
    expect(writer).toMatchObject({
      role: "assistant",
      status: "writing",
      content: "Partial answer",
    });
    await post(
      route + "/replies",
      {
        kind: "stop",
        clientReplyId: "stop",
        messageId: writer!.id,
        versionIndex: writer!.versionIndex ?? 1,
      },
      withStop.agreementId,
    );
    expect(await stopped.end).toMatchObject({
      messageId: writer!.id,
      status: "stopped",
    });
    expect(await failed.end).toMatchObject({
      messageId: writer!.id,
      status: "failed",
    });
    expect((await read(withStop.agreementId!)).messages.at(-1)).toMatchObject({
      status: "stopped",
      content: "Partial answer",
    });
    expect(
      (await read(withoutStop.agreementId!)).messages.at(-1),
    ).toMatchObject({ status: "failed", content: "Partial answer" });
  } finally {
    clearTimeout(deadline);
    abort.abort();
    await host.close();
  }
});

const run = async (
  fault?:
    | "ignores-stop"
    | "loses-stopped-text"
    | "no-stop"
    | "stops-once-per-message"
    | "stopped-to-all"
    | "stops-any-version"
    | "stops-without-agreements",
) => {
  const host = await createFixtureServer({ testMode: true, fault });
  try {
    return await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "admin-host",
      request: async (path, init) => {
        const response = await fetch(host.url + path, init);
        return { status: response.status, body: await response.json() };
      },
    });
  } finally {
    await host.close();
  }
};

it("a host that stops a reply and keeps its text conforms", async () => {
  const result = await run();
  expect(result.scenarios).toContain("reply stop");
  expect(result.passed, result.failures.join(", ")).toBe(true);
});

it("a host that offers reply-stop and keeps writing fails", async () => {
  const result = await run("ignores-stop");
  expect(result.failures).toEqual(["reply stop"]);
});

it("a host that blanks the stopped reply fails", async () => {
  const result = await run("loses-stopped-text");
  expect(result.failures).toEqual(["reply stop"]);
});

it("a host that does not offer reply-stop is not asked to stop", async () => {
  const result = await run("no-stop");
  expect(result.scenarios).not.toContain("reply stop");
  expect(result.passed, result.failures.join(", ")).toBe(true);
});

it("a host that takes only one stop per message fails", async () => {
  // Each version of a reply is stopped with its own id.
  const result = await run("stops-once-per-message");
  expect(result.failures).toEqual(["reply stop"]);
});

it("a host that shows a stopped reply as stopped to a client without reply-stop fails", async () => {
  // Such a client sees it as failed: never as finished, in a status it knows.
  const result = await run("stopped-to-all");
  expect(result.failures).toEqual(["reply stop"]);
});

it("a host that stops a version other than the one a stop names fails", async () => {
  // A stop that arrives late must not stop the version after it.
  const result = await run("stops-any-version");
  expect(result.failures).toEqual(["reply stop"]);
});

it("a host that offers reply-stop but issues no agreements fails", async () => {
  // It cannot tell which clients negotiated reply-stop.
  const result = await run("stops-without-agreements");
  expect(result.failures).toEqual(["reply stop"]);
});
