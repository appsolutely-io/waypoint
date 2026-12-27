import { afterEach, expect, it, vi } from "vitest";
import {
  createWaypointClient,
  type ClientConfig,
  type WaypointClient,
} from "../../src/core/client";
import samples from "../protocol/samples.json";
import { fresh, recordOf } from "../support/host-plans";
import {
  createHttpTransport,
  type StreamPort,
} from "../../src/core/transports";
import type {
  Conversation,
  ManifestEntry,
  Message,
} from "../../src/protocol/generated";
import { config, createManualClock, deferred, flush } from "../support/client";

const clients: WaypointClient[] = [];
afterEach(() => {
  clients.splice(0).forEach((client) => client.dispose());
  vi.restoreAllMocks();
});
const reply = (content: string, status: Message["status"]): Message => ({
  id: "reply",
  role: "assistant",
  content,
  status,
  blocks: [],
  createdAt: 0,
});
async function streamClient(
  agreed: boolean,
  format: "sse" | "ndjson" | "signals" = "sse",
  extra: Partial<ClientConfig> = {},
  capabilities: string[] = [],
) {
  const clock = createManualClock();
  const subscriptions: {
    chunk: (text: string) => void;
    status: Parameters<StreamPort["subscribe"]>[2];
    close: ReturnType<typeof vi.fn>;
  }[] = [];
  let conversation: Conversation = {
    protocol: "1.0",
    id: extra.conversationId ?? "conversation-a",
    title: "Chat",
    messages: [],
  };
  const reads: string[] = [];
  const transport = createHttpTransport(
    async (url) => {
      if (url === "/negotiate")
        return {
          status: 200,
          body: {
            protocol: "1.0",
            capabilities,
            ...(agreed ? { agreementId: "agreement" } : {}),
          },
        };
      reads.push(url);
      return { status: 200, body: structuredClone(conversation) };
    },
    {
      subscribe: (_url, chunk, status) => {
        const close = vi.fn();
        subscriptions.push({ chunk, status, close });
        return close;
      },
    },
    format,
  );
  const base = config({ ...extra, transport });
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: clock.clock },
  });
  clients.push(client);
  await client.ready;
  subscriptions[0]!.status("open");
  await flush();
  let sequence = 0;
  const raw = (text: string): void => subscriptions.at(-1)!.chunk(text);
  const frame = (value: Record<string, unknown>): void => {
    const json = JSON.stringify({
      protocol: "1.0",
      sequence: ++sequence,
      ...value,
    });
    raw(format === "sse" ? `data: ${json}\n\n` : `${json}\n`);
  };
  return {
    client,
    transport,
    clock,
    subscriptions,
    reads,
    raw,
    frame,
    host: (messages: Message[]) => {
      conversation = { ...conversation, messages };
    },
  };
}
for (const origin of ["stream", "host", "joined", "review"] as const)
  it(`contains intent preload and direct press errors for ${origin} callers`, async () => {
    vi.resetModules();
    const entered = deferred<void>();
    const release = deferred<void>();
    const loaded = deferred<void>();
    vi.doMock("../../src/core/intent", async (original) => {
      entered.resolve();
      await release.promise;
      const module = await original<typeof import("../../src/core/intent")>();
      return {
        ...module,
        createIntentMachine: (
          ...args: Parameters<typeof module.createIntentMachine>
        ) => {
          const machine = module.createIntentMachine(...args);
          loaded.resolve();
          return machine;
        },
      };
    });
    const record = recordOf(fresh());
    const pendingIntent = deferred<never>();
    const h = await streamClient(
      false,
      "sse",
      {
        conversationId: "c",
        plans: {
          read: async () => record,
          request: async () => {},
          heartbeat: async () => {},
          intent: () => pendingIntent.promise,
        },
      },
      ["plan-recovery"],
    );
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const preloadError = new Error("preload subscriber");
    const directError = new Error("direct press subscriber");
    const unhandled: unknown[] = [];
    const note = (error: unknown): void => {
      unhandled.push(error);
    };
    process.on("unhandledRejection", note);
    let off = (): void => {};
    try {
      if (origin === "review") h.client.keepChangesReview();
      else if (origin === "host") h.client.setPlan(record);
      else h.frame({ type: "plan.final", plan: record });
      await entered.promise;
      expect(h.client.getSnapshot().plan?.id).toBe(
        origin === "review" ? undefined : record.id,
      );
      const direct = origin === "host" || origin === "joined";
      const pending = direct ? h.client.declinePlan() : undefined;
      const settled = pending?.then(() => "resolved");
      let failures = 0;
      off = h.client.subscribe(() => {
        failures++;
        if (!direct || failures === 2) off();
        throw failures === 1 ? preloadError : directError;
      });
      const healthy = vi.fn();
      h.client.subscribe(healthy);
      release.resolve();
      await loaded.promise;
      await vi.waitFor(() => expect(failures).toBe(direct ? 2 : 1));
      if (settled) {
        h.client.dispose();
        expect(await settled).toBe("resolved");
      }
      await flush(16);
      expect(failures).toBe(direct ? 2 : 1);
      expect(diagnostic.mock.calls).toEqual(
        direct
          ? [
              ["Waypoint subscribe failed", preloadError],
              ["Waypoint subscribe failed", directError],
            ]
          : [["Waypoint subscribe failed", preloadError]],
      );
      expect(unhandled).toEqual([]);
      expect(healthy).toHaveBeenCalled();
      expect(h.client.getSnapshot().plan?.id).toBe(
        origin === "review" ? undefined : record.id,
      );
    } finally {
      off();
      release.resolve();
      await flush();
      process.off("unhandledRejection", note);
      vi.doUnmock("../../src/core/intent");
      vi.resetModules();
    }
  });

for (const agreed of [false, true])
  it(`sends a stream tool result despite observer and subscriber failures, agreement=${agreed}`, async () => {
    const request = vi.fn(async () => ({ title: "Safe" }));
    const h = await streamClient(agreed, "sse", {
      reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
    });
    const send = vi.spyOn(h.transport, "send");
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const subscriberError = new Error("tool subscriber");
    const observerError = new Error("reply observer");
    let failures = 0;
    h.client.subscribe(() => {
      failures++;
      throw subscriberError;
    });
    const healthy = vi.fn();
    h.client.subscribe(healthy);
    h.client.on((event) => {
      if (event.type === "reply") throw observerError;
    });
    h.frame({ type: "tool.call", call: samples.ToolCall });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    await flush(16);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toMatchObject({
      kind: "tool-result",
      result: { title: "Safe" },
    });
    expect(h.client.getSnapshot().problem).toBeNull();
    expect(h.client.getSnapshot().status).toBe("open");
    expect(h.subscriptions).toHaveLength(1);
    expect(healthy).toHaveBeenCalledTimes(failures);
    expect(
      diagnostic.mock.calls.filter(([name]) => name === "Waypoint on failed"),
    ).toEqual([["Waypoint on failed", observerError]]);
    expect(
      diagnostic.mock.calls.filter(
        ([name]) => name === "Waypoint subscribe failed",
      ),
    ).toEqual(
      Array.from({ length: failures }, () => [
        "Waypoint subscribe failed",
        subscriberError,
      ]),
    );
    expect(diagnostic).toHaveBeenCalledTimes(failures + 1);
  });

for (const agreed of [false, true])
  it(`keeps a sent tool result complete when its readback times out, agreement=${agreed}`, async () => {
    const request = vi.fn(async () => ({ title: "Safe" }));
    const h = await streamClient(agreed, "sse", {
      reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
    });
    const pending = deferred<Conversation>();
    const read = vi.spyOn(h.transport, "read").mockReturnValue(pending.promise);
    const send = vi.spyOn(h.transport, "send");
    const failure = throwing(h.client, true);
    try {
      h.frame({ type: "tool.call", call: samples.ToolCall });
      await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
      await flush();
      await h.clock.advance(10000);
      expect(send).toHaveBeenCalledOnce();
      expect(h.client.getSnapshot().problem).toEqual({
        code: "unavailable",
        id: "conversation-read",
      });
      expect(h.client.getSnapshot().toolSteps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: samples.ToolCall.id, status: "done" }),
        ]),
      );
      expect(h.client.getSnapshot().status).toBe("open");
      expect(h.subscriptions).toHaveLength(1);
      failure.verify();
    } finally {
      pending.resolve({
        protocol: "1.0",
        id: "conversation-a",
        title: "late",
        messages: [],
      });
      await flush();
    }
  });

for (const streamFirst of [false, true])
  it(`keeps the direct refresh result when reads overlap, stream first=${streamFirst}`, async () => {
    const base = config();
    let receive: Parameters<typeof base.transport.subscribe>[1] | undefined;
    base.transport.subscribe = (_id, listener) => {
      receive = listener;
      return () => {};
    };
    const client = createWaypointClient(base);
    clients.push(client);
    await client.ready;
    const older = deferred<Conversation>();
    const newer = deferred<Conversation>();
    base.transport.read = vi
      .fn()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    let direct: ReturnType<WaypointClient["refresh"]>;
    if (streamFirst) {
      receive!({ type: "status", status: "open" });
      direct = client.refresh();
    } else {
      direct = client.refresh();
      receive!({ type: "status", status: "open" });
    }
    expect(base.transport.read).toHaveBeenCalledTimes(2);
    const failure = throwing(client, true);
    const seen: string[] = [];
    client.subscribe(() => seen.push(client.getSnapshot().conversation!.title));
    older.resolve({
      protocol: "1.0",
      id: base.conversationId,
      title: "older",
      messages: [],
    });
    await flush();
    let settled = false;
    void direct.then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    newer.resolve({
      protocol: "1.0",
      id: base.conversationId,
      title: "newer",
      messages: [],
    });
    expect(await direct).toMatchObject({
      kind: "loaded",
      conversation: { title: "newer" },
    });
    expect(client.getSnapshot().conversation?.title).toBe("newer");
    expect(client.getSnapshot().problem).toBeNull();
    expect(seen).toContain("newer");
    failure.verify();
    failure.off();
    const original = new Error("direct caller subscriber");
    const off = client.subscribe(() => {
      off();
      throw original;
    });
    expect(() =>
      client.report({ code: "refused", id: "direct" }),
    ).not.toThrow();
  });

function throwing(client: WaypointClient, always: boolean) {
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("snapshot subscriber");
  let failures = 0;
  const off = client.subscribe(() => {
    if (always || failures === 0) {
      failures++;
      throw original;
    }
  });
  return {
    off,
    verify: () => {
      expect(failures).toBeGreaterThan(0);
      expect(diagnostic.mock.calls).toEqual(
        Array.from({ length: failures }, () => [
          "Waypoint subscribe failed",
          original,
        ]),
      );
    },
  };
}
for (const format of ["sse", "ndjson"] as const)
  for (const agreed of [false, true])
    for (const always of [false, true])
      for (const phase of ["start", "delta", "end"] as const)
        it(`finishes a new reply when ${phase} subscribers throw with ${format}, agreement=${agreed}, always=${always}`, async () => {
          const h = await streamClient(agreed, format);
          let failure: ReturnType<typeof throwing> | undefined;
          const seen: string[] = [];
          const arm = (): void => {
            failure = throwing(h.client, always);
            h.client.subscribe(() =>
              seen.push(
                h.client.getSnapshot().conversation?.messages[0]?.content ?? "",
              ),
            );
          };
          if (phase === "start") arm();
          expect(() =>
            h.frame({
              type: "message.start",
              messageId: "reply",
              role: "assistant",
            }),
          ).not.toThrow();
          expect(h.client.getSnapshot().conversation?.messages[0]?.id).toBe(
            "reply",
          );
          if (phase === "delta") arm();
          expect(() =>
            h.frame({ type: "text.delta", messageId: "reply", text: "first" }),
          ).not.toThrow();
          expect(() =>
            h.frame({
              type: "text.delta",
              messageId: "reply",
              text: " second",
            }),
          ).not.toThrow();
          expect(
            h.client.getSnapshot().conversation?.messages[0]?.content,
          ).toBe("first second");
          h.host([reply("first second", "completed")]);
          if (phase === "end") arm();
          expect(() =>
            h.frame({
              type: "message.end",
              messageId: "reply",
              status: "completed",
            }),
          ).not.toThrow();
          await flush();
          expect(h.client.getSnapshot().conversation?.messages).toEqual([
            reply("first second", "completed"),
          ]);
          expect(h.client.getSnapshot().status).toBe("open");
          expect(h.client.getSnapshot().problem).toBeNull();
          expect(h.subscriptions).toHaveLength(1);
          expect(h.subscriptions[0]!.close).not.toHaveBeenCalled();
          expect(seen).toContain("first second");
          failure!.verify();
        });

for (const agreed of [false, true])
  for (const always of [false, true])
    for (const status of [
      "connecting",
      "open",
      "reconnecting",
      "unavailable",
    ] as const)
      it(`finishes ${status} publication with agreement=${agreed}, always=${always}`, async () => {
        const h = await streamClient(agreed);
        const failure = throwing(h.client, always);
        expect(() => h.subscriptions[0]!.status(status)).not.toThrow();
        await flush();
        const failed = status === "unavailable" || status === "reconnecting";
        expect(h.client.getSnapshot().status).toBe(
          agreed && failed ? "reconnecting" : status,
        );
        expect(h.subscriptions).toHaveLength(1);
        failure.verify();
      });

for (const agreed of [false, true])
  for (const always of [false, true])
    for (const malformed of ["text", "block"] as const)
      it(`recovers an unprocessable ${malformed} with agreement=${agreed}, always=${always}`, async () => {
        const h = await streamClient(agreed);
        h.frame({
          type: "message.start",
          messageId: "reply",
          role: "assistant",
        });
        const failure = throwing(h.client, always);
        const readsBefore = h.reads.length;
        h.host([reply("authoritative recovery", "completed")]);
        expect(() =>
          malformed === "text"
            ? h.raw("data: {\n\n")
            : h.frame({ type: "block", messageId: "reply" }),
        ).not.toThrow();
        expect(h.client.getSnapshot().status).toBe(
          agreed ? "reconnecting" : "unavailable",
        );
        if (agreed) {
          await h.clock.advance(250);
          expect(h.subscriptions).toHaveLength(2);
          expect(h.subscriptions[0]!.close).toHaveBeenCalledOnce();
          expect(h.reads.length).toBe(readsBefore + 1);
          expect(h.client.getSnapshot().conversation?.messages).toEqual([
            reply("authoritative recovery", "completed"),
          ]);
        } else {
          expect(h.subscriptions).toHaveLength(1);
          expect(h.reads).toHaveLength(readsBefore);
        }
        failure.verify();
      });

for (const agreed of [false, true])
  it(`keeps signal reads loaded when subscribers always throw, agreement=${agreed}`, async () => {
    const h = await streamClient(agreed, "signals");
    const failure = throwing(h.client, true);
    h.host([reply("signal result", "completed")]);
    expect(() => h.raw("changed\n")).not.toThrow();
    await flush();
    expect(h.client.getSnapshot().conversation?.messages).toEqual([
      reply("signal result", "completed"),
    ]);
    expect(h.client.getSnapshot().status).toBe("open");
    expect(h.subscriptions).toHaveLength(1);
    failure.verify();
  });

it("reports a stream protocol mismatch without turning a subscriber failure into an outage", async () => {
  const h = await streamClient(true);
  const failure = throwing(h.client, true);
  expect(() =>
    h.frame({
      protocol: "future",
      type: "text.delta",
      messageId: "reply",
      text: "ignored",
    }),
  ).not.toThrow();
  expect(h.client.getSnapshot().problem?.id).toBe("stream-version");
  expect(h.client.getSnapshot().status).toBe("open");
  expect(h.subscriptions).toHaveLength(1);
  failure.verify();
});

it("settles startup and closes a full held-frame stream despite a throwing subscriber", async () => {
  const pending = deferred<Conversation>();
  let chunk!: (text: string) => void;
  const close = vi.fn();
  const transport = createHttpTransport(
    async (url) =>
      url === "/negotiate"
        ? { status: 200, body: { protocol: "1.0", capabilities: [] } }
        : { status: 200, body: await pending.promise },
    {
      subscribe: (_url, onChunk) => {
        chunk = onChunk;
        return close;
      },
    },
  );
  const client = createWaypointClient(config({ transport }));
  clients.push(client);
  await flush();
  expect(chunk).toBeTypeOf("function");
  const failure = throwing(client, true);
  const frames = Array.from(
    { length: 128 },
    (_, sequence) =>
      `data: ${JSON.stringify({ protocol: "1.0", sequence, type: "tool.call" })}\n\n`,
  ).join("");
  expect(() => chunk(frames)).not.toThrow();
  await client.ready;
  expect(close).toHaveBeenCalledOnce();
  expect(client.getSnapshot().conversationUnavailable).toBe(true);
  expect(client.getSnapshot().problem?.id).toBe("conversation-unavailable");
  failure.verify();
  pending.resolve({
    protocol: "1.0",
    id: "conversation-a",
    title: "late",
    messages: [],
  });
  await flush();
});
