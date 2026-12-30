import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createWaypointClient,
  createMemoryStorage,
  ConversationReadError,
  type ClientConfig,
  type TransportEvent,
  type TransportPort,
  type WaypointClient,
} from "../../src/core/client";
import type {
  Conversation,
  ManifestEntry,
  PlanRecord,
} from "../../src/protocol/generated";
import { fresh, recordOf, running } from "../support/host-plans";
import samples from "../protocol/samples.json";
import { config, createManualClock, deferred, flush } from "../support/client";

const clients: WaypointClient[] = [];
const unhandled: unknown[] = [];
const note = (error: unknown): void => {
  unhandled.push(error);
};
beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", note);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  clients.splice(0).forEach((c) => c.dispose());
  await flush();
  process.off("unhandledRejection", note);
  vi.restoreAllMocks();
  expect(unhandled).toEqual([]);
});

it("keeps an adapter's own startup failure outside publication completion", async () => {
  const base = config();
  const original = new Error("adapter unavailable");
  const read = vi.fn(base.transport.read);
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read,
      subscribe: () => {
        throw original;
      },
    },
  });
  clients.push(client);
  await client.ready;
  expect(read).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledWith(
    "Waypoint transport.subscribe failed",
    original,
  );
});

function publicationStream(
  transport: Partial<TransportPort>,
  clock = createManualClock(),
  storage?: ClientConfig["storage"],
) {
  const base = config();
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: clock.clock },
    storage,
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities: [],
        agreementId: "agreement",
      }),
      ...transport,
    },
  });
  clients.push(client);
  return { client, clock, snapshot: () => client.getSnapshot() };
}

it.each(["error", "undefined", "missing"])(
  "starts the switch read before delivering a %s subscription failure",
  async (mode) => {
    const fault =
      mode === "undefined"
        ? undefined
        : new Error("destination subscription unavailable");
    const order: string[] = [];
    const read = deferred<void>();
    let subscriptions = 0;
    const h = publicationStream({
      subscribe(id) {
        order.push(`subscribe:${id}`);
        if (++subscriptions === 2) throw fault;
        return () => {};
      },
      async read(id) {
        order.push(`read:${id}`);
        if (id === "conversation-b" && subscriptions === 2) {
          await read.promise;
          if (mode === "missing") throw new ConversationReadError(id, 404);
        }
        return { id, protocol: "1.0", title: id, messages: [] };
      },
    });
    await h.client.ready;
    try {
      const switched = h.client
        .switchConversation("conversation-b")
        .catch((error: unknown) => {
          order.push("reject");
          throw error;
        });
      await expect(switched).rejects.toBe(fault);
      expect(order, "destination read starts before switch rejection").toEqual([
        "subscribe:conversation-a",
        "read:conversation-a",
        "subscribe:conversation-b",
        "read:conversation-b",
        "reject",
      ]);
      expect(h.snapshot().status).toBe("unsubscribed");
      expect(h.clock.pending()).toBe(0);
      read.resolve();
      await flush();
      if (mode === "missing") {
        expect(h.snapshot()).toMatchObject({
          status: "unsubscribed",
          conversationUnavailable: true,
        });
        expect(h.clock.pending()).toBe(0);
      } else {
        expect(h.snapshot()).toMatchObject({
          status: "reconnecting",
          conversation: { id: "conversation-b" },
        });
        await h.clock.advance(250);
        expect(order.slice(-2)).toEqual([
          "read:conversation-b",
          "subscribe:conversation-b",
        ]);
      }
    } finally {
      read.resolve();
    }
  },
);

it.each(["refresh", "switch again", "dispose"])(
  "honors a %s inside a throwing subscription",
  async (action) => {
    const fault = new Error("destination subscription unavailable");
    const reads: string[] = [];
    let subscriptions = 0;
    let nested: Promise<unknown> | undefined;
    const h = publicationStream({
      subscribe() {
        if (++subscriptions === 2) {
          if (action === "refresh") nested = h.client.refresh();
          else if (action === "switch again")
            nested = h.client.switchConversation("conversation-c");
          else h.client.dispose();
          throw fault;
        }
        return () => {};
      },
      async read(id) {
        reads.push(id);
        return { id, protocol: "1.0", title: id, messages: [] };
      },
    });
    await h.client.ready;
    await expect(h.client.switchConversation("conversation-b")).rejects.toBe(
      fault,
    );
    await nested;
    await flush();
    const expected = {
      refresh: ["conversation-a", "conversation-b", "conversation-b"],
      "switch again": ["conversation-a", "conversation-b", "conversation-c"],
      dispose: ["conversation-a"],
    }[action];
    expect(reads, "live destination receives its ordinary read").toEqual(
      expected,
    );
    await h.clock.advance(250);
    if (action === "refresh") {
      expect(h.snapshot().status).toBe("reconnecting");
      expect(reads).toEqual([...expected!, "conversation-b"]);
      expect(subscriptions).toBe(3);
    } else {
      expect(reads).toEqual(expected);
      expect(h.clock.pending()).toBe(0);
    }
  },
);

it("hands off a load that started before the throwing binding existed", async () => {
  const storage = deferred<null>();
  const early = deferred<void>();
  const clock = createManualClock();
  const reads: number[] = [];
  let subscriptions = 0;
  const h = publicationStream(
    {
      subscribe() {
        if (++subscriptions === 1) throw new Error("subscription unavailable");
        return () => {};
      },
      async read(id) {
        const attempt = reads.push(clock.clock.now());
        if (attempt === 1) await early.promise;
        if (attempt === 2) throw new ConversationReadError(id, 503);
        return { id, protocol: "1.0", title: `read-${attempt}`, messages: [] };
      },
    },
    clock,
    { ...createMemoryStorage(), get: () => storage.promise },
  );
  try {
    await clock.advance(50);
    const refresh = h.client.refresh();
    await clock.advance(50);
    storage.resolve(null);
    await h.client.ready;
    await clock.advance(200);
    early.resolve();
    await refresh;
    expect(
      h.snapshot(),
      "early read publishes into the current binding",
    ).toMatchObject({
      status: "reconnecting",
      conversation: { title: "read-1" },
      problem: null,
    });
    expect(reads).toEqual([50, 100]);
    await clock.advance(249);
    expect(subscriptions).toBe(1);
    await clock.advance(1);
    expect(reads).toEqual([50, 100, 550]);
    expect(subscriptions).toBe(2);
  } finally {
    storage.resolve(null);
    early.resolve();
  }
});

it.each(["continue", "refresh", "return to the same conversation", "dispose"])(
  "checks binding ownership after a load listener chooses to %s",
  async (action) => {
    const clock = createManualClock();
    const held = deferred<null>();
    let storageReads = 0;
    let subscriptions = 0;
    let reads = 0;
    const storage = createMemoryStorage();
    const restart = vi.fn();
    let nested: Promise<unknown> | undefined;
    const h = publicationStream(
      {
        subscribe() {
          if (++subscriptions === 1)
            throw new Error("subscription unavailable");
          return () => {};
        },
        async read(id) {
          return {
            id,
            protocol: "1.0",
            title: `read-${++reads}`,
            messages: [],
          };
        },
      },
      clock,
      {
        ...storage,
        get() {
          return ++storageReads === 1 ? Promise.resolve(null) : held.promise;
        },
      },
    );
    h.client.on((event) => {
      if (event.type === "transport.status") restart();
    });
    h.client.subscribe(() => {
      if (
        h.snapshot().conversation?.title !== "read-1" ||
        h.snapshot().status !== "unsubscribed" ||
        nested
      )
        return;
      if (action === "refresh") nested = h.client.refresh();
      else if (action === "return to the same conversation")
        nested = h.client.switchConversation("conversation-a");
      else if (action === "dispose") h.client.dispose();
    });
    try {
      await clock.advance(0);
      expect(
        h.snapshot().conversation?.title,
        "load publishes while persistence is held",
      ).toBe(action === "refresh" ? "read-2" : "read-1");
      expect(restart).toHaveBeenCalledTimes(action === "dispose" ? 0 : 1);
      if (action === "dispose") {
        expect(h.client.signal?.aborted).toBe(true);
        expect(clock.pending()).toBe(0);
      } else if (action === "return to the same conversation") {
        held.resolve(null);
        await nested;
        await clock.advance(250);
        expect(h.snapshot().status).toBe("unsubscribed");
        expect(restart).toHaveBeenCalledOnce();
        expect(subscriptions).toBe(2);
        expect(reads).toBe(2);
      } else {
        await clock.advance(250);
        expect(reads).toBe(action === "refresh" ? 3 : 2);
        expect(subscriptions).toBe(1);
        expect(restart).toHaveBeenCalledOnce();
      }
    } finally {
      held.resolve(null);
    }
  },
);

it("hands off an older page before waiting for persistence", async () => {
  const clock = createManualClock();
  const held = deferred<null>();
  let holdStorage = false;
  let subscriptions = 0;
  const latest: number[] = [];
  const observed: string[] = [];
  const outline = ["first", "last"].map((id) => ({
    id,
    role: "user" as const,
    text: id,
    revision: "1",
  }));
  const h = publicationStream(
    {
      subscribe(_id, listener) {
        if (++subscriptions === 2) throw new Error("subscription unavailable");
        if (subscriptions === 1)
          listener({ type: "status", status: "reconnecting" });
        return () => {};
      },
      async readPage(id, input) {
        const at = clock.clock.now();
        const older = input.cursor !== undefined;
        if (!older) latest.push(at);
        if (!older && at > 0 && at <= 8000)
          throw new ConversationReadError(id, 503);
        const messageId = older ? "first" : "last";
        return {
          conversation: {
            id,
            protocol: "1.0",
            title: "Chat",
            messages: [
              {
                id: messageId,
                role: "user",
                content: messageId,
                blocks: [],
                createdAt: 1,
              },
            ],
          },
          outline,
          snapshotId: "snapshot",
          olderCursor: older ? null : "older",
          heldClientMessageIds: [],
        };
      },
    },
    clock,
    {
      ...createMemoryStorage(),
      get() {
        return holdStorage ? held.promise : Promise.resolve(null);
      },
    },
  );
  try {
    await h.client.ready;
    await clock.advance(8000);
    expect(h.snapshot().streamUnavailable).toBe(true);
    const retry = async () => h.client.refresh();
    await expect(
      retry(),
      "Retry makes a read before the older page",
    ).resolves.toMatchObject({ kind: "unavailable" });
    expect(h.snapshot().problem?.id).toBe("conversation-read");
    h.client.subscribe(() => {
      const state = h.snapshot();
      if (state.conversation?.messages.length === 2)
        observed.push(`${state.status}:${state.problem?.id ?? "clear"}`);
    });
    holdStorage = true;
    const older = h.client.loadOlder();
    await clock.advance(0);
    expect(observed).toContain("unavailable:clear");
    expect(h.snapshot().status).toBe("reconnecting");
    await clock.advance(249);
    expect(latest.at(-1)).toBe(8000);
    await clock.advance(1);
    expect(latest.at(-1)).toBe(8250);
    expect(subscriptions).toBe(2);
    held.resolve(null);
    await expect(older).resolves.toBe(true);
  } finally {
    held.resolve(null);
  }
});

function harness(
  agreed: boolean,
  storage = false,
  failNegotiation = false,
  reads?: ClientConfig["reads"],
  create = createWaypointClient,
) {
  const clock = createManualClock();
  const base = config();
  const subscriptions: ((event: TransportEvent) => void)[] = [];
  const queuedReads: Promise<Conversation>[] = [];
  const state = {
    negotiations: 0,
    reads: 0,
    sends: 0,
    failRead: false,
    refuseRead: false,
    refuseSend: false,
    failStorage: false,
    failNegotiation,
  };
  let online: (value: boolean) => void = () => {};
  const conversation: Conversation = {
    protocol: "1.0",
    id: base.conversationId,
    title: "Chat",
    messages: [],
  };
  const client = create({
    ...base,
    ...(reads && { reads }),
    platform: {
      ...base.platform,
      clock: clock.clock,
      subscribeOnline: (listener) => {
        online = listener;
        return () => {};
      },
    },
    ...(storage && {
      storage: {
        get: async () => {
          if (state.failStorage) throw new Error("disk unavailable");
          return null;
        },
        set: async () => {
          if (state.failStorage) throw new Error("disk unavailable");
        },
        remove: async () => {},
      },
    }),
    plans: {
      read: async () => {
        throw { code: "agreement-expired", id: "plan" };
      },
      request: async () => {},
      heartbeat: async () => {},
    },
    transport: {
      ...base.transport,
      negotiate: async () => {
        state.negotiations++;
        if (state.failNegotiation) throw new Error("negotiation unavailable");
        return {
          protocol: "1.0",
          capabilities: [],
          ...(agreed && { agreementId: `agreement-${state.negotiations}` }),
        };
      },
      read: async () => {
        state.reads++;
        if (queuedReads.length) return queuedReads.shift()!;
        if (state.refuseRead) {
          state.refuseRead = false;
          throw { code: "agreement-expired", id: "read" };
        }
        if (state.failRead) throw new Error("read unavailable");
        return structuredClone(conversation);
      },
      send: async (reply) => {
        state.sends++;
        if (state.refuseSend) {
          state.refuseSend = false;
          throw { code: "agreement-expired", id: "send" };
        }
        return { id: reply.clientReplyId };
      },
      subscribe: (_id, receive) => {
        subscriptions.push(receive);
        return () => {};
      },
    },
  });
  clients.push(client);
  let sequence = 0;
  const event = (value: TransportEvent): void => subscriptions.at(-1)!(value);
  const frame = (value: Record<string, unknown>): void =>
    event({
      type: "frame",
      frame: { protocol: "1.0", sequence: ++sequence, ...value } as Extract<
        TransportEvent,
        { type: "frame" }
      >["frame"],
    });
  const arm = (always: boolean, when: () => boolean = () => true) => {
    const original = new Error("snapshot subscriber");
    let count = 0;
    const off = client.subscribe(() => {
      if (when() && (always || count === 0)) {
        count++;
        throw original;
      }
    });
    const healthy = vi.fn();
    client.subscribe(healthy);
    return {
      original,
      off,
      healthy,
      verify: () => {
        expect(count).toBeGreaterThan(0);
        expect(
          vi
            .mocked(console.error)
            .mock.calls.filter(
              ([name]) => name === "Waypoint subscribe failed",
            ),
        ).toEqual(
          Array.from({ length: count }, () => [
            "Waypoint subscribe failed",
            original,
          ]),
        );
      },
    };
  };
  return {
    client,
    clock,
    state,
    subscriptions,
    conversation,
    event,
    frame,
    arm,
    online: () => online(true),
    queueRead: (read: Promise<Conversation>): void => {
      queuedReads.push(read);
    },
  };
}

for (const always of [false, true]) {
  it(`finishes automatic hydration when subscribers throw, always=${always}`, async () => {
    const base = config();
    const pending = deferred<string>();
    const client = createWaypointClient({
      ...base,
      storage: {
        get: () => pending.promise,
        set: async () => {},
        remove: async () => {},
      },
    });
    clients.push(client);
    const original = new Error("hydration subscriber");
    let failures = 0;
    client.subscribe(() => {
      if (
        client.getSnapshot().draft === "restored" &&
        (always || failures === 0)
      ) {
        failures++;
        throw original;
      }
    });
    const seen: string[] = [];
    client.subscribe(() => seen.push(client.getSnapshot().draft));
    pending.resolve(
      JSON.stringify({
        revision: 1,
        draft: "restored",
        pending: [],
        restored: [],
      }),
    );
    await client.ready;
    await flush();
    expect(failures).toBeGreaterThan(0);
    expect(seen).toContain("restored");
    expect(client.getSnapshot().problem).toBeNull();
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
    expect(
      vi
        .mocked(console.error)
        .mock.calls.filter(([name]) => name === "Waypoint subscribe failed"),
    ).toEqual(
      Array.from({ length: failures }, () => [
        "Waypoint subscribe failed",
        original,
      ]),
    );
  });

  it(`finishes independent acknowledgement persistence when subscribers throw, always=${always}`, async () => {
    const base = config();
    const memory = createMemoryStorage();
    const at = JSON.stringify([
      "waypoint",
      base.accountId,
      base.conversationId,
    ]);
    let durablePending = 1;
    const storage = {
      ...memory,
      compareAndSet: async (
        key: string,
        expected: string | null,
        value: string,
      ) => {
        const committed = await memory.compareAndSet!(key, expected, value);
        if (committed)
          durablePending = (JSON.parse(value) as { pending: unknown[] }).pending
            .length;
        return committed;
      },
    };
    const client = createWaypointClient({
      ...base,
      storage,
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "stored",
              clientMessageId: "known",
              role: "user",
              content: "Known",
              blocks: [],
              createdAt: 0,
            },
          ],
        }),
      },
    });
    clients.push(client);
    await client.ready;
    await memory.set(
      at,
      JSON.stringify({
        revision: 100,
        draft: "",
        restored: [],
        pending: [
          {
            id: "known",
            content: "Known",
            open: [],
            failure: { code: "refused", id: "known" },
          },
        ],
      }),
    );
    const original = new Error("ack subscriber");
    let failures = 0;
    let healthy = 0;
    client.subscribe(() => {
      if (durablePending === 0 && (always || failures === 0)) {
        failures++;
        throw original;
      }
    });
    client.subscribe(() => {
      if (durablePending === 0) healthy++;
    });
    await client.setDraft("another writer");
    await flush(40);
    expect(failures).toBeGreaterThan(0);
    expect(healthy).toBeGreaterThan(0);
    expect(client.getSnapshot().pending).toEqual([]);
    expect(client.getSnapshot().draft).toBe("another writer");
    expect(
      vi
        .mocked(console.error)
        .mock.calls.filter(([name]) => name === "Waypoint subscribe failed"),
    ).toEqual(
      Array.from({ length: failures }, () => [
        "Waypoint subscribe failed",
        original,
      ]),
    );
  });

  it(`contains an unattended plan reread after direct binding retry, always=${always}`, async () => {
    const base = config();
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    const pending = deferred<PlanRecord>();
    let refuse = false;
    let failNegotiation = false;
    let negotiations = 0;
    const subscriptions: ((event: TransportEvent) => void)[] = [];
    const client = createWaypointClient({
      ...base,
      plans: {
        read: () => pending.promise,
        request: async () => {},
        heartbeat: async () => {},
      },
      transport: {
        ...base.transport,
        negotiate: async () => {
          negotiations++;
          if (failNegotiation) throw new Error("offline");
          return {
            protocol: "1.0",
            capabilities: [],
            agreementId: `agreement-${negotiations}`,
          };
        },
        read: async (id, context) => {
          if (refuse) {
            refuse = false;
            throw { code: "agreement-expired", id: "read" };
          }
          return base.transport.read(id, context);
        },
        subscribe: (_id, receive) => {
          subscriptions.push(receive);
          return () => {};
        },
      },
    });
    clients.push(client);
    await client.ready;
    client.setPlan(record);
    refuse = true;
    failNegotiation = true;
    await client.refresh();
    await vi.waitFor(() =>
      expect(client.getSnapshot().problem?.id).toBe("agreement"),
    );
    failNegotiation = false;
    expect((await client.refresh()).kind).toBe("loaded");
    expect(subscriptions).toHaveLength(2);
    const original = new Error("plan reread subscriber");
    let failures = 0;
    let healthy = 0;
    client.subscribe(() => {
      if (
        client.getSnapshot().plan?.state === "submitted" &&
        (always || failures === 0)
      ) {
        failures++;
        throw original;
      }
    });
    client.subscribe(() => {
      if (client.getSnapshot().plan?.state === "submitted") healthy++;
    });
    pending.resolve({ ...record, state: "submitted" });
    await flush(20);
    expect(failures).toBeGreaterThan(0);
    expect(healthy).toBeGreaterThan(0);
    expect(client.getSnapshot().plan?.state).toBe("submitted");
    subscriptions.at(-1)!({
      type: "frame",
      frame: {
        protocol: "1.0",
        sequence: 1,
        type: "message.start",
        messageId: "later",
        role: "assistant",
      },
    });
    expect(
      client.getSnapshot().conversation?.messages.some((m) => m.id === "later"),
    ).toBe(true);
    expect(
      vi
        .mocked(console.error)
        .mock.calls.filter(([name]) => name === "Waypoint subscribe failed"),
    ).toEqual(
      Array.from({ length: failures }, () => [
        "Waypoint subscribe failed",
        original,
      ]),
    );
  });
}

for (const always of [false, true])
  for (const fails of [false, true])
    it(`contains the independent intent factual read, always=${always}, fails=${fails}`, async () => {
      const record = recordOf(fresh());
      const reading = deferred<PlanRecord>();
      const delivery = deferred<never>();
      const intent = vi.fn(() => delivery.promise);
      const base = config();
      const client = createWaypointClient({
        ...base,
        conversationId: "c",
        plans: {
          read: () => reading.promise,
          request: async () => {},
          heartbeat: async () => {},
          intent,
        },
        transport: {
          ...base.transport,
          negotiate: async () => ({
            protocol: "1.0",
            capabilities: ["plan-recovery"],
          }),
        },
      });
      clients.push(client);
      await client.ready;
      client.setPlan(record);
      client.stopPlan();
      await vi.waitFor(() => expect(intent).toHaveBeenCalledOnce());
      delivery.reject({ status: 500 });
      await flush();
      const original = new Error("factual read subscriber");
      let failures = 0;
      let healthy = 0;
      client.subscribe(() => {
        if (always || failures === 0) {
          failures++;
          throw original;
        }
      });
      client.subscribe(() => {
        healthy++;
      });
      if (fails) reading.reject(new Error("plan unavailable"));
      else reading.resolve(recordOf(running()));
      await flush(20);
      expect(failures).toBeGreaterThan(0);
      expect(healthy).toBeGreaterThan(0);
      expect(
        vi
          .mocked(console.error)
          .mock.calls.filter(([name]) => name === "Waypoint subscribe failed"),
      ).toEqual(
        Array.from({ length: failures }, () => [
          "Waypoint subscribe failed",
          original,
        ]),
      );
    });

for (const always of [false, true]) {
  for (const notification of [
    "timeout",
    "retry timer",
    "clock recovery",
  ] as const)
    it(`contains direct intent background ${notification}, always=${always}`, async () => {
      const record = recordOf(fresh());
      const manual = createManualClock();
      let invalid = false;
      let acceptOutcome = false;
      const delivery = deferred<never>();
      const reading = deferred<PlanRecord>();
      const intent = vi.fn(() => delivery.promise);
      const read = vi.fn(() => reading.promise);
      const base = config();
      const client = createWaypointClient({
        ...base,
        conversationId: "c",
        platform: {
          ...base.platform,
          clock: {
            ...manual.clock,
            now: () => {
              if (acceptOutcome) {
                acceptOutcome = false;
                return manual.clock.now();
              }
              return invalid ? NaN : manual.clock.now();
            },
          },
        },
        plans: {
          read,
          request: async () => {},
          heartbeat: async () => {},
          intent,
        },
        transport: {
          ...base.transport,
          negotiate: async () => ({
            protocol: "1.0",
            capabilities: ["plan-recovery"],
          }),
        },
      });
      clients.push(client);
      await client.ready;
      client.setPlan(record);
      let settled = false;
      const done = client.declinePlan().then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(intent).toHaveBeenCalledOnce());
      if (notification !== "timeout") {
        invalid = notification === "clock recovery";
        acceptOutcome = true;
        delivery.reject({ status: 429, retryAfter: 5 });
        await done;
      }
      const original = new Error("intent background subscriber");
      let failures = 0;
      let healthy = 0;
      const off = client.subscribe(() => {
        if (always || failures === 0) {
          failures++;
          throw original;
        }
      });
      client.subscribe(() => {
        healthy++;
      });
      if (notification === "clock recovery") {
        invalid = false;
        expect(client.getIntentRetryAt?.(record.id)).toBe(5000);
        await flush();
      } else {
        await expect(
          manual.advance(notification === "timeout" ? 10000 : 5000),
        ).resolves.toBeUndefined();
      }
      expect(failures).toBeGreaterThan(0);
      expect(healthy).toBeGreaterThan(0);
      expect(settled).toBe(true);
      if (notification === "timeout") {
        expect(read).toHaveBeenCalledOnce();
        expect(client.getSnapshot().intentOverlays[record.id]?.delivery).toBe(
          "uncertain",
        );
        await done;
      }
      expect(
        vi
          .mocked(console.error)
          .mock.calls.filter(([name]) => name === "Waypoint subscribe failed"),
      ).toEqual(
        Array.from({ length: failures }, () => [
          "Waypoint subscribe failed",
          original,
        ]),
      );
      off();
    });

  it(`sends and settles a cold direct intent batch despite subscriber errors, always=${always}`, async () => {
    vi.resetModules();
    const entered = deferred<void>();
    const release = deferred<void>();
    vi.doMock("../../src/core/intent", async (original) => {
      entered.resolve();
      await release.promise;
      return original<typeof import("../../src/core/intent")>();
    });
    const record = recordOf(fresh());
    const delivery = deferred<never>();
    const intent = vi.fn(() => delivery.promise);
    const base = config();
    const client = createWaypointClient({
      ...base,
      conversationId: "c",
      plans: {
        read: async () => record,
        request: async () => {},
        heartbeat: async () => {},
        intent,
      },
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: ["plan-recovery"],
        }),
      },
    });
    clients.push(client);
    try {
      await client.ready;
      client.setPlan(record);
      await entered.promise;
      const original = new Error("cold intent batch subscriber");
      let publications = 0;
      let failures = 0;
      let healthy = 0;
      client.subscribe(() => {
        if (!client.getSnapshot().intentOverlays[record.id]) return;
        publications++;
        if (publications > 1 && (always || failures === 0)) {
          failures++;
          throw original;
        }
      });
      client.subscribe(() => {
        if (client.getSnapshot().intentOverlays[record.id]) healthy++;
      });
      let settled = false;
      const done = client.declinePlan().then(() => {
        settled = true;
      });
      release.resolve();
      await vi.waitFor(() => expect(intent).toHaveBeenCalledOnce());
      expect(failures).toBeGreaterThan(0);
      expect(healthy).toBeGreaterThan(1);
      delivery.reject({ status: 403 });
      await flush();
      expect(settled).toBe(true);
      await done;
      expect(client.getSnapshot().intentOverlays[record.id]?.delivery).toBe(
        "not-sent",
      );
      expect(
        vi
          .mocked(console.error)
          .mock.calls.filter(([name]) => name === "Waypoint subscribe failed"),
      ).toEqual(
        Array.from({ length: failures }, () => [
          "Waypoint subscribe failed",
          original,
        ]),
      );
    } finally {
      release.resolve();
      await flush();
      vi.doUnmock("../../src/core/intent");
      vi.resetModules();
    }
  });
}

for (const cold of [false, true])
  for (const always of [false, true])
    it(`delivers an unawaited plan Stop despite subscriber errors, cold=${cold}, always=${always}`, async () => {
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
      const intent = vi.fn(() => pendingIntent.promise);
      const base = config();
      const client = createWaypointClient({
        ...base,
        conversationId: "c",
        plans: {
          read: async () => record,
          request: async () => {},
          heartbeat: async () => {},
          intent,
        },
        transport: {
          ...base.transport,
          negotiate: async () => ({
            protocol: "1.0",
            capabilities: ["plan-recovery"],
          }),
        },
      });
      clients.push(client);
      try {
        await client.ready;
        client.setPlan(record);
        await entered.promise;
        if (!cold) {
          release.resolve();
          await loaded.promise;
          await flush();
        }
        const original = new Error("stop intent subscriber");
        let failures = 0;
        let healthy = 0;
        const publishing = () =>
          !!client.getSnapshot().intentOverlays[record.id] ||
          client.getSnapshot().problem?.id === "intentPending";
        client.subscribe(() => {
          if (publishing() && (always || failures === 0)) {
            failures++;
            throw original;
          }
        });
        client.subscribe(() => {
          if (publishing()) healthy++;
        });
        expect(() => client.stopPlan()).not.toThrow();
        if (cold) {
          client.setPlan(recordOf(running()));
          expect(() => client.stopPlan()).not.toThrow();
        }
        release.resolve();
        await loaded.promise;
        await flush(20);
        expect(failures).toBeGreaterThan(0);
        expect(healthy).toBeGreaterThan(0);
        expect(intent).toHaveBeenCalledOnce();
        const delivered = healthy;
        pendingIntent.reject({ status: 403 });
        await flush(20);
        expect(client.getSnapshot().intentOverlays[record.id]?.delivery).toBe(
          "not-sent",
        );
        expect(healthy).toBeGreaterThan(delivered);
        expect(
          vi
            .mocked(console.error)
            .mock.calls.filter(
              ([name]) => name === "Waypoint subscribe failed",
            ),
        ).toEqual(
          Array.from({ length: failures }, () => [
            "Waypoint subscribe failed",
            original,
          ]),
        );
      } finally {
        release.resolve();
        await flush();
        vi.doUnmock("../../src/core/intent");
        vi.resetModules();
      }
    });

for (const agreed of [false, true])
  for (const always of [false, true])
    it(`retries kept reads from a later frame without losing publication ownership, agreement=${agreed}, always=${always}`, async () => {
      vi.resetModules();
      let fail = true;
      const result = deferred<unknown>();
      vi.doMock("../../src/core/reads-impl", async (original) => {
        if (fail) throw new Error("chunk unavailable");
        return original();
      });
      const { createWaypointClient: create } =
        await import("../../src/core/client");
      const request = vi.fn(() => result.promise);
      const h = harness(
        agreed,
        false,
        false,
        { manifest: [samples.ManifestEntry as ManifestEntry], request },
        create,
      );
      try {
        await h.client.ready;
        h.event({ type: "status", status: "open" });
        await flush();
        h.frame({ type: "tool.call", call: samples.ToolCall });
        await vi.waitFor(() =>
          expect(h.client.getSnapshot().problem?.id).toBe("stream-reads-load"),
        );
        const failure = h.arm(always);
        h.frame({
          type: "tool.call",
          call: { ...samples.ToolCall, id: "second-read" },
        });
        await vi.waitFor(() =>
          expect(
            h.client
              .getSnapshot()
              .toolSteps.find((step) => step.id === "second-read")?.status,
          ).toBe("failed"),
        );
        expect(h.client.getSnapshot().status).toBe("open");
        fail = false;
        h.frame({
          type: "tool.call",
          call: { ...samples.ToolCall, id: "third-read" },
        });
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
        h.frame({
          type: "message.start",
          messageId: "after-read",
          role: "assistant",
        });
        expect(h.client.getSnapshot().conversation?.messages[0]?.id).toBe(
          "after-read",
        );
        expect(h.subscriptions).toHaveLength(1);
        failure.verify();
      } finally {
        h.client.dispose();
        result.resolve({ title: "Safe" });
        await flush();
        vi.doUnmock("../../src/core/reads-impl");
        vi.resetModules();
      }
    });

for (const agreed of [false, true])
  for (const always of [false, true])
    for (const malformed of [false, true])
      it(`drains loaded frames despite subscriber and processing errors, agreement=${agreed}, always=${always}, malformed=${malformed}`, async () => {
        vi.resetModules();
        let fail = true;
        const entered = deferred<void>();
        const release = deferred<void>();
        const result = deferred<unknown>();
        vi.doMock("../../src/core/reads-impl", async (original) => {
          if (fail) throw new Error("chunk unavailable");
          entered.resolve();
          await release.promise;
          return original();
        });
        const { createWaypointClient: create } =
          await import("../../src/core/client");
        const request = vi.fn(() => result.promise);
        const h = harness(
          agreed,
          false,
          false,
          { manifest: [samples.ManifestEntry as ManifestEntry], request },
          create,
        );
        try {
          await h.client.ready;
          h.frame({ type: "tool.call", call: samples.ToolCall });
          await vi.waitFor(() =>
            expect(h.client.getSnapshot().problem?.id).toBe(
              "stream-reads-load",
            ),
          );
          fail = false;
          await h.client.refresh();
          await entered.promise;
          if (malformed) h.frame({ type: "block", messageId: "later" });
          h.frame({
            type: "message.start",
            messageId: "later",
            role: "assistant",
          });
          h.frame({ type: "text.delta", messageId: "later", text: "Hi" });
          const failure = h.arm(always);
          release.resolve();
          await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
          await flush();
          expect(
            h.client.getSnapshot().conversation?.messages[0]?.content,
          ).toBe("Hi");
          if (malformed) {
            expect(h.client.getSnapshot().status).toBe(
              agreed ? "reconnecting" : "unavailable",
            );
            if (agreed) {
              h.conversation.messages = structuredClone(
                h.client.getSnapshot().conversation!.messages,
              );
              await h.clock.advance(250);
              expect(h.subscriptions).toHaveLength(2);
            }
          }
          h.frame({ type: "text.delta", messageId: "later", text: " later" });
          expect(
            h.client.getSnapshot().conversation?.messages[0]?.content,
          ).toBe("Hi later");
          failure.verify();
        } finally {
          h.client.dispose();
          release.resolve();
          result.resolve({ title: "Safe" });
          await flush();
          vi.doUnmock("../../src/core/reads-impl");
          vi.resetModules();
        }
      });

for (const agreed of [false, true])
  for (const kind of ["reentrant", "clear-error", "recovery-error"] as const)
    it(`preserves loading-held frames through ${kind}, agreement=${agreed}`, async () => {
      vi.resetModules();
      let fail = true;
      const entered = deferred<void>();
      const release = deferred<void>();
      const result = deferred<unknown>();
      vi.doMock("../../src/core/reads-impl", async (original) => {
        if (fail) throw new Error("chunk unavailable");
        entered.resolve();
        await release.promise;
        return original();
      });
      const { createWaypointClient: create } =
        await import("../../src/core/client");
      const request = vi.fn(() => result.promise);
      const h = harness(
        agreed,
        false,
        false,
        { manifest: [samples.ManifestEntry as ManifestEntry], request },
        create,
      );
      try {
        await h.client.ready;
        h.frame({ type: "tool.call", call: samples.ToolCall });
        await vi.waitFor(() =>
          expect(h.client.getSnapshot().problem?.id).toBe("stream-reads-load"),
        );
        fail = false;
        await h.client.refresh();
        await entered.promise;
        h.frame({
          type: "message.start",
          messageId: "later",
          role: "assistant",
        });
        h.frame({ type: "text.delta", messageId: "later", text: "Hi" });
        let nested = false;
        let throws = 0;
        const original = new Error("held clock");
        if (kind === "reentrant")
          h.client.subscribe(() => {
            if (!nested && !h.client.getSnapshot().problem) {
              nested = true;
              h.frame({
                type: "text.delta",
                messageId: "later",
                text: " there",
              });
            }
          });
        else {
          if (kind === "recovery-error")
            h.frame({ type: "block", messageId: "later" });
          const now = h.clock.clock.now;
          vi.spyOn(h.clock.clock, "now").mockImplementation(() => {
            if (
              !throws &&
              (kind === "clear-error" ||
                h.client.getSnapshot().status ===
                  (agreed ? "reconnecting" : "unavailable"))
            ) {
              throws++;
              throw original;
            }
            return now();
          });
        }
        release.resolve();
        await vi.waitFor(() =>
          expect(
            h.client.getSnapshot().conversation?.messages[0]?.content,
          ).toBe(kind === "reentrant" ? "Hi there" : "Hi"),
        );
        await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
        if (kind !== "reentrant") {
          expect(throws).toBe(1);
          expect(h.client.getSnapshot().status).toBe(
            agreed ? "reconnecting" : "unavailable",
          );
          if (agreed) {
            h.conversation.messages = structuredClone(
              h.client.getSnapshot().conversation!.messages,
            );
            await h.clock.advance(250);
            expect(h.subscriptions).toHaveLength(2);
          }
        }
        h.frame({ type: "text.delta", messageId: "later", text: " end" });
        expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
          kind === "reentrant" ? "Hi there end" : "Hi end",
        );
        await flush();
        expect(unhandled).toEqual([]);
      } finally {
        h.client.dispose();
        release.resolve();
        result.resolve({ title: "Safe" });
        await flush();
        vi.doUnmock("../../src/core/reads-impl");
        vi.resetModules();
      }
    });

it("keeps the negotiated status listener return synchronous", async () => {
  const h = harness(true);
  await h.client.ready;
  const result = h.subscriptions.at(-1)!({
    type: "status",
    status: "unavailable",
  });
  expect(result).toBeUndefined();
  await h.clock.advance(250);
  expect(h.subscriptions).toHaveLength(2);
});

for (const agreed of [false, true])
  for (const stop of ["none", "last", "malformed", "abort", "dispose"] as const)
    it(`keeps reentrant loading-held frames ordered, agreement=${agreed}, stop=${stop}`, async () => {
      vi.resetModules();
      const entered = deferred<void>();
      const release = deferred<void>();
      const result = deferred<unknown>();
      vi.doMock("../../src/core/reads-impl", async (original) => {
        entered.resolve();
        await release.promise;
        return original();
      });
      const { createWaypointClient: create } =
        await import("../../src/core/client");
      const h = harness(
        agreed,
        false,
        false,
        {
          manifest: [samples.ManifestEntry as ManifestEntry],
          request: () => result.promise,
        },
        create,
      );
      try {
        await h.client.ready;
        h.frame({ type: "tool.call", call: samples.ToolCall });
        await entered.promise;
        h.frame({
          type: "message.start",
          messageId: "ordered",
          role: "assistant",
        });
        h.frame({ type: "text.delta", messageId: "ordered", text: "1" });
        if (stop === "malformed")
          h.frame({ type: "block", messageId: "ordered" });
        h.frame({ type: "text.delta", messageId: "ordered", text: "2" });
        let nested = false;
        const seen: string[] = [];
        h.client.subscribe(() => {
          if (
            !nested &&
            h.client.getSnapshot().conversation?.messages[0]?.content ===
              (stop === "last" ? "12" : "1")
          ) {
            nested = true;
            if (stop === "dispose") h.client.dispose();
            if (stop === "abort")
              h.event({ type: "status", status: "unavailable" });
            h.frame({ type: "text.delta", messageId: "ordered", text: "3" });
          }
        });
        h.client.subscribe(() => {
          const message = h.client.getSnapshot().conversation?.messages[0];
          if (message?.id === "ordered" && seen.at(-1) !== message.content)
            seen.push(message.content);
        });
        release.resolve();
        await vi.waitFor(() => expect(nested).toBe(true));
        if (stop === "last") expect(seen).toEqual(["", "1", "12", "123"]);
        expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
          stop === "dispose" || (stop === "abort" && agreed) ? "1" : "123",
        );
        if (stop === "dispose") expect(h.client.signal?.aborted).toBe(true);
        else {
          if ((stop === "malformed" || stop === "abort") && agreed) {
            h.conversation.messages = structuredClone(
              h.client.getSnapshot().conversation!.messages,
            );
            await h.clock.advance(250);
            expect(h.subscriptions).toHaveLength(2);
          }
          h.frame({ type: "text.delta", messageId: "ordered", text: "4" });
          expect(
            h.client.getSnapshot().conversation?.messages[0]?.content,
          ).toBe(stop === "abort" && agreed ? "14" : "1234");
        }
        await flush();
        expect(unhandled).toEqual([]);
      } finally {
        h.client.dispose();
        release.resolve();
        result.resolve({ title: "Safe" });
        await flush();
        vi.doUnmock("../../src/core/reads-impl");
        vi.resetModules();
      }
    });

it("leaves an exhausted loading-held binding unavailable", async () => {
  vi.resetModules();
  const entered = deferred<void>();
  const release = deferred<void>();
  vi.doMock("../../src/core/reads-impl", async (original) => {
    entered.resolve();
    await release.promise;
    return original();
  });
  const { createWaypointClient: create } =
    await import("../../src/core/client");
  const h = harness(
    true,
    false,
    false,
    {
      manifest: [samples.ManifestEntry as ManifestEntry],
      request: async () => ({ title: "Safe" }),
    },
    create,
  );
  try {
    await h.client.ready;
    h.frame({ type: "tool.call", call: samples.ToolCall });
    await entered.promise;
    h.state.failRead = true;
    h.event({ type: "status", status: "unavailable" });
    for (const delay of [250, 500, 1000, 2000, 4000])
      await h.clock.advance(delay);
    expect(h.client.getSnapshot()).toMatchObject({
      status: "unavailable",
      streamUnavailable: true,
    });
    h.client.report({ code: "unavailable", id: "stream-reads-load" });
    const original = new Error("exhausted clock");
    const now = h.clock.clock.now;
    let thrown = false;
    vi.spyOn(h.clock.clock, "now").mockImplementation(() => {
      if (!thrown) {
        thrown = true;
        throw original;
      }
      return now();
    });
    release.resolve();
    await vi.waitFor(() => expect(thrown).toBe(true));
    await flush();
    expect(h.client.getSnapshot()).toMatchObject({
      status: "unavailable",
      streamUnavailable: true,
    });
    await h.clock.advance(20000);
    expect(h.subscriptions).toHaveLength(1);
    expect(h.client.getSnapshot().status).toBe("unavailable");
    expect(unhandled).toEqual([]);
  } finally {
    h.client.dispose();
    release.resolve();
    await flush();
    vi.doUnmock("../../src/core/reads-impl");
    vi.resetModules();
  }
});

for (const reporting of ["normal", "clock-error", "disposed"] as const)
  it(`finishes loading-held recovery when reopening throws, reporting=${reporting}`, async () => {
    vi.resetModules();
    const entered = deferred<void>();
    const release = deferred<void>();
    const result = deferred<unknown>();
    vi.doMock("../../src/core/reads-impl", async (original) => {
      entered.resolve();
      await release.promise;
      return original();
    });
    const { createWaypointClient: create } =
      await import("../../src/core/client");
    const h = harness(
      true,
      false,
      false,
      {
        manifest: [samples.ManifestEntry as ManifestEntry],
        request: () => result.promise,
      },
      create,
    );
    try {
      await h.client.ready;
      h.frame({ type: "tool.call", call: samples.ToolCall });
      await entered.promise;
      h.frame({ type: "message.start", messageId: "later", role: "assistant" });
      h.frame({ type: "text.delta", messageId: "later", text: "Kept" });
      h.frame({ type: "block", messageId: "later" });
      release.resolve();
      await vi.waitFor(() =>
        expect(h.client.getSnapshot().status).toBe("reconnecting"),
      );
      const original = new Error("reopen unavailable");
      const subscribe = vi
        .spyOn(h.subscriptions, "push")
        .mockImplementation(() => {
          if (reporting === "disposed") h.client.dispose();
          throw original;
        });
      let throws = 0;
      const now = h.clock.clock.now;
      vi.spyOn(h.clock.clock, "now").mockImplementation(() => {
        if (
          reporting === "clock-error" &&
          h.client.getSnapshot().status === "unavailable" &&
          throws < 2
        ) {
          throws++;
          throw new Error("recovery report clock");
        }
        return now();
      });
      await h.clock.advance(250);
      await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
      await flush();
      if (reporting !== "disposed") {
        expect(
          h.client.getSnapshot().status,
          "held recovery continues after the first reopen throws",
        ).toBe("reconnecting");
        await h.clock.advance(7499);
        expect(h.client.getSnapshot().status).toBe("reconnecting");
        await h.clock.advance(1);
        expect(subscribe).toHaveBeenCalledTimes(5);
      }
      if (reporting === "disposed") {
        expect(h.client.signal?.aborted).toBe(true);
        expect(h.client.getSnapshot().problem?.id).not.toBe("stream");
      } else {
        expect(h.client.getSnapshot()).toMatchObject({
          status: "unavailable",
          problem: { id: "stream", code: "unavailable" },
        });
        expect(throws).toBe(reporting === "clock-error" ? 2 : 0);
      }
      expect(console.error).toHaveBeenCalledWith(
        "Waypoint transport.subscribe failed",
        original,
      );
      expect(unhandled).toEqual([]);
    } finally {
      h.client.dispose();
      release.resolve();
      result.resolve({ title: "Safe" });
      await flush();
      vi.doUnmock("../../src/core/reads-impl");
      vi.resetModules();
    }
  });

for (const agreed of [false, true])
  it(`clears writing after a loading-held stream gap, agreement=${agreed}`, async () => {
    vi.resetModules();
    const entered = deferred<void>();
    const release = deferred<void>();
    const result = deferred<unknown>();
    vi.doMock("../../src/core/reads-impl", async (original) => {
      entered.resolve();
      await release.promise;
      return original();
    });
    const { createWaypointClient: create } =
      await import("../../src/core/client");
    const h = harness(
      agreed,
      false,
      false,
      {
        manifest: [samples.ManifestEntry as ManifestEntry],
        request: () => result.promise,
      },
      create,
    );
    try {
      await h.client.ready;
      h.frame({ type: "tool.call", call: samples.ToolCall });
      await entered.promise;
      h.frame({ type: "message.start", messageId: "later", role: "assistant" });
      h.frame({ type: "text.delta", messageId: "later", text: "Hi" });
      h.frame({ type: "block", messageId: "later" });
      release.resolve();
      await vi.waitFor(() =>
        expect(h.client.getSnapshot().status).toBe(
          agreed ? "reconnecting" : "unavailable",
        ),
      );
      h.conversation.messages = structuredClone(
        h.client.getSnapshot().conversation!.messages,
      ).map(({ status: _status, ...message }) => message);
      if (agreed) {
        await h.clock.advance(250);
        expect(h.subscriptions).toHaveLength(2);
      } else await h.client.refresh();
      expect(h.client.getSnapshot().conversation?.messages[0]).toMatchObject({
        id: "later",
        content: "Hi",
      });
      expect(
        h.client.getSnapshot().conversation?.messages[0]?.status,
      ).toBeUndefined();
    } finally {
      h.client.dispose();
      release.resolve();
      result.resolve({ title: "Safe" });
      await flush();
      vi.doUnmock("../../src/core/reads-impl");
      vi.resetModules();
    }
  });

for (const agreed of [false, true])
  for (const always of [false, true])
    for (const obsolete of [false, true])
      it(`recovers queued processing errors by their live connection, agreement=${agreed}, always=${always}, obsolete=${obsolete}`, async () => {
        vi.resetModules();
        const entered = deferred<void>();
        const release = deferred<void>();
        vi.doMock("../../src/core/reads-impl", async (original) => {
          entered.resolve();
          await release.promise;
          return original();
        });
        const { createWaypointClient: create } =
          await import("../../src/core/client");
        const request = vi.fn(async () => ({ title: "Safe" }));
        const h = harness(
          agreed,
          false,
          false,
          { manifest: [samples.ManifestEntry as ManifestEntry], request },
          create,
        );
        try {
          await h.client.ready;
          h.frame({ type: "tool.call", call: samples.ToolCall });
          await entered.promise;
          if (obsolete) h.frame({ type: "block", messageId: "later" });
          await h.client.switchConversation(h.conversation.id);
          expect(h.subscriptions).toHaveLength(2);
          h.event({ type: "status", status: "open" });
          await flush();
          if (!obsolete) h.frame({ type: "block", messageId: "later" });
          h.frame({
            type: "message.start",
            messageId: "later",
            role: "assistant",
          });
          h.frame({ type: "text.delta", messageId: "later", text: "Hi" });
          const failure = h.arm(always);
          release.resolve();
          await vi.waitFor(() =>
            expect(
              h.client.getSnapshot().conversation?.messages[0]?.content,
            ).toBe("Hi"),
          );
          expect(request).not.toHaveBeenCalled();
          expect(h.client.getSnapshot().status).toBe(
            obsolete ? "open" : agreed ? "reconnecting" : "unavailable",
          );
          if (!obsolete && agreed) {
            h.conversation.messages = structuredClone(
              h.client.getSnapshot().conversation!.messages,
            );
            await h.clock.advance(250);
            expect(h.subscriptions).toHaveLength(3);
          } else expect(h.subscriptions).toHaveLength(2);
          h.frame({ type: "text.delta", messageId: "later", text: " later" });
          expect(
            h.client.getSnapshot().conversation?.messages[0]?.content,
          ).toBe("Hi later");
          failure.verify();
        } finally {
          h.client.dispose();
          release.resolve();
          await flush();
          vi.doUnmock("../../src/core/reads-impl");
          vi.resetModules();
        }
      });

for (const agreed of [false, true])
  for (const streamFirst of [false, true])
    it(`keeps failed overlapping reads owned by their caller, agreement=${agreed}, stream first=${streamFirst}`, async () => {
      const h = harness(agreed);
      await h.client.ready;
      const older = deferred<Conversation>();
      const newer = deferred<Conversation>();
      h.queueRead(older.promise);
      h.queueRead(newer.promise);
      let direct: ReturnType<WaypointClient["refresh"]>;
      if (streamFirst) {
        h.event({ type: "status", status: "open" });
        direct = h.client.refresh();
      } else {
        direct = h.client.refresh();
        h.event({ type: "status", status: "open" });
      }
      const failure = h.arm(
        false,
        () => h.client.getSnapshot().problem?.id === "conversation-read",
      );
      const checked = expect(direct).resolves.toMatchObject({
        kind: "unavailable",
      });
      older.resolve(structuredClone(h.conversation));
      await flush();
      newer.reject(new Error("read unavailable"));
      await checked;
      await flush();
      failure.verify();
    });

for (const agreed of [false, true])
  for (const olderFirst of [false, true])
    for (const trigger of ["open", "end", "stale", "invalidate"] as const)
      it(`preserves overlapping reads' platform failure, agreement=${agreed}, older first=${olderFirst}, trigger=${trigger}`, () => {
        const result = spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            `
        import { createWaypointClient } from "./src/core/client.ts";
        import { config, createManualClock, deferred, flush } from "./tests/support/client.ts";
        const base = config();
        const clock = createManualClock();
        const original = new Error("clock unavailable");
        const unhandled = [];
        process.on("unhandledRejection", error => unhandled.push(error === original));
        console.error = () => {};
        const pending = [];
        let receive;
        let broken = false;
        const conversation = { protocol: "1.0", id: base.conversationId, title: "Chat", messages: [] };
        const client = createWaypointClient({ ...base,
          platform: { ...base.platform, clock: { ...clock.clock, now: () => { if (broken) throw original; return clock.clock.now(); } } },
          transport: { ...base.transport,
            negotiate: async () => ({ protocol: "1.0", capabilities: [], ...(${agreed} && { agreementId: "binding" }) }),
            read: async () => pending.length ? pending.shift() : structuredClone(conversation),
            subscribe: (_id, callback) => { receive = callback; return () => {}; },
          },
        });
        await client.ready;
        const older = deferred();
        const newer = deferred();
        pending.push(older.promise, newer.promise);
        if ("${trigger}" === "open") receive({ type: "status", status: "open" });
        else if ("${trigger}" === "invalidate") receive({ type: "invalidate" });
        else receive({ type: "frame", frame: { protocol: "1.0", sequence: 1, type: "${trigger}" === "end" ? "message.end" : "stale", messageId: "absent", status: "completed", reads: ["conversation"] } });
        const direct = client.refresh().then(() => false, error => error === original);
        if (${olderFirst}) { older.resolve(structuredClone(conversation)); await flush(); }
        broken = true;
        newer.reject(new Error("read unavailable"));
        const directOriginal = await direct;
        await flush();
        broken = false;
        older.resolve(structuredClone(conversation));
        await flush();
        const recovered = await client.refresh();
        receive({ type: "frame", frame: { protocol: "1.0", sequence: 2, type: "message.start", messageId: "after-clock", role: "assistant" } });
        const laterFrame = client.getSnapshot().conversation.messages[0].id;
        client.dispose();
        console.log(JSON.stringify({ directOriginal, unhandled, recovered: recovered.kind, laterFrame }));
      `,
          ],
          {
            encoding: "utf8",
            timeout: 5000,
            cwd: fileURLToPath(new URL("../..", import.meta.url)),
          },
        );
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({
          directOriginal: true,
          unhandled: [],
          recovered: "loaded",
          laterFrame: "after-clock",
        });
      });

it("owns a coalesced invalidation when even its fallback report throws", async () => {
  const h = harness(true);
  await h.client.ready;
  const first = deferred<Conversation>();
  const trailing = deferred<Conversation>();
  const initialReads = h.state.reads;
  h.queueRead(first.promise);
  h.queueRead(trailing.promise);
  const direct = h.client.refresh();
  h.event({ type: "invalidate" });
  h.event({ type: "invalidate" });
  expect(h.state.reads).toBe(initialReads + 1);
  first.resolve(structuredClone(h.conversation));
  expect((await direct).kind).toBe("loaded");
  await flush();
  expect(h.state.reads).toBe(initialReads + 2);

  const original = new Error("clock unavailable");
  const clock = vi.spyOn(h.clock.clock, "now").mockImplementation(() => {
    throw original;
  });
  try {
    trailing.reject(new Error("read unavailable"));
    await flush();
    expect(console.error).toHaveBeenCalledWith(
      "Waypoint client.read failed",
      original,
    );
  } finally {
    clock.mockRestore();
  }
  expect((await h.client.refresh()).kind).toBe("loaded");
});

it("keeps a rejected invalidation fallback from replacing a retired stream problem", async () => {
  const h = harness(true);
  h.state.failRead = true;
  await h.client.ready;
  expect(h.client.getSnapshot().conversation).toBeNull();
  const pending = deferred<Conversation>();
  h.queueRead(pending.promise);
  h.event({ type: "invalidate" });
  const original = new Error("retiring read clock unavailable");
  vi.spyOn(h.clock.clock, "now").mockImplementationOnce(() => {
    for (let index = 0; index < 128; index++) h.frame({ type: "tool.call" });
    throw original;
  });
  pending.reject(new Error("read unavailable"));
  await flush();
  expect(h.client.getSnapshot()).toMatchObject({
    conversationUnavailable: true,
    problem: { id: "conversation-unavailable" },
  });
});

for (const agreed of [false, true])
  it(`keeps an owning direct read's platform exception, agreement=${agreed}`, async () => {
    const h = harness(agreed);
    await h.client.ready;
    const read = deferred<Conversation>();
    h.queueRead(read.promise);
    const original = new Error("clock unavailable");
    const direct = expect(h.client.refresh()).rejects.toBe(original);
    const clock = vi.spyOn(h.clock.clock, "now").mockImplementation(() => {
      throw original;
    });
    try {
      read.reject(new Error("read unavailable"));
      await direct;
      await flush();
      expect(unhandled).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

for (const agreed of [false, true])
  for (const always of [false, true]) {
    it(`finishes unattended message dispatch despite subscriber errors, agreement=${agreed}, always=${always}`, async () => {
      const h = harness(agreed);
      await h.client.ready;
      await h.client.setDraft("message");
      const failure = h.arm(always, () =>
        h.client.getSnapshot().pending.some((row) => row.failure === null),
      );
      expect(await h.client.send()).toBe(true);
      await flush();
      expect(h.state.sends).toBe(1);
      expect(h.client.getSnapshot().pending).toEqual([]);
      h.frame({
        type: "message.start",
        messageId: "dispatched",
        role: "assistant",
      });
      expect(h.client.getSnapshot().conversation?.messages[0]?.id).toBe(
        "dispatched",
      );
      failure.verify();
    });
    for (const trigger of ["direct", "timer"] as const)
      it(`finishes ${trigger} startup retry with its own result, agreement=${agreed}, always=${always}`, async () => {
        const h = harness(agreed, false, true);
        await h.client.ready;
        expect(h.subscriptions).toHaveLength(0);
        h.state.failNegotiation = false;
        const failure = h.arm(always);
        if (trigger === "direct")
          await expect(h.client.refresh()).resolves.toMatchObject({
            kind: "loaded",
          });
        else await h.clock.advance(60000);
        expect(h.subscriptions).toHaveLength(1);
        expect(h.state.reads).toBeGreaterThan(0);
        h.frame({
          type: "message.start",
          messageId: "after-startup",
          role: "assistant",
        });
        expect(h.client.getSnapshot().conversation?.messages[0]?.id).toBe(
          "after-startup",
        );
        failure.verify();
      });
    it(`finishes automatic startup despite subscriber errors, agreement=${agreed}, always=${always}`, async () => {
      const h = harness(agreed);
      const failure = h.arm(always);
      await h.client.ready;
      await flush();
      expect(h.subscriptions).toHaveLength(1);
      expect(h.state.reads).toBeGreaterThan(0);
      h.frame({ type: "message.start", messageId: "later", role: "assistant" });
      expect(h.client.getSnapshot().conversation?.messages[0]?.id).toBe(
        "later",
      );
      failure.verify();
    });
    it(`keeps successful reads loaded after storage fails, agreement=${agreed}, always=${always}`, async () => {
      const h = harness(agreed, true);
      await h.client.ready;
      h.state.failStorage = true;
      const failure = h.arm(
        always,
        () => h.client.getSnapshot().problem?.id === "storage-write",
      );
      expect(await h.client.refresh()).toMatchObject({ kind: "loaded" });
      expect(h.client.getSnapshot().problem?.id).toBe("storage-write");
      expect(h.subscriptions).toHaveLength(1);
      h.frame({
        type: "message.start",
        messageId: "after-write",
        role: "assistant",
      });
      expect(h.client.getSnapshot().conversation?.messages[0]?.id).toBe(
        "after-write",
      );
      failure.verify();
    });
    it(`publishes reply deadlines to every subscriber, agreement=${agreed}, always=${always}`, async () => {
      const h = harness(agreed);
      await h.client.ready;
      h.frame({ type: "message.start", messageId: "reply", role: "assistant" });
      h.frame({ type: "text.delta", messageId: "reply", text: "partial" });
      const failure = h.arm(always);
      await h.clock.advance(15000);
      expect(h.client.getSnapshot().replyState).toBe("overdue");
      expect(failure.healthy).toHaveBeenCalled();
      h.frame({ type: "text.delta", messageId: "reply", text: " late" });
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "partial late",
      );
      failure.verify();
    });
    for (const trigger of ["invalidate", "open"] as const)
      it(`contains a failed ${trigger} read, agreement=${agreed}, always=${always}`, async () => {
        const h = harness(agreed);
        await h.client.ready;
        h.state.failRead = true;
        const failure = h.arm(
          always,
          () => h.client.getSnapshot().problem?.id === "conversation-read",
        );
        h.event(
          trigger === "invalidate"
            ? { type: "invalidate" }
            : { type: "status", status: "open" },
        );
        await flush();
        expect(h.client.getSnapshot().problem?.id).toBe("conversation-read");
        expect(failure.healthy).toHaveBeenCalled();
        failure.verify();
      });
  }
for (const always of [false, true]) {
  for (const trigger of ["read", "plan", "send"] as const)
    it(`finishes unattended ${trigger} renewal despite subscriber errors, always=${always}`, async () => {
      const h = harness(true);
      await h.client.ready;
      if (trigger === "send") await h.client.setDraft("message");
      const failure = h.arm(always, () => h.state.negotiations > 1);
      if (trigger === "read") {
        h.state.refuseRead = true;
        await h.client.refresh();
      } else if (trigger === "plan")
        await h.client.readPlan("plan").catch(() => {});
      else {
        h.state.refuseSend = true;
        await h.client.send();
      }
      await flush(20);
      expect(h.subscriptions).toHaveLength(2);
      h.frame({
        type: "message.start",
        messageId: "renewed",
        role: "assistant",
      });
      expect(h.client.getSnapshot().conversation?.messages[0]?.id).toBe(
        "renewed",
      );
      failure.verify();
    });
  for (const retry of ["online", "refresh"] as const)
    it(`reconnects a gave-up stream through ${retry}, always=${always}`, async () => {
      const h = harness(true);
      await h.client.ready;
      h.state.failRead = true;
      h.event({ type: "status", status: "unavailable" });
      for (let i = 0; i < 12; i++) await h.clock.advance(60000);
      expect(h.client.getSnapshot().streamUnavailable).toBe(true);
      h.state.failRead = false;
      const failure = h.arm(always);
      if (retry === "online") h.online();
      else
        await expect(h.client.refresh()).resolves.toMatchObject({
          kind: "loaded",
        });
      await h.clock.advance(60000);
      expect(h.subscriptions).toHaveLength(2);
      h.frame({
        type: "message.start",
        messageId: "retried",
        role: "assistant",
      });
      expect(h.client.getSnapshot().conversation?.messages[0]?.id).toBe(
        "retried",
      );
      failure.verify();
    });
  it(`publishes recovery exhaustion completely, always=${always}`, async () => {
    const h = harness(true);
    await h.client.ready;
    h.state.failRead = true;
    const failure = h.arm(
      always,
      () => h.client.getSnapshot().streamUnavailable === true,
    );
    h.event({ type: "status", status: "unavailable" });
    for (let i = 0; i < 12; i++) await h.clock.advance(60000);
    expect(h.client.getSnapshot().problem?.id).toBe("stream");
    expect(failure.healthy).toHaveBeenCalled();
    failure.verify();
  });
}
