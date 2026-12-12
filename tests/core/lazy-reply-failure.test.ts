import { afterEach, expect, it, vi } from "vitest";
import type {
  ClientConfig,
  TransportEvent,
  WaypointClient,
} from "../../src/core/client";
import type { Conversation, Reply } from "../../src/protocol/generated";
import { config, createManualClock } from "../support/client";

const chunk: {
  loads: number;
  wait?: Promise<void>;
  finished?: Promise<void>;
  release?: () => void;
  fail: boolean;
  onRecover?: () => void;
} = {
  loads: 0,
  fail: false,
};
const clients = new Set<WaypointClient>();
afterEach(async () => {
  for (const client of clients) client.dispose();
  chunk.release?.();
  await chunk.finished;
  clients.clear();
  chunk.finished = undefined;
  chunk.release = undefined;
  vi.doUnmock("../../src/core/on-demand");
  vi.resetModules();
  chunk.loads = 0;
  chunk.wait = undefined;
  chunk.fail = false;
  chunk.onRecover = undefined;
});
const ordinary = (id = "conversation-a"): Conversation => ({
  protocol: "1.0",
  id,
  title: "Chat",
  messages: [
    { id: "user", role: "user", content: "Question", blocks: [], createdAt: 0 },
  ],
});
const refused = (): Conversation => ({
  ...ordinary(),
  replyStatus: "failed",
  replyFailure: {
    id: "episode",
    recovery: { kind: "resend", messageId: "user" },
  },
});
async function load(extra: Partial<ClientConfig> = {}) {
  vi.resetModules();
  vi.doMock("../../src/core/on-demand", async (original) => {
    chunk.loads++;
    let finish!: () => void;
    chunk.finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    try {
      await chunk.wait;
      if (chunk.fail) throw new Error("observer unavailable");
      const actual =
        await original<typeof import("../../src/core/on-demand")>();
      return {
        ...actual,
        createOnDemand(context: Parameters<typeof actual.createOnDemand>[0]) {
          const actions = actual.createOnDemand(context);
          return {
            ...actions,
            recover(...args: Parameters<typeof actions.recover>) {
              const result = actions.recover(...args);
              chunk.onRecover?.();
              return result;
            },
          };
        },
      };
    } finally {
      finish();
    }
  });
  const { createWaypointClient } = await import("../../src/core/client");
  const client = createWaypointClient(config(extra));
  clients.add(client);
  return client;
}

async function lazyWriter() {
  const base = config();
  const current: Conversation = {
    ...ordinary(),
    messages: [
      ...ordinary().messages,
      {
        id: "assistant",
        role: "assistant",
        content: "Partial",
        blocks: [],
        createdAt: 1,
        status: "writing",
        versionIndex: 2,
      },
    ],
  };
  let listener: (event: TransportEvent) => void = () => {};
  let capabilities = ["reply-stop"];
  let issued = 0;
  let negotiating = 0;
  let negotiationWait: Promise<void> | undefined;
  let expired = false;
  let refuse = false;
  let sequence = 0;
  const sent = vi.fn(
    async (_reply: Reply, _id: string, _context?: { agreementId: string }) => ({
      id: "sent",
    }),
  );
  const regenerate = vi.fn(async () => {});
  const client = await load({
    ...base,
    versions: {
      regenerate,
      edit: vi.fn(async () => {}),
      select: vi.fn(async () => {}),
    },
    transport: {
      ...base.transport,
      negotiate: async () => {
        negotiating++;
        await negotiationWait;
        if (refuse) throw new Error("negotiation unavailable");
        expired = false;
        return {
          protocol: "1.0",
          capabilities,
          agreementId: `binding-${++issued}`,
        };
      },
      read: async (id) => {
        if (expired) {
          const { ConversationReadError } =
            await import("../../src/core/client");
          throw new ConversationReadError(id, 409, {
            code: "agreement-expired",
            id: "agreement",
          });
        }
        return { ...structuredClone(current), id };
      },
      send: sent,
      subscribe: (_id, next) => {
        listener = next;
        return () => {};
      },
    },
  });
  await client.ready;
  return {
    client,
    sent,
    regenerate,
    negotiations: () => negotiating,
    holdNegotiation(wait: Promise<void>) {
      negotiationWait = wait;
    },
    shown: () => client.getSnapshot().conversation!.messages.at(-1)!,
    async renew(next: string[], failed = false) {
      expired = true;
      capabilities = next;
      refuse = failed;
      await client.refresh();
      await vi.waitFor(() =>
        expect(
          issued > 1 || client.getSnapshot().problem?.id === "agreement",
        ).toBe(true),
      );
    },
    set(value: Partial<Conversation["messages"][number]>) {
      current.messages[1] = { ...current.messages[1]!, ...value };
    },
    start(versionIndex?: number) {
      listener({
        type: "frame",
        frame: {
          type: "message.start",
          protocol: "1.0",
          sequence: ++sequence,
          messageId: "assistant",
          role: "assistant",
          ...(versionIndex !== undefined && { versionIndex }),
        },
      });
    },
    holdChunk() {
      chunk.wait = new Promise<void>((resolve) => {
        chunk.release = resolve;
      });
    },
  };
}

it.each(["switch", "revisit", "same visit", "dispose"] as const)(
  "drops a lazy Stop after %s",
  async (operation) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    if (operation === "dispose") h.client.dispose();
    else if (operation === "same visit")
      await h.client.switchConversation("conversation-a");
    else {
      await h.client.switchConversation("other");
      if (operation === "revisit")
        await h.client.switchConversation("conversation-a");
    }
    chunk.release!();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
    if (operation !== "dispose") expect(h.shown().status).toBe("writing");
  },
);

it.each([1, 2, 3, undefined])(
  "binds a lazy Stop to its version across start %s",
  async (version) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.start(version);
    chunk.release!();
    await stopping;
    if (version === 1 || version === 2) {
      expect(h.sent).toHaveBeenCalledOnce();
      expect(h.sent.mock.calls[0]?.[0]).toMatchObject({
        kind: "stop",
        versionIndex: 2,
      });
      expect(h.shown().status).toBe("stopped");
    } else expect(h.sent).not.toHaveBeenCalled();
  },
);

it("drops a lazy Stop when a read advances the reply version", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ versionIndex: 3, content: "New partial" });
  await h.client.refresh();
  chunk.release!();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.shown()).toMatchObject({
    status: "writing",
    content: "New partial",
  });
});

it("does not dispatch Stop while replacement agreement negotiation is pending", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const settled = vi.fn();
  const stopping = h.client.stopReply().finally(settled);
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  let release!: () => void;
  h.holdNegotiation(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const renewal = h.renew(["reply-stop"]);
  try {
    await vi.waitFor(() => expect(h.negotiations()).toBe(2));
    chunk.release!();
    await vi.waitFor(() =>
      expect(
        settled.mock.calls.length + h.sent.mock.calls.length,
      ).toBeGreaterThan(0),
    );
    expect(h.sent).not.toHaveBeenCalled();
    await stopping;
  } finally {
    release();
    await renewal;
  }
});

it.each(["retained", "withdrawn", "refused"] as const)(
  "rechecks a lazy Stop under a %s agreement",
  async (binding) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    await h.renew(
      binding === "withdrawn" ? [] : ["reply-stop"],
      binding === "refused",
    );
    chunk.release!();
    await stopping;
    if (binding === "retained") {
      expect(h.sent).toHaveBeenCalledOnce();
      expect(h.sent.mock.calls[0]?.[2]).toEqual({ agreementId: "binding-2" });
    } else expect(h.sent).not.toHaveBeenCalled();
  },
);

it.each(["ready", "reply observer", "disposing observer"] as const)(
  "rechecks a recovery version after its %s yield",
  async (boundary) => {
    const h = await lazyWriter();
    const replies: string[] = [];
    h.client.on((event) => {
      if (event.type === "reply") replies.push(event.replyId);
    });
    if (boundary === "ready") chunk.onRecover = () => h.start(3);
    else
      h.client.on((event) => {
        if (event.type !== "reply") return;
        if (boundary === "disposing observer") h.client.dispose();
        else h.start(3);
      });
    await h.client.regenerate("assistant");
    expect(h.regenerate).not.toHaveBeenCalled();
    if (boundary === "ready") expect(replies).toEqual([]);
  },
);

it("does not regenerate a version superseded while its action chunk loads", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const recovering = h.client.regenerate("assistant");
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.start(3);
  chunk.release!();
  await recovering;
  expect(h.regenerate).not.toHaveBeenCalled();
});

it("a legacy conversation does not load optional reply failure observation", async () => {
  const client = await load();
  await client.ready;
  expect(chunk.loads).toBe(0);
});
it("the first host failure loads its observer before publishing synchronous recovery", async () => {
  const base = config();
  const client = await load({
    transport: { ...base.transport, read: async () => refused() },
    replies: { recover: async () => {} },
  });
  await client.ready;
  expect(chunk.loads).toBe(1);
  expect(client.getSnapshot().replyFailures).toMatchObject([
    { active: true, failure: { id: "episode" } },
  ]);
  expect(client.canRetryReply()).toBe(true);
});
it("pending observer preparation leaves the previous conversation atomic", async () => {
  const base = config();
  let next = ordinary();
  const client = await load({
    transport: { ...base.transport, read: async () => next },
  });
  await client.ready;
  let release!: () => void;
  chunk.wait = new Promise<void>((resolve) => {
    release = resolve;
    chunk.release = resolve;
  });
  next = refused();
  const read = client.refresh();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  expect(client.getSnapshot().conversation?.replyStatus).toBeUndefined();
  expect(client.getSnapshot().replyFailures).toEqual([]);
  release();
  await read;
  expect(client.getSnapshot().conversation?.replyStatus).toBe("failed");
});
it("an observer import rejection keeps the previous conversation and reports its read failure", async () => {
  const base = config();
  let next = ordinary();
  const client = await load({
    transport: { ...base.transport, read: async () => next },
  });
  await client.ready;
  chunk.fail = true;
  next = refused();
  await client.refresh();
  expect(client.getSnapshot().conversation?.replyStatus).toBeUndefined();
  expect(client.getSnapshot().problem?.id).toBe("conversation-read");
});
async function recoverChunk(): Promise<void> {
  vi.doMock("../../src/core/on-demand", async () =>
    vi.importActual<typeof import("../../src/core/on-demand")>(
      "../../src/core/on-demand",
    ),
  );
  const recovered = await import("../../src/core/on-demand");
  expect(typeof recovered.observeReplyFailure).toBe("function");
}
it("a later refresh retries an observer import after the module recovers", async () => {
  const base = config();
  chunk.fail = true;
  const client = await load({
    transport: { ...base.transport, read: async () => refused() },
    replies: { recover: async () => {} },
  });
  await client.ready;
  expect(client.getSnapshot().conversation).toBeNull();
  expect(client.getSnapshot().problem?.id).toBe("conversation-read");
  await recoverChunk();
  expect(await client.refresh()).toMatchObject({ kind: "loaded" });
  expect(client.getSnapshot().replyFailures).toMatchObject([
    { active: true, failure: { id: "episode" } },
  ]);
  expect(client.canRetryReply()).toBe(true);
});
it("a later action retries a rejected shared module after it recovers", async () => {
  const list = vi.fn(() => []);
  const client = await load({
    tabs: ["recent"],
    flowSource: {
      list,
      setFavourite: () => {},
      run: async () => ({ conversationId: "conversation-a" }),
    },
  });
  await client.ready;
  chunk.fail = true;
  await client.loadFlows();
  expect(client.getSnapshot().problem?.id).toBe("on-demand-load");
  expect(list).not.toHaveBeenCalled();
  await recoverChunk();
  await client.loadFlows();
  expect(list).toHaveBeenCalledExactlyOnceWith("recent");
  expect(client.getSnapshot().flows).toEqual({ recent: [] });
});
it.each(["switch", "dispose"] as const)(
  "%s cancels a read waiting for the observer",
  async (operation) => {
    const base = config();
    let next = ordinary();
    const client = await load({
      transport: {
        ...base.transport,
        read: async (id) => (id === "other" ? ordinary(id) : next),
      },
    });
    await client.ready;
    let release!: () => void;
    chunk.wait = new Promise<void>((resolve) => {
      release = resolve;
      chunk.release = resolve;
    });
    next = refused();
    const read = client.refresh();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    if (operation === "switch") await client.switchConversation("other");
    else client.dispose();
    expect(await read).toMatchObject({ kind: "superseded" });
    release();
    expect(client.getSnapshot().replyFailures).toEqual([]);
  },
);
it("an aborted connection suppresses a later observer import rejection", async () => {
  const base = config();
  const manual = createManualClock();
  let next = ordinary();
  let listener!: (event: TransportEvent) => void;
  const client = await load({
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        agreementId: "binding",
        capabilities: [],
      }),
      read: async () => next,
      subscribe: (_id, fn) => {
        listener = fn;
        return () => {};
      },
    },
  });
  await client.ready;
  let release!: () => void;
  chunk.wait = new Promise<void>((resolve) => {
    release = resolve;
    chunk.release = resolve;
  });
  next = refused();
  listener({ type: "status", status: "open" });
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  listener({ type: "status", status: "reconnecting" });
  chunk.fail = true;
  release();
  await vi.waitFor(() =>
    expect(client.getSnapshot().status).toBe("reconnecting"),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(client.getSnapshot().problem?.id).not.toBe("conversation-read");
  expect(client.getSnapshot().conversation?.replyStatus).toBeUndefined();
});
