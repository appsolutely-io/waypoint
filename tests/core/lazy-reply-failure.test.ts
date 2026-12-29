import { afterEach, expect, it, vi } from "vitest";
import type {
  ClientConfig,
  ClientSnapshot,
  TransportEvent,
  WaypointClient,
} from "../../src/core/client";
import type {
  Conversation,
  ManifestEntry,
  PlanRecord,
} from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { config, createManualClock, flush } from "../support/client";

const chunk: {
  loads: number;
  wait?: Promise<void>;
  finished?: Promise<void>;
  release?: () => void;
  fail: boolean;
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
  vi.doUnmock("../../src/core/reads-impl");
  vi.doUnmock("../../src/core/version-display");
  vi.resetModules();
  chunk.loads = 0;
  chunk.wait = undefined;
  chunk.fail = false;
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
      return await original();
    } finally {
      finish();
    }
  });
  const { createWaypointClient } = await import("../../src/core/client");
  const client = createWaypointClient(config(extra));
  clients.add(client);
  return client;
}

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
it("Regenerate sends nothing when its target disappears during the action import", async () => {
  const base = config();
  const original: Conversation = {
    ...ordinary(),
    messages: [
      ...ordinary().messages,
      {
        id: "assistant",
        role: "assistant",
        content: "Partial",
        blocks: [],
        createdAt: 1,
        status: "failed",
      },
    ],
  };
  let current = original;
  const regenerate = vi.fn(async () => {});
  const ids = vi.fn(base.platform.ids);
  const client = await load({
    platform: { ...base.platform, ids },
    transport: { ...base.transport, read: async () => current },
    versions: { regenerate, edit: async () => {}, select: async () => {} },
  });
  await client.ready;
  expect(chunk.loads).toBe(0);
  expect(client.canRegenerate?.("assistant")).toBe(true);
  chunk.wait = new Promise<void>((resolve) => {
    chunk.release = resolve;
  });
  const events: string[] = [];
  client.on((event) => events.push(event.type));
  ids.mockClear();
  const press = client.regenerate("assistant");
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  expect(regenerate).not.toHaveBeenCalled();
  current = ordinary();
  await client.refresh();
  expect(client.canRegenerate?.("assistant")).toBe(false);
  chunk.release!();
  await press;
  expect(regenerate).not.toHaveBeenCalled();
  expect(ids).not.toHaveBeenCalled();
  expect(events).not.toContain("reply");
  expect(events).not.toContain("problem");
  expect(client.getSnapshot().problem).toBeNull();
  current = original;
  await client.refresh();
  await client.regenerate("assistant");
  expect(regenerate).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "Retry rechecks an explicit offer after readiness settles (message ids: %s)",
  async (capability) => {
    const base = config();
    const manual = createManualClock();
    let release!: (value: null) => void;
    const stored = new Promise<null>((resolve) => {
      release = resolve;
    });
    const recover = vi.fn(async () => {});
    const ids = vi.fn(base.platform.ids);
    let current = refused();
    const client = await load({
      platform: { ...base.platform, clock: manual.clock, ids },
      storage: { get: () => stored, set: () => {}, remove: () => {} },
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          agreementId: "agreement",
          capabilities: capability ? ["client-message-ids"] : [],
        }),
        read: async () => current,
      },
      replies: { recover },
    });
    let ready = false;
    void client.ready.then(() => {
      ready = true;
    });
    await vi.waitFor(() => expect(client.getSnapshot().protocol).toBe("1.0"));
    const initialRead = client.refresh();
    await vi.waitFor(() =>
      expect(client.getSnapshot().replyFailures).toMatchObject([
        { active: true, failure: { id: "episode" } },
      ]),
    );
    expect(client.canRetryReply()).toBe(true);
    expect(ready).toBe(false);
    const events: string[] = [];
    client.on((event) => events.push(event.type));
    ids.mockClear();
    const press = client.retryReply();
    await flush();
    expect(recover).not.toHaveBeenCalled();
    current = {
      ...current,
      replyFailure: { ...current.replyFailure!, recovery: { kind: "none" } },
    };
    const withdrawnRead = client.refresh();
    await vi.waitFor(() => expect(client.canRetryReply()).toBe(false));
    expect(ready).toBe(false);
    release(null);
    await client.ready;
    await Promise.all([initialRead, withdrawnRead, press]);
    expect(recover).not.toHaveBeenCalled();
    expect(ids).not.toHaveBeenCalled();
    expect(events).not.toContain("reply");
    expect(events).not.toContain("problem");
    expect(client.getSnapshot().problem).toBeNull();
    current = refused();
    await client.refresh();
    await client.retryReply();
    expect(recover).toHaveBeenCalledOnce();
  },
);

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
it("an edit reports false when its action chunk could not load", async () => {
  const edit = vi.fn(async () => {});
  const base = config();
  const client = await load({
    versions: { edit, regenerate: async () => {}, select: async () => {} },
    transport: { ...base.transport, read: async () => ordinary() },
  });
  await client.ready;
  chunk.fail = true;
  expect(await client.editMessage("user", "Keep this text")).toBe(false);
  expect(edit).not.toHaveBeenCalled();
  expect(client.getSnapshot().problem?.id).toBe("on-demand-load");
  await recoverChunk();
  expect(await client.editMessage("user", "Keep this text")).toBe(true);
  expect(edit).toHaveBeenCalledTimes(1);
});
it("keeps an unsent edit's load failure private after leaving and returning", async () => {
  const edit = vi.fn(async () => {});
  const base = config();
  const client = await load({
    versions: { edit, regenerate: async () => {}, select: async () => {} },
    transport: { ...base.transport, read: async (id) => ordinary(id) },
  });
  await client.ready;
  chunk.wait = new Promise<void>((resolve) => {
    chunk.release = resolve;
  });
  chunk.fail = true;
  const { editProblems } = await import("../../src/core/client-visit");
  const call = client.editMessage("user", "Keep this text");
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  await client.switchConversation("conversation-b");
  await client.switchConversation(base.conversationId);
  const problems = vi.fn();
  const off = client.on((event) => {
    if (event.type === "problem") problems();
  });
  try {
    chunk.release?.();
    expect(await call).toBe(false);
    expect(edit).not.toHaveBeenCalled();
    expect(editProblems.get(call)).toEqual({
      code: "retryable",
      id: "on-demand-load",
    });
    expect(client.getSnapshot().problem).toBeNull();
    expect(problems).not.toHaveBeenCalled();

    const currentProblem = { code: "refused", id: "current" } as const;
    client.report(currentProblem);
    await recoverChunk();
    await client.readPlan();
    expect(client.getSnapshot().problem).toEqual(currentProblem);
  } finally {
    off();
  }
});

it("clears a published load failure even when a retired edit shares the load", async () => {
  const base = config();
  const list = vi.fn(() => []);
  const client = await load({
    tabs: ["recent"],
    flowSource: {
      list,
      setFavourite: () => {},
      run: async () => ({ conversationId: base.conversationId }),
    },
    transport: { ...base.transport, read: async (id) => ordinary(id) },
  });
  await client.ready;
  chunk.wait = new Promise<void>((resolve) => {
    chunk.release = resolve;
  });
  chunk.fail = true;
  const globalLoad = client.loadFlows();
  const edit = client.editMessage("user", "Keep this text");
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  await client.switchConversation("conversation-b");
  chunk.release?.();
  await globalLoad;
  expect(await edit).toBe(false);
  expect(client.getSnapshot().problem?.id).toBe("on-demand-load");

  await recoverChunk();
  await client.loadFlows();
  expect(list).toHaveBeenCalledOnce();
  expect(client.getSnapshot().problem).toBeNull();
});

it("keeps Regenerate's load failure in the visit that requested it", async () => {
  const base = config();
  let regenerating: Promise<void> | undefined;
  const client = await load({
    transport: {
      ...base.transport,
      read: async (id) => ordinary(id),
      subscribe: (id) => () => {
        if (id === base.conversationId)
          regenerating = client.regenerate("assistant");
      },
    },
  });
  await client.ready;
  chunk.wait = new Promise<void>((resolve) => {
    chunk.release = resolve;
  });
  chunk.fail = true;
  await client.switchConversation("conversation-b");
  expect(regenerating).toBeDefined();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  chunk.release?.();
  await regenerating;
  expect(client.getSnapshot().problem).toBeNull();
});

for (const part of ["on-demand", "version-display"] as const)
  it.each(["stay", "switch", "return", "dispose"] as const)(
    `keeps ${part} failure within the action visit (%s)`,
    async (navigation) => {
      const base = config();
      const read = vi.fn(
        async () => structuredClone(samples.PlanRecord) as PlanRecord,
      );
      const client = await load({
        transport: { ...base.transport, read: async (id) => ordinary(id) },
        plans: { read, request: async () => {}, heartbeat: async () => {} },
      });
      await client.ready;
      let release!: () => void;
      chunk.wait = new Promise<void>((resolve) => {
        release = resolve;
        chunk.release = resolve;
      });
      chunk.fail = part === "on-demand";
      if (part === "version-display")
        vi.doMock("../../src/core/version-display", async () => {
          await chunk.wait;
          throw new Error("display download unavailable");
        });
      const pending = client.readPlan("plan-a");
      await vi.waitFor(() => expect(chunk.loads).toBe(1));
      if (navigation !== "stay")
        await client.switchConversation("conversation-b");
      if (navigation === "return")
        await client.switchConversation("conversation-a");
      if (navigation === "dispose") client.dispose();
      release();
      await pending;
      expect(read).not.toHaveBeenCalled();
      expect(client.getSnapshot().problem?.id).toBe(
        navigation === "stay" ? "on-demand-load" : undefined,
      );
      if (navigation === "dispose") return;
      await recoverChunk();
      vi.doMock("../../src/core/version-display", async () =>
        vi.importActual("../../src/core/version-display"),
      );
      await client.readPlan("plan-a");
      expect(read).toHaveBeenCalledOnce();
      expect(client.getSnapshot().problem).toBeNull();
    },
  );

it.each(["favourite", "list"] as const)(
  "keeps a client-owned %s load failure after switching conversations",
  async (action) => {
    const base = config();
    const list = vi.fn(() => []);
    const setFavourite = vi.fn();
    const client = await load({
      tabs: ["recent"],
      transport: { ...base.transport, read: async (id) => ordinary(id) },
      flowSource: {
        list,
        setFavourite,
        run: async () => ({ conversationId: "conversation-a" }),
      },
    });
    await client.ready;
    chunk.wait = new Promise<void>((resolve) => {
      chunk.release = resolve;
    });
    chunk.fail = true;
    const pending =
      action === "favourite"
        ? client.setFavourite("flow-a", true)
        : client.loadFlows();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    await client.switchConversation("conversation-b");
    chunk.release?.();
    await pending;
    expect(setFavourite).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(client.getSnapshot().problem?.id).toBe("on-demand-load");
  },
);

it("a shared rejected action load reports only the current invocation", async () => {
  const base = config();
  const client = await load({
    transport: { ...base.transport, read: async (id) => ordinary(id) },
  });
  await client.ready;
  let release!: () => void;
  chunk.wait = new Promise<void>((resolve) => {
    release = resolve;
    chunk.release = resolve;
  });
  chunk.fail = true;
  const old = client.readPlan("plan-a");
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  await client.switchConversation("conversation-b");
  const current = client.readPlan("plan-b");
  const problems = vi.fn();
  const off = client.on((event) => {
    if (event.type === "problem") problems();
  });
  release();
  await Promise.all([old, current]);
  expect(problems).toHaveBeenCalledOnce();
  expect(client.getSnapshot().problem?.id).toBe("on-demand-load");
  off();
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
  expect(client.getSnapshot().problem).toBeNull();
});
it("a successful observer load clears the same module's earlier action load problem", async () => {
  const base = config();
  let next = ordinary();
  const client = await load({
    transport: { ...base.transport, read: async () => next },
    tabs: ["recent"],
    flowSource: {
      list: () => [],
      setFavourite: () => {},
      run: async () => ({ conversationId: "conversation-a" }),
    },
  });
  await client.ready;
  chunk.fail = true;
  await client.loadFlows();
  expect(client.getSnapshot().problem?.id).toBe("on-demand-load");
  await recoverChunk();
  next = refused();
  expect(await client.refresh()).toMatchObject({ kind: "loaded" });
  expect(client.getSnapshot().replyFailures).toMatchObject([
    { active: true, failure: { id: "episode" } },
  ]);
  expect(client.getSnapshot().problem).toBeNull();
});
it.each(["action", "observer"] as const)(
  "a shared %s load preserves a failure reported after its recovery started",
  async (path) => {
    let release!: () => void;
    const display = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.doMock("../../src/core/version-display", async (original) => {
      await display;
      return original();
    });
    const base = config();
    let conversation = ordinary();
    const list = vi.fn(() => []);
    const client = await load({
      transport: { ...base.transport, read: async () => conversation },
      tabs: ["recent"],
      flowSource: {
        list,
        setFavourite: () => {},
        run: async () => ({ conversationId: "conversation-a" }),
      },
    });
    await client.ready;
    chunk.fail = true;
    let announcement = client.getSnapshot().announcement;
    let recovery: Promise<void> | undefined;
    let observation: ReturnType<WaypointClient["refresh"]> | undefined;
    let lateFailure: ClientSnapshot["problem"] = null;
    const order: string[] = [];
    const stop = client.subscribe(() => {
      const snapshot = client.getSnapshot();
      if (
        snapshot.problem?.id !== "on-demand-load" ||
        snapshot.announcement === announcement
      )
        return;
      announcement = snapshot.announcement;
      if (order.length) {
        lateFailure = snapshot.problem;
        order.push("later failure");
        return;
      }
      order.push("first failure");
      vi.doMock("../../src/core/on-demand", () =>
        vi.importActual("../../src/core/on-demand"),
      );
      recovery = client.loadFlows();
      order.push("recovery started");
      if (path === "observer") {
        conversation = refused();
        observation = client.refresh();
      }
    });
    try {
      await Promise.all([client.loadFlows(), client.loadFlows()]);
      expect(order).toEqual([
        "first failure",
        "recovery started",
        "later failure",
      ]);
      expect(lateFailure).toMatchObject({
        code: "retryable",
        id: "on-demand-load",
      });
      expect(recovery).toBeDefined();
      if (path === "observer") {
        expect(await observation).toMatchObject({ kind: "loaded" });
        expect(client.getSnapshot().replyFailures).toMatchObject([
          { active: true, failure: { id: "episode" } },
        ]);
        expect(list).not.toHaveBeenCalled();
        expect(client.getSnapshot().problem).toBe(lateFailure);
      }
      release();
      await recovery;
      expect(list).toHaveBeenCalledExactlyOnceWith("recent");
      expect(client.getSnapshot().problem).toBe(lateFailure);
    } finally {
      stop();
      release();
      await recovery;
      await observation;
    }
  },
);
it.each([false, true])(
  "loading another part preserves the current load failure (newer read failure: %s)",
  async (failReads) => {
    vi.doMock("../../src/core/reads-impl", async (original) => {
      if (failReads) throw new Error("Read handlers unavailable");
      return original();
    });
    const base = config();
    let receive!: (event: TransportEvent) => void;
    const request = vi.fn(async () => ({ title: "Safe" }));
    const list = vi.fn(() => []);
    const client = await load({
      tabs: ["recent"],
      flowSource: {
        list,
        setFavourite: () => {},
        run: async () => ({ conversationId: "conversation-a" }),
      },
      reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
      transport: {
        ...base.transport,
        subscribe: (_id, next) => {
          receive = next;
          return () => {};
        },
      },
    });
    await client.ready;
    chunk.fail = true;
    await client.loadFlows();
    const actionProblem = client.getSnapshot().problem;
    expect(actionProblem).toEqual({ code: "retryable", id: "on-demand-load" });
    receive({
      type: "frame",
      frame: {
        protocol: "1.0",
        sequence: 1,
        type: "tool.call",
        call: samples.ToolCall,
      },
    });
    if (failReads) {
      await vi.waitFor(() =>
        expect(client.getSnapshot().problem?.id).toBe("stream-reads-load"),
      );
    } else {
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(client.getSnapshot().problem).toBe(actionProblem);
    }
    const currentProblem = client.getSnapshot().problem;
    await recoverChunk();
    await client.loadFlows();
    expect(list).toHaveBeenCalledExactlyOnceWith("recent");
    if (failReads) expect(client.getSnapshot().problem).toBe(currentProblem);
    else expect(client.getSnapshot().problem).toBeNull();
  },
);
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
it("stop load failure is not a host refusal", async () => {
  const base = config();
  const send = vi.fn(base.transport.send);
  const client = await load({
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.2",
        capabilities: ["reply-stop"],
        agreementId: "binding",
      }),
      read: async (id) => ({
        ...ordinary(id),
        protocol: "1.2",
        messages: [
          ...ordinary(id).messages,
          {
            id: "a",
            role: "assistant",
            content: "Writing",
            blocks: [],
            createdAt: 1,
            status: "writing",
          },
        ],
      }),
      send,
    },
  });
  await client.ready;
  chunk.fail = true;
  expect(client.canStopReply()).toBe(true);
  await client.stopReply();
  await flush();
  expect(send).not.toHaveBeenCalled();
  const snapshot = client.getSnapshot();
  expect(snapshot.problem).toEqual({ code: "retryable", id: "on-demand-load" });
  // The host's reply is shown as the host writes it; Stop is offered again.
  expect(snapshot.conversation?.messages.at(-1)).toMatchObject({
    status: "writing",
    content: "Writing",
  });
  expect(client.isStoppingReply()).toBe(false);
  expect(client.canStopReply()).toBe(true);
});
