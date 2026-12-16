// An overdue reply can be waited for again: the row stops saying overdue
// and says it again only after another long gap with no progress.
import { it, expect } from "vitest";
import { createWaypointClient, replyRow } from "../../src/core/client";
import type { Message } from "../../src/protocol/generated";
import { config, createManualClock, flush } from "../support/client";

const user: Message = {
  id: "u",
  role: "user",
  content: "Hi",
  blocks: [],
  createdAt: 0,
};
const streaming: Message = {
  id: "a",
  role: "assistant",
  content: "The first",
  blocks: [],
  createdAt: 1,
  status: "writing",
};

for (const method of ["send", "reply", "replyOutcome"] as const)
  it(`keeps a legacy accepted message waiting for its local request minimum through ${method}`, async () => {
    const base = config();
    const manual = createManualClock(60_000);
    let accepted = false;
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
      transport: {
        ...base.transport,
        negotiate: async () => ({ protocol: "1.0", capabilities: [] }),
        send: async (reply) => {
          accepted = true;
          return { id: reply.clientReplyId };
        },
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: accepted ? [user] : [],
        }),
      },
    });
    try {
      await client.ready;
      if (method === "send") {
        await client.setDraft("Hi");
        expect(await client.send()).toBe(true);
      } else {
        await client[method]({
          kind: "message",
          clientReplyId: "request",
          clientMessageId: "request",
          content: "Hi",
        });
      }
      await flush();
      expect(client.getSnapshot().pending).toEqual([]);
      expect(client.getSnapshot().replyState).toBe("writing");
      await manual.advance(14_999);
      expect(client.getSnapshot().replyState).toBe("writing");
      await manual.advance(1);
      expect(client.getSnapshot().replyState).toBe("overdue");
    } finally {
      client.dispose();
    }
  });

for (const ending of [
  "user turn",
  "switch",
  "revisit",
  "assistant",
  "empty",
] as const)
  it(`retires the legacy request minimum when its ${ending} changes`, async () => {
    const base = config();
    const manual = createManualClock(60_000);
    let messages: Message[] = [];
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
      transport: {
        ...base.transport,
        negotiate: async () => ({ protocol: "1.0", capabilities: [] }),
        send: async (reply) => {
          messages = [user];
          return { id: reply.clientReplyId };
        },
        read: async (id) => ({ protocol: "1.0", id, title: "Chat", messages }),
      },
    });
    try {
      await client.ready;
      await client.reply({
        kind: "message",
        clientReplyId: "request",
        clientMessageId: "request",
        content: "Hi",
      });
      if (ending === "switch" || ending === "revisit")
        await client.switchConversation(
          ending === "switch" ? "conversation-b" : "conversation-a",
        );
      else {
        messages =
          ending === "user turn"
            ? [{ ...user, id: "next" }]
            : ending === "assistant"
              ? [user, { ...streaming, status: "completed" }]
              : [];
        await client.refresh();
        if (ending !== "user turn") {
          messages = [user];
          await client.refresh();
        }
      }
      expect(client.getSnapshot().replyState).toBe("overdue");
    } finally {
      client.dispose();
    }
  });

for (const owned of [false, true])
  it(`uses the ${owned ? "host-owned" : "unowned"} deadline with a legacy local request minimum`, async () => {
    const base = config();
    const manual = createManualClock(60_000);
    let accepted = false;
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
      transport: {
        ...base.transport,
        negotiate: async () => ({ protocol: "1.0", capabilities: [] }),
        send: async (reply) => {
          accepted = true;
          return { id: reply.clientReplyId };
        },
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: accepted ? [user] : [],
          replyOverdueAt: owned ? 0 : 90_000,
          ...(owned && { replyOverdueFor: "u", replyOverdueVersion: 1 }),
        }),
      },
    });
    try {
      await client.ready;
      await client.reply({
        kind: "message",
        clientReplyId: "request",
        clientMessageId: "request",
        content: "Hi",
      });
      expect(client.getSnapshot().replyState).toBe(
        owned ? "overdue" : "writing",
      );
      if (!owned) {
        await manual.advance(29_999);
        expect(client.getSnapshot().replyState).toBe("writing");
        await manual.advance(1);
        expect(client.getSnapshot().replyState).toBe("overdue");
      }
    } finally {
      client.dispose();
    }
  });

it("keeps a refused legacy request from extending the previous user turn", async () => {
  const base = config();
  const manual = createManualClock(60_000);
  let accepted = false;
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({ protocol: "1.0", capabilities: [] }),
      send: async (reply) => {
        if (accepted) throw { code: "refused", id: reply.clientReplyId };
        accepted = true;
        await manual.advance(5_000);
        return { id: reply.clientReplyId };
      },
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: accepted ? [user] : [],
      }),
    },
  });
  const request = (id: string) =>
    client.reply({
      kind: "message",
      clientReplyId: id,
      clientMessageId: id,
      content: "Hi",
    });
  try {
    await client.ready;
    expect(await request("first")).toBe(true);
    await manual.advance(5_000);
    expect(await request("second")).toBe(false);
    await manual.advance(4_999);
    expect(client.getSnapshot().replyState).toBe("writing");
    await manual.advance(1);
    expect(client.getSnapshot().replyState).toBe("overdue");
  } finally {
    client.dispose();
  }
});

it("a reply being written is not overdue before the wait it was given ends", () => {
  const input = { messages: [user, streaming], pending: [], activityAt: 0 };
  expect(replyRow({ ...input, now: 20_000 })).toBe("overdue");
  expect(replyRow({ ...input, now: 20_000, heldUntil: 35_000 })).toBe(
    "writing",
  );
  expect(replyRow({ ...input, now: 35_000, heldUntil: 35_000 })).toBe(
    "overdue",
  );
});

for (const [name, messages] of [
  ["never started", [user]],
  ["stalled", [user, streaming]],
] as const)
  it(`keep waiting on a reply that ${name} waits another 15 seconds`, async () => {
    const manual = createManualClock(0);
    const base = config();
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
      transport: {
        ...base.transport,
        read: async () => ({
          protocol: "1.0",
          id: "conversation-a",
          title: "Chat",
          messages: [...messages],
        }),
      },
    });
    await client.ready;
    await manual.advance(16_000);
    expect(client.getSnapshot().replyState).toBe("overdue");
    client.keepWaiting();
    expect(client.getSnapshot().replyState).toBe("writing");
    await manual.advance(14_000);
    expect(client.getSnapshot().replyState).toBe("writing");
    await manual.advance(1_500);
    expect(client.getSnapshot().replyState).toBe("overdue");
    client.dispose();
  });

it("retrying an overdue reply reads the conversation again and waits again", async () => {
  const manual = createManualClock(0);
  const base = config();
  let reads = 0;
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      read: async () => {
        reads++;
        return {
          protocol: "1.0",
          id: "conversation-a",
          title: "Chat",
          messages: [user],
        };
      },
    },
  });
  await client.ready;
  await manual.advance(16_000);
  const before = reads;
  await client.retryReply();
  expect(reads).toBe(before + 1);
  expect(client.getSnapshot().replyState).toBe("writing");
  client.dispose();
});
