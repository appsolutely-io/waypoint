import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import {
  awaitedCallback,
  hostCallback,
  NOT_CANCELLED,
} from "../../src/core/host-callback";
import {
  createMemoryStorage,
  createWaypointClient,
  type ClientConfig,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import { config, createManualClock, deferred, flush } from "../support/client";
import type {
  Flow,
  PlanRecord,
  ManifestEntry,
  ReadTemplate,
  ToolCall,
  Reply,
} from "../../src/protocol/generated";
import samples from "../protocol/samples.json";

const clients: WaypointClient[] = [];
afterEach(() => {
  clients.splice(0).forEach((client) => client.dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function create(settings: ClientConfig): WaypointClient {
  const client = createWaypointClient(settings);
  clients.push(client);
  return client;
}
const message = (name: string): string => `Waypoint ${name} failed`;

for (const thrown of [
  new Error("application failure"),
  "failure",
  null,
  undefined,
])
  it(`reports an observer's thrown ${String(thrown)} once and keeps sending`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = create({ ...base, transport: { ...base.transport, send } });
    await client.ready;
    const off = client.on(() => {
      off();
      throw thrown;
    });
    await client.setDraft("Private draft");
    expect(await client.send()).toBe(true);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(client.getSnapshot().observerFailures).toBe(1);
    expect(error.mock.calls).toEqual([[message("on"), thrown]]);
  });

it("does not hide a later heartbeat reusing a handled synchronous error", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("shared later failure");
  const clock = createManualClock();
  const pending = deferred<void>();
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  let failHeartbeat = false;
  const heartbeat = vi.fn(async () => {
    if (failHeartbeat) throw original;
  });
  const request = vi.fn(async () => {
    await pending.promise;
    record.state = "completed";
    record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
  });
  const cfg = config({
    plans: { read: async () => record, heartbeat, request },
  });
  cfg.platform = { ...cfg.platform, clock: clock.clock };
  const client = create(cfg);
  await client.ready;
  client.setPlan(record);
  const running = client.runPlan(record.id, "plan-digest");
  try {
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    await flush();
    const off = client.subscribe(() => {
      off();
      throw original;
    });
    expect(() =>
      client.report({ code: "refused", id: "handled-publication" }),
    ).toThrow(original);
    await Promise.resolve();
    failHeartbeat = true;
    await clock.advance(10000);
    expect(heartbeat).toHaveBeenCalledTimes(2);
    expect(error.mock.calls).toEqual([
      [message("subscribe"), original],
      [message("plans.heartbeat"), original],
    ]);
  } finally {
    failHeartbeat = false;
    pending.resolve();
    await running;
  }
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
});

for (const repeats of [1, 2])
  it(`reports nested subscription failures once per invocation (repeats=${repeats})`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("nested subscriber");
    for (let index = 0; index < repeats; index++) {
      const cfg = config();
      let notifying = false;
      let deliver: ((event: TransportEvent) => void) | undefined;
      cfg.transport.subscribe = (_id, receive) => {
        deliver = receive;
        notifying = true;
        try {
          receive({ type: "status", status: "open" });
        } finally {
          notifying = false;
        }
        return () => {};
      };
      const client = create(cfg);
      const off = client.subscribe(() => {
        if (!notifying) return;
        off();
        throw original;
      });
      await client.ready;
      await client.setDraft("usable");
      expect(client.getSnapshot().draft).toBe("usable");
      deliver!({
        type: "frame",
        frame: {
          protocol: "1.0",
          sequence: 1,
          type: "message.start",
          messageId: "later-reply",
          role: "assistant",
        },
      });
      expect(client.getSnapshot().conversation?.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "later-reply" }),
        ]),
      );
    }
    expect(error.mock.calls).toEqual(
      Array.from({ length: repeats }, () => [message("subscribe"), original]),
    );
    for (const [, value] of error.mock.calls) expect(value).toBe(original);
  });

it("reports an adapter's own failure after a contained nested subscriber error", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const inner = new Error("nested subscriber");
  const own = new Error("adapter failure");
  const cfg = config();
  let notifying = false;
  cfg.transport.subscribe = (_id, receive) => {
    notifying = true;
    try {
      receive({ type: "status", status: "open" });
    } finally {
      notifying = false;
    }
    throw own;
  };
  const client = create(cfg);
  const off = client.subscribe(() => {
    if (notifying) {
      off();
      throw inner;
    }
  });
  await client.ready;
  expect(error.mock.calls).toEqual([
    [message("subscribe"), inner],
    [message("transport.subscribe"), own],
  ]);
});

for (const callback of [
  "beforeSend",
  "transport.read",
  "storage.get",
  "flowSource.list",
] as const)
  it(`reports each failed ${callback} invocation when a subscriber error propagates`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("nested subscriber");
    let armed = false;
    let notifying = false;
    const nested = () => {
      if (!armed) return;
      armed = false;
      notifying = true;
      try {
        client.report({ code: "refused", id: "nested-publication" });
      } finally {
        notifying = false;
      }
    };
    const cfg = config();
    if (callback === "beforeSend")
      cfg.beforeSend = async () => {
        nested();
      };
    if (callback === "transport.read") {
      const read = cfg.transport.read;
      cfg.transport.read = (id, context) => {
        nested();
        return read(id, context);
      };
    }
    if (callback === "storage.get") {
      const storage = createMemoryStorage();
      cfg.storage = {
        ...storage,
        get(key) {
          nested();
          return storage.get(key);
        },
      };
    }
    if (callback === "flowSource.list")
      cfg.flowSource = {
        list: () => {
          nested();
          return [];
        },
        setFavourite: () => {},
        run: () => ({ conversationId: "conversation-a" }),
      };
    const client = create(cfg);
    await client.ready;
    if (callback === "flowSource.list") await client.loadFlows();
    const off = client.subscribe(() => {
      if (notifying) {
        off();
        throw original;
      }
    });
    armed = true;
    if (callback === "beforeSend") {
      await client.setDraft("send");
      await client.send();
    } else if (callback === "transport.read") await client.refresh();
    else if (callback === "storage.get") await client.setDraft("stored");
    else await client.loadFlows().catch(() => {});
    expect(armed).toBe(false);
    expect(error.mock.calls).toEqual([
      [message("subscribe"), original],
      [message(callback), original],
    ]);
    for (const [, value] of error.mock.calls) expect(value).toBe(original);
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
  });

for (const mode of ["sync", "after-await", "finally"] as const)
  it(`reports both failed invocations when beforeSend propagates a subscriber error (${mode})`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("propagated subscriber failure");
    const problemId = "propagating-publication";
    let reentered = false;
    const nested = () => client.report({ code: "refused", id: problemId });
    const beforeSend = vi.fn(
      mode === "after-await"
        ? async () => {
            await Promise.resolve();
            nested();
          }
        : () => {
            try {
              nested();
            } finally {
              if (mode === "finally") {
                client.flowRunId();
                reentered = true;
              }
            }
          },
    );
    const client = create(config({ beforeSend }));
    await client.ready;
    await client.setDraft("send");
    const off = client.subscribe(() => {
      if (client.getSnapshot().problem?.id !== problemId) return;
      off();
      throw original;
    });
    expect(await client.send()).toBe(false);
    await flush();
    expect(beforeSend).toHaveBeenCalledOnce();
    expect(reentered).toBe(mode === "finally");
    expect(error.mock.calls).toEqual([
      [message("subscribe"), original],
      [message("beforeSend"), original],
    ]);
    for (const [, value] of error.mock.calls) expect(value).toBe(original);
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
    expect(error).toHaveBeenCalledTimes(2);
  });

for (const callback of ["beforeSend", "contributions.evaluate"] as const)
  for (const asynchronous of [false, true])
    it(`reports ${asynchronous ? "async" : "sync"} ${callback} once and permits the next send`, async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const original = new Error("Private application message");
      let fail = true;
      const invoke = () => {
        if (!fail) return;
        fail = false;
        if (asynchronous) return Promise.reject(original);
        throw original;
      };
      const client = create(
        config(
          callback === "beforeSend"
            ? { beforeSend: invoke }
            : {
                contributions: [
                  {
                    id: "private-contribution",
                    evaluate: asynchronous
                      ? async () => {
                          await invoke();
                          return {};
                        }
                      : () => {
                          invoke();
                          return {};
                        },
                  },
                ],
              },
        ),
      );
      await client.ready;
      await client.setDraft("Private draft");
      expect(await client.send()).toBe(false);
      expect(client.getSnapshot().draft).toBe("Private draft");
      expect(error.mock.calls).toEqual([[message(callback), original]]);
      expect(await client.send()).toBe(true);
      await flush();
      expect(error).toHaveBeenCalledTimes(1);
    });

for (const callback of ["subscribeOnline", "subscribeVisibility"] as const)
  it(`reports platform.${callback} failure and retains the startup timer fallback`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("notification adapter");
    const base = config();
    const clock = createManualClock();
    let attempts = 0;
    const client = create({
      ...base,
      platform: {
        ...base.platform,
        clock: clock.clock,
        [callback]: () => {
          throw original;
        },
      },
      transport: {
        ...base.transport,
        negotiate: async () => {
          attempts++;
          if (attempts === 1) return { protocol: "", capabilities: [] };
          return { protocol: "1.0", capabilities: [] };
        },
      },
    });
    await client.ready;
    expect(error.mock.calls).toEqual([
      [message(`platform.${callback}`), original],
    ]);
    await clock.advance(30000);
    expect(client.getSnapshot().protocol).toBe("1.0");
    expect(error).toHaveBeenCalledTimes(1);
  });

it("commits a draft between the host storage read's queued microtasks", async () => {
  const memory = createMemoryStorage();
  const order: string[] = [];
  let armed = false;
  const client = create(
    config({
      storage: {
        ...memory,
        get(key) {
          if (armed) {
            order.push("get");
            queueMicrotask(() => {
              order.push("tick-1");
              queueMicrotask(() => order.push("tick-2"));
            });
          }
          return Promise.resolve(memory.get(key));
        },
        compareAndSet(key, expected, value) {
          if (armed) order.push("compareAndSet");
          return memory.compareAndSet!(key, expected, value);
        },
      },
    }),
  );
  await client.ready;
  armed = true;
  await client.setDraft("stored");
  expect(order).toEqual(["get", "tick-1", "compareAndSet", "tick-2"]);
  expect(client.getSnapshot().draft).toBe("stored");
});

for (const callback of ["get", "set", "compareAndSet"] as const)
  it(`reports storage.${callback} once without poisoning subsequent writes`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const memory = createMemoryStorage();
    const original = new Error("storage adapter");
    let armed = false;
    const fail = () => {
      if (!armed) return;
      armed = false;
      throw original;
    };
    const storage =
      callback === "set"
        ? {
            get: memory.get,
            remove: memory.remove,
            set: (key: string, value: string) => {
              fail();
              return memory.set(key, value);
            },
          }
        : {
            ...memory,
            get: (key: string) => {
              if (callback === "get") fail();
              return memory.get(key);
            },
            compareAndSet: (
              key: string,
              expected: string | null,
              value: string,
            ) => {
              if (callback === "compareAndSet") fail();
              return memory.compareAndSet!(key, expected, value);
            },
          };
    const client = create(config({ storage }));
    await client.ready;
    armed = true;
    await client.setDraft("first");
    expect(client.getSnapshot().problem?.id).toBe("storage-write");
    expect(error.mock.calls).toEqual([
      [message(`storage.${callback}`), original],
    ]);
    await client.setDraft("second");
    expect(client.getSnapshot().draft).toBe("second");
    expect(error).toHaveBeenCalledTimes(1);
  });

it("reports each failed subscriber invocation even when it reuses an Error", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const client = create(config());
  await client.ready;
  const original = new Error("subscriber");
  const off = client.subscribe(() => {
    throw original;
  });
  expect(() => client.report({ code: "refused", id: "first" })).toThrow(
    original,
  );
  expect(() => client.report({ code: "refused", id: "second" })).toThrow(
    original,
  );
  off();
  expect(error.mock.calls).toEqual([
    [message("subscribe"), original],
    [message("subscribe"), original],
  ]);
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
});

it("keeps a successful read loaded when its subscriber throws, but reports a later read failure", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const cfg = config();
  const read = cfg.transport.read;
  let title = "initial";
  let failRead = false;
  const readError = new Error("read failed");
  cfg.transport.read = async (id, context) => {
    if (failRead) throw readError;
    return { ...(await read(id, context)), title };
  };
  const client = create(cfg);
  await client.ready;
  const original = new Error("read subscriber");
  const off = client.subscribe(() => {
    off();
    throw original;
  });
  const observed: string[] = [];
  client.subscribe(() =>
    observed.push(client.getSnapshot().conversation!.title),
  );
  title = "adopted";
  const result = await client.refresh();
  expect(result).toMatchObject({ kind: "loaded", conversation: { title } });
  expect(client.getSnapshot().conversation?.title).toBe(title);
  expect(client.getSnapshot().problem).toBeNull();
  expect(observed).toContain(title);
  expect(error.mock.calls).toEqual([[message("subscribe"), original]]);
  failRead = true;
  expect(await client.refresh()).toMatchObject({ kind: "unavailable" });
  expect(client.getSnapshot().conversation?.title).toBe(title);
  expect(client.getSnapshot().problem).toEqual({
    code: "unavailable",
    id: "conversation-read",
  });
  expect(error.mock.calls).toEqual([
    [message("subscribe"), original],
    [message("transport.read"), readError],
  ]);
  failRead = false;
  await client.refresh();
  expect(client.getSnapshot().problem).toBeNull();
});

it("keeps a read loaded when its persistence publication subscriber throws", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const storage = createMemoryStorage();
  let committing = false;
  const client = create({
    ...config(),
    storage: {
      ...storage,
      get(key) {
        committing = true;
        return storage.get(key);
      },
    },
  });
  await client.ready;
  committing = false;
  const original = new Error("read persistence subscriber");
  const off = client.subscribe(() => {
    if (!committing) return;
    off();
    throw original;
  });
  expect(await client.refresh()).toMatchObject({ kind: "loaded" });
  expect(client.getSnapshot().problem).toBeNull();
  expect(error.mock.calls).toEqual([[message("subscribe"), original]]);
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
});

it("publishes send acceptance before later reactions to the adapter promise", async () => {
  const cfg = config();
  const delivery = deferred<{ id: string }>();
  cfg.transport.send = vi.fn(() => delivery.promise);
  const client = create(cfg);
  await client.ready;
  await client.setDraft("queued");
  const sending = client.send();
  await vi.waitFor(() => expect(cfg.transport.send).toHaveBeenCalledOnce());
  let pendingAtSettlement = -1;
  const observed = delivery.promise.then(() => {
    pendingAtSettlement = client.getSnapshot().pending.length;
  });
  delivery.resolve({ id: "accepted" });
  await sending;
  await observed;
  expect(pendingAtSettlement).toBe(0);
});

it("adopts a read before later reactions to the adapter promise", async () => {
  const cfg = config();
  const client = create(cfg);
  await client.ready;
  const reading = deferred<Awaited<ReturnType<typeof cfg.transport.read>>>();
  cfg.transport.read = vi.fn(() => reading.promise);
  const refreshing = client.refresh();
  await vi.waitFor(() => expect(cfg.transport.read).toHaveBeenCalledOnce());
  let titleAtSettlement: string | undefined;
  const observed = reading.promise.then(() => {
    titleAtSettlement = client.getSnapshot().conversation?.title;
  });
  reading.resolve({
    protocol: "1.0",
    id: cfg.conversationId,
    title: "settled",
    messages: [],
  });
  await refreshing;
  await observed;
  expect(titleAtSettlement).toBe("settled");
});

for (const unavailable of [
  "absent",
  "missing method",
  "not callable",
  "throwing method",
] as const)
  it(`gives the caller the original error with console ${unavailable}`, async () => {
    const client = create(config());
    await client.ready;
    const original = new Error("subscriber");
    const off = client.subscribe(() => {
      off();
      throw original;
    });
    const sink = vi.fn(() => {
      throw new Error("console failed");
    });
    const hostConsole =
      unavailable === "absent"
        ? undefined
        : unavailable === "missing method"
          ? {}
          : { error: unavailable === "not callable" ? false : sink };
    let thrown: unknown;
    try {
      vi.stubGlobal("console", hostConsole);
      client.report({ code: "refused", id: "original" });
    } catch (error) {
      thrown = error;
    } finally {
      vi.unstubAllGlobals();
    }
    // A subscriber error propagates to the caller of the publication; a
    // broken diagnostic sink must not replace it.
    expect(thrown).toBe(original);
    if (unavailable === "throwing method") expect(sink).toHaveBeenCalledOnce();
    expect(client.getSnapshot().problem?.id).toBe("original");
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
  });

it("stays usable and raises no unhandled rejection when console.error throws while an asynchronous failure is reported", async () => {
  const unhandled: unknown[] = [];
  const collect = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", collect);
  const sink = vi.spyOn(console, "error").mockImplementation(() => {
    throw new Error("console failed");
  });
  const original = new Error("transport adapter");
  const base = config();
  let armed = false;
  const client = create({
    ...base,
    transport: {
      ...base.transport,
      send: (...args: Parameters<typeof base.transport.send>) => {
        if (!armed) return base.transport.send(...args);
        armed = false;
        return Promise.reject(original);
      },
    },
  });
  try {
    await client.ready;
    armed = true;
    await client.setDraft("message");
    await client.send();
    await flush();
    expect(sink).toHaveBeenCalledOnce();
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
    await flush();
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", collect);
  }
});

for (const callback of ["negotiate", "read", "subscribe", "send"] as const)
  for (const asynchronous of callback === "subscribe" ? [false] : [false, true])
    it(`reports ${asynchronous ? "async" : "sync"} transport.${callback} once and permits recovery`, async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const original = new Error("transport adapter");
      const base = config();
      let armed = callback !== "send";
      const fail = () => {
        if (!armed) return;
        armed = false;
        if (asynchronous) return Promise.reject(original);
        throw original;
      };
      const transport = {
        ...base.transport,
        negotiate: (...args: Parameters<typeof base.transport.negotiate>) =>
          callback === "negotiate" && armed
            ? fail()!
            : base.transport.negotiate(...args),
        read: (...args: Parameters<typeof base.transport.read>) =>
          callback === "read" && armed ? fail()! : base.transport.read(...args),
        send: (...args: Parameters<typeof base.transport.send>) =>
          callback === "send" && armed ? fail()! : base.transport.send(...args),
        subscribe: (...args: Parameters<typeof base.transport.subscribe>) => {
          if (callback === "subscribe" && armed) fail();
          return base.transport.subscribe(...args);
        },
      };
      const client = create({ ...base, transport });
      await client.ready;
      if (callback === "send") {
        armed = true;
        await client.setDraft("message");
        await client.send();
        await flush();
      }
      expect(error.mock.calls).toEqual([
        [message(`transport.${callback}`), original],
      ]);
      await client.refresh();
      await client.setDraft("usable");
      expect(client.getSnapshot().conversation?.id).toBe(base.conversationId);
      expect(client.getSnapshot().draft).toBe("usable");
      expect(error).toHaveBeenCalledTimes(1);
    });

for (const callback of ["load", "run", "list"] as const)
  it(`does not report a superseded flowSource.${callback} rejection and keeps the client usable`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("superseded flow adapter");
    const pending = deferred<never>();
    const invoked = vi.fn();
    let armed = true;
    const client = create(
      config({
        flowSource: {
          ...(callback === "load" && {
            load: () => {
              invoked();
              return pending.promise as Promise<Flow>;
            },
          }),
          list: () => {
            if (callback === "list" && armed) {
              armed = false;
              invoked();
              return pending.promise;
            }
            return [];
          },
          setFavourite: () => {},
          run: () => {
            if (callback === "run" && armed) {
              armed = false;
              invoked();
              return pending.promise;
            }
            return { conversationId: "conversation-a" };
          },
        },
      }),
    );
    await client.ready;
    const action =
      callback === "list" ? client.loadFlows() : client.runFlow("flow-a", {});
    await vi.waitFor(() => expect(invoked).toHaveBeenCalledTimes(1));
    if (callback === "list") await client.loadFlows();
    else await client.switchConversation("conversation-b");
    pending.reject(original);
    await expect(action).resolves.toBeUndefined();
    expect(error).not.toHaveBeenCalled();
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
  });

it("reports a failed flow reload without failing the favourite write", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("flow list");
  let armed = true;
  const client = create(
    config({
      flowSource: {
        list: () => {
          if (armed) {
            armed = false;
            throw original;
          }
          return [];
        },
        setFavourite: () => {},
        run: () => ({ conversationId: "conversation-a" }),
      },
    }),
  );
  await client.ready;
  await expect(client.setFavourite("flow-a", true)).resolves.toBeUndefined();
  expect(client.getSnapshot().flowsLoad).toBe("failed");
  expect(error.mock.calls).toEqual([[message("flowSource.list"), original]]);
  await client.loadFlows();
  expect(client.getSnapshot().flowsLoad).toBe("done");
});

for (const callback of ["read", "request", "stepUp", "onRecord"] as const)
  it(`reports plans.${callback} once through the public client and preserves recovery`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("plan adapter");
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    if (callback === "stepUp" && record.plan.kind === "immediate")
      record.plan.steps[0]!.stepUp = true;
    let armed = true;
    const fail = () => {
      if (armed) {
        armed = false;
        throw original;
      }
    };
    const client = create(
      config({
        plans: {
          read: async () => {
            if (callback === "read") fail();
            return record;
          },
          request: async () => {
            if (callback === "request") fail();
            record.state = "completed";
            record.outcomes = [
              { stepId: "step-a", status: 200, attributed: true },
            ];
          },
          heartbeat: async () => {},
          stepUp: async () => {
            if (callback === "stepUp") fail();
            return "code";
          },
          onRecord: () => {
            if (callback === "onRecord") fail();
          },
        },
      }),
    );
    await client.ready;
    client.setPlan(record);
    await client.runPlan(record.id, "plan-digest");
    expect(error.mock.calls).toEqual([
      [message(`plans.${callback}`), original],
    ]);
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
    expect(error).toHaveBeenCalledTimes(1);
  });

// One rule for a callback the core awaits: its failure is reported once,
// unless the work it belongs to was already cancelled when the failure arrived.
for (const callback of ["stepUp", "request", "heartbeat"] as const)
  it(`does not report a plans.${callback} rejection that arrives after dispose`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    if (record.plan.kind === "immediate") record.plan.steps[0]!.stepUp = true;
    const late = deferred<never>();
    const started = vi.fn();
    const client = create(
      config({
        plans: {
          read: async () => record,
          request: () => {
            if (callback !== "request") return Promise.resolve();
            started();
            return late.promise;
          },
          heartbeat: () => {
            if (callback !== "heartbeat") return Promise.resolve();
            started();
            return late.promise;
          },
          stepUp: () => {
            if (callback !== "stepUp") return Promise.resolve("code");
            started();
            return late.promise;
          },
        },
      }),
    );
    await client.ready;
    client.setPlan(record);
    const run = client.runPlan(record.id, "plan-digest");
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    client.dispose();
    late.reject(new Error("late"));
    await run.catch(() => undefined);
    await flush();
    expect(error).not.toHaveBeenCalled();
  });

it("does not report a flowSource.run rejection that arrives after dispose", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const late = deferred<never>();
  const started = vi.fn();
  const client = create(
    config({
      flowSource: {
        list: () => [],
        setFavourite: () => {},
        run: () => {
          started();
          return late.promise;
        },
      },
    }),
  );
  await client.ready;
  const run = client.runFlow("flow-a", {});
  await vi.waitFor(() => expect(started).toHaveBeenCalled());
  client.dispose();
  late.reject(new Error("late"));
  await run.catch(() => undefined);
  await flush();
  expect(error).not.toHaveBeenCalled();
});

it("does not report a transport.readPage rejection that arrives after dispose", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const cfg = config();
  const entry = (id: string) => ({
    id,
    role: "assistant",
    content: id,
    blocks: [],
    createdAt: 1,
  });
  const outline = ["old", "latest"].map((id) => ({
    id,
    role: "assistant",
    text: id,
    revision: "1",
  }));
  const asked = vi.fn();
  cfg.transport.readPage = (async (
    _id: string,
    input: { cursor?: string; signal: AbortSignal },
  ) => {
    if (!input.cursor)
      return {
        conversation: {
          protocol: "1.0",
          id: "conversation-a",
          title: "Chat",
          messages: [entry("latest")],
        },
        snapshotId: "snapshot-a",
        olderCursor: "older-cursor",
        outline,
        heldClientMessageIds: [],
      };
    asked();
    return new Promise((_resolve, reject) =>
      input.signal.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      ),
    );
  }) as never;
  const client = create(cfg);
  await client.ready;
  const older = client.loadOlder();
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  client.dispose();
  await older.catch(() => undefined);
  await flush();
  expect(error).not.toHaveBeenCalled();
});

it("reports a failing plans.retryUndo once, and none after dispose", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("undo failed");
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  const late = deferred<PlanRecord>();
  let mode: "fail" | "late" = "fail";
  const client = create(
    config({
      plans: {
        read: async () => record,
        request: async () => {},
        heartbeat: async () => {},
        retryUndo: () => {
          if (mode === "fail") return Promise.reject(original);
          return late.promise;
        },
      },
    }),
  );
  await client.ready;
  client.setPlan(record);
  await client.retryUndo().catch(() => undefined);
  await flush();
  expect(error.mock.calls).toEqual([[message("plans.retryUndo"), original]]);
  error.mockClear();
  mode = "late";
  const pending = client.retryUndo().catch(() => undefined);
  await flush();
  client.dispose();
  late.reject(new Error("late"));
  await pending;
  await flush();
  expect(error).not.toHaveBeenCalled();
});

it("reports a failing flowSource.setFavourite once, and none after dispose", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("favourite failed");
  const late = deferred<void>();
  let mode: "fail" | "late" = "fail";
  const client = create(
    config({
      flowSource: {
        list: () => [],
        run: () => ({ conversationId: "conversation-a" }),
        setFavourite: () => {
          if (mode === "fail") return Promise.reject(original);
          return late.promise;
        },
      },
    }),
  );
  await client.ready;
  await client.setFavourite("flow-a", true).catch(() => undefined);
  await flush();
  expect(error.mock.calls).toEqual([
    [message("flowSource.setFavourite"), original],
  ]);
  error.mockClear();
  mode = "late";
  const pending = client.setFavourite("flow-a", true).catch(() => undefined);
  await flush();
  client.dispose();
  late.reject(new Error("late"));
  await pending;
  await flush();
  expect(error).not.toHaveBeenCalled();
});

it("reports plans.heartbeat once and permits a later plan run", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("heartbeat failed");
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  const heartbeat = vi.fn(async () => {}).mockRejectedValueOnce(original);
  const request = vi.fn(async () => {
    record.state = "completed";
    record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
  });
  const client = create(
    config({
      plans: {
        read: async () => record,
        request,
        heartbeat,
      },
    }),
  );
  await client.ready;
  client.setPlan(record);
  await client.runPlan(record.id, "plan-digest");
  expect(heartbeat).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(error.mock.calls).toEqual([[message("plans.heartbeat"), original]]);
  await client.runPlan(record.id, "plan-digest");
  expect(heartbeat).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledOnce();
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
  expect(error).toHaveBeenCalledOnce();
});

it("does not report a plans.request rejection caused by retiring the run", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  const started = deferred<void>();
  const client = create(
    config({
      plans: {
        read: async () => record,
        heartbeat: async () => {},
        // A host that honours the run's cancellation rejects when stopped.
        request: (_request, context) =>
          new Promise<void>((_resolve, reject) => {
            started.resolve();
            context.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("aborted", "AbortError")),
              { once: true },
            );
          }),
      },
    }),
  );
  await client.ready;
  client.setPlan(record);
  const run = client.runPlan(record.id, "plan-digest");
  await started.promise;
  client.dispose();
  await run;
  expect(error).not.toHaveBeenCalled();
});

it("does not report a plans.heartbeat rejection that arrives after the run was retired", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  const started = deferred<void>();
  const beat = deferred<void>();
  const request = vi.fn(async () => {});
  const client = create(
    config({
      plans: {
        read: async () => record,
        request,
        heartbeat: () => {
          started.resolve();
          return beat.promise;
        },
      },
    }),
  );
  await client.ready;
  client.setPlan(record);
  const run = client.runPlan(record.id, "plan-digest");
  await started.promise;
  client.dispose();
  beat.reject(new Error("connection closed"));
  await run;
  expect(request).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});

for (const callback of [
  "reads.request",
  "reads.planning.request",
  "reads.planning.template",
] as const)
  it(`reports ${callback} once and answers a later read`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("read callback failed");
    let armed = true;
    const fail = (name: string) => {
      if (name === callback && armed) {
        armed = false;
        throw original;
      }
    };
    const request = vi.fn(async () => {
      fail("reads.request");
      return { title: "Safe" };
    });
    const template = vi.fn(() => {
      fail("reads.planning.template");
      return samples.ReadTemplate as ReadTemplate;
    });
    const planningRequest = vi.fn(async () => {
      fail("reads.planning.request");
      return { rows: { a: { title: "Safe" } }, versions: { a: "v1" } };
    });
    const cfg = config();
    cfg.reads = {
      manifest: [samples.ManifestEntry as ManifestEntry],
      request,
      planning: { template, request: planningRequest },
    };
    let receive!: (event: TransportEvent) => void;
    const replies: Reply[] = [];
    cfg.transport.subscribe = (_id, listener) => {
      receive = listener;
      return () => {};
    };
    cfg.transport.send = async (reply) => {
      replies.push(reply);
      return { id: reply.clientReplyId };
    };
    const client = create(cfg);
    await client.ready;
    const deliver = (sequence: number) =>
      receive({
        type: "frame",
        frame:
          callback === "reads.request"
            ? {
                type: "tool.call",
                protocol: "1.0",
                sequence,
                call: {
                  ...samples.ToolCall,
                  id: `call-${sequence}`,
                } as ToolCall,
              }
            : {
                type: "planning-read",
                protocol: "1.0",
                sequence,
                planId: "plan-a",
                stepId: `step-${sequence}`,
                template: samples.ReadTemplate as ReadTemplate,
              },
      });
    deliver(1);
    await vi.waitFor(() =>
      expect(error.mock.calls).toEqual([[message(callback), original]]),
    );
    expect(
      callback === "reads.request"
        ? request
        : callback === "reads.planning.request"
          ? planningRequest
          : template,
    ).toHaveBeenCalledOnce();
    await flush();
    deliver(2);
    await vi.waitFor(() =>
      expect(
        replies.find((reply) =>
          callback === "reads.request"
            ? reply.kind === "tool-result" && reply.callId === "call-2"
            : reply.kind === "plan.values" &&
              reply.steps.some((step) => step.stepId === "step-2"),
        ),
      ).toMatchObject(
        callback === "reads.request"
          ? { result: { title: "Safe" } }
          : { steps: [{ stepId: "step-2", rows: { a: { title: "Safe" } } }] },
      ),
    );
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
    expect(error).toHaveBeenCalledOnce();
  });

it("logs a storage hydration failure once and permits later writes", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const memory = createMemoryStorage();
  const original = new Error("hydration");
  let armed = true;
  const client = create(
    config({
      storage: {
        ...memory,
        get: (key) => {
          if (armed) {
            armed = false;
            throw original;
          }
          return memory.get(key);
        },
      },
    }),
  );
  await client.ready;
  expect(error.mock.calls).toEqual([[message("storage.get"), original]]);
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
});

for (const held of [true, false])
  it(`keeps a form-fill read loaded when a subscriber throws ${held ? "as held frames are released" : "with no frame held"}`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("snapshot subscriber");
    const gate = deferred<void>();
    let receive!: (event: TransportEvent) => void;
    const cfg = config();
    cfg.reads = {
      manifest: [samples.ManifestEntry as ManifestEntry],
      request: async () => ({}),
    };
    cfg.transport.subscribe = (_id, listener) => {
      receive = listener;
      return () => {};
    };
    cfg.transport.read = async (id) => {
      await gate.promise;
      return {
        protocol: "1.0",
        id,
        title: "Form",
        messages: [],
        mode: "form-fill",
      } as Awaited<ReturnType<typeof cfg.transport.read>>;
    };
    const client = create(cfg);
    await vi.waitFor(() => expect(receive).toBeDefined());
    if (held)
      receive({
        type: "frame",
        frame: {
          type: "tool.call",
          protocol: "1.0",
          sequence: 1,
          call: samples.ToolCall as ToolCall,
        },
      });
    let throwOnce = true;
    const notified: (string | undefined)[] = [];
    client.subscribe(() => {
      notified.push(client.getSnapshot().problem?.id);
      if (!throwOnce || client.getSnapshot().problem?.id !== "form-tools")
        return;
      throwOnce = false;
      throw original;
    });
    gate.resolve();
    await client.ready;
    await flush();
    const snapshot = client.getSnapshot();
    expect(snapshot.conversation?.id).toBe(cfg.conversationId);
    expect(snapshot.problem?.id).toBe(held ? "form-tools" : undefined);
    expect(notified).not.toContain("conversation-read");
    // The read's persistence publication still ran after the held frame.
    expect(notified.at(-1)).toBe(held ? "form-tools" : undefined);
    expect(notified.filter((id) => id === "form-tools")).toHaveLength(
      held ? 2 : 0,
    );
    expect(error.mock.calls).toEqual(
      held ? [[message("subscribe"), original]] : [],
    );
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
  });

// Only frames that carry the host's tools or plans are held until the mode is
// known, so every kind that can be held is released under containment.
for (const type of [
  "tool.call",
  "planning-read",
  "plan.draft",
  "plan.final",
  "plan.step",
] as const)
  it(`contains a throwing subscriber as a held ${type} frame is refused in a form-fill read`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("snapshot subscriber");
    const gate = deferred<void>();
    let receive!: (event: TransportEvent) => void;
    const cfg = config();
    cfg.transport.subscribe = (_id, listener) => {
      receive = listener;
      return () => {};
    };
    cfg.transport.read = async (id) => {
      await gate.promise;
      return {
        protocol: "1.0",
        id,
        title: "Form",
        messages: [],
        mode: "form-fill",
      } as Awaited<ReturnType<typeof cfg.transport.read>>;
    };
    const client = create(cfg);
    await vi.waitFor(() => expect(receive).toBeDefined());
    receive({
      type: "frame",
      frame: { type, protocol: "1.0", sequence: 1 } as never,
    });
    let throwOnce = true;
    client.subscribe(() => {
      if (!throwOnce || client.getSnapshot().problem?.id !== "form-tools")
        return;
      throwOnce = false;
      throw original;
    });
    gate.resolve();
    await client.ready;
    await flush();
    expect(client.getSnapshot().conversation?.id).toBe(cfg.conversationId);
    expect(client.getSnapshot().problem?.id).toBe("form-tools");
    expect(error.mock.calls).toEqual([[message("subscribe"), original]]);
  });

it("still reports conversation-read when a form-fill read really fails while a frame is held", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const gate = deferred<void>();
  let receive!: (event: TransportEvent) => void;
  const cfg = config();
  cfg.reads = {
    manifest: [samples.ManifestEntry as ManifestEntry],
    request: async () => ({}),
  };
  cfg.transport.subscribe = (_id, listener) => {
    receive = listener;
    return () => {};
  };
  cfg.transport.read = async () => {
    await gate.promise;
    throw new Error("read failed");
  };
  const client = create(cfg);
  await vi.waitFor(() => expect(receive).toBeDefined());
  receive({
    type: "frame",
    frame: {
      type: "tool.call",
      protocol: "1.0",
      sequence: 1,
      call: samples.ToolCall as ToolCall,
    },
  });
  gate.resolve();
  await client.ready;
  await flush();
  expect(client.getSnapshot().problem?.id).toBe("conversation-read");
  expect(client.getSnapshot().conversation).toBeNull();
});

it("reads and calls an awaited then getter once without changing its result", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  let reads = 0;
  let calls = 0;
  const cfg = config();
  const send = vi.spyOn(cfg.transport, "send");
  cfg.beforeSend = (reply) =>
    ({
      get then() {
        reads++;
        if (reads > 1) throw new Error("then read twice");
        return (resolve: (value: Reply) => void) => {
          calls++;
          resolve(reply);
        };
      },
    }) as never;
  const client = create(cfg);
  await client.ready;
  await client.setDraft("message");
  expect(await client.send()).toBe(true);
  await flush();
  expect(reads).toBe(1);
  expect(calls).toBe(1);
  expect(send).toHaveBeenCalledOnce();
  expect(error).not.toHaveBeenCalled();
});

it("reports a throwing awaited then getter once and rejects with its value", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("then getter failed");
  let reads = 0;
  const result = awaitedCallback(
    "beforeSend",
    () => ({
      get then(): never {
        reads++;
        throw original;
      },
    }),
    () => NOT_CANCELLED,
  );
  await expect(result).rejects.toBe(original);
  expect(reads).toBe(1);
  expect(error.mock.calls).toEqual([[message("beforeSend"), original]]);
});

for (const awaited of [false, true])
  for (const rejected of [false, true])
    it(`${awaited ? "awaits" : "only calls"} a cross-realm Promise that ${rejected ? "rejects" : "resolves"}`, async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const original = new Error("cross-realm rejection");
      const value = { delivered: true };
      const promise = runInNewContext(
        rejected ? "Promise.reject(original)" : "Promise.resolve(value)",
        { original, value },
      ) as Promise<typeof value>;
      expect(promise instanceof Promise).toBe(false);
      const result = awaited
        ? awaitedCallback(
            "beforeSend",
            () => promise,
            () => NOT_CANCELLED,
          )
        : hostCallback("subscribe", () => promise);
      if (!awaited) expect(result).toBe(promise);
      if (rejected) await expect(result).rejects.toBe(original);
      else await expect(result).resolves.toBe(value);
      await flush();
      expect(error.mock.calls).toEqual(
        rejected
          ? [[message(awaited ? "beforeSend" : "subscribe"), original]]
          : [],
      );
    });

for (const rejected of [false, true])
  it(`does not start an only-called Promise subclass's own then when it ${rejected ? "rejects" : "resolves"}`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("subclass rejection");
    let started = 0;
    class WorkPromise extends Promise<void> {
      override then<TResult1 = void, TResult2 = never>(
        fulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
        rejected?:
          ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        started++;
        return super.then(fulfilled, rejected);
      }
    }
    const promise = new WorkPromise((resolve, reject) => {
      if (rejected) reject(original);
      else resolve();
    });
    const result = hostCallback("subscribe", () => promise);
    expect(result).toBe(promise);
    await new Promise<void>((resolve) => {
      Promise.prototype.then.call(
        result,
        () => resolve(),
        () => resolve(),
      );
    });
    expect(started).toBe(0);
    expect(error.mock.calls).toEqual(
      rejected ? [[message("subscribe"), original]] : [],
    );
  });

it("ignores an observation failure without reporting or replacing the return value", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  class UnobservablePromise extends Promise<void> {
    static get [Symbol.species](): PromiseConstructor {
      throw new Error("observer construction failed");
    }
  }
  const promise = new UnobservablePromise((resolve) => resolve());
  expect(hostCallback("subscribe", () => promise)).toBe(promise);
  expect(error).not.toHaveBeenCalled();
});

for (const promised of [false, true])
  it(`preserves the await boundary for a ${promised ? "native Promise" : "synchronous value"}`, async () => {
    const order: string[] = [];
    const value = { delivered: true };
    const returned = promised ? Promise.resolve(value) : value;
    const work = (async () => {
      const result = await awaitedCallback(
        "beforeSend",
        () => {
          queueMicrotask(() => {
            order.push("tick-1");
            queueMicrotask(() => order.push("tick-2"));
          });
          return returned;
        },
        () => NOT_CANCELLED,
      );
      expect(result).toBe(value);
      order.push("resumed");
    })();
    order.push("caller");
    await work;
    expect(order).toEqual(["caller", "tick-1", "resumed", "tick-2"]);
  });

it("does not read or call an only-called ordinary thenable", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const then = vi.fn();
  const read = vi.fn(() => then);
  const thenable = {
    get then() {
      return read();
    },
  };
  expect(hostCallback("subscribe", () => thenable)).toBe(thenable);
  expect(read).not.toHaveBeenCalled();
  expect(then).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});

it("keeps an awaited callback's synchronous throw synchronous", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("synchronous host failure");
  expect(() =>
    awaitedCallback(
      "beforeSend",
      () => {
        throw original;
      },
      () => NOT_CANCELLED,
    ),
  ).toThrow(original);
  expect(error.mock.calls).toEqual([[message("beforeSend"), original]]);
});

// A callback the core awaits is reported on rejection whatever kind of
// thenable it returns; its `then` still runs once.
it("reports a rejecting thenable that is not a native Promise from an awaited callback", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("thenable adapter");
  let started = 0;
  const thenable = {
    then(_resolve: unknown, reject: (reason: unknown) => void) {
      started++;
      reject(original);
    },
  };
  const cfg = config();
  cfg.transport.send = (() => thenable) as never;
  const client = create(cfg);
  await client.ready;
  await client.setDraft("message");
  await client.send();
  await flush();
  expect(started).toBe(1);
  expect(error.mock.calls).toEqual([[message("transport.send"), original]]);
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
});

it("reports a rejecting thenable that plans.stepUp returns", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("thenable step-up");
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  if (record.plan.kind === "immediate") record.plan.steps[0]!.stepUp = true;
  const client = create(
    config({
      plans: {
        read: async () => record,
        request: async () => {},
        heartbeat: async () => {},
        stepUp: (() => ({
          then: (_resolve: unknown, reject: (reason: unknown) => void) =>
            reject(original),
        })) as never,
      },
    }),
  );
  await client.ready;
  client.setPlan(record);
  await client.runPlan(record.id, "plan-digest");
  await flush();
  expect(error.mock.calls).toEqual([[message("plans.stepUp"), original]]);
});

// A callback the core only calls is observed only when it returns a native
// Promise: another thenable is left alone, so its `then` is never called.
it("does not observe a rejecting thenable that a callback the core only calls returns", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  let started = 0;
  const cfg = config();
  cfg.platform = {
    ...cfg.platform,
    ids: (() => ({
      then() {
        started++;
      },
    })) as never,
  };
  const client = create(cfg);
  await client.ready;
  void client.flowRunId?.();
  await flush();
  expect(started).toBe(0);
  expect(error).not.toHaveBeenCalled();
});

it("observes a rejecting Promise that platform.ids returns", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("ids rejection");
  const cfg = config();
  cfg.platform = {
    ...cfg.platform,
    ids: () => Promise.reject(original) as unknown as string,
  };
  const client = create(cfg);
  await client.ready;
  void client.flowRunId?.();
  await flush();
  expect(error.mock.calls).toEqual([[message("platform.ids"), original]]);
});

it("reports a timer failure contained while hydration starts", async () => {
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("timer unavailable");
  const cfg = config();
  const clock = createManualClock();
  const schedule = vi.fn(clock.clock.setTimeout).mockImplementationOnce(() => {
    throw original;
  });
  cfg.platform = {
    ...cfg.platform,
    clock: { ...clock.clock, setTimeout: schedule },
  };
  const client = create(cfg);
  await client.ready;
  expect(client.getSnapshot().conversation?.id).toBe("conversation-a");
  expect(diagnostic.mock.calls).toEqual([
    [message("platform.clock.setTimeout"), original],
  ]);
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
});

for (const callback of ["setTimeout", "clearTimeout"] as const)
  it(`reports platform.clock.${callback} without replacing its error`, async () => {
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("timer failure");
    const cfg = config();
    const clock = createManualClock();
    cfg.platform = { ...cfg.platform, clock: clock.clock };
    cfg.transport.negotiate = async () => ({
      protocol: "1.0",
      capabilities: ["client-message-ids"],
    });
    cfg.transport.read = async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [],
      replyStatus: "expected",
      replyExpectedId: "episode-a",
      replyOverdueFor: "episode-a",
      replyOverdueAt: 10000,
    });
    const client = create(cfg);
    await client.ready;
    expect(clock.pending()).toBeGreaterThan(0);
    const method = vi
      .spyOn(clock.clock, callback)
      .mockImplementationOnce(() => {
        throw original;
      });
    expect(() => client.report({ code: "refused", id: "timer" })).toThrow(
      original,
    );
    method.mockRestore();
    expect(diagnostic.mock.calls).toEqual([
      [message(`platform.clock.${callback}`), original],
    ]);
    expect(client.clock).toBe(clock.clock);
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
  });

it("reports a failing platform.clock.now once and leaves the client usable", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("clock failure");
  let armed = false;
  const cfg = config();
  cfg.platform = {
    ...cfg.platform,
    clock: {
      ...cfg.platform.clock,
      now: () => {
        if (armed) throw original;
        return 100;
      },
    },
  };
  const client = create(cfg);
  await client.ready;
  armed = true;
  let thrown: unknown;
  try {
    client.report({ code: "refused", id: "clock" });
  } catch (caught) {
    thrown = caught;
  }
  armed = false;
  expect(thrown).toBe(original);
  expect(error.mock.calls).toEqual([[message("platform.clock.now"), original]]);
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
});

for (const callback of ["online", "visibility"] as const)
  it(`reports a failing platform.${callback} read on a platform change once`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error(`${callback} failure`);
    let armed = false;
    let changed!: (available: boolean) => void;
    const clock = createManualClock();
    const cfg = config();
    cfg.platform = {
      ...cfg.platform,
      clock: clock.clock,
      online: () => {
        if (armed && callback === "online") throw original;
        return true;
      },
      visibility: () => {
        if (armed && callback === "visibility") throw original;
        return true;
      },
      subscribeVisibility: (listener) => {
        changed = listener;
        return () => {};
      },
    };
    // Negotiation fails, so startup waits for a retry the platform change
    // would hasten.
    cfg.transport.negotiate = async () => {
      throw new Error("unavailable");
    };
    const client = create(cfg);
    await client.ready;
    await flush();
    armed = true;
    let thrown: unknown;
    try {
      changed(true);
    } catch (caught) {
      thrown = caught;
    }
    armed = false;
    expect(thrown).toBe(original);
    expect(
      error.mock.calls.filter(
        ([name]) => name === message(`platform.${callback}`),
      ),
    ).toEqual([[message(`platform.${callback}`), original]]);
    await client.setDraft("usable");
    expect(client.getSnapshot().draft).toBe("usable");
  });

it("reports a throwing formSession.receive once while the read of a form-fill conversation fails as before", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("form session failure");
  const receive = vi.fn(() => {
    throw original;
  });
  const cfg = config();
  cfg.formSession = {
    getSnapshot: () => ({ fields: [] }),
    subscribe: () => () => {},
    receive,
    dispose: () => {},
  } as unknown as NonNullable<ClientConfig["formSession"]>;
  cfg.transport.read = async (id) =>
    ({
      protocol: "1.0",
      id,
      title: "Form",
      mode: "form-fill",
      messages: [
        {
          ...samples.Message,
          blocks: [samples.BlockFormFill],
        },
      ],
    }) as Awaited<ReturnType<typeof cfg.transport.read>>;
  const client = create(cfg);
  await client.ready;
  await flush();
  expect(receive).toHaveBeenCalledOnce();
  expect(error.mock.calls).toEqual([
    [message("formSession.receive"), original],
  ]);
  await client.setDraft("usable");
  expect(client.getSnapshot().draft).toBe("usable");
});

it("reports a failing plans.resume once and permits recovery", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("resume failure");
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  let armed = true;
  const resume = vi.fn(async () => {
    if (armed) {
      armed = false;
      throw original;
    }
    return record;
  });
  const client = create(
    config({
      plans: {
        read: async () => record,
        request: async () => {},
        heartbeat: async () => {},
        resume,
      },
    }),
  );
  await client.ready;
  client.setPlan(record);
  await client.resumePlan();
  expect(resume).toHaveBeenCalledOnce();
  expect(error.mock.calls).toEqual([[message("plans.resume"), original]]);
  await client.resumePlan();
  expect(resume).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledOnce();
});
