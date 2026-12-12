import { it, expect, vi } from "vitest";
import { createWaypointClient } from "../../src/core/client";
import { config, createManualClock } from "../support/client";

it("repeated Keep waiting extends the local hold without sending or reading", async () => {
  const base = config();
  const clock = createManualClock(0);
  const read = vi.fn(async (id: string) => ({
    protocol: "1.0",
    id,
    title: "Chat",
    messages: [
      {
        id: "a",
        role: "assistant" as const,
        content: "Partial",
        blocks: [],
        createdAt: 0,
        status: "writing" as const,
      },
    ],
  }));
  const send = vi.fn(base.transport.send);
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: clock.clock },
    transport: { ...base.transport, read, send },
  });
  try {
    await client.ready;
    await clock.advance(15001);
    expect(client.getSnapshot().replyState).toBe("overdue");
    client.keepWaiting();
    await clock.advance(10000);
    client.keepWaiting();
    await clock.advance(5001);
    expect(client.getSnapshot().replyState).toBe("writing");
    await clock.advance(10000);
    expect(client.getSnapshot().replyState).toBe("overdue");
    expect(read).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  } finally {
    client.dispose();
  }
});

it.each(["switch", "revisit", "same visit", "dispose"] as const)(
  "a Keep waiting hold does not survive %s",
  async (operation) => {
    const base = config();
    const clock = createManualClock(1000);
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: clock.clock },
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          replyOverdueAt: 1,
          replyOverdueFor: "a",
          replyOverdueVersion: 1,
          messages: [
            {
              id: "a",
              role: "assistant",
              content: "Partial",
              blocks: [],
              createdAt: 0,
              status: "writing",
              versionIndex: 1,
            },
          ],
        }),
      },
    });
    try {
      await client.ready;
      expect(client.getSnapshot().replyState).toBe("overdue");
      client.keepWaiting();
      expect(client.getSnapshot().replyState).toBe("writing");
      if (operation === "dispose") {
        client.dispose();
        const before = client.getSnapshot();
        await clock.advance(30000);
        expect(client.getSnapshot()).toBe(before);
        expect(clock.pending()).toBe(0);
      } else {
        await client.switchConversation(
          operation === "same visit" ? "conversation-a" : "other",
        );
        if (operation === "revisit")
          await client.switchConversation("conversation-a");
        expect(client.getSnapshot().replyState).toBe("overdue");
      }
    } finally {
      client.dispose();
    }
  },
);

it("the injected clock advances a quiet reply to overdue", async () => {
  let now = 0;
  let scheduled: { fn: () => void; ms: number } | undefined;
  const base = config();
  const client = createWaypointClient({
    ...base,
    platform: {
      ...base.platform,
      clock: {
        now: () => now,
        setTimeout: (fn, ms) => {
          scheduled = { fn, ms };
          return 1;
        },
        clearTimeout: () => {},
      },
    },
    transport: {
      ...base.transport,
      read: async () => ({
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        messages: [
          {
            id: "user-a",
            role: "user",
            content: "Hello",
            blocks: [],
            createdAt: 0,
          },
        ],
        replyOverdueAt: 20000,
      }),
    },
  });
  await client.ready;
  expect(client.getSnapshot().replyState).toBe("writing");
  expect(scheduled?.ms).toBe(20000);
  now = 20000;
  scheduled!.fn();
  expect(client.getSnapshot().replyState).toBe("overdue");
  client.dispose();
});
