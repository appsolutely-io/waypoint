import { it, expect, describe, vi } from "vitest";
import {
  createWaypointClient,
  createMemoryStorage,
} from "../../src/core/client";
import { config, createManualClock, deferred, flush } from "../support/client";

for (const mode of ["none", "failed"] as const) {
  describe(`conversation retention with ${mode} storage`, () => {
    function fixture() {
      const memory = createMemoryStorage();
      let broken = mode === "failed";
      const storage =
        mode === "none"
          ? undefined
          : {
              ...memory,
              compareAndSet: async (
                key: string,
                expected: string | null,
                value: string,
              ) => {
                if (broken) throw new Error("Synthetic write failure");
                return memory.compareAndSet!(key, expected, value);
              },
            };
      return {
        storage,
        memory,
        fail: (value: boolean) => {
          broken = value;
        },
      };
    }
    it("retains each draft, failed-write notice and an explicit clear", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const client = createWaypointClient(
        config({ storage: fixture().storage }),
      );
      try {
        await client.ready;
        await client.setDraft("First draft");
        await client.switchConversation("other");
        await client.setDraft("Other draft");
        await client.switchConversation("conversation-a");
        expect(client.getSnapshot().draft).toBe("First draft");
        expect(client.getSnapshot().problem?.id).toBe(
          mode === "failed" ? "storage-write" : undefined,
        );
        await client.setDraft("");
        await client.switchConversation("other");
        expect(client.getSnapshot().draft).toBe("Other draft");
        await client.switchConversation("conversation-a");
        expect(client.getSnapshot().draft).toBe("");
      } finally {
        client.dispose();
        error.mockRestore();
      }
    });
    for (const stage of ["queued", "failed", "in-flight"] as const) {
      it(`retains a ${stage} message without automatically resending`, async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const f = fixture();
        f.fail(false);
        const held = new Promise<{ id: string }>(() => {});
        const send = vi.fn(async () => {
          if (stage === "failed") throw { code: "refused" };
          return held;
        });
        const base = config({ storage: f.storage });
        const client = createWaypointClient({
          ...base,
          transport: { ...base.transport, send },
        });
        try {
          await client.ready;
          await client.setDraft("Unsent message");
          if (stage === "queued") f.fail(true);
          await client.send();
          if (stage !== "queued") await flush();
          const row = client.getSnapshot().pending[0]!;
          expect(row.content).toBe("Unsent message");
          if (stage === "failed") expect(row.failure?.code).toBe("refused");
          f.fail(true);
          await client.setDraft("New input");
          const calls = send.mock.calls.length;
          await client.switchConversation("other");
          await client.setDraft("Other input");
          await client.switchConversation("conversation-a");
          await flush();
          expect(client.getSnapshot().draft).toBe("New input");
          expect(client.getSnapshot().pending).toHaveLength(1);
          expect(client.getSnapshot().pending[0]).toMatchObject({
            id: row.id,
            content: row.content,
          });
          if (stage === "in-flight")
            expect(client.getSnapshot().pending[0]?.failure?.code).toBe(
              "in-doubt",
            );
          expect(send).toHaveBeenCalledTimes(calls);
        } finally {
          client.dispose();
          error.mockRestore();
        }
      });
    }
    it("keeps unsettled rows in two conversations separate", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const base = config({ storage: fixture().storage });
      const client = createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          send: async () => {
            throw { code: "refused" };
          },
        },
      });
      try {
        await client.ready;
        await client.setDraft("First row");
        await client.send();
        await flush();
        await client.switchConversation("other");
        await client.setDraft("Second row");
        await client.send();
        await flush();
        await client.switchConversation("conversation-a");
        expect(client.getSnapshot().pending.map((row) => row.content)).toEqual([
          "First row",
        ]);
        await client.switchConversation("other");
        expect(client.getSnapshot().pending.map((row) => row.content)).toEqual([
          "Second row",
        ]);
      } finally {
        client.dispose();
        error.mockRestore();
      }
    });
    it("drops a retained row acknowledged by the next conversation read", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const base = config({ storage: fixture().storage });
      let acknowledged: string | undefined;
      const client = createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          send: async () => {
            throw { code: "refused" };
          },
          read: async (id) => ({
            protocol: "1.0",
            id,
            title: "Chat",
            messages:
              id === "conversation-a" && acknowledged
                ? [
                    {
                      id: "stored-message",
                      role: "user",
                      content: "Received",
                      clientMessageId: acknowledged,
                      blocks: [],
                      createdAt: 1,
                    },
                  ]
                : [],
          }),
        },
      });
      try {
        await client.ready;
        await client.setDraft("Received");
        await client.send();
        await flush();
        const row = client.getSnapshot().pending[0]!;
        await client.switchConversation("other");
        acknowledged = row.id;
        await client.switchConversation("conversation-a");
        expect(client.getSnapshot().pending).toEqual([]);
      } finally {
        client.dispose();
        error.mockRestore();
      }
    });
  });
}
it.each(["local", "foreign"])(
  "adopts a newer foreign draft over a retained %s base",
  async (baseWriter) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const memory = createMemoryStorage();
    let broken = false;
    const storage = {
      ...memory,
      compareAndSet: async (
        key: string,
        expected: string | null,
        value: string,
      ) => {
        if (broken) throw new Error("Synthetic write failure");
        return memory.compareAndSet!(key, expected, value);
      },
    };
    const client = createWaypointClient(config({ storage }));
    const other = createWaypointClient(config({ storage: memory }));
    try {
      await Promise.all([client.ready, other.ready]);
      await (baseWriter === "local" ? client : other).setDraft("Saved");
      await client.switchConversation("other");
      await client.switchConversation("conversation-a");
      broken = true;
      await client.setDraft("Unwritten local");
      await client.switchConversation("other");
      await other.setDraft("Newer foreign");
      broken = false;
      await client.switchConversation("conversation-a");
      expect(client.getSnapshot().draft).toBe("Newer foreign");
      const reload = createWaypointClient(config({ storage: memory }));
      try {
        await reload.ready;
        expect(reload.getSnapshot().draft).toBe("Newer foreign");
      } finally {
        reload.dispose();
      }
    } finally {
      client.dispose();
      other.dispose();
      error.mockRestore();
    }
  },
);
it("preserves restored attachment requirements while an unsaved draft is retained", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const memory = createMemoryStorage();
  await memory.set(
    JSON.stringify(["waypoint", "account-a", "conversation-a"]),
    JSON.stringify({
      revision: 1,
      draftRevision: 1,
      draftWriter: "seed",
      draft: "",
      draftAttachmentSources: [],
      pending: [],
      restored: [{ id: "restored", content: "Original", files: ["file.txt"] }],
    }),
  );
  const client = createWaypointClient(
    config({
      storage: {
        ...memory,
        compareAndSet: async () => {
          throw new Error("Synthetic write failure");
        },
      },
    }),
  );
  try {
    await client.ready;
    await client.editRestored("restored");
    await client.switchConversation("other");
    await client.switchConversation("conversation-a");
    expect(client.getSnapshot().draft).toBe("Original");
    expect(client.getSnapshot().draftAttachmentsUnavailable).toBe(true);
    await client.discardRestored("restored");
    await client.switchConversation("other");
    await client.switchConversation("conversation-a");
    expect(client.getSnapshot().draft).toBe("Original");
    expect(client.getSnapshot().draftAttachmentsUnavailable).toBe(false);
  } finally {
    client.dispose();
    error.mockRestore();
  }
});
it("shows retained input before hydration and keeps newer typing over a late read", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const memory = createMemoryStorage();
  const gate = deferred<void>();
  let broken = false;
  let hold = false;
  const storage = {
    ...memory,
    get: async (key: string) => {
      const value = await memory.get(key);
      if (
        hold &&
        key === JSON.stringify(["waypoint", "account-a", "conversation-a"])
      ) {
        hold = false;
        await gate.promise;
      }
      return value;
    },
    compareAndSet: async (
      key: string,
      expected: string | null,
      value: string,
    ) => {
      if (broken) throw new Error("Synthetic write failure");
      return memory.compareAndSet!(key, expected, value);
    },
  };
  const client = createWaypointClient(config({ storage }));
  try {
    await client.ready;
    await client.setDraft("Saved");
    broken = true;
    await client.setDraft("Retained");
    await client.switchConversation("other");
    hold = true;
    const returning = client.switchConversation("conversation-a");
    await flush();
    expect(client.getSnapshot().draft).toBe("Retained");
    broken = false;
    await client.setDraft("Typed during hydration");
    gate.resolve();
    await returning;
    expect(client.getSnapshot().draft).toBe("Typed during hydration");
  } finally {
    gate.resolve();
    client.dispose();
    error.mockRestore();
  }
});
it.each(["message", "form"])(
  "clears the captured %s draft after its own storage operation is replayed",
  async (mode) => {
    const memory = createMemoryStorage();
    const entered = deferred<void>();
    const releaseWrite = deferred<void>();
    const middleware = deferred<void>();
    const delivery = deferred<{ id: string }>();
    let hold = true;
    const storage = {
      ...memory,
      compareAndSet: async (
        key: string,
        expected: string | null,
        value: string,
      ) => {
        if (hold) {
          hold = false;
          entered.resolve();
          await releaseWrite.promise;
        }
        return memory.compareAndSet!(key, expected, value);
      },
    };
    const { createFormSession } = await import("../../src/core/form-session");
    const base = config({
      storage,
      beforeSend: () => middleware.promise,
      formSession: createFormSession({
        fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
        ids: () => "fill",
      }),
    });
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.1",
          capabilities: ["form-fill"],
        }),
        read: async (id) => ({
          protocol: "1.1",
          id,
          title: "Chat",
          messages: [],
          ...(mode === "form" && { mode: "form-fill" as const }),
        }),
        send: () => delivery.promise,
      },
    });
    const foreign = createWaypointClient(config({ storage: memory }));
    try {
      await Promise.all([client.ready, foreign.ready]);
      const write = client.setDraft("A");
      await entered.promise;
      const sending = client.send();
      await flush();
      await foreign.setDraft("Foreign draft");
      releaseWrite.resolve();
      await write;
      expect(client.getSnapshot().draft).toBe("A");
      middleware.resolve();
      delivery.resolve({ id: "accepted" });
      await sending;
      await flush();
      expect(client.getSnapshot().draft).toBe("");
      await client.switchConversation("other");
      await client.switchConversation("conversation-a");
      expect(client.getSnapshot().draft).toBe("");
    } finally {
      releaseWrite.resolve();
      middleware.resolve();
      delivery.resolve({ id: "accepted" });
      client.dispose();
      foreign.dispose();
    }
  },
);
it("does not clear a same-spelling new draft after send middleware waits", async () => {
  const storage = createMemoryStorage();
  const gate = deferred<void>();
  const base = config({ storage, beforeSend: () => gate.promise });
  const client = createWaypointClient(base);
  try {
    await client.ready;
    await client.setDraft("A");
    const sending = client.send();
    await flush();
    await client.setDraft("B");
    await client.setDraft("A");
    gate.resolve();
    expect(await sending).toBe(true);
    expect(client.getSnapshot().draft).toBe("A");
    await client.switchConversation("other");
    await client.switchConversation("conversation-a");
    expect(client.getSnapshot().draft).toBe("A");
    const reload = createWaypointClient(base);
    try {
      await reload.ready;
      expect(reload.getSnapshot().draft).toBe("A");
    } finally {
      reload.dispose();
    }
  } finally {
    gate.resolve();
    client.dispose();
  }
});
it("exposes the injected clock without replacing its method receiver", async () => {
  const manual = createManualClock(100);
  const clock = {
    ...manual.clock,
    now() {
      expect(this).toBe(clock);
      return manual.clock.now();
    },
    setTimeout(fn: () => void, ms: number) {
      expect(this).toBe(clock);
      return manual.clock.setTimeout(fn, ms);
    },
    clearTimeout(handle: unknown) {
      expect(this).toBe(clock);
      manual.clock.clearTimeout(handle);
    },
  };
  const base = config();
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock },
  });
  try {
    await client.ready;
    expect(client.clock).toBe(clock);
    expect(client.clock.now()).toBe(100);
    let fired = false;
    const cancelled = client.clock.setTimeout(() => {
      throw new Error("cancelled callback ran");
    }, 50);
    client.clock.clearTimeout(cancelled);
    client.clock.setTimeout(() => {
      fired = true;
    }, 50);
    await manual.advance(50);
    expect(fired).toBe(true);
  } finally {
    client.dispose();
  }
});
for (const asynchronous of [false, true])
  describe(`storage async=${asynchronous}`, () => {
    it("keeps drafts and unsettled sends isolated and reloads them", async () => {
      const storage = createMemoryStorage(asynchronous);
      const a = createWaypointClient(config({ storage }));
      await a.ready;
      await a.setDraft("Keep");
      const b = createWaypointClient(config({ storage }));
      await b.ready;
      expect(b.getSnapshot().draft).toBe("Keep");
      const other = createWaypointClient(
        config({ accountId: "account-b", storage }),
      );
      await other.ready;
      expect(other.getSnapshot().draft).toBe("");
      a.dispose();
      b.dispose();
      other.dispose();
    });
    it("same-id retry reconciles uncertain delivery without losing edits", async () => {
      let calls = 0;
      const ids: string[] = [];
      const base = config();
      const storage = createMemoryStorage(asynchronous);
      const client = createWaypointClient({
        ...base,
        storage,
        transport: {
          ...base.transport,
          send: async (reply) => {
            ids.push(reply.clientReplyId);
            if (calls++ === 0) throw { code: "in-doubt", id: "p" };
            return { id: "stored" };
          },
        },
      });
      await client.ready;
      await client.setDraft("Keep");
      await client.send();
      // The send resolves once the row is queued; its failure settles after.
      await flush();
      expect(client.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
      await client.retry(ids[0]!);
      await flush();
      expect(ids[1]).toBe(ids[0]);
      client.dispose();
    });
  });
it("veto preserves draft; contributions hold then augment; events contain only ids in fixed order", async () => {
  const events: unknown[] = [];
  let hold = true;
  const received: unknown[] = [];
  const base = config();
  const client = createWaypointClient({
    ...base,
    beforeSend: async () => (hold ? false : undefined),
    contributions: [
      {
        id: "fixture",
        evaluate: () => ({
          hold: hold ? "Wait" : undefined,
          hint: "Hint",
          payload: { fixture: "field value" },
        }),
      },
    ],
    transport: {
      ...base.transport,
      send: async (reply) => {
        received.push(reply);
        return { id: "stored" };
      },
    },
  });
  await client.ready;
  client.on((event) => events.push(event));
  await client.setDraft("Private field value");
  await client.send();
  expect(client.getSnapshot().draft).toBe("Private field value");
  hold = false;
  await client.send();
  // The queued row leaves with the delivery; its request and its event
  // settle after the send resolves.
  await flush();
  expect(received).toHaveLength(1);
  expect((received[0] as { extensions: unknown }).extensions).toEqual({
    fixture: { fixture: "field value" },
  });
  expect(events.map((e) => (e as { type: string }).type)).toEqual(["send"]);
  expect(JSON.stringify(events)).not.toContain("value");
  client.dispose();
});
it("two clients share no streams, failures or announcement counters", async () => {
  const a = createWaypointClient(config());
  const b = createWaypointClient(config());
  await Promise.all([a.ready, b.ready]);
  await a.setDraft("Only A");
  expect(b.getSnapshot().draft).toBe("");
  a.report({ code: "refused", id: "p" });
  expect(b.getSnapshot().announcement).toBe(0);
  a.dispose();
  b.dispose();
});
it("unknown capabilities are off; late reads cannot cross conversations", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => ({ protocol: "1.0", capabilities: ["future"] }),
    },
  });
  await client.ready;
  expect(client.getSnapshot().capabilities).toEqual([]);
  client.dispose();
});
it("observe-only listeners cannot veto a send by throwing", async () => {
  let sent = 0;
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        sent++;
        return { id: "stored" };
      },
    },
  });
  await client.ready;
  client.on(() => {
    throw new Error("observer");
  });
  await client.setDraft("Keep");
  await client.send();
  // The queued row leaves with the delivery; the request settles after.
  await flush();
  expect(sent).toBe(1);
  expect(client.getSnapshot().draft).toBe("");
  client.dispose();
});

describe("conversation-owned outbox writes", () => {
  function fixture() {
    const memory = createMemoryStorage();
    const pauses = new Map<
      number,
      {
        entered: ReturnType<typeof deferred<void>>;
        release: ReturnType<typeof deferred<void>>;
        fail: boolean;
      }
    >();
    let writes = 0;
    let broken = false;
    let latePause:
      (typeof pauses extends Map<number, infer P> ? P : never) | undefined;
    const storage = {
      ...memory,
      get: async (key: string) => {
        if (
          latePause &&
          key === JSON.stringify(["waypoint", "account-a", "A"]) &&
          client.getSnapshot().conversationId === "B"
        ) {
          const pause = latePause;
          latePause = undefined;
          pause.entered.resolve();
          await pause.release.promise;
          if (pause.fail) throw new Error("Synthetic late write failure");
        }
        return memory.get(key);
      },
      compareAndSet: async (
        key: string,
        expected: string | null,
        value: string,
      ) => {
        const pause = pauses.get(++writes);
        if (pause) {
          pause.entered.resolve();
          await pause.release.promise;
        }
        if (broken || pause?.fail) throw new Error("Synthetic write failure");
        return memory.compareAndSet!(key, expected, value);
      },
    };
    const base = config({ conversationId: "A", storage });
    const send = vi.fn(async () => {
      throw { code: "refused" };
    });
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send },
    });
    const stored = async (id: string) => {
      const raw = await memory.get(
        JSON.stringify(["waypoint", "account-a", id]),
      );
      return raw
        ? (JSON.parse(raw) as { draft: string; pending: { content: string }[] })
        : { draft: "", pending: [] };
    };
    return {
      client,
      send,
      stored,
      fail(value: boolean) {
        broken = value;
      },
      pauseAfterSwitch() {
        latePause = {
          entered: deferred<void>(),
          release: deferred<void>(),
          fail: false,
        };
        return latePause;
      },
      pause(after: number) {
        const pause = {
          entered: deferred<void>(),
          release: deferred<void>(),
          fail: false,
        };
        pauses.set(writes + after, pause);
        return pause;
      },
      async expectRecords(
        expected: Record<string, string>,
        pending: Record<string, string[]> = {},
      ) {
        for (const [id, draft] of Object.entries(expected)) {
          expect((await stored(id)).draft, `stored draft of ${id}`).toBe(draft);
          expect(
            (await stored(id)).pending.map((row) => row.content),
            `stored rows of ${id}`,
          ).toEqual(pending[id] ?? []);
        }
        for (const [id, draft] of Object.entries(expected)) {
          await client.switchConversation(id);
          expect(client.getSnapshot().draft, `displayed draft of ${id}`).toBe(
            draft,
          );
          expect(
            client.getSnapshot().pending.map((row) => row.content),
            `displayed rows of ${id}`,
          ).toEqual(pending[id] ?? []);
          expect(
            (await stored(id)).draft,
            `stored draft after returning to ${id}`,
          ).toBe(draft);
        }
      },
      close() {
        for (const pause of pauses.values()) pause.release.resolve();
        client.dispose();
      },
    };
  }

  it("keeps healthy records separate through two switches without waiting", async () => {
    const f = fixture();
    try {
      await f.client.ready;
      await f.client.setDraft("A saved");
      await f.client.switchConversation("B");
      await f.client.setDraft("B saved");
      for (let revision = 0; revision < 5; revision++)
        await f.client.setDraft("B newer");
      await f.client.switchConversation("A");
      await Promise.all([
        f.client.switchConversation("B"),
        f.client.switchConversation("C"),
      ]);
      expect(f.client.getSnapshot().conversationId).toBe("C");
      expect(f.client.getSnapshot().draft).toBe("");
      await f.expectRecords({ A: "A saved", B: "B newer", C: "" });
    } finally {
      f.close();
    }
  });

  it("keeps typing in the origin while a slow switch is waiting", async () => {
    const f = fixture();
    try {
      await f.client.ready;
      await f.client.setDraft("A saved");
      await f.client.switchConversation("B");
      await f.client.setDraft("B saved");
      for (let revision = 0; revision < 5; revision++)
        await f.client.setDraft("B newer");
      await f.client.switchConversation("A");
      const pause = f.pause(1);
      const first = f.client.setDraft("A first");
      await pause.entered.promise;
      const switching = f.client.switchConversation("B");
      const last = f.client.setDraft("A last");
      await flush();
      pause.release.resolve();
      await Promise.all([first, switching, last]);
      expect(f.client.getSnapshot().draft).toBe("B newer");
      await f.expectRecords({ A: "A last", B: "B newer", C: "" });
    } finally {
      f.close();
    }
  });

  it("returns to the origin through overlapping switches without reapplying settled input", async () => {
    const f = fixture();
    try {
      await f.client.ready;
      await f.client.setDraft("A saved");
      await f.client.switchConversation("B");
      await f.client.setDraft("B saved");
      for (let revision = 0; revision < 5; revision++)
        await f.client.setDraft("B saved");
      await f.client.switchConversation("A");
      await Promise.all([
        f.client.switchConversation("B"),
        f.client.switchConversation("A"),
      ]);
      expect(f.client.getSnapshot().draft).toBe("A saved");
      await f.expectRecords({ A: "A saved", B: "B saved", C: "" });
    } finally {
      f.close();
    }
  });

  for (const outcome of ["success", "failure"] as const) {
    it(`settles an origin write after switching with ${outcome} without changing the next screen`, async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const f = fixture();
      try {
        await f.client.ready;
        await f.client.setDraft("A saved");
        await f.client.switchConversation("B");
        await f.client.setDraft("B saved");
        for (let revision = 0; revision < 5; revision++)
          await f.client.setDraft("B newer");
        await f.client.switchConversation("A");
        const firstPause = f.pause(1);
        const latePause = f.pauseAfterSwitch();
        latePause.fail = outcome === "failure";
        const first = f.client.setDraft("A first");
        await firstPause.entered.promise;
        const switching = f.client.switchConversation("B");
        const last = f.client.setDraft("A last");
        await flush();
        firstPause.release.resolve();
        await latePause.entered.promise;
        expect(f.client.getSnapshot().draft).toBe("B newer");
        latePause.release.resolve();
        await Promise.all([first, switching, last]);
        expect(f.client.getSnapshot().draft).toBe("B newer");
        expect(f.client.getSnapshot().problem).toBeNull();
        if (outcome === "failure") {
          expect((await f.stored("A")).draft).toBe("A last");
          await f.client.switchConversation("A");
        }
        await f.expectRecords({ A: "A last", B: "B newer", C: "" });
      } finally {
        f.close();
        error.mockRestore();
      }
    });
  }

  it("recovers unwritten rows without mixing records or retry destinations through quick switches", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = fixture();
    try {
      await f.client.ready;
      await f.client.setDraft("A message");
      await f.client.send();
      await flush();
      await f.client.setDraft("A draft");
      await f.client.switchConversation("B");
      f.fail(true);
      await f.client.setDraft("B message");
      await f.client.send();
      await flush();
      await f.client.setDraft("B draft");
      await f.client.switchConversation("A");
      f.fail(false);
      await Promise.all([
        f.client.switchConversation("B"),
        f.client.switchConversation("C"),
      ]);
      expect(f.client.getSnapshot().draft).toBe("");
      await f.client.switchConversation("A");
      expect(f.client.getSnapshot().pending.map((row) => row.content)).toEqual([
        "A message",
      ]);
      const calls = f.send.mock.calls.length;
      await f.client.retry(f.client.getSnapshot().pending[0]!.id);
      await flush();
      expect(f.send.mock.calls.slice(calls)).toEqual([
        [expect.objectContaining({ content: "A message" }), "A", undefined],
      ]);
      await f.expectRecords(
        { A: "A draft", B: "B draft", C: "" },
        { A: ["A message"], B: ["B message"] },
      );
    } finally {
      f.close();
      error.mockRestore();
    }
  });

  it.each([1, 2, 7])(
    "isolates overlapping draft and navigation operations with seed %s",
    async (seed) => {
      const f = fixture();
      const waiting: Promise<unknown>[] = [];
      const expected: Record<string, string> = { A: "", B: "", C: "" };
      let random = seed;
      const next = () => {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        return random;
      };
      try {
        await f.client.ready;
        for (let index = 0; index < 18; index++) {
          const id = f.client.getSnapshot().conversationId;
          if (next() % 3 !== 0) {
            const text = `${id} input ${seed}:${index}`;
            expected[id] = text;
            waiting.push(f.client.setDraft(text));
          } else
            waiting.push(
              f.client.switchConversation(["A", "B", "C"][next() % 3]!),
            );
          if (next() % 2) await flush(1);
        }
        await Promise.all(waiting);
        await flush();
        expect(f.client.getSnapshot().draft).toBe(
          expected[f.client.getSnapshot().conversationId],
        );
        await f.expectRecords(expected);
      } finally {
        f.close();
      }
    },
  );
});

for (const writeMode of ["set", "compareAndSet"] as const) {
  for (const recovery of ["refresh", "return"] as const) {
    it(`replays one restored-text press once after a ${writeMode} landed then threw (${recovery})`, async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const memory = createMemoryStorage();
      const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
      await memory.set(
        key,
        JSON.stringify({
          revision: 1,
          draftRevision: 1,
          draftWriter: "seed",
          draft: "Existing",
          draftAttachmentSources: [],
          pending: [],
          restored: [{ id: "restored", content: "Recovered", files: [] }],
        }),
      );
      let uncertain = true;
      const storage = {
        get: memory.get,
        remove: memory.remove,
        set: async (at: string, value: string) => {
          await memory.set(at, value);
          if (uncertain) throw new Error("Synthetic failure after writing");
        },
        ...(writeMode === "compareAndSet"
          ? {
              compareAndSet: async (
                at: string,
                expected: string | null,
                value: string,
              ) => {
                const accepted = await memory.compareAndSet!(
                  at,
                  expected,
                  value,
                );
                if (accepted && uncertain)
                  throw new Error("Synthetic failure after writing");
                return accepted;
              },
            }
          : {}),
      };
      const client = createWaypointClient(config({ storage }));
      const text = "Existing\n\nRecovered";
      const saved = async () =>
        (JSON.parse((await memory.get(key))!) as { draft: string }).draft;
      try {
        await client.ready;
        await client.editRestored("restored");
        expect(await saved()).toBe(text);
        expect(client.getSnapshot().draft).toBe(text);
        if (recovery === "return") await client.switchConversation("other");
        uncertain = false;
        if (recovery === "return") {
          expect(client.getSnapshot().draft).toBe("");
          await client.switchConversation("conversation-a");
        } else await client.refresh();
        expect(client.getSnapshot().draft).toBe(text);
        expect(await saved()).toBe(text);
        await client.editRestored("restored");
        expect(client.getSnapshot().draft).toBe(`${text}\n\nRecovered`);
        expect(await saved()).toBe(`${text}\n\nRecovered`);
      } finally {
        client.dispose();
        error.mockRestore();
      }
    });
  }
}

it("appends restored text to a foreign draft read at commit time", async () => {
  const storage = createMemoryStorage();
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  await storage.set(
    key,
    JSON.stringify({
      revision: 1,
      draft: "",
      pending: [],
      restored: [{ id: "restore", content: "Recovered" }],
    }),
  );
  const client = createWaypointClient(config({ storage }));
  const other = createWaypointClient(config({ storage }));
  try {
    await Promise.all([client.ready, other.ready]);
    await other.setDraft("Typed elsewhere");
    await client.editRestored("restore");
    expect(client.getSnapshot().draft).toBe("Typed elsewhere\n\nRecovered");
    expect(JSON.parse((await storage.get(key))!).draft).toBe(
      "Typed elsewhere\n\nRecovered",
    );
  } finally {
    client.dispose();
    other.dispose();
  }
});

it("recognizes an applied restored edit after another writer changed the draft", async () => {
  const memory = createMemoryStorage();
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  await memory.set(
    key,
    JSON.stringify({
      revision: 1,
      draft: "",
      pending: [],
      restored: [{ id: "restore", content: "Recovered" }],
    }),
  );
  let uncertain = true;
  const storage = {
    ...memory,
    compareAndSet: async (
      at: string,
      expected: string | null,
      value: string,
    ) => {
      const accepted = await memory.compareAndSet!(at, expected, value);
      if (accepted && uncertain)
        throw new Error("Synthetic write acknowledgement loss");
      return accepted;
    },
  };
  const client = createWaypointClient(config({ storage }));
  const other = createWaypointClient(config({ storage: memory }));
  try {
    await Promise.all([client.ready, other.ready]);
    await client.editRestored("restore");
    await other.setDraft("Typed after restore");
    uncertain = false;
    await client.refresh();
    expect(client.getSnapshot().draft).toBe("Typed after restore");
    expect(JSON.parse((await memory.get(key))!).draft).toBe(
      "Typed after restore",
    );
    await client.editRestored("restore");
    expect(client.getSnapshot().draft).toBe("Typed after restore\n\nRecovered");
  } finally {
    client.dispose();
    other.dispose();
  }
});

describe("restored text whose item another tab removed before its write", () => {
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  async function editing(mode: "failed" | "slow" | "landed", seed = {}) {
    const memory = createMemoryStorage();
    await memory.set(
      key,
      JSON.stringify({
        revision: 1,
        draft: "Typed",
        draftRevision: 3,
        draftWriter: "seed",
        pending: [],
        restored: [{ id: "restored", content: "Recovered" }],
        ...seed,
      }),
    );
    const release = deferred<void>();
    const entered = deferred<void>();
    let armed = false;
    const storage = {
      ...memory,
      compareAndSet: async (
        at: string,
        expected: string | null,
        value: string,
      ) => {
        if (armed && mode === "slow") {
          entered.resolve();
          await release.promise;
        }
        if (armed && mode === "landed")
          await memory.compareAndSet!(at, expected, value);
        if (armed && mode !== "slow")
          throw new Error("Synthetic write failure");
        return memory.compareAndSet!(at, expected, value);
      },
    };
    const sent: string[] = [];
    const base = config({ storage });
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        send: async (reply) => {
          if (reply.kind === "message") sent.push(reply.content);
          return { id: reply.clientReplyId };
        },
      },
    });
    // The other tab's own storage and send check, open unless a test closes them.
    const elsewhere: {
      write?: () => Promise<void>;
      check?: () => Promise<void>;
    } = {};
    const other = createWaypointClient(
      config({
        storage: {
          ...memory,
          compareAndSet: async (at, expected, value) => {
            await elsewhere.write?.();
            return memory.compareAndSet!(at, expected, value);
          },
        },
        beforeSend: async () => elsewhere.check?.(),
      }),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await Promise.all([client.ready, other.ready]);
    armed = true;
    const edited = client.editRestored("restored");
    if (mode === "slow") await entered.promise;
    else await edited;
    expect(client.getSnapshot().draft).toBe("Typed\n\nRecovered");
    return {
      memory,
      client,
      other,
      elsewhere,
      sent,
      raw: () => memory.get(key),
      saved: async () => JSON.parse((await memory.get(key))!),
      resume: () => {
        armed = false;
        release.resolve();
      },
      replay: async () => {
        armed = false;
        release.resolve();
        await edited;
        await client.switchConversation("other");
        await client.switchConversation("conversation-a");
        await flush();
      },
      end: () => {
        release.resolve();
        client.dispose();
        other.dispose();
        error.mockRestore();
      },
    };
  }
  for (const mode of ["failed", "slow"] as const) {
    it(`clears accepted text after a ${mode} write`, async () => {
      const f = await editing(mode);
      try {
        await f.other.discardRestored("restored");
        if (mode === "failed") f.resume();
        const sending = f.client.send();
        await flush();
        f.resume();
        expect(await sending).toBe(true);
        await vi.waitFor(() => expect(f.sent).toHaveLength(1));
        await vi.waitFor(() =>
          expect(f.client.getSnapshot().sending).toBe(false),
        );
        await flush();
        expect(f.sent).toEqual(["Typed\n\nRecovered"]);
        expect(f.client.getSnapshot().draft).toBe("");
        expect((await f.saved()).draft).toBe("");
      } finally {
        f.end();
      }
    });
    it(`lands without a send after a ${mode} write and keeps the draft version`, async () => {
      const f = await editing(mode);
      try {
        await f.other.discardRestored("restored");
        await f.replay();
        expect(await f.saved()).toMatchObject({
          draft: "Typed\n\nRecovered",
          draftRevision: 3,
          draftWriter: "seed",
          restored: [],
        });
        expect(f.client.getSnapshot().draft).toBe("Typed\n\nRecovered");
      } finally {
        f.end();
      }
    });
    it(`keeps another tab's newer draft after a ${mode} write and a send`, async () => {
      const f = await editing(mode);
      try {
        await f.other.setDraft("Foreign");
        await f.other.discardRestored("restored");
        const foreign = await f.saved();
        if (mode === "failed") f.resume();
        const sending = f.client.send();
        await flush();
        f.resume();
        expect(await sending).toBe(true);
        await vi.waitFor(() => expect(f.sent).toHaveLength(1));
        await flush();
        expect(await f.saved()).toMatchObject({
          draft: "Foreign",
          draftRevision: foreign.draftRevision,
          draftWriter: foreign.draftWriter,
        });
        expect(f.client.getSnapshot().draft).toBe("Foreign");
      } finally {
        f.end();
      }
    });
    it(`keeps the other tab's unwritten draft across a return after a ${mode} write`, async () => {
      const f = await editing(mode);
      try {
        await f.other.discardRestored("restored");
        f.elsewhere.write = () =>
          Promise.reject(new Error("Synthetic write failure"));
        await f.other.setDraft("Typed elsewhere");
        await f.other.switchConversation("other");
        await f.replay();
        f.elsewhere.write = undefined;
        await f.other.switchConversation("conversation-a");
        await flush();
        expect(f.other.getSnapshot().draft).toBe("Typed elsewhere");
        expect((await f.saved()).draft).toBe("Typed elsewhere");
      } finally {
        f.end();
      }
    });
    it(`lands the disposed other tab's slow draft after a ${mode} write`, async () => {
      const f = await editing(mode);
      const entered = deferred<void>();
      const release = deferred<void>();
      try {
        await f.other.discardRestored("restored");
        f.elsewhere.write = () => {
          entered.resolve();
          return release.promise;
        };
        const typing = f.other.setDraft("Typed elsewhere");
        await entered.promise;
        f.other.dispose();
        await f.replay();
        release.resolve();
        await typing;
        expect((await f.saved()).draft).toBe("Typed elsewhere");
      } finally {
        release.resolve();
        f.end();
      }
    });
    it(`clears the other tab's accepted text after a ${mode} write`, async () => {
      const f = await editing(mode);
      const entered = deferred<void>();
      const release = deferred<void>();
      try {
        await f.other.discardRestored("restored");
        f.elsewhere.check = () => {
          entered.resolve();
          return release.promise;
        };
        const sending = f.other.send();
        await entered.promise;
        await f.replay();
        release.resolve();
        expect(await sending).toBe(true);
        await vi.waitFor(() =>
          expect(f.other.getSnapshot().sending).toBe(false),
        );
        await flush();
        expect(f.other.getSnapshot().draft).toBe("");
        expect(await f.saved()).toMatchObject({ draft: "", pending: [] });
      } finally {
        release.resolve();
        f.end();
      }
    });
    it(`brings no text back into a cleared record after a ${mode} write`, async () => {
      // A record without a revision does not outrank the cleared one.
      const f = await editing(mode, { revision: undefined });
      try {
        await f.memory.remove(key);
        await f.replay();
        const raw = await f.raw();
        expect(raw ?? "").not.toMatch(/Typed|Recovered/);
        expect(f.client.getSnapshot().draft).toBe("");
      } finally {
        f.end();
      }
    });
    it(`brings no text back into a record started after a clear (${mode} write)`, async () => {
      const f = await editing(mode);
      await f.memory.remove(key);
      const next = createWaypointClient(config({ storage: f.memory }));
      try {
        await next.ready;
        await next.setDraft("New session");
        await f.replay();
        expect((await f.saved()).draft).toBe("New session");
        expect(await f.raw()).not.toMatch(/Typed|Recovered/);
      } finally {
        next.dispose();
        f.end();
      }
    });
  }
  for (const removed of ["before typing", "after typing"] as const) {
    it(`keeps text typed after a slow write when disposed and the item is removed ${removed}`, async () => {
      const f = await editing("slow");
      try {
        if (removed === "before typing")
          await f.other.discardRestored("restored");
        const typing = f.client.setDraft("Typed later");
        if (removed === "after typing")
          await f.other.discardRestored("restored");
        await flush();
        f.client.dispose();
        f.resume();
        await typing;
        expect((await f.saved()).draft).toBe("Typed later");
      } finally {
        f.end();
      }
    });
  }
  for (const removed of ["restored", "second"] as const) {
    it(`keeps text typed after two slow edits when disposed and only ${removed} is removed`, async () => {
      const f = await editing("slow", {
        restored: [
          { id: "restored", content: "Recovered" },
          { id: "second", content: "Another" },
        ],
      });
      try {
        const second = f.client.editRestored("second");
        await f.other.discardRestored(removed);
        const typing = f.client.setDraft("Typed later");
        await flush();
        f.client.dispose();
        f.resume();
        await Promise.all([second, typing]);
        expect((await f.saved()).draft).toBe("Typed later");
      } finally {
        f.end();
      }
    });
  }
  for (const typed of [false, true])
    it(`does not append a landed edit again after its item is discarded elsewhere (typing elsewhere=${typed})`, async () => {
      const f = await editing("landed");
      try {
        await f.other.switchConversation("other");
        await f.other.switchConversation("conversation-a");
        const landed = f.other.getSnapshot().draft;
        expect(landed).toBe("Typed\n\nRecovered");
        const text = typed ? `${landed} and more` : landed;
        if (typed) await f.other.setDraft(text);
        await f.other.discardRestored("restored");
        await f.replay();
        expect(await f.saved()).toMatchObject({ draft: text, restored: [] });
        expect(f.client.getSnapshot().draft).toBe(text);
      } finally {
        f.end();
      }
    });
  it("lands without the file requirement that its discarded item ended", async () => {
    const f = await editing("failed", {
      restored: [
        { id: "restored", content: "Recovered", files: ["report.txt"] },
      ],
    });
    try {
      expect(f.client.getSnapshot().draftAttachmentsUnavailable).toBe(true);
      await f.other.discardRestored("restored");
      await f.replay();
      expect(await f.saved()).toMatchObject({
        draft: "Typed\n\nRecovered",
        draftAttachmentSources: [],
      });
      expect(f.client.getSnapshot().draftAttachmentsUnavailable).toBe(false);
    } finally {
      f.end();
    }
  });
  it("does not land after its client is disposed and its item discarded elsewhere", async () => {
    const f = await editing("slow");
    try {
      await f.other.discardRestored("restored");
      f.client.dispose();
      f.resume();
      await flush(20);
      expect(await f.saved()).toMatchObject({
        draft: "Typed",
        draftRevision: 3,
        draftWriter: "seed",
      });
    } finally {
      f.end();
    }
  });
  it("is dropped when a client that keeps no record of edits removed the item", async () => {
    const f = await editing("landed");
    try {
      const { restoredEdits, ...older } = await f.saved();
      expect(restoredEdits).toHaveLength(1);
      await f.memory.set(key, JSON.stringify({ ...older, restored: [] }));
      await f.replay();
      expect((await f.saved()).draft).toBe("Typed\n\nRecovered");
    } finally {
      f.end();
    }
  });
  it("does not apply a landed edit again after its acknowledgement was lost", async () => {
    const f = await editing("landed");
    try {
      const landed = await f.saved();
      expect(landed.draft).toBe("Typed\n\nRecovered");
      await f.other.discardRestored("restored");
      await f.replay();
      expect(await f.saved()).toMatchObject({
        draft: "Typed\n\nRecovered",
        draftRevision: landed.draftRevision,
        draftWriter: landed.draftWriter,
      });
      expect(f.client.getSnapshot().draft).toBe("Typed\n\nRecovered");
    } finally {
      f.end();
    }
  });
});

describe("an unwritten restored edit whose stored draft was replaced", () => {
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  async function fixture(
    firstSendOpen: boolean,
    seed: {
      draft?: string;
      restored?: string;
      more?: number;
      form?: boolean;
    } = {},
  ) {
    const memory = createMemoryStorage();
    await memory.set(
      key,
      JSON.stringify({
        revision: 1,
        draft: seed.draft ?? "Typed",
        draftRevision: 3,
        draftWriter: "seed",
        pending: [],
        restored: [
          { id: "restored", content: seed.restored ?? "Recovered" },
          ...Array.from({ length: seed.more ?? 0 }, (_, index) => ({
            id: `more-${index}`,
            content: `More ${index}`,
          })),
        ],
      }),
    );
    const { createFormSession } = await import("../../src/core/form-session");
    const form = deferred<{ id: string }>();
    const first = deferred<{ id: string }>();
    const sent: string[] = [];
    let broken = false;
    let lost = false;
    let check: Promise<false | void> | undefined;
    let pause: Promise<void> | undefined;
    let paused: (() => void) | undefined;
    const wait = async () => {
      if (!pause) return;
      paused?.();
      await pause;
    };
    const base = config({
      storage: {
        ...memory,
        get: async (at) => {
          if (at === key) await wait();
          return memory.get(at);
        },
        compareAndSet: async (at, expected, value) => {
          if (broken) throw new Error("Synthetic write failure");
          const saved = await memory.compareAndSet!(at, expected, value);
          if (lost) throw new Error("Synthetic lost acknowledgement");
          return saved;
        },
      },
      ...(seed.form && {
        formSession: createFormSession({
          fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
          ids: () => "fill",
        }),
      }),
    });
    const client = createWaypointClient({
      ...base,
      beforeSend: () => check,
      transport: {
        ...base.transport,
        ...(seed.form && {
          negotiate: async () => ({
            protocol: "1.1" as const,
            capabilities: ["form-fill" as const],
          }),
          read: async (id: string) => ({
            protocol: "1.1" as const,
            id,
            title: "Chat",
            messages: [],
            mode: "form-fill" as const,
          }),
        }),
        send: async (reply) => {
          if (reply.kind === "form-fill") {
            sent.push(reply.request.text);
            return form.promise;
          }
          if (reply.kind === "message") sent.push(reply.content);
          return firstSendOpen && sent.length === 1
            ? first.promise
            : { id: reply.clientReplyId };
        },
      },
    });
    const other = createWaypointClient(config({ storage: memory }));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await Promise.all([client.ready, other.ready]);
    return {
      client,
      other,
      sent,
      accept: async () => {
        first.resolve({ id: "accepted" });
        await flush(20);
      },
      answerForm: async (refused = false) => {
        if (refused) form.reject({ code: "refused" });
        else form.resolve({ id: "accepted" });
        await flush(20);
      },
      acceptUnseen: () => first.resolve({ id: "accepted" }),
      fail: (value: boolean) => {
        broken = value;
      },
      // Every write is saved, and then reported as failed.
      loseAcknowledgement: (value: boolean) => {
        lost = value;
      },
      // Holds the check before a send until the returned function is called.
      checking: () => {
        const gate = deferred<false | void>();
        check = gate.promise;
        return (refused = false) => {
          check = undefined;
          gate.resolve(refused ? false : undefined);
        };
      },
      // Holds every read of the record until the returned function is called.
      hold: () => {
        const gate = deferred<void>();
        const entered = deferred<void>();
        pause = gate.promise;
        paused = entered.resolve;
        return {
          entered: entered.promise,
          release: () => {
            pause = undefined;
            gate.resolve();
          },
        };
      },
      saved: async () => JSON.parse((await memory.get(key))!),
      reopen: async (at: typeof client) => {
        await at.switchConversation("other");
        await at.switchConversation("conversation-a");
        await flush();
      },
      end: () => {
        first.resolve({ id: "cleanup" });
        form.resolve({ id: "cleanup" });
        client.dispose();
        other.dispose();
        error.mockRestore();
      },
    };
  }
  // The write of an accepted earlier send brings in the other tab's draft.
  async function refreshedByWrite() {
    const f = await fixture(true);
    await f.client.send();
    await flush(20);
    await f.reopen(f.client);
    f.fail(true);
    await f.client.editRestored("restored");
    f.fail(false);
    await f.reopen(f.other);
    await f.other.setDraft("Typed elsewhere");
    await f.accept();
    return f;
  }
  // The read of a return brings it in after Edit was pressed.
  async function refreshedByRead() {
    const f = await fixture(false);
    f.fail(true);
    await f.client.setDraft("Typed");
    await f.client.switchConversation("other");
    await f.other.setDraft("Typed elsewhere");
    const held = f.hold();
    const returning = f.client.switchConversation("conversation-a");
    await held.entered;
    const editing = f.client.editRestored("restored");
    await flush();
    held.release();
    await Promise.all([returning, editing]);
    await flush();
    f.fail(false);
    return f;
  }
  for (const removed of [false, true]) {
    for (const [source, refreshed] of [
      ["write", refreshedByWrite],
      ["read", refreshedByRead],
    ] as const)
      it(`clears the accepted text after a ${source} replaced it (item removed elsewhere=${removed})`, async () => {
        const f = await refreshed();
        try {
          const shown = "Typed elsewhere\n\nRecovered";
          expect(f.client.getSnapshot().draft).toBe(shown);
          if (removed) await f.other.discardRestored("restored");
          f.sent.length = 0;
          expect(await f.client.send()).toBe(true);
          await vi.waitFor(() =>
            expect(f.client.getSnapshot().sending).toBe(false),
          );
          await flush(20);
          expect(f.sent).toEqual([shown]);
          expect(f.client.getSnapshot().draft).toBe("");
          expect((await f.saved()).draft).toBe("");
        } finally {
          f.end();
        }
      });
    it(`stores text typed on the replaced draft after disposal (item removed elsewhere=${removed})`, async () => {
      const f = await refreshedByWrite();
      try {
        if (removed) await f.other.discardRestored("restored");
        const text = `${f.client.getSnapshot().draft} and more`;
        const held = f.hold();
        const typing = f.client.setDraft(text);
        await held.entered;
        f.client.dispose();
        held.release();
        await typing;
        expect((await f.saved()).draft).toBe(
          "Typed elsewhere\n\nRecovered and more",
        );
      } finally {
        f.end();
      }
    });
  }
  for (const [removed, typed] of [
    [false, "before"],
    [false, "during"],
    [true, "before"],
    [true, "during"],
  ] as const)
    it(`keeps only another tab's draft typed ${typed} the check when the text is accepted (item removed elsewhere=${removed})`, async () => {
      const f = await fixture(true);
      try {
        await f.client.send();
        await flush(20);
        await f.reopen(f.client);
        await f.client.setDraft("Mine");
        f.fail(true);
        await f.client.editRestored("restored");
        f.fail(false);
        const typeElsewhere = async () => {
          await f.reopen(f.other);
          await f.other.setDraft("Typed elsewhere");
        };
        if (typed === "before") await typeElsewhere();
        const checked = f.checking();
        const sending = f.client.send();
        await flush(20);
        await f.accept();
        if (typed === "during") await typeElsewhere();
        if (removed) await f.other.discardRestored("restored");
        checked();
        expect(await sending).toBe(true);
        await vi.waitFor(() =>
          expect(f.client.getSnapshot().sending).toBe(false),
        );
        await flush(20);
        const kept = "Typed elsewhere";
        expect((await f.saved()).draft).toBe(kept);
        expect(f.client.getSnapshot().draft).toBe(kept);
        expect(await f.client.send()).toBe(true);
        await flush(20);
        expect(f.sent).toEqual(["Typed", "Mine\n\nRecovered", kept]);
      } finally {
        f.end();
      }
    });
  for (const mode of ["failed", "slow"] as const) {
    for (const refused of [false, true])
      it(`keeps text restored during the check when its item is discarded elsewhere (${mode} write, send refused=${refused})`, async () => {
        const f = await fixture(false);
        try {
          const checked = f.checking();
          const sending = f.client.send();
          await flush(20);
          let release: (() => void) | undefined;
          if (mode === "failed") f.fail(true);
          else {
            const held = f.hold();
            release = held.release;
          }
          const editing = f.client.editRestored("restored");
          await flush(20);
          if (mode === "failed") await editing;
          f.fail(false);
          expect(f.client.getSnapshot().draft).toBe("Typed\n\nRecovered");
          await f.other.discardRestored("restored");
          checked(refused);
          expect(await sending).toBe(!refused);
          release?.();
          await editing;
          await flush(20);
          if (refused) await f.reopen(f.client);
          expect(f.sent).toEqual(refused ? [] : ["Typed"]);
          expect(f.client.getSnapshot().draft).toBe("Typed\n\nRecovered");
          expect(await f.saved()).toMatchObject({
            draft: "Typed\n\nRecovered",
            restored: [],
          });
        } finally {
          f.end();
        }
      });
  }
  it("clears the sent text when its restored part is saved during the check after its item was discarded elsewhere", async () => {
    const f = await fixture(true);
    try {
      await f.client.send();
      await flush(20);
      await f.reopen(f.client);
      await f.client.setDraft("Mine");
      f.fail(true);
      await f.client.editRestored("restored");
      f.fail(false);
      await f.other.discardRestored("restored");
      const checked = f.checking();
      const sending = f.client.send();
      await flush(20);
      await f.accept();
      checked();
      expect(await sending).toBe(true);
      await flush(20);
      expect(f.sent).toEqual(["Typed", "Mine\n\nRecovered"]);
      expect(f.client.getSnapshot().draft).toBe("");
      expect((await f.saved()).draft).toBe("");
    } finally {
      f.end();
    }
  });
  for (const mode of ["failed", "slow"] as const) {
    for (const [outcome, left] of [
      ["accepted", false],
      ["accepted", true],
      ["refused", false],
    ] as const)
      it(`keeps another tab's draft when a form with unwritten restored text is ${outcome} (${mode} write, left=${left})`, async () => {
        const f = await fixture(false, { form: true });
        try {
          let write = () => f.fail(false);
          if (mode === "failed") f.fail(true);
          else write = f.hold().release;
          const editing = f.client.editRestored("restored");
          await flush(20);
          expect(f.client.getSnapshot().draft).toBe("Typed\n\nRecovered");
          await f.other.setDraft("Typed elsewhere");
          const sending = f.client.send();
          await flush(20);
          expect(f.sent).toEqual(["Typed\n\nRecovered"]);
          const leaving = left && f.client.switchConversation("other");
          await flush(20);
          await f.answerForm(outcome === "refused");
          write();
          await Promise.all([editing, sending, leaving]);
          await flush(20);
          await f.reopen(f.client);
          const kept =
            outcome === "refused"
              ? "Typed elsewhere\n\nRecovered"
              : "Typed elsewhere";
          expect((await f.saved()).draft).toBe(kept);
          expect(f.client.getSnapshot().draft).toBe(kept);
        } finally {
          f.end();
        }
      });
  }
  it("adds only the text restored after a form was sent when both edits are written later", async () => {
    const f = await fixture(false, { form: true });
    try {
      f.fail(true);
      await f.client.editRestored("restored");
      await f.other.setDraft("Typed elsewhere");
      const sending = f.client.send();
      await flush(20);
      await f.client.editRestored("restored");
      await f.answerForm();
      await sending;
      f.fail(false);
      await f.reopen(f.client);
      expect((await f.saved()).draft).toBe("Typed elsewhere\n\nRecovered");
    } finally {
      f.end();
    }
  });
  for (const kind of ["message", "form"] as const)
    for (const mode of ["failed", "slow"] as const)
      for (const discarded of ["before", "after"] as const)
        for (const typed of [false, true])
          it(`a ${kind} sends restored text once when its edit is written during the send (${mode} write, discarded elsewhere ${discarded} the edit, typed elsewhere=${typed})`, async () => {
            const f = await fixture(false, { form: kind === "form", more: 1 });
            try {
              if (discarded === "before")
                await f.other.discardRestored("restored");
              let write = () => {
                f.fail(false);
                return f.client.discardRestored("more-0");
              };
              if (mode === "failed") f.fail(true);
              else {
                const { release } = f.hold();
                write = async () => release();
              }
              const editing = f.client.editRestored("restored");
              await flush(20);
              if (discarded === "after")
                await f.other.discardRestored("restored");
              const checked = f.checking();
              const sending = f.client.send();
              await flush(20);
              if (typed) await f.other.setDraft("Typed elsewhere");
              await write();
              await editing;
              await flush(20);
              checked();
              await f.answerForm();
              expect(await sending).toBe(true);
              await vi.waitFor(() =>
                expect(f.client.getSnapshot().sending).toBe(false),
              );
              await flush(20);
              expect(f.sent).toEqual(["Typed\n\nRecovered"]);
              const stored = (await f.saved()).draft;
              expect(f.client.getSnapshot().draft).toBe(stored);
              if (typed) expect(stored).toContain("Typed elsewhere");
              else {
                expect(stored).toBe("");
                expect(await f.client.send()).toBe(false);
                expect(f.sent).toHaveLength(1);
              }
            } finally {
              f.end();
            }
          });
  it("applies a saved edit once after its lost acknowledgement and 33 discards of other messages", async () => {
    const f = await fixture(false, { more: 33 });
    try {
      f.loseAcknowledgement(true);
      await f.client.editRestored("restored");
      f.loseAcknowledgement(false);
      for (let index = 0; index < 33; index++)
        await f.other.discardRestored(`more-${index}`);
      await f.reopen(f.client);
      expect((await f.saved()).draft).toBe("Typed\n\nRecovered");
      expect(f.client.getSnapshot().draft).toBe("Typed\n\nRecovered");
    } finally {
      f.end();
    }
  });
  it("a send of the older draft in another tab removes restored text that landed after its message was discarded", async () => {
    const f = await fixture(false);
    try {
      f.fail(true);
      await f.client.editRestored("restored");
      f.fail(false);
      await f.other.discardRestored("restored");
      await f.reopen(f.client);
      expect((await f.saved()).draft).toBe("Typed\n\nRecovered");
      expect(f.other.getSnapshot().draft).toBe("Typed");
      expect(await f.other.send()).toBe(true);
      await flush(20);
      expect((await f.saved()).draft).toBe("");
    } finally {
      f.end();
    }
  });
  it("keeps at most 32 entries about discarded messages in a record", async () => {
    const f = await fixture(false, { more: 32 });
    try {
      await f.other.discardRestored("restored");
      for (let index = 0; index < 32; index++)
        await f.other.discardRestored(`more-${index}`);
      expect((await f.saved()).restoredEdits).toHaveLength(32);
    } finally {
      f.end();
    }
  });
  it.each([
    [31, "Typed\n\nRecovered"],
    [32, "Typed"],
  ])(
    "after %i later discards an edit of a discarded message leaves the draft '%s'",
    async (later, draft) => {
      const f = await fixture(false, { more: later });
      try {
        f.fail(true);
        await f.client.editRestored("restored");
        f.fail(false);
        await f.other.discardRestored("restored");
        for (let index = 0; index < later; index++)
          await f.other.discardRestored(`more-${index}`);
        await f.reopen(f.client);
        expect((await f.saved()).draft).toBe(draft);
        expect(f.client.getSnapshot().draft).toBe(draft);
      } finally {
        f.end();
      }
    },
  );
  it.each([
    [30, "first"],
    [30, "last"],
    [31, "first"],
    [31, "last"],
  ])(
    "a saved edit with a lost acknowledgement is added once when its message is discarded with %i others, %s",
    async (others, position) => {
      const f = await fixture(false, { more: others });
      try {
        f.loseAcknowledgement(true);
        await f.client.editRestored("restored");
        f.loseAcknowledgement(false);
        const ids = Array.from(
          { length: others },
          (_, index) => `more-${index}`,
        );
        for (const id of position === "first"
          ? ["restored", ...ids]
          : [...ids, "restored"])
          await f.other.discardRestored(id);
        await f.reopen(f.client);
        expect((await f.saved()).draft).toBe("Typed\n\nRecovered");
        expect(f.client.getSnapshot().draft).toBe("Typed\n\nRecovered");
      } finally {
        f.end();
      }
    },
  );
  it.each([
    [30, "Recovered"],
    [31, ""],
  ])(
    "after an edit saved elsewhere and %i other discards, one later discard leaves an unwritten edit as '%s'",
    async (others, draft) => {
      const f = await fixture(false, { more: others });
      try {
        await f.other.editRestored("restored");
        await f.other.setDraft("");
        for (let index = 0; index < others; index++)
          await f.other.discardRestored(`more-${index}`);
        await f.reopen(f.client);
        f.fail(true);
        await f.client.editRestored("restored");
        f.fail(false);
        expect(f.client.getSnapshot().draft).toBe("Recovered");
        await f.other.discardRestored("restored");
        await f.reopen(f.client);
        expect((await f.saved()).draft).toBe(draft);
        expect(f.client.getSnapshot().draft).toBe(draft);
      } finally {
        f.end();
      }
    },
  );
  it("a send whose composer was emptied during the check keeps another tab's draft", async () => {
    const f = await fixture(false, { restored: "" });
    try {
      const checked = f.checking();
      const sending = f.client.send();
      await flush(20);
      await f.client.setDraft("");
      f.fail(true);
      await f.client.editRestored("restored");
      f.fail(false);
      await f.reopen(f.other);
      await f.other.setDraft("Typed elsewhere");
      expect(f.client.getSnapshot().draft).toBe("");
      checked();
      expect(await sending).toBe(true);
      await flush(20);
      expect(f.sent).toEqual(["Typed"]);
      expect((await f.saved()).draft).toBe("Typed elsewhere");
      expect(f.client.getSnapshot().draft).toBe("Typed elsewhere");
    } finally {
      f.end();
    }
  });
  it("a disposed client's text does not replace a draft it never saw, and its accepted message is removed", async () => {
    const f = await fixture(true);
    try {
      await f.client.send();
      await flush(20);
      await f.reopen(f.client);
      await f.reopen(f.other);
      expect((await f.saved()).pending).toHaveLength(1);
      const held = f.hold();
      f.acceptUnseen();
      await held.entered;
      await f.other.setDraft("Typed elsewhere");
      const typing = f.client.setDraft("Typed last");
      await flush();
      f.client.dispose();
      held.release();
      await typing;
      expect(await f.saved()).toMatchObject({
        draft: "Typed elsewhere",
        pending: [],
      });
    } finally {
      f.end();
    }
  });
});

for (const outcome of ["success", "failure"] as const) {
  it(`publishes the settled upload after leaving and returning (${outcome})`, async () => {
    const storage = createMemoryStorage();
    const upload = deferred<{ id: string }>();
    const started = deferred<void>();
    const base = config({ storage });
    const client = createWaypointClient({
      ...base,
      attachments: {
        upload: () => {
          started.resolve();
          return upload.promise;
        },
      },
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: ["attachments"],
        }),
      },
    });
    try {
      await client.ready;
      await client.setDraft("With file");
      await client.send([
        { name: "a.txt", mediaType: "text/plain", data: new Uint8Array([1]) },
      ]);
      await started.promise;
      await client.switchConversation("other");
      await client.switchConversation("conversation-a");
      expect(client.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
      if (outcome === "success") upload.resolve({ id: "file" });
      else upload.reject(new Error("Synthetic upload failure"));
      await vi.waitFor(() =>
        expect(client.getSnapshot().pending[0]?.failure?.code).toBe(
          "unavailable",
        ),
      );
      const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
      expect(JSON.parse((await storage.get(key))!).pending[0].open).toEqual([]);
      await client.withdraw(client.getSnapshot().pending[0]!.id);
      expect(client.getSnapshot().pending).toEqual([]);
      expect(client.getSnapshot().restored[0]?.content).toBe("With file");
    } finally {
      upload.resolve({ id: "cleanup" });
      client.dispose();
    }
  });
}

for (const read of ["failed", "retired"] as const) {
  it(`retains text typed without a successful storage read (${read})`, async () => {
    const memory = createMemoryStorage();
    const key = JSON.stringify(["waypoint", "account-a", "other"]);
    await memory.set(
      key,
      JSON.stringify({
        revision: 10,
        draftRevision: 10,
        draftWriter: "foreign",
        draft: "Old saved",
        pending: [],
        restored: [],
      }),
    );
    const waiting = deferred<void>();
    let broken = true;
    let first = true;
    const storage = {
      ...memory,
      get: async (at: string) => {
        if (at === key && broken) {
          if (read === "failed") throw new Error("Synthetic read failure");
          if (first) {
            first = false;
            await waiting.promise;
          }
        }
        return memory.get(at);
      },
      compareAndSet: async (
        at: string,
        expected: string | null,
        value: string,
      ) => {
        if (broken) throw new Error("Synthetic write failure");
        return memory.compareAndSet!(at, expected, value);
      },
    };
    const client = createWaypointClient(config({ storage }));
    try {
      await client.ready;
      const visit = client.switchConversation("other");
      await vi.waitFor(() =>
        expect(client.getSnapshot().conversationId).toBe("other"),
      );
      if (read === "failed") await visit;
      await client.setDraft("New locally typed text");
      await client.switchConversation("conversation-a");
      waiting.resolve();
      await visit;
      broken = false;
      await client.switchConversation("other");
      expect(client.getSnapshot().draft).toBe("New locally typed text");
      expect(JSON.parse((await memory.get(key))!).draft).toBe(
        "New locally typed text",
      );
    } finally {
      waiting.resolve();
      client.dispose();
    }
  });
}

for (const saved of [false, true]) {
  it(`removes an accepted message from its original owner after leaving (storage=${saved})`, async () => {
    const storage = saved ? createMemoryStorage() : undefined;
    const delivery = deferred<{ id: string }>();
    const started = deferred<void>();
    const base = config({ storage });
    const send = vi.fn(() => {
      started.resolve();
      return delivery.promise;
    });
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send },
    });
    try {
      await client.ready;
      await client.setDraft("Accepted elsewhere");
      await client.send();
      await started.promise;
      await client.switchConversation("other");
      delivery.resolve({ id: "accepted" });
      await flush(20);
      expect(client.getSnapshot().pending).toEqual([]);
      await client.switchConversation("conversation-a");
      expect(client.getSnapshot().pending).toEqual([]);
      expect(send).toHaveBeenCalledTimes(1);
      if (storage) {
        const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
        expect(JSON.parse((await storage.get(key))!).pending).toEqual([]);
      }
    } finally {
      delivery.resolve({ id: "cleanup" });
      client.dispose();
    }
  });
}

it.each(
  ["before Send", "during beforeSend", "after queueing"].flatMap((when) =>
    ["Captured", "Other text", ""].map((foreign) => ({ when, foreign })),
  ),
)(
  "preserves a foreign draft saved $when: '$foreign'",
  async ({ when, foreign }) => {
    const memory = createMemoryStorage();
    const checking = deferred<void>();
    const writeEntered = deferred<void>();
    const releaseWrite = deferred<void>();
    let hold = when === "after queueing";
    const storage = {
      ...memory,
      compareAndSet: async (
        key: string,
        expected: string | null,
        value: string,
      ) => {
        if (hold && JSON.parse(value).pending.length) {
          hold = false;
          writeEntered.resolve();
          await releaseWrite.promise;
        }
        return memory.compareAndSet!(key, expected, value);
      },
    };
    const beforeSend = vi.fn(() => checking.promise);
    const base = config({ storage, beforeSend });
    const send = vi.fn(base.transport.send);
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send },
    });
    const other = createWaypointClient(config({ storage: memory }));
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    try {
      await Promise.all([client.ready, other.ready]);
      await client.setDraft("Captured");
      let foreignVersion: { draftRevision: number; draftWriter: string };
      const saveForeign = async () => {
        await other.setDraft(foreign);
        const saved = JSON.parse((await memory.get(key))!);
        foreignVersion = {
          draftRevision: saved.draftRevision,
          draftWriter: saved.draftWriter,
        };
      };
      if (when === "before Send") await saveForeign();
      const sending = client.send();
      await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
      if (when === "during beforeSend") {
        await saveForeign();
        await client.refresh();
      }
      checking.resolve();
      expect(await sending).toBe(true);
      if (when === "after queueing") {
        await writeEntered.promise;
        await saveForeign();
        releaseWrite.resolve();
      }
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(client.getSnapshot().sending).toBe(false));
      expect(send.mock.calls[0]![0]).toMatchObject({ content: "Captured" });
      expect(JSON.parse((await memory.get(key))!)).toMatchObject({
        draft: foreign,
        ...foreignVersion!,
      });
      await client.switchConversation("other");
      await client.switchConversation("conversation-a");
      expect(client.getSnapshot().draft).toBe(foreign);
    } finally {
      checking.resolve();
      releaseWrite.resolve();
      client.dispose();
      other.dispose();
    }
  },
);

it("releases only the withdrawn id after navigation and a failed write", async () => {
  const memory = createMemoryStorage();
  const reading = deferred<void>();
  const releaseRead = deferred<void>();
  const writing = deferred<void>();
  const releaseFailure = deferred<void>();
  let holdRead = false;
  let failWithdrawal = false;
  let id = "";
  const storage = {
    ...memory,
    get: async (key: string) => {
      if (holdRead) {
        holdRead = false;
        reading.resolve();
        await releaseRead.promise;
      }
      return memory.get(key);
    },
    compareAndSet: async (
      key: string,
      expected: string | null,
      value: string,
    ) => {
      const record = JSON.parse(value);
      if (
        failWithdrawal &&
        !record.pending.some((row: { id: string }) => row.id === id)
      ) {
        failWithdrawal = false;
        writing.resolve();
        await releaseFailure.promise;
        throw new Error("Synthetic withdrawal failure");
      }
      return memory.compareAndSet!(key, expected, value);
    },
  };
  const base = config({ storage });
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "refused" };
      },
    },
  });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await client.ready;
    await client.setDraft("Withdraw me");
    await client.send();
    await vi.waitFor(() =>
      expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
    );
    id = client.getSnapshot().pending[0]!.id;
    holdRead = true;
    const switching = client.switchConversation("other");
    await reading.promise;
    failWithdrawal = true;
    const withdrawing = client.withdraw(id);
    expect(client.getSnapshot().withdrawing).toEqual([id]);
    releaseRead.resolve();
    await writing.promise;
    await vi.waitFor(() =>
      expect(client.getSnapshot().conversation?.id).toBe("other"),
    );
    releaseFailure.resolve();
    await Promise.all([withdrawing, switching]);
    expect(client.getSnapshot().withdrawing).toEqual([]);
    expect(client.getSnapshot().problem).toBeNull();
    expect(client.getSnapshot().draft).toBe("");
    await client.switchConversation("conversation-a");
    expect(client.getSnapshot().pending[0]?.id).toBe(id);
    await client.withdraw(id);
    expect(client.getSnapshot().pending).toEqual([]);
    expect(client.getSnapshot().restored[0]?.content).toBe("Withdraw me");
  } finally {
    releaseRead.resolve();
    releaseFailure.resolve();
    client.dispose();
    error.mockRestore();
  }
});

for (const conflict of [false, true]) {
  it(`keeps an already started draft write ordinary when Send follows (conflict=${conflict})`, async () => {
    const memory = createMemoryStorage();
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    const getEntered = deferred<void>(),
      getRelease = deferred<void>();
    const casEntered = deferred<void>(),
      casRelease = deferred<void>();
    let holdGet = false,
      holdCas = false;
    const prepared: string[] = [];
    const storage = {
      ...memory,
      get: async (at: string) => {
        if (holdGet) {
          holdGet = false;
          getEntered.resolve();
          await getRelease.promise;
        }
        return memory.get(at);
      },
      compareAndSet: async (
        at: string,
        expected: string | null,
        value: string,
      ) => {
        if (holdCas) {
          holdCas = false;
          prepared.push(JSON.parse(expected!).draft, JSON.parse(value).draft);
          casEntered.resolve();
          await casRelease.promise;
        }
        return memory.compareAndSet!(at, expected, value);
      },
    };
    const base = config({ storage });
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send: () => new Promise(() => {}) },
    });
    const other = createWaypointClient(config({ storage: memory }));
    try {
      await Promise.all([client.ready, other.ready]);
      holdGet = true;
      holdCas = true;
      const writing = client.setDraft("Local");
      await getEntered.promise;
      await other.setDraft("Foreign");
      getRelease.resolve();
      await casEntered.promise;
      expect(prepared).toEqual(["Foreign", "Local"]);
      expect(await client.send()).toBe(true);
      if (conflict) await other.setDraft("Later foreign");
      casRelease.resolve();
      await writing;
      await vi.waitFor(async () =>
        expect(JSON.parse((await memory.get(key))!).pending).toHaveLength(1),
      );
      const saved = JSON.parse((await memory.get(key))!);
      expect(saved.draft).toBe("");
      expect(saved.pending[0].content).toBe("Local");
    } finally {
      getRelease.resolve();
      casRelease.resolve();
      client.dispose();
      other.dispose();
    }
  });
}
