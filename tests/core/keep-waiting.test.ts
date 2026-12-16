// An overdue reply can be waited for again: the row stops saying overdue
// and says it again only after another long gap with no progress.
import { it, expect } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  replyRow,
  type TransportEvent,
} from "../../src/core/client";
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

it("excludes a live user absent from the page outline when dispatching a legacy request", async () => {
  const base = config();
  const manual = createManualClock(60_000);
  let frame!: (event: TransportEvent) => void;
  let messages: Message[] = [user];
  const live: Message = { ...user, id: "live", createdAt: 60_000 };
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({ protocol: "1.0", capabilities: [] }),
      subscribe: (_id, next) => {
        frame = next;
        return () => {};
      },
      readPage: async (id) => ({
        snapshotId: "page",
        olderCursor: null,
        heldClientMessageIds: [],
        outline: messages.map((message) => ({
          id: message.id,
          role: message.role,
          text: message.content,
          revision: "1",
        })),
        conversation: { protocol: "1.0", id, title: "Chat", messages },
      }),
      send: async (reply) => {
        messages = [user, live];
        return { id: reply.clientReplyId };
      },
    },
  });
  try {
    await client.ready;
    frame({
      type: "frame",
      frame: {
        type: "message.start",
        protocol: "1.0",
        sequence: 1,
        role: "user",
        messageId: "live",
      },
    });
    expect(client.getSnapshot().conversation?.messages.at(-1)?.id).toBe("live");
    expect(
      client.getSnapshot().history?.outline.map((entry) => entry.id),
    ).toEqual(["u"]);
    await manual.advance(15_000);
    expect(client.getSnapshot().replyState).toBe("overdue");
    expect(
      await client.reply({
        kind: "message",
        clientReplyId: "next",
        clientMessageId: "next",
        content: "Next",
      }),
    ).toBe(true);
    expect(client.getSnapshot().replyState).toBe("overdue");
    messages = [user, live, { ...user, id: "next" }];
    await client.refresh();
    expect(client.getSnapshot().replyState).toBe("writing");
    await manual.advance(15_000);
    expect(client.getSnapshot().replyState).toBe("overdue");
  } finally {
    client.dispose();
  }
});

async function legacyRequests(initial: Message[] = []) {
  const base = config();
  const manual = createManualClock(60_000);
  let messages = initial;
  let missing = false;
  const pending = new Map<
    string,
    { accept(): void; refuse(error: unknown): void }
  >();
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({ protocol: "1.0", capabilities: [] }),
      read: async (id) => {
        if (missing) throw new ConversationReadError(id, 404);
        return { protocol: "1.0", id, title: "Chat", messages };
      },
      send: (reply) =>
        new Promise<{ id: string }>((resolve, reject) => {
          pending.set(
            reply.kind === "message"
              ? (reply.content ?? "")
              : reply.clientReplyId,
            {
              accept: () => resolve({ id: reply.clientReplyId }),
              refuse: reject,
            },
          );
        }),
    },
  });
  await client.ready;
  return {
    client,
    manual,
    pending,
    show(value: Message[]) {
      messages = value;
      missing = false;
    },
    disappear() {
      missing = true;
    },
    async issue(method: "send" | "reply" | "replyOutcome", id: string) {
      if (method === "send") {
        await client.setDraft(id);
        return client.send();
      }
      return client[method]({
        kind: "message",
        clientReplyId: id,
        clientMessageId: id,
        content: id,
      });
    },
  };
}

for (const method of ["send", "reply", "replyOutcome"] as const)
  it(`leaves a stale legacy user overdue and waits for the new user through ${method}`, async () => {
    const host = await legacyRequests([user, { ...user, id: "previous" }]);
    const { client, manual, pending } = host;
    try {
      expect(client.getSnapshot().replyState).toBe("overdue");
      const sent = host.issue(method, "next");
      await flush();
      expect(pending.has("next")).toBe(true);
      pending.get("next")!.accept();
      await sent;
      await flush();
      expect(client.getSnapshot().pending).toEqual([]);
      expect(client.getSnapshot().replyState).toBe("overdue");
      host.show([user]);
      await client.refresh();
      expect(client.getSnapshot().replyState).toBe("overdue");
      await manual.advance(5_000);
      host.show([user, { ...user, id: "next" }]);
      await client.refresh();
      expect(client.getSnapshot().replyState).toBe("writing");
      await manual.advance(9_999);
      expect(client.getSnapshot().replyState).toBe("writing");
      await manual.advance(1);
      expect(client.getSnapshot().replyState).toBe("overdue");
    } finally {
      client.dispose();
    }
  });

for (const [firstMethod, secondMethod] of [
  ["send", "reply"],
  ["reply", "send"],
  ["reply", "reply"],
  ["replyOutcome", "replyOutcome"],
] as const)
  for (const reversed of [false, true])
    it(`keeps the newest legacy dispatch minimum through ${firstMethod} then ${secondMethod} with ${reversed ? "reversed" : "ordered"} acceptance`, async () => {
      const host = await legacyRequests();
      const { client, manual, pending } = host;
      try {
        const first = host.issue(firstMethod, "first");
        await flush();
        expect(pending.has("first")).toBe(true);
        await manual.advance(5_000);
        const second = host.issue(secondMethod, "second");
        await flush();
        expect(pending.has("second")).toBe(true);
        host.show([
          { ...user, id: "first" },
          { ...user, id: "second" },
        ]);
        pending.get(reversed ? "second" : "first")!.accept();
        await flush();
        await manual.advance(5_000);
        pending.get(reversed ? "first" : "second")!.accept();
        await Promise.all([first, second]);
        await flush();
        expect(client.getSnapshot().pending).toEqual([]);
        expect(client.getSnapshot().replyState).toBe("writing");
        await manual.advance(9_999);
        expect(client.getSnapshot().replyState).toBe("writing");
        await manual.advance(1);
        expect(client.getSnapshot().replyState).toBe("overdue");
      } finally {
        client.dispose();
      }
    });

for (const method of ["send", "reply", "replyOutcome"] as const)
  it(`keeps a legacy dispatch minimum through partial visibility via ${method}`, async () => {
    const host = await legacyRequests();
    const { client, manual, pending } = host;
    try {
      const first = host.issue(method, "first");
      await flush();
      pending.get("first")!.accept();
      await first;
      await flush();
      await manual.advance(5_000);
      const second = host.issue(method, "second");
      await flush();
      host.show([{ ...user, id: "first" }]);
      pending.get("second")!.accept();
      await second;
      await flush();
      expect(client.getSnapshot().replyState).toBe("writing");
      await manual.advance(5_000);
      host.show([
        { ...user, id: "first" },
        { ...user, id: "second" },
      ]);
      await client.refresh();
      expect(client.getSnapshot().replyState).toBe("writing");
      await manual.advance(9_999);
      expect(client.getSnapshot().replyState).toBe("writing");
      await manual.advance(1);
      expect(client.getSnapshot().replyState).toBe("overdue");
    } finally {
      client.dispose();
    }
  });

for (const method of ["send", "reply", "replyOutcome"] as const)
  for (const unknown of [false, true])
    it(`keeps a later ${unknown ? "unknown" : "refused"} legacy request from changing the accepted minimum through ${method}`, async () => {
      const host = await legacyRequests();
      const { client, manual, pending } = host;
      try {
        const first = host.issue(method, "first");
        await flush();
        host.show([{ ...user, id: "first" }]);
        pending.get("first")!.accept();
        await first;
        await flush();
        await manual.advance(5_000);
        const second = host.issue(method, "second");
        await flush();
        pending
          .get("second")!
          .refuse(
            unknown
              ? new Error("connection lost")
              : { code: "refused", id: "second" },
          );
        await second;
        await flush();
        expect(client.getSnapshot().replyState).toBe("writing");
        await manual.advance(9_999);
        expect(client.getSnapshot().replyState).toBe("writing");
        await manual.advance(1);
        expect(client.getSnapshot().replyState).toBe("overdue");
      } finally {
        client.dispose();
      }
    });

for (const method of ["send", "reply", "replyOutcome"] as const)
  it(`retires a legacy accepted minimum after switching away and back through ${method}`, async () => {
    const host = await legacyRequests();
    const { client, pending } = host;
    try {
      const sent = host.issue(method, "next");
      await flush();
      host.show([user]);
      pending.get("next")!.accept();
      await sent;
      await flush();
      expect(client.getSnapshot().replyState).toBe("writing");
      await client.switchConversation("conversation-b");
      await client.switchConversation("conversation-a");
      expect(client.getSnapshot().replyState).toBe("overdue");
    } finally {
      client.dispose();
    }
  });

it("keeps a legacy accepted minimum across a missing read within its visit", async () => {
  const host = await legacyRequests();
  const { client, manual, pending } = host;
  try {
    const sent = host.issue("reply", "next");
    await flush();
    pending.get("next")!.accept();
    await sent;
    host.disappear();
    expect((await client.refresh()).kind).toBe("missing");
    host.show([user]);
    await client.refresh();
    expect(client.getSnapshot().replyState).toBe("writing");
    await manual.advance(15_000);
    expect(client.getSnapshot().replyState).toBe("overdue");
  } finally {
    client.dispose();
  }
});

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
  it(`${ending === "switch" || ending === "revisit" ? "retires" : "retains"} the legacy request minimum when its ${ending} changes`, async () => {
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
      expect(client.getSnapshot().replyState).toBe(
        ending === "switch" || ending === "revisit" ? "overdue" : "writing",
      );
      await manual.advance(15_000);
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
