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
