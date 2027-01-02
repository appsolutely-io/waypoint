import { it, expect, describe, onTestFinished, vi } from "vitest";
import {
  createWaypointClient,
  ConversationReadError,
  type TransportEvent,
  type TransportPort,
} from "../../src/core/client";
import { config, createManualClock, deferred, flush } from "../support/client";

type ReadMode =
  "ok" | "network" | "expired" | "sign-in" | "version" | "missing";
interface Subscription {
  listener: (event: TransportEvent) => void;
  agreement: string | undefined;
  closed: boolean;
}
function harness(
  options: {
    bound?: boolean;
    paged?: boolean;
    syncStatus?: TransportEvent;
    // Subscriptions (by 0-based index) that fail inside subscribe.
    failInside?: (index: number) => boolean;
    duringSubscribe?: (
      id: string,
      subscription: Subscription,
      index: number,
    ) => void;
  } = {},
) {
  const bound = options.bound ?? true;
  const manual = createManualClock(1000);
  let issued = 0;
  const subscriptions: Subscription[] = [];
  const reads: (string | undefined)[] = [];
  const readIds: string[] = [];
  let online = true;
  let onlineListener: ((value: boolean) => void) | undefined;
  const control = {
    read: "ok" as ReadMode,
    holdRead: undefined as Promise<void> | undefined,
    holdNegotiation: undefined as Promise<void> | undefined,
    sendExpired: false,
  };
  const base = config();
  const transport: TransportPort = {
    ...base.transport,
    negotiate: async () => {
      const held = control.holdNegotiation;
      control.holdNegotiation = undefined;
      if (held) await held;
      return {
        protocol: "1.0",
        capabilities: ["plans", "flows", "widgets"],
        ...(bound ? { agreementId: `agreement-${++issued}` } : {}),
      };
    },
    read: async (id, context) => {
      reads.push(context?.agreementId);
      readIds.push(id);
      const held = control.holdRead;
      control.holdRead = undefined;
      if (held) await held;
      switch (control.read) {
        case "network":
          throw new Error("network");
        case "expired":
          throw new ConversationReadError(id, 409, {
            protocol: "1.0",
            code: "agreement-expired",
            id: "agreement",
          });
        case "sign-in":
          throw new ConversationReadError(id, 401, {
            protocol: "1.0",
            code: "sign-in",
            id: "sign-in",
          });
        case "version":
          throw new ConversationReadError(id, 409, {
            protocol: "1.0",
            code: "update-required",
            id: "version",
          });
        case "missing":
          throw new ConversationReadError(id, 404);
      }
      return { protocol: "1.0", id, title: "Chat", messages: [] };
    },
    send: async (reply) => {
      if (control.sendExpired) {
        control.sendExpired = false;
        throw { code: "agreement-expired", id: "agreement" };
      }
      return { id: reply.clientReplyId };
    },
    subscribe: (_id, listener, context) => {
      const subscription: Subscription = {
        listener,
        agreement: context?.agreementId,
        closed: false,
      };
      subscriptions.push(subscription);
      options.duringSubscribe?.(_id, subscription, subscriptions.length - 1);
      if (options.syncStatus) listener(options.syncStatus);
      if (options.failInside?.(subscriptions.length - 1))
        listener({ type: "status", status: "reconnecting" });
      return () => {
        subscription.closed = true;
      };
    },
  };
  if (options.paged) {
    transport.readPage = async (id, { cursor, context }) => {
      const conversation = await transport.read(id, context);
      const ids = cursor ? ["first", "last"] : ["last"];
      return {
        conversation: {
          ...conversation,
          messages: ids.map((key) => ({
            id: key,
            role: "user",
            content: key,
            blocks: [],
            createdAt: 1,
          })),
        },
        outline: ["first", "last"].map((key) => ({
          id: key,
          role: "user",
          text: key,
          revision: "1",
        })),
        snapshotId: "snapshot",
        olderCursor: cursor ? null : "older",
        heldClientMessageIds: [],
      };
    };
    const negotiate = transport.negotiate;
    transport.negotiate = async (...args) => ({
      ...(await negotiate(...args)),
      capabilities: ["reply-stop"],
    });
  }
  const client = createWaypointClient({
    ...base,
    platform: {
      ...base.platform,
      clock: manual.clock,
      online: () => online,
      subscribeOnline: (listener: (value: boolean) => void) => {
        onlineListener = listener;
        return () => {
          onlineListener = undefined;
        };
      },
    },
    transport,
  });
  const setOnline = (value: boolean, notify = true) => {
    online = value;
    if (notify) onlineListener?.(value);
  };
  const last = () => subscriptions[subscriptions.length - 1]!;
  const status = (
    value: "connecting" | "open" | "reconnecting" | "unavailable",
    target = last(),
  ) => target.listener({ type: "status", status: value });
  const start = async () => {
    await manual.advance(0);
    await client.ready;
    await flush();
  };
  return {
    client,
    manual,
    subscriptions,
    reads,
    readIds,
    transport,
    control,
    last,
    status,
    start,
    setOnline,
  };
}
const DELAYS = [250, 500, 1000, 2000, 4000];
const PROBES = [250, 750, 1750, 3750, 7750];

function throwingStream(
  options: {
    subscribe?: (attempt: number, listener: Subscription["listener"]) => void;
    read?: (
      id: string,
      at: number,
      attempt: number,
      agreement?: string,
    ) => void | Promise<void>;
    renew?: TransportPort["negotiate"];
  } = {},
) {
  const base = config();
  const time = createManualClock();
  const listeners: Subscription["listener"][] = [];
  const order: string[] = [];
  const reads: number[] = [];
  const send = vi.fn(base.transport.send);
  const fault = new Error("subscription unavailable");
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  let negotiations = 0;
  let online = true;
  let notifyOnline: (online: boolean) => void = () => {};
  const client = createWaypointClient({
    ...base,
    platform: {
      ...base.platform,
      clock: time.clock,
      online: () => online,
      subscribeOnline: (notify) => {
        notifyOnline = notify;
        return () => {};
      },
    },
    transport: {
      ...base.transport,
      async negotiate(versions, offer) {
        if (++negotiations > 1 && options.renew)
          return options.renew(versions, offer);
        return {
          protocol: "1.0",
          agreementId: `agreement-${negotiations}`,
          capabilities: [],
        };
      },
      async read(id, context) {
        const at = time.clock.now();
        const attempt = reads.push(at);
        order.push(`read:${id}`);
        await options.read?.(id, at, attempt, context?.agreementId);
        return { id, protocol: "1.0", title: `at-${at}`, messages: [] };
      },
      send,
      subscribe(id, listener) {
        order.push(`subscribe:${id}`);
        const attempt = listeners.push(listener);
        if (options.subscribe) options.subscribe(attempt, listener);
        else if (attempt === 1) throw fault;
        return () => {};
      },
    },
  });
  return {
    client,
    time,
    listeners,
    reads,
    order,
    fault,
    diagnostic,
    snapshot: () => client.getSnapshot(),
    setOnline(value: boolean) {
      online = value;
      notifyOnline(value);
    },
    dispose() {
      client.dispose();
      try {
        expect(send).not.toHaveBeenCalled();
      } finally {
        diagnostic.mockRestore();
      }
    },
  };
}

it("reads a bound conversation before ready after subscribe throws", async () => {
  const h = throwingStream();
  try {
    await h.client.ready;
    expect(
      h.snapshot().conversation?.title,
      "startup publication before ready",
    ).toBe("at-0");
    expect(h.snapshot().status).toBe("reconnecting");
    h.listeners[0]!({ type: "status", status: "open" });
    await h.time.advance(249);
    expect(h.reads).toEqual([0]);
    expect(h.snapshot().status).toBe("reconnecting");
    await h.time.advance(1);
    expect(h.reads).toEqual([0, 250]);
    expect(h.listeners).toHaveLength(2);
    expect(h.diagnostic.mock.calls).toEqual([
      ["Waypoint transport.subscribe failed", h.fault],
    ]);
  } finally {
    h.dispose();
  }
});

it("keeps the startup budget when the read after a subscription throw hangs", async () => {
  const gate = deferred<void>();
  const h = throwingStream({
    read: (_id, _at, attempt) => (attempt === 1 ? gate.promise : undefined),
  });
  try {
    let ready = false;
    void h.client.ready.then(() => {
      ready = true;
    });
    await h.time.advance(100);
    const switched = h.client.switchConversation("conversation-b");
    await h.time.advance(9899);
    expect(h.reads, "hanging startup read started at zero").toEqual([0]);
    expect(ready).toBe(false);
    expect(h.listeners).toHaveLength(1);
    await h.time.advance(1);
    expect(ready).toBe(true);
    await expect(switched).resolves.toMatchObject({
      kind: "loaded",
      conversationId: "conversation-b",
    });
    expect(h.reads).toEqual([0, 10000]);
  } finally {
    gate.resolve();
    h.dispose();
  }
});

it.each([401, 503])(
  "retries startup after the first read gets HTTP %i",
  async (status) => {
    const h = throwingStream({
      read(id, at) {
        if (at < 900) throw new ConversationReadError(id, status);
      },
    });
    try {
      await h.client.ready;
      expect(h.snapshot(), "failed read is visible before ready").toMatchObject(
        { status: "unsubscribed", problem: { id: "conversation-read" } },
      );
      await h.time.advance(999);
      expect(h.reads).toEqual([0]);
      expect(h.listeners).toHaveLength(1);
      await h.time.advance(1);
      expect(h.snapshot()).toMatchObject({
        status: "reconnecting",
        conversation: { title: "at-1000" },
        problem: null,
      });
      await h.time.advance(250);
      expect(h.reads).toEqual([0, 1000, 1250]);
      expect(h.listeners).toHaveLength(2);
    } finally {
      h.dispose();
    }
  },
);

it.each([404, 410])(
  "keeps recovery waiting for a successful Reload after HTTP %i",
  async (status) => {
    const h = throwingStream({
      read(id, _at, attempt) {
        if (attempt === 1) throw new ConversationReadError(id, status);
      },
    });
    try {
      await h.client.ready;
      expect(
        h.snapshot(),
        "missing read is visible before ready",
      ).toMatchObject({
        status: "unsubscribed",
        conversationUnavailable: true,
      });
      expect(h.time.pending()).toBe(0);
      await h.time.advance(1100);
      await expect(h.client.refresh()).resolves.toMatchObject({
        kind: "loaded",
      });
      expect(h.snapshot().status).toBe("reconnecting");
      await h.time.advance(250);
      expect(h.reads).toEqual([0, 1100, 1350]);
      expect(h.listeners).toHaveLength(2);
    } finally {
      h.dispose();
    }
  },
);

it.each(["without a load", "with a late load"])(
  "keeps the agreement Problem when renewal stalls %s",
  async (scenario) => {
    const gate = deferred<void>();
    const late = scenario === "with a late load";
    const expired = (id: string) =>
      new ConversationReadError(id, 409, {
        code: "agreement-expired",
        id: "agreement",
      });
    const h = throwingStream({
      read(id, _at, attempt) {
        if (late && attempt === 1) return gate.promise;
        if (attempt === (late ? 2 : 1)) throw expired(id);
      },
      async renew() {
        throw new Error("renewal unavailable");
      },
    });
    try {
      await h.time.advance(0);
      if (late) {
        const newer = h.client.refresh();
        await flush();
        await expect(newer).resolves.toMatchObject({ kind: "unavailable" });
      }
      expect(
        h.snapshot().problem?.id,
        "read starts renewal before startup retry",
      ).toBe("agreement");
      expect(h.snapshot().status).toBe("unsubscribed");
      gate.resolve();
      await h.client.ready;
      expect(h.snapshot().status).toBe(late ? "reconnecting" : "unsubscribed");
      await h.time.advance(250);
      expect(h.reads).toEqual(late ? [0, 0, 250] : [0]);
      expect(h.snapshot().problem?.id).toBe("agreement");
      if (late)
        expect(
          h.order.slice(-2),
          "subscribe after the late load's probe",
        ).toEqual(["read:conversation-a", "subscribe:conversation-a"]);
      expect(h.listeners).toHaveLength(late ? 2 : 1);
      expect(h.time.pending()).toBe(0);
    } finally {
      gate.resolve();
      h.dispose();
    }
  },
);

it("keeps the open handle when an exhausted Retry joins a renewal started by Send", async () => {
  const h = harness();
  const hold = deferred<void>();
  try {
    await h.start();
    h.control.read = "network";
    await exhaust(h);
    h.control.read = "ok";
    const negotiate = vi
      .spyOn(h.transport, "negotiate")
      .mockRejectedValueOnce(new Error("stalled"))
      .mockImplementationOnce(async () => {
        await hold.promise;
        throw new Error("renewal unavailable");
      });
    for (const text of ["test", "again"]) {
      h.control.sendExpired = true;
      await h.client.setDraft(text);
      await h.client.send();
      await flush();
    }
    expect(negotiate).toHaveBeenCalledTimes(2);
    const retry = h.client.refresh();
    h.status("open");
    await flush();
    expect(h.reads).toHaveLength(7);
    hold.resolve();
    expect((await retry).kind).toBe("unavailable");
    await h.manual.advance(60_000);
    expect(h.client.getSnapshot()).toMatchObject({
      status: "open",
      problem: { id: "agreement" },
      streamUnavailable: false,
    });
    expect(h.manual.pending()).toBe(0);
    expect(h.reads).toHaveLength(7);
    expect(h.subscriptions).toHaveLength(2);
    expect(h.subscriptions.filter((s) => !s.closed)).toHaveLength(1);
    expect(negotiate).toHaveBeenCalledTimes(2);
  } finally {
    hold.resolve();
    h.client.dispose();
  }
});

it.each(["renew", "throw", "open then throw", "join"])(
  "keeps exhausted Retry ordering on %s",
  async (mode) => {
    const h = harness({ paged: true });
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const hold = deferred<void>();
    try {
      await h.start();
      h.control.read = "network";
      await exhaust(h);
      const negotiate = vi
        .spyOn(h.transport, "negotiate")
        .mockRejectedValueOnce(new Error("unavailable"))
        .mockImplementationOnce(async () => {
          await hold.promise;
          throw new Error("renewal unavailable");
        });
      h.control.read = "expired";
      expect(await h.client.loadOlder()).toBe(false);
      await flush();
      expect(h.client.getSnapshot().problem?.id).toBe("agreement");
      expect(h.client.getSnapshot().streamUnavailable).toBe(true);
      h.control.read = "ok";
      const fault = new Error("no subscription");
      const install = h.transport.subscribe;
      const subscribe = vi
        .spyOn(h.transport, "subscribe")
        .mockImplementation((id, listener, context) => {
          if (mode === "throw") throw fault;
          if (mode === "open then throw" || mode === "join")
            listener({ type: "status", status: "open" });
          if (mode === "open then throw") throw fault;
          return install(id, listener, context);
        });
      if (mode === "join") {
        h.control.sendExpired = true;
        await h.client.setDraft("test");
        await h.client.send();
        await flush();
        expect(negotiate).toHaveBeenCalledTimes(2);
      }
      const callbackThrow = mode === "open then throw";
      if (callbackThrow) expect(() => h.client.refresh()).toThrow(fault);
      else {
        const retry = h.client.refresh();
        await flush();
        expect(h.client.getSnapshot().streamUnavailable).toBe(false);
        hold.resolve();
        expect((await retry).kind).toBe("unavailable");
      }
      await flush();
      const opened = callbackThrow || mode === "join";
      expect(subscribe).toHaveBeenCalledOnce();
      expect(negotiate).toHaveBeenCalledTimes(callbackThrow ? 1 : 2);
      expect(h.reads).toHaveLength(opened ? 8 : 7);
      expect(h.subscriptions.filter((s) => !s.closed)).toHaveLength(
        mode === "join" ? 1 : 0,
      );
      expect(h.manual.pending()).toBe(opened ? 2 : 1);
      expect(h.client.getSnapshot()).toMatchObject({
        status: opened ? "open" : "unavailable",
        problem: { id: "agreement" },
        streamUnavailable: !opened,
      });
      await h.manual.advance(60_000);
      expect(h.manual.pending()).toBe(0);
      expect(h.reads).toHaveLength(opened ? 8 : 7);
    } finally {
      hold.resolve();
      h.client.dispose();
      diagnostic.mockRestore();
    }
  },
);

const signedOut = {
  status: "unavailable",
  streamUnavailable: true,
  problem: { code: "sign-in", id: "stream" },
};

describe("stream recovery after sign-in", () => {
  async function stopped(paged = false) {
    const h = harness({ paged });
    onTestFinished(() => h.client.dispose());
    await h.start();
    h.control.read = "sign-in";
    h.status("reconnecting");
    await h.manual.advance(DELAYS[0]!);
    return h;
  }

  it("keeps the sign-in wait across a failed read and reconnects only after a successful probe", async () => {
    const h = await stopped();
    const { client, control, manual, reads, subscriptions } = h;
    const snapshot = () => client.getSnapshot();
    const before = snapshot().announcement;
    const gate = deferred<void>();
    control.holdRead = gate.promise;
    const retry = client.refresh();
    await manual.advance(60_000);
    expect(reads).toHaveLength(3);
    expect(manual.pending()).toBe(0);
    expect.soft(snapshot()).toMatchObject(signedOut);
    gate.resolve();
    await expect(retry).resolves.toMatchObject({ kind: "unavailable" });
    expect(snapshot().problem?.id).toBe("conversation-read");
    expect(snapshot().announcement).toBe(before + 1);
    expect.soft(snapshot().streamUnavailable).toBe(true);
    expect(manual.pending()).toBe(0);
    control.read = "ok";
    await client.refresh();
    await manual.advance(249);
    expect(reads).toHaveLength(4);
    expect(subscriptions).toHaveLength(1);
    await manual.advance(1);
    expect(reads).toHaveLength(5);
    expect(subscriptions).toHaveLength(2);
    expect(h.last().agreement).toBe(subscriptions[0]!.agreement);
    expect(snapshot()).toMatchObject({
      streamUnavailable: false,
      problem: null,
    });
  });

  it.each(["snapshot", "pending"])(
    "a %s Refresh wakes one probe and a second sign-in stop arms another wait",
    async (order) => {
      const h = harness();
      onTestFinished(() => h.client.dispose());
      await h.start();
      const { client, manual, control } = h;
      const gate = deferred<void>();
      const events: string[] = [];
      let read: ReturnType<typeof client.refresh> | undefined;
      const press = () => {
        if (read) return;
        control.read = "ok";
        control.holdRead = gate.promise;
        read = client.refresh();
      };
      client.on((event) => {
        if (event.type !== "problem") return;
        events.push(event.problemId);
        if (order === "pending" && event.problemId === "conversation-read")
          press();
      });
      client.subscribe(() => {
        const view = client.getSnapshot();
        if (
          order === "snapshot" &&
          view.problem?.id === "stream" &&
          view.streamUnavailable
        )
          press();
      });
      control.read = "sign-in";
      h.status("reconnecting");
      await manual.advance(250);
      const warning = client.getSnapshot().problem;
      expect(events).toEqual(["conversation-read", "stream"]);
      expect(client.getSnapshot()).toMatchObject(signedOut);
      gate.resolve();
      await expect(read).resolves.toMatchObject({ kind: "loaded" });
      expect(client.getSnapshot()).toMatchObject({
        status: "reconnecting",
        streamUnavailable: false,
      });
      control.read = "sign-in";
      await manual.advance(60_000);
      expect(events).toEqual([
        "conversation-read",
        "stream",
        "conversation-read",
        "stream",
      ]);
      expect(client.getSnapshot()).toMatchObject({
        ...signedOut,
        announcement: 4,
      });
      expect(client.getSnapshot().problem).not.toBe(warning);
      expect(h.reads).toHaveLength(4);
      expect(h.subscriptions).toHaveLength(1);
      expect(manual.pending()).toBe(0);
    },
  );

  it.each(["older page", "replacement"])(
    "keeps the warning through the delay and clears only its own object on probe success (%s)",
    async (mode) => {
      const h = await stopped(true);
      const { client, manual, control } = h;
      const initial = client.getSnapshot();
      if (mode === "replacement") client.report({ ...initial.problem! });
      const visible = client.getSnapshot();
      control.read = "ok";
      expect(await client.loadOlder()).toBe(true);
      expect(client.getSnapshot().problem).toBe(visible.problem);
      const gate = deferred<void>();
      control.holdRead = gate.promise;
      await manual.advance(250);
      expect(h.reads).toHaveLength(4);
      expect(client.getSnapshot()).toMatchObject({
        status: "reconnecting",
        streamUnavailable: false,
      });
      expect(client.getSnapshot().problem).toBe(visible.problem);
      let atSubscribe: typeof visible.problem = visible.problem;
      const install = h.transport.subscribe;
      h.transport.subscribe = (...args) => {
        atSubscribe = client.getSnapshot().problem;
        return install(...args);
      };
      gate.resolve();
      await flush();
      expect(h.subscriptions).toHaveLength(2);
      expect(atSubscribe).toBe(visible.problem);
      expect(client.getSnapshot().problem).toBe(
        mode === "replacement" ? visible.problem : null,
      );
      expect(client.getSnapshot().announcement).toBe(visible.announcement);
    },
  );

  it.each(["before", "after"])(
    "waits offline %s a pending success publishes at the sign-in stop",
    async (timing) => {
      const h = harness();
      onTestFinished(() => h.client.dispose());
      await h.start();
      const { client, manual, control } = h;
      const held = deferred<void>();
      let pending: ReturnType<typeof client.refresh> | undefined;
      client.on((event) => {
        if (event.type !== "problem" || event.problemId !== "conversation-read")
          return;
        control.read = "ok";
        control.holdRead = held.promise;
        pending = client.refresh();
      });
      control.read = "sign-in";
      h.status("reconnecting");
      await manual.advance(250);
      const stop = client.getSnapshot();
      expect(stop).toMatchObject(signedOut);
      expect(h.reads).toHaveLength(3);
      if (timing === "before") h.setOnline(false);
      held.resolve();
      await expect(pending).resolves.toMatchObject({ kind: "loaded" });
      if (timing === "after") h.setOnline(false);
      const waiting = () => {
        expect(client.getSnapshot()).toMatchObject({
          status: "reconnecting",
          streamUnavailable: false,
          announcement: stop.announcement,
        });
        expect(client.getSnapshot().problem).toBe(stop.problem);
        expect(h.subscriptions).toHaveLength(1);
      };
      waiting();
      await manual.advance(8250);
      expect(h.reads).toHaveLength(3);
      waiting();
      const probe = deferred<void>();
      control.holdRead = probe.promise;
      h.setOnline(true);
      await flush();
      expect(h.reads).toHaveLength(4);
      waiting();
      probe.resolve();
      await manual.advance(60_000);
      expect(h.reads).toHaveLength(4);
      expect(h.subscriptions).toHaveLength(2);
      expect(client.getSnapshot().problem).toBeNull();
      expect(client.getSnapshot().announcement).toBe(stop.announcement);
      expect(manual.pending()).toBe(0);
    },
  );

  it("reopens before a warning-clear listener switches conversations", async () => {
    const h = await stopped();
    h.control.read = "ok";
    await h.client.refresh();
    let change: ReturnType<typeof h.client.switchConversation> | undefined;
    let installsAtClear = 0;
    h.client.subscribe(() => {
      if (installsAtClear || h.client.getSnapshot().problem) return;
      installsAtClear = h.subscriptions.length;
      change = h.client.switchConversation("other");
    });
    await h.manual.advance(250);
    expect(installsAtClear).toBe(2);
    await expect(change).resolves.toMatchObject({ conversationId: "other" });
    expect(h.subscriptions.filter((s) => !s.closed)).toEqual([h.last()]);
    expect(h.manual.pending()).toBe(0);
  });

  async function pageAfterLastProbe() {
    const h = harness({ paged: true });
    onTestFinished(() => h.client.dispose());
    await h.start();
    h.last().listener({
      type: "frame",
      frame: {
        protocol: "1.0",
        type: "message.start",
        sequence: 1,
        role: "assistant",
        messageId: "assistant",
        versionIndex: 1,
      },
    });
    await flush();
    h.control.read = "network";
    h.status("reconnecting");
    await h.manual.advance(7749);
    h.control.read = "sign-in";
    await h.manual.advance(1);
    expect(h.client.canStopReply()).toBe(true);
    h.control.read = "ok";
    expect(await h.client.loadOlder()).toBe(true);
    return h;
  }

  it("resets the sign-in budget on paging and keeps Stop until the last failed probe", async () => {
    const h = await pageAfterLastProbe();
    h.control.read = "network";
    await h.manual.advance(7749);
    expect(h.reads).toHaveLength(11);
    expect(h.client.canStopReply()).toBe(true);
    await h.manual.advance(1);
    expect(h.client.canStopReply()).toBe(false);
    expect(h.client.getSnapshot()).toMatchObject({
      streamUnavailable: true,
      problem: { id: "stream", code: "unavailable" },
    });
    expect(h.manual.pending()).toBe(0);
  });

  it("can stop a frame-only reply while the first probe after paging waits", async () => {
    const h = await pageAfterLastProbe();
    const gate = deferred<void>();
    h.control.holdRead = gate.promise;
    await h.manual.advance(249);
    expect(h.reads).toHaveLength(7);
    expect(h.client.canStopReply()).toBe(true);
    await h.manual.advance(1);
    expect(h.reads).toHaveLength(8);
    expect(h.client.canStopReply()).toBe(true);
    const response = deferred<{ id: string }>();
    const entered = deferred<void>();
    const send = vi.spyOn(h.transport, "send").mockImplementation(() => {
      entered.resolve();
      return response.promise;
    });
    const stop = h.client.stopReply();
    await entered.promise;
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      kind: "stop",
      messageId: "assistant",
    });
    gate.resolve();
    await flush();
    expect(h.subscriptions).toHaveLength(2);
    expect(h.last().agreement).toBe(h.subscriptions[0]!.agreement);
    response.resolve({ id: "stopped" });
    await stop;
  });

  it("keeps the sign-in wait through online and a superseded refresh", async () => {
    const h = await stopped();
    const held = deferred<void>();
    const read = h.transport.read;
    h.control.read = "ok";
    const transport = vi
      .spyOn(h.transport, "read")
      .mockImplementationOnce(async (id, context) => {
        const success = await read(id, context);
        await held.promise;
        return success;
      });
    const earlier = h.client.refresh();
    await flush();
    h.control.read = "sign-in";
    await expect(h.client.refresh()).resolves.toMatchObject({
      kind: "unavailable",
    });
    h.setOnline(true);
    held.resolve();
    await expect(transport.mock.results[0]!.value).resolves.toMatchObject({
      id: "conversation-a",
    });
    await expect(earlier).resolves.toMatchObject({ kind: "unavailable" });
    await h.manual.advance(60_000);
    expect(h.reads).toHaveLength(4);
    expect(h.subscriptions).toHaveLength(1);
    expect(h.manual.pending()).toBe(0);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
  });

  it.each(["dispose", "switch", "renew"])(
    "retires the sign-in owner on %s in a listener",
    async (change) => {
      const h = harness();
      onTestFinished(() => h.client.dispose());
      await h.start();
      const { client, manual, control } = h;
      const events: string[] = [];
      client.on((event) => {
        if (event.type === "problem") events.push(event.problemId);
      });
      let changed = false;
      client.subscribe(() => {
        const view = client.getSnapshot();
        if (changed || view.problem?.id !== "stream" || !view.streamUnavailable)
          return;
        changed = true;
        if (change === "dispose") client.dispose();
        else if (change === "switch") {
          control.read = "ok";
          void client.switchConversation("other");
        } else {
          // This read can replace the binding only after the current notification.
          vi.spyOn(h.transport, "read").mockRejectedValueOnce(
            new ConversationReadError("conversation-a", 409, {
              protocol: "1.0",
              code: "agreement-expired",
              id: "agreement",
            }),
          );
          control.read = "ok";
          void client.refresh();
        }
      });
      control.read = "sign-in";
      h.status("reconnecting");
      await manual.advance(250);
      control.read = "ok";
      await manual.advance(60_000);
      expect(changed).toBe(true);
      expect(events).toEqual(
        change === "dispose"
          ? ["conversation-read"]
          : ["conversation-read", "stream"],
      );
      expect(h.subscriptions.filter((s) => !s.closed)).toEqual(
        change === "dispose" ? [] : [h.last()],
      );
      if (change !== "dispose")
        expect(client.getSnapshot()).toMatchObject({
          conversationId: change === "switch" ? "other" : "conversation-a",
          streamUnavailable: false,
        });
      expect(manual.pending()).toBe(0);
    },
  );

  it.each(["dispose", "switch"])(
    "retires the old probe after %s at the sign-in wake",
    async (change) => {
      const h = await stopped();
      let changed = false;
      h.client.subscribe(() => {
        if (changed || h.client.getSnapshot().status !== "reconnecting") return;
        changed = true;
        if (change === "dispose") h.client.dispose();
        else void h.client.switchConversation("other");
      });
      h.control.read = "ok";
      await h.client.refresh();
      await h.manual.advance(60_000);
      expect(h.readIds.filter((id) => id === "conversation-a")).toHaveLength(3);
      expect(changed).toBe(true);
      expect(h.subscriptions.filter((s) => !s.closed)).toEqual(
        change === "dispose" ? [] : [h.last()],
      );
      if (change === "switch")
        expect(h.client.getSnapshot()).toMatchObject({
          conversationId: "other",
          streamUnavailable: false,
        });
      expect(h.manual.pending()).toBe(0);
    },
  );

  it.each(["switch", "renew"])(
    "discards the sign-in wait on %s even when a load publishes",
    async (change) => {
      const h = await stopped();
      const { client, control } = h;
      if (change === "switch") {
        control.read = "ok";
        let leave: Promise<unknown> | undefined;
        client.subscribe(() => {
          if (
            client.getSnapshot().conversation?.id === "conversation-a" &&
            !leave
          ) {
            leave = Promise.resolve();
            leave = client.switchConversation("other");
          }
        });
        await client.refresh();
        await leave;
        await client.switchConversation("conversation-a");
      } else {
        control.read = "expired";
        const install = h.transport.subscribe;
        h.transport.subscribe = (...args) => {
          control.read = "ok";
          return install(...args);
        };
        await client.refresh();
      }
      await h.manual.advance(60_000);
      expect(client.getSnapshot().streamUnavailable).toBe(false);
      expect(h.subscriptions).toHaveLength(change === "switch" ? 3 : 2);
      expect(h.subscriptions.filter((s) => !s.closed)).toEqual([h.last()]);
      expect(h.manual.pending()).toBe(0);
    },
  );

  it("keeps version refusal unmarked after a sign-in wake", async () => {
    const h = await stopped();
    h.control.read = "ok";
    await h.client.refresh();
    h.control.read = "version";
    await h.manual.advance(60_000);
    expect(h.reads).toHaveLength(4);
    expect(h.client.getSnapshot()).toMatchObject({
      streamUnavailable: false,
      problem: { id: "stream", code: "update-required" },
    });
    expect(h.manual.pending()).toBe(0);
  });

  it.each(["older page", "Retry"])(
    "recovers one of two sign-in failures via %s",
    async (path) => {
      const h = await stopped(true);
      const negotiate = vi
        .spyOn(h.transport, "negotiate")
        .mockRejectedValueOnce({ code: "sign-in" });
      h.control.sendExpired = true;
      await h.client.setDraft("test");
      await h.client.send();
      await flush();
      const warning = h.client.getSnapshot().problem;
      expect(warning).toEqual({ id: "agreement", code: "sign-in" });
      h.control.read = "ok";
      if (path === "older page") {
        await h.client.loadOlder();
        await h.manual.advance(250);
        expect(negotiate).toHaveBeenCalledOnce();
        expect(h.last().agreement).toBe(h.subscriptions[0]!.agreement);
      } else {
        await h.client.refresh();
        expect(negotiate).toHaveBeenCalledTimes(2);
        expect(h.last().agreement).not.toBe(h.subscriptions[0]!.agreement);
      }
      expect(h.subscriptions).toHaveLength(2);
      h.status("open");
      await h.manual.advance(60_000);
      expect(h.client.getSnapshot().problem).toBe(
        path === "Retry" ? null : warning,
      );
      expect(h.client.getSnapshot().streamUnavailable).toBe(false);
      expect(h.subscriptions.filter((s) => !s.closed)).toHaveLength(1);
    },
  );

  it.each(["temporary", "version"] as const)(
    "settles a stalled agreement when the last probe returns %s",
    async (outcome) => {
      const h = harness();
      onTestFinished(() => h.client.dispose());
      await h.start();
      const held = deferred<void>();
      h.control.holdRead = held.promise;
      h.status("reconnecting");
      await h.manual.advance(250);
      vi.spyOn(h.transport, "negotiate").mockRejectedValueOnce(
        new Error("no renewal"),
      );
      h.control.sendExpired = true;
      await h.client.setDraft("test");
      await h.client.send();
      await flush();
      expect(h.client.getSnapshot().problem?.id).toBe("agreement");
      expect(h.client.getSnapshot().streamUnavailable).toBe(false);
      h.control.read = outcome === "temporary" ? "network" : outcome;
      held.resolve();
      await flush();
      expect(h.client.getSnapshot().streamUnavailable).toBe(false);
      if (outcome === "temporary") expect(h.manual.pending()).toBe(1);
      if (outcome === "version")
        expect(h.client.getSnapshot().problem?.id).toBe("stream");
    },
  );

  it("forgets a past installation when the destination cannot subscribe or renew", async () => {
    const fault = new Error("cannot subscribe");
    const h = throwingStream({
      subscribe(attempt) {
        if (attempt === 2) throw fault;
      },
      read(id, _at, attempt) {
        if (attempt === 2)
          throw new ConversationReadError(id, 409, {
            id: "agreement",
            code: "agreement-expired",
          });
      },
      async renew() {
        throw new Error("cannot renew");
      },
    });
    try {
      await h.client.ready;
      await expect(h.client.switchConversation("other")).rejects.toBe(fault);
      await h.time.advance(60_000);
      expect(h.snapshot()).toMatchObject({
        conversationId: "other",
        problem: { id: "agreement" },
        streamUnavailable: false,
      });
      expect(h.reads).toHaveLength(2);
      expect(h.time.pending()).toBe(0);
    } finally {
      h.dispose();
    }
  });

  it("keeps a replacement sign-in wait when its first read settles", async () => {
    const h = harness({
      duringSubscribe(_id, sub, index) {
        if (index === 1)
          sub.listener({ type: "status", status: "reconnecting" });
      },
    });
    onTestFinished(() => h.client.dispose());
    await h.start();
    const first = deferred<void>();
    const read = h.transport.read;
    h.control.read = "expired";
    vi.spyOn(h.transport, "read")
      .mockImplementationOnce(read)
      .mockImplementationOnce((id, context) => {
        h.control.holdRead = first.promise;
        return read(id, context);
      });
    const original = h.client.refresh();
    await flush();
    expect(h.reads).toHaveLength(3);
    h.control.read = "sign-in";
    await h.manual.advance(250);
    expect(h.reads).toHaveLength(4);
    h.control.read = "ok";
    first.resolve();
    await original;
    await flush();
    expect(h.client.getSnapshot()).toMatchObject(signedOut);
    expect(h.manual.pending()).toBe(0);
  });

  async function heldReplacement() {
    const h = harness({
      duringSubscribe(_id, _entry, index) {
        if (index === 1) throw new Error("cannot subscribe");
      },
    });
    onTestFinished(() => h.client.dispose());
    await h.start();
    const first = deferred<void>();
    const read = h.transport.read;
    h.control.read = "expired";
    vi.spyOn(h.transport, "read")
      .mockImplementationOnce(read)
      .mockImplementationOnce(async (id, ctx) => {
        h.control.read = "ok";
        h.control.holdRead = first.promise;
        return read(id, ctx);
      });
    const original = h.client.refresh();
    await flush();
    h.control.sendExpired = true;
    await h.client.setDraft("test");
    await h.client.send();
    await flush();
    return { h, first, original };
  }

  it("keeps the mark through a pending ordinary load after the replacement throws and stalls", async () => {
    const { h, first, original } = await heldReplacement();
    const reconnects: boolean[] = [];
    h.client.subscribe(() => {
      const view = h.client.getSnapshot();
      if (view.status === "reconnecting")
        reconnects.push(view.streamUnavailable);
    });
    expect(h.reads).toHaveLength(3);
    expect.soft(h.client.getSnapshot().streamUnavailable).toBe(true);
    first.resolve();
    await original;
    await flush();
    expect(reconnects[0]).toBe(false);
    expect(reconnects).not.toContain(true);
    expect(h.manual.pending()).toBe(1);
    await h.manual.advance(250);
    expect(h.reads).toHaveLength(4);
    expect(h.last().closed).toBe(false);
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    expect(h.manual.pending()).toBe(0);
  });

  it("keeps a held replacement read unmarked when Retry consumes the stall", async () => {
    const { h, first, original } = await heldReplacement();
    const retry = h.client.refresh();
    h.control.read = "network";
    first.resolve();
    expect((await original).kind).toBe("unavailable");
    expect((await retry).kind).toBe("unavailable");
    expect(h.manual.pending()).toBe(0);
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    h.control.read = "ok";
    await h.client.refresh();
    expect(h.manual.pending()).toBe(1);
    await h.manual.advance(250);
    expect(h.last().closed).toBe(false);
    expect(h.manual.pending()).toBe(0);
  });

  it("keeps an agreement warning while the first subscription never returned", async () => {
    const h = throwingStream({
      read(id, _at, attempt) {
        if (attempt === 1)
          throw new ConversationReadError(id, 409, {
            code: "agreement-expired",
            id: "agreement",
          });
      },
      async renew() {
        throw new Error("no renewal");
      },
    });
    try {
      await h.client.ready;
      await h.time.advance(60_000);
      expect(h.snapshot()).toMatchObject({
        streamUnavailable: false,
        status: "unsubscribed",
        problem: { id: "agreement" },
      });
      expect(h.reads).toEqual([0]);
    } finally {
      h.dispose();
    }
  });

  it("marks a sign-in stop even when the startup subscription threw", async () => {
    const h = throwingStream({
      read(id, _at, n) {
        if (n === 2) throw new ConversationReadError(id, 401);
      },
    });
    try {
      await h.client.ready;
      await h.time.advance(250);
      expect(h.snapshot()).toMatchObject(signedOut);
      await h.client.refresh();
      await h.time.advance(250);
      expect(h.listeners).toHaveLength(2);
      expect(h.snapshot().problem).toBeNull();
    } finally {
      h.dispose();
    }
  });

  it("keeps the early-throw delay and an unrelated host sign-in warning", async () => {
    const h = throwingStream({
      read(id, _at, n) {
        if (n === 1) throw new ConversationReadError(id, 503);
      },
    });
    try {
      await h.client.ready;
      h.client.report({ id: "stream", code: "sign-in" });
      const warning = h.snapshot().problem;
      await h.client.refresh();
      await h.time.advance(250);
      expect(h.listeners).toHaveLength(2);
      expect(h.snapshot().problem).toBe(warning);
    } finally {
      h.dispose();
    }
  });

  it("wakes once from the startup retry after sign-in", async () => {
    const h = harness({ failInside: (index) => index === 0 });
    onTestFinished(() => h.client.dispose());
    h.control.read = "network";
    await h.start();
    h.control.read = "sign-in";
    await h.manual.advance(250);
    const warning = h.client.getSnapshot().problem;
    h.control.read = "ok";
    await h.manual.advance(750);
    expect(h.client.getSnapshot().conversation).toBeTruthy();
    expect(h.client.getSnapshot().problem).toBe(warning);
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    await h.manual.advance(249);
    expect(h.reads).toHaveLength(3);
    await h.manual.advance(1);
    expect(h.subscriptions).toHaveLength(2);
    expect(h.last().agreement).toBe(h.subscriptions[0]!.agreement);
    expect(h.client.getSnapshot().problem).toBeNull();
    await h.manual.advance(60_000);
    expect(h.reads).toHaveLength(4);
  });

  it("exhausts immediate subscription losses after a sign-in wake", async () => {
    const h = harness({ paged: true, failInside: (index) => index > 0 });
    onTestFinished(() => h.client.dispose());
    await h.start();
    h.control.read = "sign-in";
    h.status("reconnecting");
    await h.manual.advance(250);
    h.control.read = "ok";
    await h.client.refresh();
    for (const [index, delay] of DELAYS.entries()) {
      await h.manual.advance(delay - 1);
      expect(h.subscriptions).toHaveLength(index + 1);
      await h.manual.advance(1);
      expect(h.subscriptions).toHaveLength(index + 2);
    }
    expect(h.client.getSnapshot()).toMatchObject({
      streamUnavailable: true,
      problem: { id: "stream", code: "unavailable" },
    });
    expect(await h.client.loadOlder()).toBe(true);
    await h.manual.advance(60_000);
    expect(h.reads).toHaveLength(9);
    expect(h.subscriptions.every((s) => s.closed)).toBe(true);
  });
});

describe("stream recovery while agreement renewal is stalled", () => {
  async function start() {
    // The client takes a throw here for a failed subscription, so only record.
    const liveAtSubscribe: number[] = [];
    const h = harness({
      duringSubscribe() {
        h.control.read = "ok";
        liveAtSubscribe.push(live().length);
      },
    });
    const live = () => h.subscriptions.filter((s) => !s.closed);
    onTestFinished(() => {
      h.client.dispose();
      expect(
        liveAtSubscribe.filter((count) => count !== 1),
        "overlapping subscriptions",
      ).toEqual([]);
    });
    await h.start();
    h.status("open");
    await flush();
    const renewalTimes: number[] = [];
    const renew = vi
      .fn(h.transport.negotiate)
      .mockRejectedValueOnce(new Error("renewal unavailable"));
    h.transport.negotiate = (...args) => {
      renewalTimes.push(h.manual.clock.now());
      return renew(...args);
    };
    const snapshot = () => h.client.getSnapshot();
    const send = async () => {
      await h.client.setDraft("Hello");
      await h.client.send();
      await flush();
    };
    const acceptSend = async () => {
      await send();
      expect(snapshot()).toMatchObject({ draft: "", problem: null });
    };
    const lose = () => {
      h.status("reconnecting");
      expect(live()).toHaveLength(0);
      return h.manual.clock.now();
    };
    const recover = async (id: string) => {
      expect(live(), "one live subscription after the probe").toHaveLength(1);
      expect(h.readIds.at(-1)).toBe(id);
      h.status("open");
      await flush();
      expect(snapshot()).toMatchObject({
        status: "open",
        conversation: { id },
        problem: null,
        streamUnavailable: false,
      });
    };
    const refresh = async () => {
      const before = renew.mock.calls.length;
      h.control.read = "ok";
      await expect(h.client.refresh()).resolves.toMatchObject({
        kind: "loaded",
      });
      await recover("conversation-a");
      await h.manual.advance(60_000);
      expect(renew).toHaveBeenCalledTimes(before + 1);
      expect(live()).toHaveLength(1);
      expect(h.manual.pending()).toBe(0);
    };
    return {
      ...h,
      live,
      renew,
      renewalTimes,
      snapshot,
      send,
      acceptSend,
      lose,
      recover,
      refresh,
    };
  }

  async function stallBySend(h: Awaited<ReturnType<typeof start>>) {
    h.control.sendExpired = true;
    await h.send();
    expect(h.snapshot().problem).toEqual({
      id: "agreement",
      code: "unavailable",
    });
    expect(h.renew).toHaveBeenCalledOnce();
  }

  async function loseThenStall() {
    const h = await start();
    const lostAt = h.lose();
    await h.manual.advance(100);
    await stallBySend(h);
    return { ...h, lostAt };
  }

  it.each(["switch", "send"])(
    "reopens after a %s clears the agreement warning before loss",
    async (action) => {
      const h = await start();
      h.control.read = "expired";
      await expect(h.client.refresh()).resolves.toMatchObject({
        kind: "unavailable",
      });
      await flush();
      expect(h.snapshot().problem?.id).toBe("agreement");
      h.control.read = "ok";
      await h.client.switchConversation("conversation-b");
      h.status("open");
      await flush();
      const id = action === "switch" ? "conversation-c" : "conversation-b";
      if (action === "switch") {
        await h.client.switchConversation(id);
        h.status("open");
        await flush();
      } else await h.acceptSend();
      expect(h.snapshot().problem).toBeNull();
      h.lose();
      await h.manual.advance(249);
      expect(h.live()).toHaveLength(0);
      await h.manual.advance(1);
      await h.recover(id);
      expect(h.renew).toHaveBeenCalledOnce();
    },
  );

  it("reopens after an accepted send clears the warning during the delay", async () => {
    const h = await loseThenStall();
    await h.acceptSend();
    await h.manual.advance(149);
    expect(h.live()).toHaveLength(0);
    await h.manual.advance(1);
    expect(h.snapshot().problem).toBeNull();
    await h.recover("conversation-a");
    expect(h.renew).toHaveBeenCalledOnce();
  });

  it("schedules another probe after a temporary read failure", async () => {
    const h = await loseThenStall();
    h.control.read = "network";
    await h.manual.advance(150);
    expect(h.snapshot()).toMatchObject({
      status: "reconnecting",
      problem: { id: "conversation-read", code: "unavailable" },
      streamUnavailable: false,
    });
    expect(h.live()).toHaveLength(0);
    expect(h.manual.pending(), "retry after temporary failure").toBe(1);
  });

  it("reopens on a healthy second probe after a temporary failure", async () => {
    const h = await loseThenStall();
    h.control.read = "network";
    await h.manual.advance(150);
    h.control.read = "ok";
    await h.manual.advance(499);
    expect(h.live()).toHaveLength(0);
    await h.manual.advance(1);
    await h.recover("conversation-a");
    expect(h.renew).toHaveBeenCalledOnce();
  });

  const exhausted = {
    status: "unavailable",
    problem: { id: "stream", code: "unavailable" },
    streamUnavailable: true,
  };

  it("keeps the destination recovering when the previous probe settles", async () => {
    const h = await start();
    const held = deferred<void>();
    h.lose();
    h.control.holdRead = held.promise;
    await h.manual.advance(250);
    expect(h.control.holdRead).toBeUndefined();
    await h.client.switchConversation("conversation-b");
    h.lose();
    await stallBySend(h);
    expect(h.snapshot().streamUnavailable).toBe(false);
    held.resolve();
    await flush();
    expect(h.snapshot().streamUnavailable).toBe(false);
    await h.manual.advance(250);
    expect(h.readIds.at(-1)).toBe("conversation-b");
    expect(h.live()).toHaveLength(1);
  });

  it("keeps recovery unmarked while the probe's renewal is pending", async () => {
    const h = harness();
    onTestFinished(() => h.client.dispose());
    await h.start();
    const held = deferred<void>();
    h.control.holdNegotiation = held.promise;
    h.control.read = "expired";
    h.status("reconnecting");
    await h.manual.advance(250);
    await flush();
    expect(h.control.holdNegotiation).toBeUndefined();
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    held.reject(new Error("renewal unavailable"));
    await flush();
    expect(h.client.getSnapshot()).toMatchObject({
      problem: { id: "agreement" },
      streamUnavailable: true,
    });
  });

  it.each(["throw", "synchronous loss"])(
    "leaves a failed startup subscription unmarked after %s when its probe cannot renew",
    async (failure) => {
      const h = harness({
        failInside: (index) => failure === "synchronous loss" && index === 0,
      });
      onTestFinished(() => h.client.dispose());
      if (failure === "throw")
        vi.spyOn(h.transport, "subscribe").mockImplementationOnce(() => {
          throw new Error("cannot subscribe");
        });
      await h.start();
      vi.spyOn(h.transport, "negotiate").mockRejectedValueOnce(
        new Error("renewal unavailable"),
      );
      h.control.read = "expired";
      await h.manual.advance(250);
      await flush();
      expect(h.client.getSnapshot().problem?.id).toBe("agreement");
      expect(h.client.getSnapshot().streamUnavailable).toBe(false);
      if (failure === "synchronous loss") expect(h.last().closed).toBe(true);
      expect(h.manual.pending()).toBe(0);
    },
  );

  it("keeps the next probe when a replacement subscription fails synchronously and Send cannot renew", async () => {
    const h = harness({ failInside: (index) => index === 1 });
    onTestFinished(() => h.client.dispose());
    await h.start();
    h.status("open");
    await flush();
    h.status("reconnecting");
    const reads = h.reads.length;
    await h.manual.advance(250);
    expect(h.reads).toHaveLength(reads + 1);
    expect(h.subscriptions).toHaveLength(2);
    expect(h.last().closed).toBe(true);

    h.control.sendExpired = true;
    vi.spyOn(h.transport, "negotiate").mockRejectedValueOnce(
      new Error("renewal unavailable"),
    );
    await h.client.setDraft("Hello");
    await h.client.send();
    await flush();
    expect(h.client.getSnapshot()).toMatchObject({
      problem: { id: "agreement" },
      status: "reconnecting",
      streamUnavailable: false,
    });
    expect(h.manual.pending()).toBe(1);
    await h.manual.advance(499);
    expect(h.subscriptions).toHaveLength(2);
    await h.manual.advance(1);
    expect(h.subscriptions).toHaveLength(3);
    expect(h.last().closed).toBe(false);
  });

  it("publishes exhaustion only once beside a stalled renewal", async () => {
    const h = await loseThenStall();
    h.control.read = "network";
    const stopped = vi.fn();
    h.client.subscribe(() => {
      if (h.snapshot().streamUnavailable) stopped();
    });
    await h.manual.advance(60_000);
    expect(h.snapshot()).toMatchObject(exhausted);
    expect(stopped).toHaveBeenCalledOnce();
  });

  it("reopens one subscription on coming online after exhaustion beside a stall", async () => {
    const h = await loseThenStall();
    h.control.read = "network";
    await h.manual.advance(60_000);
    expect(h.snapshot()).toMatchObject(exhausted);
    h.control.read = "ok";
    const before = h.readIds.length;
    h.setOnline(false);
    h.setOnline(true);
    await h.manual.advance(249);
    expect(h.readIds).toHaveLength(before);
    expect(h.live()).toHaveLength(0);
    await h.manual.advance(1);
    expect(h.readIds).toHaveLength(before + 1);
    expect(h.snapshot().streamUnavailable).toBe(false);
    await h.recover("conversation-a");
    await h.manual.advance(60_000);
    expect(h.live()).toHaveLength(1);
    expect(h.renew).toHaveBeenCalledOnce();
    expect(h.manual.pending()).toBe(0);
  });

  it("shows stream loss after exhaustion, keeps it through Send and recovers on one Refresh", async () => {
    const h = await loseThenStall();
    const probes: number[] = [];
    const read = vi
      .spyOn(h.transport, "read")
      .mockImplementation(async (id) => {
        probes.push(h.manual.clock.now() - h.lostAt);
        throw new ConversationReadError(id, 503);
      });
    await h.manual.advance(600_000);
    expect(h.snapshot(), "visible stream loss at exhaustion").toMatchObject(
      exhausted,
    );
    expect(probes).toEqual(PROBES);
    expect(h.live()).toHaveLength(0);
    expect(h.manual.pending()).toBe(0);
    read.mockRestore();
    await h.acceptSend();
    expect(h.snapshot()).toMatchObject({
      status: "unavailable",
      streamUnavailable: true,
    });
    expect(h.renew).toHaveBeenCalledOnce();
    await h.refresh();
  });

  it.each([
    { first: "expired", times: [250, 760, 1770, 3780, 7790] },
    { first: "network", times: [750, 1760, 3770, 7780] },
  ] as const)(
    "bounds renewals when streams drop after a first $first probe",
    async ({ first, times }) => {
      const h = await loseThenStall();
      h.control.read = first;
      await h.manual.advance(150);
      if (first === "network") {
        h.control.read = "expired";
        await h.manual.advance(500);
      }
      for (const [index, at] of times.entries()) {
        expect(
          h.renewalTimes.at(index + 1),
          `negotiation at ${at} ms after loss`,
        ).toBe(h.lostAt + at);
        expect(h.live(), `replacement at ${at} ms`).toHaveLength(1);
        await h.manual.advance(10);
        h.control.read = "expired";
        h.lose();
        const next = times[index + 1];
        if (next !== undefined) await h.manual.advance(next - at - 10);
      }
      await h.manual.advance(600_000);
      expect(h.renewalTimes.map((at) => at - h.lostAt)).toEqual([
        100,
        ...times,
      ]);
      expect(h.snapshot()).toMatchObject(exhausted);
      expect(h.manual.pending()).toBe(0);
    },
  );

  it("stops without another timer when the first expired probe cannot renew", async () => {
    const h = await loseThenStall();
    h.renew.mockRejectedValueOnce(new Error("still unavailable"));
    h.control.read = "expired";
    await h.manual.advance(600_000);
    expect(h.renewalTimes.map((at) => at - h.lostAt)).toEqual([100, 250]);
    expect(h.snapshot()).toMatchObject({
      status: "unavailable",
      problem: { id: "agreement", code: "unavailable" },
      streamUnavailable: true,
    });
    expect(h.live()).toHaveLength(0);
    expect(h.manual.pending()).toBe(0);
    await h.refresh();
  });
});

function stalledStream(
  duringRenewal?: (listener: Subscription["listener"]) => void,
) {
  const initial = "agreement-1";
  const replacement = "agreement-2";
  const refreshed = "agreement-3";
  const fault = new Error("replacement subscription unavailable");
  const renew = vi
    .fn<TransportPort["negotiate"]>()
    .mockRejectedValueOnce(new Error("renewal unavailable"))
    .mockResolvedValueOnce({
      protocol: "1.0",
      agreementId: replacement,
      capabilities: [],
    })
    .mockResolvedValueOnce({
      protocol: "1.0",
      agreementId: refreshed,
      capabilities: [],
    });
  const h = throwingStream({
    renew,
    subscribe(attempt, listener) {
      if (attempt !== 3) return;
      if (!duringRenewal) throw fault;
      duringRenewal(listener);
    },
    read(id, _at, attempt, agreement) {
      if (attempt === 1) return;
      if (agreement === initial)
        throw new ConversationReadError(id, 409, {
          code: "agreement-expired",
          id: "agreement",
        });
    },
  });
  return {
    ...h,
    renew,
    fault,
    async stall() {
      await h.client.ready;
      await h.client.refresh();
      await flush();
      expect(h.snapshot().problem).toEqual({
        code: "unavailable",
        id: "agreement",
      });
    },
  };
}

it("recovers the stream when the renewal that ends a stall cannot subscribe", async () => {
  const h = stalledStream();
  try {
    await h.stall();
    await h.client.switchConversation("conversation-b");
    await flush();
    expect(h.diagnostic).toHaveBeenCalledWith(
      "Waypoint transport.subscribe failed",
      h.fault,
    );
    expect(h.renew).toHaveBeenCalledTimes(2);

    await expect(h.client.refresh()).resolves.toMatchObject({ kind: "loaded" });
    expect(h.renew, "the stall has ended").toHaveBeenCalledTimes(2);
    await h.time.advance(DELAYS[0]!);
    expect(h.listeners).toHaveLength(4);
    expect(h.snapshot().problem).toBeNull();
  } finally {
    h.dispose();
  }
});

describe("a renewal whose subscription throws", () => {
  const nextId = "conversation-b";
  const fault = new Error("renewed subscription unavailable");
  const renewing = (
    options: {
      throws?: (renewed: number) => boolean;
      callback?: TransportEvent;
      refuseReplacement?: boolean;
      failFirstRenewal?: boolean;
    } = {},
  ) => {
    let issued = 1;
    let valid = "agreement-1";
    let expired = false;
    let renewed = 0;
    const renew = vi.fn<TransportPort["negotiate"]>(async () => {
      if (options.failFirstRenewal && renew.mock.calls.length === 1)
        throw new Error("renewal unavailable");
      const agreementId = `agreement-${++issued}`;
      if (!options.refuseReplacement) valid = agreementId;
      return { protocol: "1.0", agreementId, capabilities: [] };
    });
    const h = throwingStream({
      renew,
      subscribe(_attempt, listener) {
        if (issued === 1) return;
        renewed++;
        if (!(options.throws ?? ((n) => n === 1))(renewed)) return;
        if (options.callback) listener(options.callback);
        throw fault;
      },
      read(id, _at, _attempt, agreement) {
        if (expired && agreement !== valid)
          throw new ConversationReadError(id, 409, {
            code: "agreement-expired",
            id: "agreement",
          });
      },
    });
    return {
      ...h,
      renew,
      expire() {
        expired = true;
        valid = "none";
      },
      renewedSubscriptions: () => renewed,
      logged: () =>
        h.diagnostic.mock.calls.filter(([, error]) => error === fault),
    };
  };
  const subscribeFailure = ["Waypoint transport.subscribe failed", fault];

  it.each(["the first read", "a later read", "a switch"])(
    "recovers by itself after %s is refused",
    async (cause) => {
      const h = renewing();
      try {
        if (cause === "the first read") h.expire();
        await h.client.ready;
        if (cause !== "the first read") {
          h.expire();
          await (cause === "a switch"
            ? h.client.switchConversation(nextId)
            : h.client.refresh());
        }
        await flush();
        expect(h.snapshot().status, "the first load starts recovery").toBe(
          "reconnecting",
        );
        expect(h.snapshot().conversation).not.toBeNull();
        expect(h.snapshot().problem).toBeNull();
        expect(h.logged()).toEqual([subscribeFailure]);

        await h.time.advance(DELAYS[0]! - 1);
        expect(h.renewedSubscriptions()).toBe(1);
        await h.time.advance(1);
        expect(h.renewedSubscriptions()).toBe(2);
        expect(h.renew).toHaveBeenCalledOnce();

        const reads = h.reads.length;
        h.listeners.at(-1)!({ type: "invalidate" });
        await flush();
        expect(h.reads, "a later hint is read").toHaveLength(reads + 1);
        expect(h.time.pending()).toBe(0);
      } finally {
        h.dispose();
      }
    },
  );

  it("shows the read problem with no subscription until Refresh loads again", async () => {
    const h = throwingStream({
      subscribe(attempt) {
        if (attempt === 2) throw fault;
      },
      read(id, _at, attempt, agreement) {
        if (agreement === "agreement-1" && attempt > 2)
          throw new ConversationReadError(id, 409, {
            code: "agreement-expired",
            id: "agreement",
          });
        if (attempt === 4) throw new ConversationReadError(id, 503);
      },
    });
    try {
      await h.client.ready;
      h.listeners[0]!({ type: "status", status: "open" });
      await flush();
      expect(h.snapshot().status).toBe("open");
      await h.client.refresh();
      await flush();
      expect(h.snapshot()).toMatchObject({
        status: "unsubscribed",
        problem: { id: "conversation-read" },
      });
      expect(h.time.pending()).toBe(0);
      await expect(h.client.refresh()).resolves.toMatchObject({
        kind: "loaded",
      });
      await h.time.advance(DELAYS[0]!);
      expect(h.listeners).toHaveLength(3);
    } finally {
      h.dispose();
    }
  });

  it.each(["throw", "reconnecting"])(
    "bounds renewals when each agreement serves one read and subscriptions fail by %s",
    async (failure) => {
      const used = new Set<string>();
      let broken = true;
      const h = throwingStream({
        subscribe(attempt, listener) {
          if (attempt === 1 || !broken) return;
          if (failure === "throw") throw fault;
          listener({ type: "status", status: "reconnecting" });
        },
        read(id, _at, _attempt, agreement) {
          if (!agreement || !broken) return;
          if (used.has(agreement))
            throw new ConversationReadError(id, 409, {
              code: "agreement-expired",
              id: "agreement",
            });
          used.add(agreement);
        },
      });
      try {
        await h.client.ready;
        await h.client.refresh();
        await flush();
        for (const [index, delay] of DELAYS.entries()) {
          await h.time.advance(delay);
          expect(h.reads.slice(-2)).toEqual([PROBES[index], PROBES[index]]);
          expect(h.listeners).toHaveLength(index + 3);
        }
        expect(h.snapshot()).toMatchObject({
          status: "unavailable",
          streamUnavailable: true,
          problem: { id: "stream", code: "unavailable" },
        });
        expect(h.time.pending()).toBe(0);
        broken = false;
        await expect(h.client.refresh()).resolves.toMatchObject({
          kind: "loaded",
        });
        expect(h.listeners).toHaveLength(DELAYS.length + 3);
        h.listeners.at(-1)!({ type: "status", status: "open" });
        expect(h.snapshot()).toMatchObject({
          status: "open",
          streamUnavailable: false,
          problem: null,
        });
      } finally {
        h.dispose();
      }
    },
  );

  it("ends visibly after the usual attempts, and Refresh opens it again", async () => {
    let broken = true;
    const h = renewing({ throws: () => broken });
    try {
      await h.client.ready;
      h.expire();
      await h.client.refresh();
      await h.time.advance(PROBES.at(-1)! - 1);
      expect(h.renewedSubscriptions()).toBe(DELAYS.length);
      expect(h.snapshot().streamUnavailable).toBe(false);
      await h.time.advance(1);
      expect(h.snapshot()).toMatchObject({
        status: "unavailable",
        streamUnavailable: true,
        problem: { code: "unavailable", id: "stream" },
      });
      expect(h.renewedSubscriptions()).toBe(DELAYS.length + 1);
      expect(h.time.pending()).toBe(0);

      broken = false;
      await expect(h.client.refresh()).resolves.toMatchObject({
        kind: "loaded",
      });
      expect(h.renewedSubscriptions()).toBe(DELAYS.length + 2);
      h.listeners.at(-1)!({ type: "status", status: "open" });
      expect(h.snapshot()).toMatchObject({
        status: "open",
        streamUnavailable: false,
        problem: null,
      });
    } finally {
      h.dispose();
    }
  });

  it("stalls without a loop when the replacement agreement is refused", async () => {
    const h = renewing({ refuseReplacement: true });
    try {
      await h.client.ready;
      h.expire();
      await h.client.refresh();
      await h.time.advance(60_000);
      expect(h.snapshot()).toMatchObject({
        status: "unavailable",
        streamUnavailable: true,
        problem: { code: "unavailable", id: "agreement" },
      });
      expect(h.renew).toHaveBeenCalledOnce();
      expect(h.renewedSubscriptions()).toBe(1);
      expect(h.time.pending()).toBe(0);
    } finally {
      h.dispose();
    }
  });

  it.each(["a switch", "a dispose", "an offline period"])(
    "opens at most one subscription after %s before recovery",
    async (between) => {
      const h = renewing();
      try {
        await h.client.ready;
        h.expire();
        await h.client.refresh();
        await h.time.advance(DELAYS[0]! - 1);
        expect(h.snapshot().status).toBe("reconnecting");
        expect(h.time.pending()).toBe(1);
        if (between === "a switch") await h.client.switchConversation(nextId);
        else if (between === "a dispose") h.client.dispose();
        else {
          h.setOnline(false);
          await h.time.advance(60_000);
          expect(h.renewedSubscriptions()).toBe(1);
          h.setOnline(true);
        }
        if (between !== "an offline period")
          expect(h.time.pending(), "the old recovery is retired").toBe(0);
        await h.time.advance(60_000);
        expect(h.renewedSubscriptions()).toBe(between === "a dispose" ? 1 : 2);
        expect(
          h.order.filter((entry) => entry.startsWith("subscribe:")).at(-1),
        ).toBe(
          `subscribe:${between === "a switch" ? nextId : "conversation-a"}`,
        );
        expect(h.time.pending()).toBe(0);
      } finally {
        h.dispose();
      }
    },
  );

  it("recovers after Refresh ends a stall", async () => {
    const h = renewing({ failFirstRenewal: true });
    try {
      await h.client.ready;
      h.expire();
      await h.client.refresh();
      await flush();
      expect(h.snapshot().problem?.id).toBe("agreement");
      await expect(h.client.refresh()).resolves.toMatchObject({
        kind: "loaded",
      });
      expect(h.snapshot()).toMatchObject({
        status: "reconnecting",
        problem: null,
      });
      await h.time.advance(DELAYS[0]!);
      expect(h.renewedSubscriptions()).toBe(2);
      expect(h.renew).toHaveBeenCalledTimes(2);
    } finally {
      h.dispose();
    }
  });

  it("does not recover a throw after a callback", async () => {
    const h = renewing({ callback: { type: "status", status: "connecting" } });
    try {
      await h.client.ready;
      h.expire();
      await h.client.refresh();
      await h.time.advance(60_000);
      expect(h.snapshot().status).toBe("connecting");
      expect(h.renewedSubscriptions()).toBe(1);
      expect(h.logged()).toEqual([
        subscribeFailure,
        ["Waypoint client.read failed", fault],
      ]);
    } finally {
      h.dispose();
    }
  });
});

it("negotiates on Refresh when the renewed subscription overflows during installation", async () => {
  const h = stalledStream((listener) => {
    for (let sequence = 1; sequence <= 128; sequence++)
      listener({
        type: "frame",
        frame: {
          protocol: "1.0",
          type: "tool.call",
          sequence,
          call: { id: "call-1", operation: "lookup", method: "GET", path: "/" },
        },
      });
  });
  try {
    await h.stall();
    await h.client.switchConversation("conversation-b");
    await flush();
    expect(h.snapshot()).toMatchObject({
      conversationUnavailable: true,
      problem: { code: "unavailable", id: "conversation-unavailable" },
    });
    expect(h.listeners).toHaveLength(3);
    expect(h.renew).toHaveBeenCalledTimes(2);

    await h.client.refresh();
    expect(
      h.renew,
      "the stopped installation leaves Refresh to renew",
    ).toHaveBeenCalledTimes(3);
  } finally {
    h.dispose();
  }
});

it("reopens the stream after a later automatic renewal ends a stall", async () => {
  const nextId = "conversation-b";
  const renew = vi
    .fn<TransportPort["negotiate"]>()
    .mockRejectedValueOnce(new Error("renewal unavailable"))
    .mockResolvedValueOnce({
      protocol: "1.0",
      agreementId: "agreement-2",
      capabilities: [],
    });
  let expired = false;
  const h = throwingStream({
    subscribe() {},
    renew,
    read(id, _at, _attempt, agreement) {
      if (expired && agreement === "agreement-1")
        throw new ConversationReadError(id, 409, {
          code: "agreement-expired",
          id: "agreement",
        });
    },
  });
  try {
    await h.client.ready;
    expired = true;
    await h.client.refresh();
    const stalledFor = 10_000;
    await h.time.advance(stalledFor);
    expect(h.snapshot().problem).toEqual({
      id: "agreement",
      code: "unavailable",
    });
    expect(renew).toHaveBeenCalledOnce();
    expect(h.reads).toEqual([0, 0]);
    expect(h.time.pending()).toBe(0);

    await h.client.switchConversation(nextId);
    await flush();
    expect(renew).toHaveBeenCalledTimes(2);
    expect(h.order.slice(-2)).toEqual([
      `subscribe:${nextId}`,
      `read:${nextId}`,
    ]);
    expect(h.snapshot().conversation?.id).toBe(nextId);

    h.listeners[2]!({ type: "status", status: "reconnecting" });
    const firstDelay = DELAYS[0]!;
    await h.time.advance(firstDelay);
    expect(h.reads.at(-1)).toBe(stalledFor + firstDelay);
    expect(
      h.listeners,
      "a successful probe reopens the renewed stream",
    ).toHaveLength(4);
    expect(h.snapshot().problem).toBeNull();
  } finally {
    h.dispose();
  }
});

it("keeps a new agreement stall reported during subscription installation", async () => {
  const nextId = "conversation-b";
  const failed = deferred<void>();
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const h = harness({
    duringSubscribe(id, subscription) {
      if (id !== nextId || subscription.agreement !== "agreement-2") return;
      h.control.read = "ok";
      vi.spyOn(h.transport, "read").mockImplementationOnce(() => {
        throw new ConversationReadError(id, 409, {
          code: "agreement-expired",
          id: "agreement",
        });
      });
      subscription.listener({ type: "status", status: "open" });
    },
  });
  try {
    await h.start();
    h.control.read = "expired";
    h.control.holdNegotiation = failed.promise;
    await h.client.refresh();
    failed.reject(new Error("renewal unavailable"));
    await flush();
    expect(h.client.getSnapshot().problem?.id).toBe("agreement");

    await h.client.switchConversation(nextId);
    await flush();
    expect(h.client.getSnapshot().conversation?.id).toBe(nextId);
    expect(
      h.client.getSnapshot().problem,
      "installation preserves a fresh stall",
    ).toEqual({ id: "agreement", code: "unavailable" });
  } finally {
    failed.resolve();
    h.client.dispose();
    diagnostic.mockRestore();
  }
});

it("keeps a read Retry on the same subscription until a load publishes", async () => {
  const h = throwingStream({
    read(id, _at, attempt) {
      if (attempt < 3) throw new ConversationReadError(id, 503);
    },
  });
  try {
    await h.client.ready;
    expect(
      h.snapshot().problem?.id,
      "startup records the initial failed read",
    ).toBe("conversation-read");
    await h.time.advance(50);
    await expect(h.client.refresh()).resolves.toMatchObject({
      kind: "unavailable",
    });
    expect(h.listeners).toHaveLength(1);
    expect(h.snapshot().status).toBe("unsubscribed");
    await h.time.advance(50);
    await expect(h.client.refresh()).resolves.toMatchObject({ kind: "loaded" });
    expect(h.listeners).toHaveLength(1);
    await h.time.advance(249);
    expect(h.reads).toEqual([0, 50, 100]);
    await h.time.advance(1);
    expect(h.reads).toEqual([0, 50, 100, 350]);
    await h.time.advance(650);
    expect(h.reads).toEqual([0, 50, 100, 350]);
  } finally {
    h.dispose();
  }
});

it.each(["once", "always"])(
  "continues probing when a bound reopen throws %s",
  async (mode) => {
    const fault = new Error("reopen unavailable");
    const h = throwingStream({
      subscribe(n) {
        if (n === 2 || (n > 2 && mode === "always")) throw fault;
      },
    });
    try {
      await h.client.ready;
      h.listeners[0]!({ type: "status", status: "reconnecting" });
      await h.time.advance(250);
      h.listeners[1]!({ type: "status", status: "open" });
      await h.time.advance(499);
      expect(h.reads, "failed reopen ignores its retained callback").toEqual([
        0, 250,
      ]);
      expect(h.snapshot().status).toBe("reconnecting");
      await h.time.advance(1);
      expect(h.listeners).toHaveLength(3);
      if (mode === "always") {
        await h.time.advance(6999);
        expect(h.snapshot().streamUnavailable).toBe(false);
        await h.time.advance(1);
        expect(h.snapshot()).toMatchObject({
          status: "unavailable",
          streamUnavailable: true,
          problem: { id: "stream" },
        });
        expect(h.reads).toEqual([0, ...PROBES]);
        expect(h.listeners).toHaveLength(6);
      } else {
        expect(h.reads).toEqual([0, 250, 750]);
      }
      expect(h.time.pending()).toBe(0);
      expect(
        h.diagnostic.mock.calls.filter(
          ([label]) => label === "Waypoint client.read failed",
        ),
      ).toEqual([]);
    } finally {
      h.dispose();
    }
  },
);

it.each(["open", "reconnecting", "unavailable"] as const)(
  "preserves reads and diagnostics when %s precedes a reopen throw",
  async (status) => {
    const fault = new Error("reopen unavailable");
    const h = throwingStream({
      subscribe(n, listener) {
        if (n !== 2) return;
        listener({ type: "status", status });
        throw fault;
      },
    });
    try {
      await h.client.ready;
      h.listeners[0]!({ type: "status", status: "reconnecting" });
      await h.time.advance(250);
      expect(h.snapshot().status).toBe(
        status === "open" ? "open" : "reconnecting",
      );
      expect(h.snapshot().conversation?.title).toBe("at-250");
      expect(h.time.pending()).toBe(1);
      expect(h.diagnostic.mock.calls).toEqual([
        ["Waypoint transport.subscribe failed", fault],
        ["Waypoint client.read failed", fault],
      ]);
      await h.time.advance(499);
      expect(h.listeners).toHaveLength(2);
      await h.time.advance(1);
      expect(h.reads).toEqual(
        status === "open" ? [0, 250, 250] : [0, 250, 750],
      );
      expect(h.listeners).toHaveLength(status === "open" ? 2 : 3);
      await h.time.advance(9500);
      expect(h.time.pending()).toBe(0);
    } finally {
      h.dispose();
    }
  },
);

it("keeps the first reply when failed probes exhaust the stream", async () => {
  const h = throwingStream({
    read(id, at) {
      if (at > 0) throw new ConversationReadError(id, 503);
    },
  });
  try {
    await h.client.ready;
    await h.time.advance(8000);
    expect(
      h.snapshot(),
      "failed probes offer stream Retry with the first load",
    ).toMatchObject({
      conversation: { title: "at-0" },
      streamUnavailable: true,
      problem: { id: "stream" },
    });
    expect(h.reads).toEqual([0, ...PROBES]);
  } finally {
    h.dispose();
  }
});

it.each(["loaded", "unavailable", "silent subscription"])(
  "runs the exhausted Retry read with %s",
  async (outcome) => {
    const fault = new Error("subscribe unavailable");
    const h = throwingStream({
      subscribe(n) {
        if (n === 2 && outcome !== "silent subscription") throw fault;
      },
      read(id, at) {
        if (at > 0 && (at < 8000 || outcome === "unavailable"))
          throw new ConversationReadError(id, 503);
      },
    });
    try {
      await h.client.ready;
      h.listeners[0]!({ type: "status", status: "reconnecting" });
      await h.time.advance(8000);
      expect(h.snapshot().streamUnavailable).toBe(true);
      const press = async () => h.client.refresh();
      const kind = outcome === "unavailable" ? outcome : "loaded";
      await expect(
        press(),
        "exhausted Retry settles with its read",
      ).resolves.toMatchObject({ kind });
      expect(h.reads).toEqual([0, ...PROBES, 8000]);
      expect(h.listeners).toHaveLength(2);
      expect(h.snapshot().streamUnavailable).toBe(false);
      if (outcome === "loaded") {
        expect(h.snapshot()).toMatchObject({
          conversation: { title: "at-8000" },
          status: "reconnecting",
        });
        await h.time.advance(249);
        expect(h.reads).toHaveLength(7);
        await h.time.advance(1);
        expect(h.reads.at(-1)).toBe(8250);
        expect(h.listeners).toHaveLength(3);
      } else if (outcome === "unavailable") {
        expect(h.snapshot()).toMatchObject({
          conversation: { title: "at-0" },
          problem: { id: "conversation-read" },
        });
        expect(h.time.pending()).toBe(0);
      } else {
        expect(h.snapshot()).toMatchObject({
          conversation: { title: "at-8000" },
          problem: { id: "stream" },
        });
        expect(h.time.pending()).toBe(0);
        h.listeners[1]!({ type: "status", status: "open" });
        await flush();
        expect(h.reads).toHaveLength(8);
        expect(h.snapshot().problem).toBeNull();
      }
      expect(
        h.diagnostic.mock.calls.filter(([, error]) => error === fault),
      ).toEqual(
        outcome === "silent subscription"
          ? []
          : [["Waypoint transport.subscribe failed", fault]],
      );
    } finally {
      h.dispose();
    }
  },
);

it.each([false, true])(
  "preserves a Retry throw after disposal (callback: %s)",
  async (callsListener) => {
    const fault = new Error("subscribe failed after disposal");
    const h = throwingStream({
      subscribe(attempt, listener) {
        if (attempt !== 2) return;
        h.client.dispose();
        if (callsListener) listener({ type: "status", status: "open" });
        throw fault;
      },
      read(id, at) {
        if (at > 0) throw new ConversationReadError(id, 503);
      },
    });
    try {
      await h.client.ready;
      h.listeners[0]!({ type: "status", status: "reconnecting" });
      await h.time.advance(8000);
      expect(h.snapshot().streamUnavailable).toBe(true);

      const retry = vi.fn(() => h.client.refresh());
      expect(retry, "Retry throws synchronously after disposal").toThrow(fault);
      expect(retry.mock.results[0]?.value).toBe(fault);
      expect(h.reads, "Retry starts no read after disposal").toEqual([
        0,
        ...PROBES,
      ]);
    } finally {
      h.dispose();
    }
  },
);

it.each([false, true])(
  "keeps the stream unavailable when renewal interrupts Retry (callback: %s)",
  async (callsListener) => {
    const base = config();
    const time = createManualClock();
    const retryAt = 8000;
    const fault = new Error("subscribe failed during renewal");
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const listeners: Subscription["listener"][] = [];
    let negotiations = 0;
    let reads = 0;
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: time.clock },
      transport: {
        ...base.transport,
        async negotiate() {
          if (++negotiations > 1) throw new Error("renewal unavailable");
          return { protocol: "1.0", capabilities: [], agreementId: "a" };
        },
        async readPage(id, { cursor }) {
          reads++;
          if (cursor !== undefined)
            throw new ConversationReadError(id, 409, {
              code: "agreement-expired",
              id: "agreement",
            });
          const now = time.clock.now();
          if (now > 0 && now < retryAt)
            throw new ConversationReadError(id, 503);
          return {
            conversation: {
              id,
              protocol: "1.0",
              title: "Chat",
              messages: [
                {
                  id: "last",
                  role: "user",
                  content: "Last",
                  blocks: [],
                  createdAt: 1,
                },
              ],
            },
            outline: [
              { id: "first", role: "user", text: "First", revision: "1" },
              { id: "last", role: "user", text: "Last", revision: "1" },
            ],
            snapshotId: "snapshot",
            olderCursor: "older",
            heldClientMessageIds: [],
          };
        },
        subscribe(_id, listener) {
          if (listeners.push(listener) === 2) {
            void client.refresh();
            if (callsListener) listener({ type: "status", status: "open" });
            throw fault;
          }
          return () => {};
        },
      },
    });
    try {
      await client.ready;
      listeners[0]!({ type: "status", status: "reconnecting" });
      await time.advance(retryAt);
      expect(client.getSnapshot().streamUnavailable).toBe(true);
      expect(await client.loadOlder()).toBe(false);
      await flush();
      expect(negotiations).toBe(2);
      expect(client.getSnapshot().problem?.id).toBe("agreement");
      const pendingBeforeRetry = time.pending();

      const retry = vi.fn(() => client.refresh());
      if (callsListener) {
        expect(retry, "Retry throws synchronously after the callback").toThrow(
          fault,
        );
        expect(retry.mock.results[0]?.value).toBe(fault);
      } else {
        await expect(retry()).resolves.toMatchObject({ kind: "loaded" });
      }
      await flush();
      expect(negotiations).toBe(3);
      expect(listeners).toHaveLength(2);
      expect(
        client.getSnapshot().status,
        "Retry leaves the stream unavailable",
      ).toBe("unavailable");
      expect(time.pending(), "Retry adds no stream probe timer").toBe(
        pendingBeforeRetry,
      );
      expect(client.getSnapshot().streamUnavailable).toBe(true);
      const settled = [negotiations, listeners.length, reads];
      await time.advance(60_000);
      expect([negotiations, listeners.length, reads]).toEqual(settled);
    } finally {
      client.dispose();
      diagnostic.mockRestore();
    }
  },
);

it.each([401, 404])(
  "stops bound probes for classified HTTP %i after a loaded reply",
  async (status) => {
    const fault = new Error("subscribe unavailable");
    const h = throwingStream({
      subscribe() {
        throw fault;
      },
      read(id, at) {
        if (at >= 20250) throw new ConversationReadError(id, status);
      },
    });
    try {
      await h.client.ready;
      await h.time.advance(20000);
      expect(
        h.snapshot().streamUnavailable,
        "throwing installations exhaust before the online event",
      ).toBe(true);
      h.setOnline(false);
      h.setOnline(true);
      await h.time.advance(250);
      expect(h.reads).toEqual([0, ...PROBES, 20250]);
      expect(h.listeners).toHaveLength(6);
      expect(h.time.pending()).toBe(0);
      if (status === 404)
        expect(h.snapshot().conversationUnavailable).toBe(true);
      else
        expect(h.snapshot().problem).toMatchObject({
          id: "stream",
          code: "sign-in",
        });
    } finally {
      h.dispose();
    }
  },
);

it("keeps the scheduled probe ahead of an overlapping refresh", async () => {
  const later = deferred<void>();
  const fault = new Error("reopen unavailable");
  const h = throwingStream({
    subscribe(n) {
      if (n === 2) throw fault;
    },
    read(id, at) {
      if (at === 500) return later.promise;
      if (at === 750) throw new ConversationReadError(id, 503);
    },
  });
  try {
    await h.client.ready;
    h.listeners[0]!({ type: "status", status: "reconnecting" });
    await h.time.advance(500);
    const refresh = h.client.refresh();
    await h.time.advance(249);
    expect(h.reads).toEqual([0, 250, 500]);
    await h.time.advance(1);
    expect(
      h.reads,
      "a due probe starts before the ordinary read finishes",
    ).toEqual([0, 250, 500, 750]);
    await h.time.advance(50);
    later.resolve();
    await expect(refresh).resolves.toMatchObject({ kind: "superseded" });
    expect(h.snapshot().conversation?.title).toBe("at-250");
    // Refresh resets the count without moving the probe already due at 750.
    await h.time.advance(450);
    expect(h.reads).toEqual([0, 250, 500, 750, 1250]);
    expect(h.snapshot().conversation?.title).toBe("at-1250");
    expect(h.listeners).toHaveLength(3);
  } finally {
    later.resolve();
    h.dispose();
  }
});

it.each(["after a disconnect", "after a startup throw"])(
  "keeps the next delay when a probe's renewal cannot subscribe %s",
  async (scenario) => {
    const fault = new Error("renewed subscription unavailable");
    const startupThrows = scenario === "after a startup throw";
    const h = throwingStream({
      subscribe(n) {
        if (n === 2 || startupThrows) throw fault;
      },
      read(id, at, _attempt, bound) {
        if (bound === "agreement-1" && at >= 250)
          throw new ConversationReadError(id, 409, {
            code: "agreement-expired",
            id: "agreement",
          });
      },
    });
    try {
      await h.client.ready;
      if (!startupThrows)
        h.listeners[0]!({ type: "status", status: "reconnecting" });
      await h.time.advance(250);
      expect(h.reads, "the renewal reads after the refused probe").toEqual([
        0, 250, 250,
      ]);
      expect(h.listeners).toHaveLength(2);
      expect(h.snapshot()).toMatchObject({
        status: "reconnecting",
        streamUnavailable: false,
        problem: null,
        conversation: { title: "at-250" },
      });
      expect(h.time.pending(), "one recovery owner").toBe(1);
      expect(
        h.diagnostic.mock.calls.filter(
          ([label]) => label === "Waypoint client.read failed",
        ),
      ).toEqual([]);
      await h.time.advance(DELAYS[1]! - 1);
      expect(h.reads).toEqual([0, 250, 250]);
      await h.time.advance(1);
      expect(h.reads).toEqual([0, 250, 250, 750]);
      expect(h.listeners).toHaveLength(3);
      expect(h.time.pending()).toBe(startupThrows ? 1 : 0);
    } finally {
      h.dispose();
    }
  },
);

const exhaust = async (h: ReturnType<typeof harness>): Promise<void> => {
  h.status("reconnecting");
  for (const delay of DELAYS) await h.manual.advance(delay);
  await flush();
};

it("does not subscribe after setup is retired", async () => {
  const h = harness();
  onTestFinished(() => h.client.dispose());
  await h.start();
  h.control.read = "network";
  await exhaust(h);
  expect(h.client.getSnapshot().streamUnavailable).toBe(true);
  h.control.read = "ok";

  const dispose = vi.fn(() => h.client.dispose());
  h.client.subscribe(() => {
    if (!h.client.getSnapshot().streamUnavailable) dispose();
  });
  await h.client.refresh();

  expect(dispose).toHaveBeenCalledOnce();
  expect(h.subscriptions).toHaveLength(1);
});

it.each([false, true])(
  "reads the switched conversation only while active (disposed: %s)",
  async (dispose) => {
    const nextId = "conversation-b";
    const h = harness({
      duringSubscribe: (id) => {
        if (dispose && id === nextId) h.client.dispose();
      },
    });
    try {
      await h.start();
      const readsBefore = h.readIds.length;
      const result = await h.client.switchConversation(nextId);
      expect(h.last().closed).toBe(dispose);
      expect(
        h.readIds.slice(readsBefore),
        "switch reads only while active",
      ).toEqual(dispose ? [] : [nextId]);
      expect(result).toMatchObject({
        kind: dispose ? "superseded" : "loaded",
        conversationId: nextId,
      });
    } finally {
      h.client.dispose();
    }
  },
);

it.each(["startup", "probe reopen", "stream Retry"] as const)(
  "dispatches no read after disposal inside %s subscribe",
  async (entry) => {
    let readsAtDisposal: number | undefined;
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = harness({
      duringSubscribe: (_id, _subscription, index) => {
        if (index !== (entry === "startup" ? 0 : 1)) return;
        readsAtDisposal = h.reads.length;
        h.client.dispose();
      },
    });
    try {
      await h.start();
      if (entry === "probe reopen") {
        h.status("reconnecting");
        await h.manual.advance(DELAYS[0]!);
      } else if (entry === "stream Retry") {
        h.control.read = "network";
        await exhaust(h);
        expect(h.client.getSnapshot().streamUnavailable).toBe(true);
        await h.client.refresh();
      }
      expect(readsAtDisposal).toBeDefined();
      expect(h.last().closed).toBe(true);
      expect(
        h.reads,
        "recovery dispatches no read after disposal",
      ).toHaveLength(readsAtDisposal!);
    } finally {
      h.client.dispose();
      diagnostic.mockRestore();
    }
  },
);

it("observes a recovery probe rejection during failure reporting", async () => {
  const h = harness();
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("clock unavailable");
  try {
    await h.start();
    h.status("reconnecting");
    h.control.read = "network";
    vi.spyOn(h.manual.clock, "now").mockImplementationOnce(() => {
      throw original;
    });
    await h.manual.advance(250);
    await flush();
    expect(diagnostic).toHaveBeenCalledWith(
      "Waypoint client.read failed",
      original,
    );
    expect(h.manual.pending()).toBe(0);
    expect(h.subscriptions).toHaveLength(1);
  } finally {
    h.client.dispose();
    vi.restoreAllMocks();
  }
});

it("owns a rejecting automatic agreement renewal", async () => {
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("renewal clock unavailable");
  const h = harness({
    duringSubscribe: (_id, _subscription, index) => {
      if (index !== 1) return;
      h.control.read = "network";
      vi.spyOn(h.manual.clock, "now").mockImplementationOnce(() => {
        throw original;
      });
    },
  });
  try {
    await h.start();
    h.control.read = "expired";
    h.last().listener({ type: "invalidate" });
    await flush();
    expect(h.subscriptions).toHaveLength(2);
    expect(diagnostic).toHaveBeenCalledWith(
      "Waypoint client.read failed",
      original,
    );
    h.control.read = "ok";
    await expect(h.client.refresh()).resolves.toMatchObject({ kind: "loaded" });
  } finally {
    h.client.dispose();
    vi.restoreAllMocks();
  }
});

it("diagnoses a renewal read failure after switching conversations", async () => {
  const nextId = "conversation-b";
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("renewal clock unavailable");
  const h = harness({
    duringSubscribe: (id, subscription) => {
      if (id !== nextId || subscription.agreement !== "agreement-2") return;
      h.control.read = "network";
      vi.spyOn(h.manual.clock, "now").mockImplementationOnce(() => {
        throw original;
      });
    },
  });
  let release!: () => void;
  try {
    await h.start();
    h.control.holdNegotiation = new Promise<void>(
      (resolve) => (release = resolve),
    );
    h.control.read = "expired";
    h.last().listener({ type: "invalidate" });
    await vi.waitFor(() => expect(h.control.holdNegotiation).toBeUndefined());

    h.control.read = "ok";
    await expect(h.client.switchConversation(nextId)).resolves.toMatchObject({
      kind: "loaded",
      conversationId: nextId,
    });
    const readCount = h.readIds.length;
    release();
    await flush();

    expect(h.readIds.slice(readCount)).toEqual([nextId]);
    expect(h.reads.at(-1)).toBe("agreement-2");
    const readDiagnostics = diagnostic.mock.calls.filter(
      ([message]) => message === "Waypoint client.read failed",
    );
    expect(readDiagnostics).toHaveLength(1);
    expect(readDiagnostics[0]?.[1]).toBe(original);
  } finally {
    h.client.dispose();
    release?.();
    vi.restoreAllMocks();
  }
});

it("reopens the replacement stream after its initial read rejects", async () => {
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("replacement read clock unavailable");
  const h = harness({
    duringSubscribe: (_id, _subscription, index) => {
      if (index !== 1) return;
      h.control.read = "network";
      vi.spyOn(h.manual.clock, "now").mockImplementationOnce(() => {
        throw original;
      });
    },
  });
  try {
    await h.start();
    h.control.read = "expired";
    h.last().listener({ type: "invalidate" });
    await flush();
    expect(h.subscriptions).toHaveLength(2);
    expect(diagnostic).toHaveBeenCalledWith(
      "Waypoint client.read failed",
      original,
    );

    h.control.read = "ok";
    h.status("reconnecting");
    await h.manual.advance(250);
    expect(h.subscriptions.map(({ agreement }) => agreement)).toEqual([
      "agreement-1",
      "agreement-2",
      "agreement-2",
    ]);
  } finally {
    h.client.dispose();
    vi.restoreAllMocks();
  }
});

it("does not diagnose a recovery rejection after its stream retires", async () => {
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("reopen interrupted by disposal");
  const reopen = vi.fn(() => {
    h.client.dispose();
    throw original;
  });
  const h = harness({
    duringSubscribe: (_id, _subscription, index) => {
      if (index === 1) reopen();
    },
  });
  try {
    await h.start();
    h.status("reconnecting");
    await h.manual.advance(250);
    expect(reopen).toHaveBeenCalledOnce();
    expect(h.client.signal?.aborted).toBe(true);
    expect(diagnostic).not.toHaveBeenCalledWith(
      "Waypoint client.read failed",
      original,
    );
  } finally {
    h.client.dispose();
    vi.restoreAllMocks();
  }
});

it("leaves the original agreement renewal rejection with a direct Retry", async () => {
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("renewal clock unavailable");
  const h = harness({
    duringSubscribe: (_id, _subscription, index) => {
      if (index !== 2) return;
      h.control.read = "network";
      vi.spyOn(h.manual.clock, "now").mockImplementationOnce(() => {
        throw original;
      });
    },
  });
  try {
    await h.start();
    h.control.read = "expired";
    h.last().listener({ type: "invalidate" });
    await flush();
    expect(h.client.getSnapshot().problem?.id).toBe("agreement");
    await expect(h.client.refresh()).rejects.toBe(original);
    expect(h.subscriptions).toHaveLength(3);
  } finally {
    h.client.dispose();
    diagnostic.mockRestore();
    vi.restoreAllMocks();
  }
});

it("observes a failing report when an online notification restarts recovery", async () => {
  const h = harness();
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("online recovery clock unavailable");
  try {
    await h.start();
    h.control.read = "network";
    await exhaust(h);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    h.setOnline(false);
    h.setOnline(true);
    for (const delay of DELAYS.slice(0, -1)) await h.manual.advance(delay);
    const now = h.manual.clock.now;
    vi.spyOn(h.manual.clock, "now").mockImplementation(() => {
      if (h.client.getSnapshot().streamUnavailable) throw original;
      return now();
    });
    await h.manual.advance(4000);
    await flush();
    expect(diagnostic).toHaveBeenCalledWith(
      "Waypoint client.read failed",
      original,
    );
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    expect(h.manual.pending()).toBe(0);
  } finally {
    h.client.dispose();
    diagnostic.mockRestore();
    vi.restoreAllMocks();
  }
});

describe("bound stream recovery", () => {
  it("closes a failed subscription at once, probes after the first delay and reopens under the agreement", async () => {
    const h = harness();
    await h.start();
    const first = h.last();
    expect(first.agreement).toBe("agreement-1");
    h.status("open");
    const readsBefore = h.reads.length;
    h.status("reconnecting");
    // Closed before any native retry could run.
    expect(first.closed).toBe(true);
    expect(h.client.getSnapshot().status).toBe("reconnecting");
    await h.manual.advance(DELAYS[0]! - 1);
    expect(h.reads.length).toBe(readsBefore);
    expect(h.subscriptions).toHaveLength(1);
    await h.manual.advance(1);
    expect(h.reads.slice(readsBefore)).toEqual(["agreement-1"]);
    expect(h.subscriptions).toHaveLength(2);
    expect(h.last().agreement).toBe("agreement-1");
    expect(h.last().closed).toBe(false);
    h.client.dispose();
  });
  it("runs one owner however many failures arrive during an episode", async () => {
    const h = harness();
    await h.start();
    const first = h.last();
    h.status("reconnecting");
    h.status("unavailable", first);
    h.status("reconnecting", first);
    const readsBefore = h.reads.length;
    await h.manual.advance(DELAYS[0]!);
    expect(h.reads.length - readsBefore).toBe(1);
    expect(h.subscriptions).toHaveLength(2);
    h.client.dispose();
  });
  it("does not reset the backoff on a probe or a mere open, and gives up after five reopens", async () => {
    const h = harness();
    await h.start();
    for (let attempt = 0; attempt < 5; attempt++) {
      h.status("open");
      h.status("reconnecting");
      const before = h.subscriptions.length;
      await h.manual.advance(DELAYS[attempt]! - 1);
      expect(h.subscriptions.length).toBe(before);
      await h.manual.advance(1);
      expect(h.subscriptions.length).toBe(before + 1);
    }
    h.status("reconnecting");
    await h.manual.advance(10_000);
    expect(h.subscriptions).toHaveLength(6);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    expect(h.client.getSnapshot().status).toBe("unavailable");
    expect(h.client.getSnapshot().problem).toEqual({
      code: "unavailable",
      id: "stream",
    });
    expect(h.manual.pending()).toBe(0);
    h.client.dispose();
  });
  it("resets the episode after ten seconds of continuously healthy open", async () => {
    const h = harness();
    await h.start();
    h.status("reconnecting");
    await h.manual.advance(DELAYS[0]!);
    h.status("open");
    await h.manual.advance(9_999);
    h.status("reconnecting");
    // Not yet healthy: the second delay applies.
    await h.manual.advance(DELAYS[0]!);
    expect(h.subscriptions).toHaveLength(2);
    await h.manual.advance(DELAYS[1]! - DELAYS[0]!);
    expect(h.subscriptions).toHaveLength(3);
    h.status("open");
    await h.manual.advance(10_000);
    h.status("reconnecting");
    await h.manual.advance(DELAYS[0]!);
    expect(h.subscriptions).toHaveLength(4);
    h.client.dispose();
  });
  it("keeps the backoff bounded while probes fail on the network", async () => {
    const h = harness();
    await h.start();
    h.control.read = "network";
    h.status("reconnecting");
    const readsBefore = h.reads.length;
    let elapsed = 0;
    for (let attempt = 0; attempt < 5; attempt++) {
      await h.manual.advance(DELAYS[attempt]!);
      elapsed += DELAYS[attempt]!;
      expect(h.reads.length - readsBefore).toBe(attempt + 1);
    }
    await h.manual.advance(60_000);
    expect(h.reads.length - readsBefore).toBe(5);
    expect(h.subscriptions).toHaveLength(1);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    expect(elapsed).toBe(7750);
    h.client.dispose();
  });
  it("joins the binding owner when the probe's agreement expired and reopens under the new agreement", async () => {
    const h = harness();
    await h.start();
    h.control.read = "expired";
    h.status("reconnecting");
    await h.manual.advance(DELAYS[0]!);
    h.control.read = "ok";
    await h.manual.advance(0);
    await flush();
    const open = h.subscriptions.filter((s) => !s.closed);
    expect(open).toHaveLength(1);
    expect(open[0]!.agreement).toBe("agreement-2");
    // The episode did not also reopen on its own.
    await h.manual.advance(10_000);
    expect(h.subscriptions.filter((s) => !s.closed)).toHaveLength(1);
    expect(h.subscriptions).toHaveLength(2);
    h.client.dispose();
  });
  for (const [mode, code] of [
    ["sign-in", "sign-in"],
    ["version", "update-required"],
  ] as const)
    it(`stops with the actual cause when the probe fails with ${mode}`, async () => {
      const h = harness();
      await h.start();
      h.control.read = mode;
      h.status("reconnecting");
      const readsBefore = h.reads.length;
      await h.manual.advance(DELAYS[0]!);
      await h.manual.advance(60_000);
      expect(h.reads.length - readsBefore).toBe(1);
      expect(h.subscriptions).toHaveLength(1);
      expect(h.client.getSnapshot().problem).toEqual({ code, id: "stream" });
      expect(h.manual.pending()).toBe(0);
      h.client.dispose();
    });
  it("stops when the probe finds the conversation missing", async () => {
    const h = harness();
    await h.start();
    h.control.read = "missing";
    h.status("reconnecting");
    const readsBefore = h.reads.length;
    await h.manual.advance(DELAYS[0]!);
    await h.manual.advance(60_000);
    expect(h.reads.length - readsBefore).toBe(1);
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    expect(h.subscriptions).toHaveLength(1);
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
    expect(h.manual.pending()).toBe(0);
    h.client.dispose();
  });
  it("an explicit refresh retries a stream that became unavailable", async () => {
    const h = harness();
    await h.start();
    h.control.read = "network";
    h.status("reconnecting");
    for (const delay of DELAYS) await h.manual.advance(delay);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    h.control.read = "ok";
    await h.client.refresh();
    await flush();
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    expect(h.subscriptions).toHaveLength(2);
    expect(h.last().closed).toBe(false);
    // The episode count starts again from the first delay.
    h.status("reconnecting");
    await h.manual.advance(DELAYS[0]!);
    expect(h.subscriptions).toHaveLength(3);
    h.client.dispose();
  });
  for (const ending of ["dispose", "switch"] as const)
    it(`aborts the episode's timers and late probe on ${ending}`, async () => {
      const h = harness();
      await h.start();
      h.status("open");
      h.status("reconnecting");
      let release!: () => void;
      h.control.holdRead = new Promise<void>((resolve) => (release = resolve));
      await h.manual.advance(DELAYS[0]!);
      const before = h.subscriptions.length;
      if (ending === "dispose") h.client.dispose();
      else await h.client.switchConversation("conversation-b");
      release();
      await flush();
      await h.manual.advance(60_000);
      // No reopen of the old conversation's stream.
      expect(
        h.subscriptions.slice(before).filter((s) => !s.closed),
      ).toHaveLength(ending === "dispose" ? 0 : 1);
      if (ending === "switch") {
        expect(h.manual.pending()).toBe(0);
        h.client.dispose();
      }
    });
  it("starts no probe once the episode's conversation is left during its delay", async () => {
    const h = harness();
    await h.start();
    h.status("reconnecting");
    const readsBefore = h.reads.length;
    await h.manual.advance(DELAYS[0]! - 1);
    h.client.dispose();
    await h.manual.advance(60_000);
    expect(h.reads.length).toBe(readsBefore);
  });
  it("keeps one recovery owner when another reconnect opens a stream during its delay", async () => {
    const h = harness();
    await h.start();
    h.status("reconnecting");
    // A refused send renegotiates and opens a new subscription while the
    // episode is still waiting; that one fails too.
    h.control.sendExpired = true;
    await h.client.setDraft("Hello");
    await h.client.send();
    await flush();
    const reopened = h.last();
    expect(reopened.agreement).toBe("agreement-2");
    const readsBefore = h.reads.length;
    h.status("reconnecting", reopened);
    await h.manual.advance(DELAYS[0]! + DELAYS[1]! + DELAYS[2]!);
    expect(h.reads.length - readsBefore).toBe(1);
    h.client.dispose();
  });
  it("closes the real connection when a failure is reported inside subscribe", async () => {
    const h = harness({
      syncStatus: { type: "status", status: "reconnecting" },
    });
    await h.start();
    expect(h.subscriptions[0]!.closed).toBe(true);
    h.client.dispose();
  });
  it("ignores opens and frames from a closed subscription", async () => {
    const h = harness();
    await h.start();
    const first = h.last();
    h.status("reconnecting");
    first.listener({ type: "status", status: "open" });
    first.listener({
      type: "frame",
      frame: {
        protocol: "1.0",
        sequence: 1,
        type: "message.start",
        messageId: "late",
        role: "assistant",
      },
    });
    await flush();
    expect(h.client.getSnapshot().status).toBe("reconnecting");
    expect(
      h.client
        .getSnapshot()
        .conversation?.messages.some((m) => m.id === "late"),
    ).toBe(false);
    h.client.dispose();
  });
});

describe("unbound streams keep the adapter's reconnect", () => {
  it("does not close or probe on reconnecting; refetches on reopen", async () => {
    const h = harness({ bound: false });
    await h.start();
    const first = h.last();
    expect(first.agreement).toBeUndefined();
    const readsBefore = h.reads.length;
    h.status("reconnecting");
    await h.manual.advance(10_000);
    expect(first.closed).toBe(false);
    expect(h.subscriptions).toHaveLength(1);
    expect(h.reads.length - readsBefore).toBe(1);
    h.client.dispose();
  });
});

describe("signal hints", () => {
  it("coalesce into one authoritative refetch and are never applied as content", async () => {
    const h = harness();
    await h.start();
    let release!: () => void;
    h.control.holdRead = new Promise<void>((resolve) => (release = resolve));
    const readsBefore = h.reads.length;
    for (let hint = 0; hint < 5; hint++)
      h.last().listener({ type: "invalidate" });
    await flush();
    expect(h.reads.length - readsBefore).toBe(1);
    release();
    await flush();
    // One further read covers every hint that arrived meanwhile.
    expect(h.reads.length - readsBefore).toBe(2);
    await flush();
    expect(h.reads.length - readsBefore).toBe(2);
    h.client.dispose();
  });
});

describe("stream recovery across bindings", () => {
  it.each(["switch", "Refresh", "Retry", "online"])(
    "resets the attempt count when recovering through %s and a renewal",
    async (action) => {
      const h = harness({
        duringSubscribe(_id, subscription) {
          if (subscription.agreement !== "agreement-1") h.control.read = "ok";
        },
      });
      try {
        await h.start();
        h.control.read = "network";
        h.status("reconnecting");
        await h.manual.advance(DELAYS[0]!);
        h.control.read = "expired";
        if (action === "switch")
          await h.client.switchConversation("conversation-b");
        if (action === "Refresh") await h.client.refresh();
        if (action === "Retry") {
          const negotiation = deferred<void>();
          h.control.holdNegotiation = negotiation.promise;
          await h.manual.advance(DELAYS[1]!);
          negotiation.reject(new Error("renewal unavailable"));
          await flush();
          expect(h.client.getSnapshot().problem?.id).toBe("agreement");
          await h.client.refresh();
        }
        if (action === "online") {
          h.setOnline(false);
          await h.manual.advance(DELAYS[1]!);
          h.setOnline(true);
        }
        await flush();
        expect(h.last().agreement).toBe("agreement-2");
        h.status("reconnecting");
        const before = h.reads.length;
        // The probe that resumed online already spent the first attempt.
        const delay = action === "online" ? DELAYS[1]! : DELAYS[0]!;
        await h.manual.advance(delay - 1);
        expect(h.reads).toHaveLength(before);
        await h.manual.advance(1);
        expect(h.reads.slice(before)).toEqual(["agreement-2"]);
      } finally {
        h.client.dispose();
      }
    },
  );
  for (const notify of [true, false])
    it(`regaining connectivity resets the attempt budget (${notify ? "online event" : "recheck"})`, async () => {
      const h = harness();
      await h.start();
      h.control.read = "network";
      h.status("reconnecting");
      for (const delay of DELAYS.slice(0, 4)) await h.manual.advance(delay);
      const spent = h.reads.length;
      h.setOnline(false, notify);
      await h.manual.advance(60_000);
      h.setOnline(true, notify);
      // Five fresh attempts follow, not the one that was left.
      await h.manual.advance(4_000);
      for (const delay of DELAYS) await h.manual.advance(delay);
      await h.manual.advance(10_000);
      expect(h.reads.length - spent).toBe(5);
      expect(h.client.getSnapshot().streamUnavailable).toBe(true);
      h.client.dispose();
    });
  it("an online event resumes a stream that gave up", async () => {
    const h = harness();
    await h.start();
    h.control.read = "network";
    h.status("reconnecting");
    for (const delay of DELAYS) await h.manual.advance(delay);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    h.control.read = "ok";
    h.setOnline(true);
    await h.manual.advance(DELAYS[0]!);
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    expect(h.subscriptions).toHaveLength(2);
    expect(h.last().closed).toBe(false);
    h.client.dispose();
  });
  it("a retired conversation's trailing hint read never adds a second one to the next conversation", async () => {
    const h = harness();
    await h.start();
    let releaseA!: () => void;
    h.control.holdRead = new Promise<void>((resolve) => (releaseA = resolve));
    h.last().listener({ type: "invalidate" });
    h.last().listener({ type: "invalidate" });
    await flush();
    let releaseB!: () => void;
    const switching = h.client.switchConversation("conversation-b");
    await flush();
    h.control.holdRead = new Promise<void>((resolve) => (releaseB = resolve));
    await switching.catch(() => undefined);
    void h.client.refresh();
    await flush();
    const before = h.readIds.length;
    h.last().listener({ type: "invalidate" });
    h.last().listener({ type: "invalidate" });
    releaseA();
    await flush();
    h.last().listener({ type: "invalidate" });
    releaseB();
    await flush();
    await flush();
    expect(h.readIds.slice(before)).toEqual(["conversation-b"]);
    h.client.dispose();
  });

  it("a reopen that fails inside subscribe keeps the episode going until it gives up", async () => {
    const h = harness({ failInside: (index) => index > 0 });
    await h.start();
    h.status("reconnecting");
    for (const delay of DELAYS) await h.manual.advance(delay);
    await h.manual.advance(10_000);
    expect(h.subscriptions).toHaveLength(6);
    expect(h.subscriptions.every((s) => s.closed)).toBe(true);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    expect(h.manual.pending()).toBe(0);
    h.client.dispose();
  });
  it("a refused send retires a pending probe but preserves its spent attempt", async () => {
    const h = harness();
    await h.start();
    h.status("reconnecting");
    let release!: () => void;
    h.control.holdRead = new Promise<void>((resolve) => (release = resolve));
    await h.manual.advance(DELAYS[0]!);
    // The old episode's probe is held; a refused send rebinds meanwhile.
    h.control.sendExpired = true;
    await h.client.setDraft("Hello");
    await h.client.send();
    await flush();
    const replacement = h.last();
    expect(replacement.agreement).toBe("agreement-2");
    h.status("reconnecting", replacement);
    const before = h.reads.length;
    await h.manual.advance(DELAYS[1]! - 1);
    expect(h.reads).toHaveLength(before);
    await h.manual.advance(1);
    expect(h.reads.slice(before)).toEqual(["agreement-2"]);
    const reopened = h.last();
    expect(reopened.agreement).toBe("agreement-2");
    expect(reopened.closed).toBe(false);
    release();
    await flush();
    await h.manual.advance(10_000);
    // The retired episode opened nothing.
    expect(h.last()).toBe(reopened);
    expect(reopened.closed).toBe(false);
    h.client.dispose();
  });
  it("offline time defers attempts without spending them, and coming back online probes", async () => {
    const h = harness();
    await h.start();
    h.setOnline(false);
    h.status("reconnecting");
    const before = h.reads.length;
    await h.manual.advance(60_000);
    expect(h.reads.length).toBe(before);
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    h.setOnline(true);
    await h.manual.advance(0);
    await flush();
    expect(h.reads.length - before).toBe(1);
    expect(h.subscriptions).toHaveLength(2);
    expect(h.last().closed).toBe(false);
    h.client.dispose();
  });
  it("without online notifications a deferred attempt rechecks connectivity", async () => {
    const h = harness();
    await h.start();
    h.setOnline(false, false);
    h.status("reconnecting");
    await h.manual.advance(60_000);
    expect(h.subscriptions).toHaveLength(1);
    h.setOnline(true, false);
    await h.manual.advance(4_000);
    expect(h.subscriptions).toHaveLength(2);
    h.client.dispose();
  });
  it("a hint coalesces with the read a stream open already started", async () => {
    const h = harness();
    await h.start();
    let release!: () => void;
    h.control.holdRead = new Promise<void>((resolve) => (release = resolve));
    const before = h.reads.length;
    h.status("open");
    await flush();
    expect(h.reads.length - before).toBe(1);
    for (let hint = 0; hint < 5; hint++)
      h.last().listener({ type: "invalidate" });
    await flush();
    expect(h.reads.length - before).toBe(1);
    release();
    await flush();
    expect(h.reads.length - before).toBe(2);
    h.client.dispose();
  });
  it("a retired conversation's held hint read does not swallow the next conversation's hint", async () => {
    const h = harness();
    await h.start();
    let release!: () => void;
    h.control.holdRead = new Promise<void>((resolve) => (release = resolve));
    h.last().listener({ type: "invalidate" });
    await flush();
    await h.client.switchConversation("conversation-b");
    await flush();
    const before = h.readIds.length;
    h.last().listener({ type: "invalidate" });
    await flush();
    expect(h.readIds.slice(before)).toEqual(["conversation-b"]);
    release();
    await flush();
    h.last().listener({ type: "invalidate" });
    await flush();
    expect(h.readIds.slice(before)).toEqual([
      "conversation-b",
      "conversation-b",
    ]);
    h.client.dispose();
  });
  it("a successful retry clears the stream problem but not a newer unrelated one", async () => {
    const h = harness();
    await h.start();
    h.control.read = "network";
    h.status("reconnecting");
    for (const delay of DELAYS) await h.manual.advance(delay);
    expect(h.client.getSnapshot().problem?.id).toBe("stream");
    h.control.read = "ok";
    await h.client.refresh();
    h.status("open");
    expect(h.client.getSnapshot().problem).toBeNull();
    // Control: a newer, unrelated problem survives a later healthy open.
    h.status("reconnecting");
    await h.manual.advance(DELAYS[0]!);
    h.client.report({ code: "refused", id: "unrelated" });
    h.status("open");
    expect(h.client.getSnapshot().problem?.id).toBe("unrelated");
    h.client.dispose();
  });
  it("a new binding does not inherit the old binding's stream-unavailable flag", async () => {
    const h = harness();
    await h.start();
    h.control.read = "network";
    h.status("reconnecting");
    for (const delay of DELAYS) await h.manual.advance(delay);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    h.control.read = "ok";
    h.control.sendExpired = true;
    await h.client.setDraft("Hello");
    await h.client.send();
    await flush();
    expect(h.last().agreement).toBe("agreement-2");
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    h.status("open");
    await h.manual.advance(10_000);
    expect(h.client.getSnapshot().streamUnavailable).toBe(false);
    h.client.dispose();
  });
});

describe("a replacement binding owns its recovery while its first read is pending", () => {
  for (const probe of ["succeeds", "fails"] as const)
    it(`a replacement that fails before its rebinding read settles recovers once it settles (probe ${probe})`, async () => {
      const h = harness({ failInside: (index) => index === 1 });
      await h.start();
      // A refused send renegotiates; the replacement fails inside subscribe
      // while the rebinding read is held.
      let release!: () => void;
      h.control.sendExpired = true;
      h.control.holdRead = new Promise<void>((resolve) => (release = resolve));
      const sending = (async () => {
        await h.client.setDraft("Hello");
        await h.client.send();
      })();
      await flush();
      expect(h.subscriptions).toHaveLength(2);
      expect(h.subscriptions[1]!.agreement).toBe("agreement-2");
      expect(h.subscriptions[1]!.closed).toBe(true);
      if (probe === "fails") h.control.read = "network";
      await h.manual.advance(DELAYS[0]!);
      // The outcome waits for the replacement's first read.
      expect(h.subscriptions).toHaveLength(2);
      release();
      await sending;
      await flush();
      if (probe === "fails") {
        // The failed probe keeps the replacement's budget going.
        h.control.read = "ok";
        await h.manual.advance(DELAYS[1]!);
      }
      await h.manual.advance(0);
      expect(h.subscriptions).toHaveLength(3);
      expect(h.last().agreement).toBe("agreement-2");
      expect(h.last().closed).toBe(false);
      h.client.dispose();
    });
});
