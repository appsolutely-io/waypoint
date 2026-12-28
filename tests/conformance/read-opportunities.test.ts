import { expect, it, vi } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
import type { Conversation } from "../../src/protocol/generated";

async function heldProbe(status: number, every = false) {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  const realNow = Date.now.bind(Date);
  let target = "",
    reads = 0,
    faults = 0,
    clock = 0,
    started = 0,
    firstFaultAt = 0;
  let date: ReturnType<typeof vi.spyOn> | undefined;
  const stopClock = () => {
    target = "";
    date?.mockRestore();
    date = undefined;
  };
  try {
    const result = await runConformance({
      baseUrl: host.url,
      stream: sameOriginStream(host.url),
      clientIdDeadlineMs: 10,
      clientIdPollMs: 1,
      request: async (path, init, options) => {
        const body = init?.body
          ? (JSON.parse(init.body) as {
              clientMessageId?: string;
              kind?: string;
              planScenario?: string;
            })
          : undefined;
        if (body?.kind === "stop" || body?.planScenario) stopClock();
        if (body?.clientMessageId?.startsWith("stop-a-")) {
          target = path.replace(/\/messages$/, "");
          started = clock = realNow();
          date = vi.spyOn(Date, "now").mockImplementation(() => clock);
        }
        if (target && path === target && (init?.method ?? "GET") === "GET") {
          reads++;
          clock += 5;
          const answer = await real(path, init, options);
          if ((every && reads > 1) || (!every && reads === 5)) {
            faults++;
            firstFaultAt ||= clock - started;
            return { status, body: null };
          }
          if (reads < 80) {
            const view = answer.body as Conversation;
            view.messages.at(-1)!.content = "";
          }
          return answer;
        }
        return real(path, init, options);
      },
    });
    return { result, reads, faults, firstFaultAt };
  } finally {
    stopClock();
    await host.close();
  }
}

it("keeps held rereads after an unreadable answer beyond the deadline", async () => {
  const { result, reads, faults, firstFaultAt } = await heldProbe(503);
  expect(firstFaultAt).toBeGreaterThan(10);
  expect(faults).toBe(1);
  expect(reads).toBe(80);
  expect(result.failures).not.toContain("reply stop");
});

it("keeps held rereads after an empty 200 body", async () => {
  const { result, reads, faults } = await heldProbe(200);
  expect(faults).toBe(1);
  expect(result.failures).not.toContain("reply stop");
  expect(reads).toBe(80);
});

it("uses exactly the held opportunities when every reread is unreadable", async () => {
  const { result, reads, faults, firstFaultAt } = await heldProbe(503, true);
  expect(reads).toBe(101);
  expect(faults).toBe(100);
  expect(firstFaultAt).toBe(10);
  expect(result.failures).toContain("reply stop");
});

for (const status of [403, 404, 302])
  it(`ends held rereads on a definite ${status}`, async () => {
    const { result, reads } = await heldProbe(status);
    expect(reads).toBe(5);
    expect(result.failures).toContain("reply stop");
  });

it("does not retry a definite blocks answer whose own reply is writing", async () => {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  let target = "",
    faults = 0;
  try {
    const result = await runConformance({
      baseUrl: host.url,
      stream: sameOriginStream(host.url),
      clientIdDeadlineMs: 1000,
      clientIdPollMs: 2,
      request: async (path, init, options) => {
        const sent = init?.body
          ? (JSON.parse(init.body) as {
              kind?: string;
              clientMessageId?: string;
            })
          : undefined;
        if (sent?.kind === "message")
          target = sent.clientMessageId?.startsWith("blocks-a")
            ? path.replace(/\/messages$/, "")
            : "";
        const answer = await real(path, init, options);
        if (
          target &&
          path === target &&
          (init?.method ?? "GET") === "GET" &&
          !faults
        ) {
          faults++;
          const view = answer.body as Conversation;
          const own = view.messages.at(-1)!;
          own.status = "writing";
          own.blocks = [];
          return { status: 403, body: view };
        }
        return answer;
      },
    });
    expect(faults).toBe(1);
    expect(result.failures).toContain("blocks and fallback");
  } finally {
    await host.close();
  }
});

for (const unknownFirst of [false, true])
  it(`only retries a pending card conflict after ${unknownFirst ? "an unknown answer" : "no unknown answer"}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const real = sameOriginRequest(host.url);
    const statuses: number[] = [];
    try {
      const result = await runConformance({
        baseUrl: host.url,
        stream: sameOriginStream(host.url),
        clientIdDeadlineMs: 1000,
        clientIdPollMs: 2,
        request: async (path, init, options) => {
          const body = init?.body
            ? (JSON.parse(init.body) as { clientReplyId?: string })
            : undefined;
          if (body?.clientReplyId?.startsWith("card-answer-a-")) {
            const status =
              statuses.length === 0 && unknownFirst
                ? 503
                : statuses.length === Number(unknownFirst)
                  ? 409
                  : undefined;
            if (status) {
              statuses.push(status);
              return { status, body: { code: "pending" } };
            }
            const answer = await real(path, init, options);
            statuses.push(answer.status);
            return answer;
          }
          return real(path, init, options);
        },
      });
      expect(statuses).toContain(409);
      expect(statuses).toContain(200);
      if (unknownFirst)
        expect(result.failures).not.toContain("one answer per card");
      else expect(result.failures).toContain("one answer per card");
    } finally {
      await host.close();
    }
  });
