import { afterEach, expect, it, vi } from "vitest";
import {
  createWaypointClient,
  type ClientSnapshot,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import type {
  Conversation,
  Frame,
  Message,
  Reply,
} from "../../src/protocol/generated";
import { config, createManualClock, flush } from "../support/client";
import {
  assistant as reply,
  awaitedHost,
  user as sent,
  type AwaitedHost,
} from "../support/awaited";

const clients: WaypointClient[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.dispose()));
const user: Message = {
  id: "u",
  role: "user",
  content: "Question",
  createdAt: 0,
  blocks: [],
};
const writer: Message = {
  id: "a",
  role: "assistant",
  content: "Partial",
  createdAt: 1,
  status: "writing",
  blocks: [],
  versionIndex: 1,
};
type HostConversation = Conversation & {
  replyOverdueFor?: string | null;
  replyOverdueVersion?: number;
  replyExpectedId?: string;
  replyLabel?: string | null;
};
function harness(
  fields: Partial<HostConversation> = {},
  paged = false,
  capabilities = ["reply-stop"],
  agreed = capabilities.includes("reply-stop"),
) {
  const manual = createManualClock(1000);
  let current: HostConversation = {
    protocol: "1.0",
    id: "conversation-a",
    title: "Chat",
    messages: [user],
    ...fields,
  };
  let held: Promise<void> | undefined;
  let listener: (event: TransportEvent) => void = () => {};
  let sequence = 0;
  const base = config();
  const regenerate = vi.fn(async () => {});
  const read = vi.fn(async () => {
    const snapshot = structuredClone(current);
    const gate = held;
    held = undefined;
    if (gate) await gate;
    return snapshot;
  });
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock, ids: () => "next-user" },
    versions: { regenerate, edit: async () => {}, select: async () => {} },
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities,
        ...(agreed && { agreementId: "binding" }),
      }),
      read,
      ...(paged
        ? {
            readPage: async () => {
              const conversation = await read();
              return {
                conversation,
                snapshotId: JSON.stringify(conversation),
                olderCursor: null,
                heldClientMessageIds: [],
                outline: conversation.messages.map((message) => ({
                  id: message.id,
                  role: message.role,
                  sender: message.sender,
                  text: message.content,
                  revision: JSON.stringify(message),
                })),
              };
            },
          }
        : {}),
      subscribe: (_id, value) => {
        listener = value;
        return () => {};
      },
    },
  });
  clients.push(client);
  const snapshot = () =>
    client.getSnapshot() as ClientSnapshot & {
      replyPresentation?: "writing" | "waiting" | "expected";
      replyBusy?: { label?: string; overdue: boolean };
    };
  return {
    client,
    manual,
    snapshot,
    read,
    regenerate,
    set(value: Partial<HostConversation>) {
      current = { ...current, ...value };
    },
    frame(value: Record<string, unknown>) {
      listener({
        type: "frame",
        frame: { protocol: "1.0", sequence: ++sequence, ...value } as Frame,
      });
    },
    status(status: "open" | "reconnecting") {
      listener({ type: "status", status });
    },
    hold() {
      let release!: () => void;
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}

it.each([
  ["expected with empty history shows the busy row", []],
  [
    "expected at mount after a completed assistant offers no writer controls",
    [{ ...writer, status: "completed" }],
  ],
] as const)("%s", async (_name, messages) => {
  const h = harness({
    messages: [...messages],
    replyStatus: "expected",
    replyLabel: "Discussing",
  });
  await h.client.ready;
  expect(h.snapshot().replyState).toBe("expected");
  expect(h.snapshot().replyBusy).toEqual({
    label: "Discussing",
    overdue: false,
  });
  expect(h.client.canStopReply()).toBe(false);
  expect(h.manual.pending()).toBe(0);
});

it("expected ignores an old user timestamp", async () => {
  const h = harness({ replyStatus: "expected" });
  await h.client.ready;
  await h.manual.advance(60000);
  expect(h.snapshot().replyState).toBe("expected");
  expect(h.manual.pending()).toBe(0);
});

it.each([
  [
    "a matching user owner applies the host deadline without the legacy floor",
    [user],
    "u",
    1,
    "overdue",
  ],
  [
    "read messages without versionIndex use version one",
    [user],
    "u",
    1,
    "overdue",
  ],
  [
    "an older user owner does not control the current user wait",
    [user],
    "previous",
    1,
    "writing",
  ],
  [
    "an unowned user deadline retains the legacy 15-second floor",
    [user],
    null,
    undefined,
    "writing",
  ],
  [
    "a matching writer owner stays overdue while text streams",
    [user, writer],
    "a",
    1,
    "overdue",
  ],
  [
    "an older writer owner does not control the current writer",
    [user, writer],
    "previous",
    1,
    "writing",
  ],
  [
    "an unowned writer deadline keeps the content stall",
    [user, writer],
    null,
    undefined,
    "writing",
  ],
  [
    "a regenerated writer is not overdue from its previous version's owned deadline",
    [user, { ...writer, versionIndex: 2 }],
    "a",
    1,
    "writing",
  ],
] as const)("%s", async (_name, messages, owner, version, expected) => {
  const h = harness({
    messages: [...messages],
    replyOverdueFor: owner,
    replyOverdueVersion: version,
    replyOverdueAt: 500,
  });
  await h.client.ready;
  expect(h.snapshot().replyState).toBe(expected);
  if (owner === "a" && version === 1 && messages.at(-1)?.versionIndex === 1) {
    h.frame({ type: "text.delta", messageId: "a", text: " more" });
    await flush();
    expect(h.snapshot().replyState).toBe("overdue");
    expect(h.client.canStopReply()).toBe(true);
  }
});

it.each([
  [
    "a matching expected owner applies its host deadline",
    "episode",
    "expected-overdue",
  ],
  [
    "an older expected owner does not control the current busy episode",
    "old-episode",
    "expected",
  ],
  [
    "an unowned expected deadline does not start an overdue timer",
    null,
    "expected",
  ],
  ["a user-tail owner cannot time an expected episode", "u", "expected"],
] as const)("%s", async (_name, owner, expected) => {
  const h = harness({
    replyStatus: "expected",
    replyExpectedId: "episode",
    replyOverdueFor: owner,
    replyOverdueVersion: 1,
    replyOverdueAt: 500,
  });
  await h.client.ready;
  expect(h.snapshot().replyState).toBe(expected);
  expect(h.manual.pending()).toBe(0);
});

it("a matching future writer deadline suppresses the content stall", async () => {
  const h = harness({
    messages: [user, writer],
    replyOverdueFor: "a",
    replyOverdueVersion: 1,
    replyOverdueAt: 50000,
  });
  await h.client.ready;
  await h.manual.advance(20000);
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(29000);
  expect(h.snapshot().replyState).toBe("overdue");
});

it("host deadline extension cancels the old timer", async () => {
  const h = harness({
    messages: [user, writer],
    replyOverdueFor: "a",
    replyOverdueVersion: 1,
    replyOverdueAt: 3000,
  });
  await h.client.ready;
  h.set({ replyOverdueAt: 9000 });
  await h.client.refresh();
  await h.manual.advance(2000);
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(6000);
  expect(h.snapshot().replyState).toBe("overdue");
});

it("disposing a writer removes its reply timer", async () => {
  const h = harness({
    messages: [user, writer],
    replyOverdueFor: "a",
    replyOverdueVersion: 1,
    replyOverdueAt: 3000,
  });
  await h.client.ready;
  expect(h.manual.pending()).toBe(1);
  h.client.dispose();
  expect(h.manual.pending()).toBe(0);
});

it("expected reported during an active writer keeps reply Stop and shows the host busy row", async () => {
  const h = harness({
    messages: [user, writer],
    replyStatus: "expected",
    replyExpectedId: "episode",
    replyLabel: "Discussing",
    replyOverdueFor: "episode",
    replyOverdueAt: 2000,
  });
  await h.client.ready;
  expect(h.snapshot().replyState).toBe("writing");
  expect(h.snapshot().replyBusy).toEqual({
    label: "Discussing",
    overdue: false,
  });
  expect(h.client.canStopReply()).toBe(true);
  await h.manual.advance(1000);
  expect(h.snapshot().replyState).toBe("writing");
  expect(h.snapshot().replyBusy?.overdue).toBe(false);
  h.set({ messages: [user, { ...writer, status: "completed" }] });
  await h.client.refresh();
  expect(h.snapshot().replyState).toBe("expected-overdue");
});

it("a read after the writer start may report the same expected episode", async () => {
  const h = harness({
    replyStatus: "expected",
    replyExpectedId: "episode",
    replyLabel: "Discussing",
  });
  await h.client.ready;
  const release = h.hold();
  const before = h.client.refresh();
  await flush();
  h.frame({
    type: "message.start",
    messageId: "b",
    role: "assistant",
    versionIndex: 1,
  });
  h.frame({ type: "text.delta", messageId: "b", text: "New answer" });
  await flush();
  release();
  expect((await before).kind).toBe("loaded");
  expect(h.snapshot().replyBusy).toBeUndefined();
  expect(h.snapshot().conversation?.messages.at(-1)).toMatchObject({
    id: "b",
    status: "writing",
    content: "New answer",
  });
  expect(h.client.canStopReply()).toBe(true);
  h.set({ messages: [user, { ...writer, id: "b", content: "New answer" }] });
  await h.client.refresh();
  expect(h.snapshot().replyBusy).toEqual({
    label: "Discussing",
    overdue: false,
  });
  expect(h.snapshot().replyState).toBe("writing");
});

it.each([
  ["", ["reply-stop"]],
  [" (client-message-ids)", ["reply-stop", "client-message-ids"]],
])(
  "a completion read for an earlier turn does not silence a newer user message%s",
  async (_name, capabilities) => {
    const h = harness({ replyStatus: "complete" }, false, capabilities);
    await h.client.ready;
    expect(h.snapshot().replyState).toBe("none");
    const release = h.hold();
    const read = h.client.refresh();
    await flush();
    const reads = h.read.mock.calls.length;
    h.frame({ type: "message.start", messageId: "u2", role: "user" });
    await flush();
    // Drawn at once, and asks for no read.
    expect(h.snapshot().conversation?.messages.at(-1)?.id).toBe("u2");
    expect(h.read.mock.calls.length).toBe(reads);
    release();
    expect((await read).kind).toBe("loaded");
    expect(h.snapshot().conversation?.messages.at(-1)?.id).toBe("u2");
    expect(h.snapshot().replyState).toBe("writing");
    h.set({ messages: [user, { ...user, id: "u2" }] });
    await h.client.refresh();
    expect(h.snapshot().replyState).toBe("none");
  },
);

it.each([false, true])(
  "an older read keeps a message started after it was issued (%s)",
  async (empty) => {
    const h = harness({ messages: empty ? [] : [user] });
    await h.client.ready;
    const release = h.hold();
    const read = h.client.refresh();
    await flush();
    h.frame({
      type: "message.start",
      messageId: "b",
      role: "assistant",
      versionIndex: 1,
    });
    h.frame({ type: "text.delta", messageId: "b", text: "Complete text" });
    await flush();
    release();
    expect((await read).kind).toBe("loaded");
    expect(h.snapshot().conversation?.messages.at(-1)).toMatchObject({
      id: "b",
      status: "writing",
      content: "Complete text",
    });
    expect(h.client.canStopReply()).toBe(true);
  },
);

it.each(["whole", "paged"])(
  "a read whose snapshot already contains streamed text does not duplicate it (%s)",
  async (mode) => {
    const h = harness({ messages: [user, writer] }, mode === "paged");
    await h.client.ready;
    h.set({ messages: [user, { ...writer, content: "Partial more" }] });
    const release = h.hold();
    const read = h.client.refresh();
    await flush();
    h.frame({ type: "text.delta", messageId: "a", text: " more" });
    await flush();
    release();
    await read;
    expect(h.snapshot().conversation?.messages.at(-1)?.content).toBe(
      "Partial more",
    );
  },
);

it.each(["whole", "paged"])(
  "a read supplies fields the newer frame did not write (%s)",
  async (mode) => {
    const h = harness({ messages: [user, writer] }, mode === "paged");
    await h.client.ready;
    h.set({ messages: [user, { ...writer, versionCount: 4 }] });
    const release = h.hold();
    const read = h.client.refresh();
    await flush();
    h.frame({ type: "text.delta", messageId: "a", text: " more" });
    await flush();
    release();
    await read;
    expect(h.snapshot().conversation?.messages.at(-1)).toMatchObject({
      content: "Partial more",
      versionCount: 4,
    });
  },
);

it.each(["whole", "paged"])(
  "a read issued after a frame replaces the included overlay (%s)",
  async (mode) => {
    const h = harness({ messages: [user, writer] }, mode === "paged");
    await h.client.ready;
    h.frame({ type: "text.delta", messageId: "a", text: " more" });
    await flush();
    h.set({ messages: [user, { ...writer, content: "Authoritative" }] });
    await h.client.refresh();
    expect(h.snapshot().conversation?.messages.at(-1)?.content).toBe(
      "Authoritative",
    );
  },
);

it("a deadline frame applied after read issuance survives adoption", async () => {
  const h = harness({ messages: [user, writer] });
  await h.client.ready;
  const release = h.hold();
  const read = h.client.refresh();
  await flush();
  h.frame({
    type: "message.start",
    messageId: "a",
    role: "assistant",
    versionIndex: 2,
    replyOverdueFor: "a",
    replyOverdueAt: 500,
  });
  await flush();
  release();
  await read;
  expect(h.snapshot().conversation).toMatchObject({
    replyOverdueFor: "a",
    replyOverdueAt: 500,
    replyOverdueVersion: 2,
  });
  expect(h.snapshot().replyState).toBe("overdue");
});

it("a versionless start keeps the current stream version unknown", async () => {
  const h = harness({ messages: [user, writer] });
  await h.client.ready;
  h.frame({
    type: "message.start",
    messageId: "a",
    role: "assistant",
    replyOverdueFor: "a",
    replyOverdueAt: 500,
  });
  await flush();
  expect(h.snapshot().replyState).toBe("writing");
  await h.client.stopReply();
});

it.each(["expected", "writing", "restart", "user", "user-expected"] as const)(
  "a Keep waiting hold does not carry into a new writer (%s)",
  async (kind) => {
    const isUser = kind === "user" || kind === "user-expected";
    const h = harness(
      kind === "expected"
        ? {
            replyStatus: "expected",
            replyExpectedId: "episode",
            replyOverdueFor: "episode",
            replyOverdueAt: 500,
          }
        : {
            messages: isUser ? [user] : [user, writer],
            replyOverdueFor: isUser ? "u" : "a",
            replyOverdueVersion: 1,
            replyOverdueAt: 500,
          },
    );
    await h.client.ready;
    h.client.keepWaiting();
    if (kind === "user-expected") {
      h.set({
        replyStatus: "expected",
        replyExpectedId: "next",
        replyOverdueFor: "next",
        replyOverdueAt: 500,
      });
      await h.client.refresh();
      expect(h.snapshot().replyState).toBe("expected-overdue");
    } else if (kind === "user") {
      const id = "next-user";
      h.set({
        messages: [user, { ...user, id, clientMessageId: id }],
        replyOverdueFor: id,
        replyOverdueVersion: 1,
        replyOverdueAt: 6000,
      });
      await h.client.setDraft("Another question");
      await h.client.send();
      await h.manual.advance(5000);
      expect(h.snapshot().replyState).toBe("overdue");
    } else {
      const id = kind === "restart" ? "a" : "b";
      h.frame({
        type: "message.start",
        messageId: id,
        role: "assistant",
        versionIndex: kind === "restart" ? 2 : 1,
        replyOverdueFor: id,
        replyOverdueAt: 500,
      });
      await flush();
      expect(h.snapshot().replyState).toBe("overdue");
      expect(h.client.canStopReply()).toBe(true);
    }
  },
);

it("same-owner Keep waiting survives reads and text progress", async () => {
  const h = harness({
    messages: [user, writer],
    replyOverdueFor: "a",
    replyOverdueVersion: 1,
    replyOverdueAt: 500,
  });
  await h.client.ready;
  h.client.keepWaiting();
  await h.client.refresh();
  h.frame({ type: "text.delta", messageId: "a", text: " more" });
  await flush();
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(15000);
  expect(h.snapshot().replyState).toBe("overdue");
});

it("a matching frame updates the writer deadline without waiting for a read", async () => {
  const h = harness({
    messages: [user, writer],
    replyOverdueFor: "a",
    replyOverdueVersion: 1,
    replyOverdueAt: 500,
  });
  await h.client.ready;
  const release = h.hold();
  h.frame({
    type: "stale",
    reads: ["conversation"],
    replyOverdueFor: "a",
    replyOverdueAt: 5000,
    versionIndex: 1,
  });
  await flush();
  expect(h.snapshot().conversation?.replyOverdueAt).toBe(5000);
  expect(h.snapshot().replyState).toBe("writing");
  release();
  await flush();
});
it("an explicit null frame deadline restores the content stall", async () => {
  const h = harness({
    messages: [user, writer],
    replyOverdueFor: "a",
    replyOverdueVersion: 1,
    replyOverdueAt: 500,
  });
  await h.client.ready;
  h.set({ replyOverdueAt: null });
  h.frame({
    type: "stale",
    reads: ["conversation"],
    replyOverdueFor: "a",
    replyOverdueAt: null,
    versionIndex: 1,
  });
  await flush();
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(15000);
  expect(h.snapshot().replyState).toBe("overdue");
});
it.each([undefined, 1, 1.5, "2", 0])(
  "a hint without a version cannot move a regenerated writer's deadline (%s)",
  async (version) => {
    const h = harness({
      messages: [user, { ...writer, versionIndex: 2 }],
      replyOverdueFor: "a",
      replyOverdueVersion: 2,
      replyOverdueAt: 50000,
    });
    await h.client.ready;
    h.frame({
      type: "stale",
      reads: ["conversation"],
      replyOverdueFor: "a",
      replyOverdueAt: 500,
      versionIndex: version,
    });
    await flush();
    expect(h.snapshot().conversation?.replyOverdueAt).toBe(50000);
    expect(h.snapshot().replyState).toBe("writing");
  },
);
it("malformed frame deadline fields are ignored at runtime", async () => {
  const h = harness({ messages: [user, writer] });
  await h.client.ready;
  h.frame({
    type: "message.start",
    messageId: "b",
    role: "assistant",
    versionIndex: 1.5,
    replyOverdueFor: 5,
    replyOverdueAt: "past",
  });
  await flush();
  expect(h.snapshot().conversation?.messages.at(-1)?.id).toBe("b");
  expect(h.snapshot().replyState).toBe("writing");
  expect(h.snapshot().conversation?.replyOverdueAt).toBeUndefined();
});
it("valid frame fields survive boundary normalization", async () => {
  const h = harness();
  await h.client.ready;
  h.frame({
    type: "message.start",
    messageId: "b",
    role: "assistant",
    versionIndex: 3,
    replyOverdueFor: "b",
    replyOverdueAt: 500,
  });
  await flush();
  expect(h.snapshot().conversation?.messages.at(-1)?.versionIndex).toBe(3);
  expect(h.snapshot().replyState).toBe("overdue");
});
it("malformed read busy and recovery fields are treated as absent", async () => {
  const h = harness();
  h.set({
    replyLabel: 5,
    replyExpectedId: {},
    replyStatus: "unknown",
    replyOverdueFor: {},
    replyOverdueVersion: -1,
    replyOverdueAt: Number.POSITIVE_INFINITY,
    replyFailure: { id: false },
  } as unknown as Partial<HostConversation>);
  await h.client.ready;
  expect(h.snapshot().replyBusy).toBeUndefined();
  expect(h.snapshot().replyState).toBe("writing");
  expect(h.snapshot().conversation).toMatchObject({
    replyStatus: undefined,
    replyLabel: undefined,
    replyExpectedId: undefined,
    replyOverdueAt: undefined,
    replyOverdueFor: undefined,
    replyOverdueVersion: undefined,
    replyFailure: undefined,
  });
});
it("busy failure and recovery payloads arrive only through conversation reads", async () => {
  const h = harness();
  await h.client.ready;
  h.frame({
    type: "message.start",
    messageId: "a",
    role: "assistant",
    versionIndex: 1,
    replyStatus: "expected",
    replyExpectedId: "episode",
    replyLabel: "Injected",
    replyFailure: { id: "injected", recovery: { kind: "none" } },
  });
  await flush();
  expect(h.snapshot().replyBusy).toBeUndefined();
  expect(h.snapshot().conversation?.replyFailure).toBeUndefined();
  h.set({
    messages: [user, writer],
    replyStatus: "expected",
    replyExpectedId: "episode",
    replyLabel: "Read label",
  });
  await h.client.refresh();
  expect(h.snapshot().replyBusy).toEqual({
    label: "Read label",
    overdue: false,
  });
});
it.each(["failed", "unavailable", "expected", "complete"] as const)(
  "frame-cleared reply fields are not restored by an older read (%s)",
  async (status) => {
    const h = harness({
      replyStatus: status,
      replyLabel: "Previous label",
      replyExpectedId: "episode",
      replyFailure: {
        id: "failure",
        forMessageId: "u",
        reason: { code: "availability" },
        recovery: { kind: "none" },
      },
    });
    await h.client.ready;
    const release = h.hold();
    const read = h.client.refresh();
    await flush();
    h.frame({
      type: "message.start",
      messageId: "b",
      role: "assistant",
      versionIndex: 1,
    });
    await flush();
    release();
    expect((await read).kind).toBe("loaded");
    expect(h.snapshot().conversation).toMatchObject({
      replyStatus: undefined,
      replyFailure: undefined,
      replyLabel: undefined,
      replyExpectedId: undefined,
    });
    expect(h.snapshot().replyState).toBe("writing");
    expect(h.client.canStopReply()).toBe(true);
  },
);
it("a versionless start does not reuse the previous owned deadline", async () => {
  const h = harness({
    messages: [user, writer],
    replyOverdueFor: "a",
    replyOverdueVersion: 1,
    replyOverdueAt: 500,
  });
  await h.client.ready;
  expect(h.snapshot().replyState).toBe("overdue");
  h.frame({ type: "message.start", messageId: "a", role: "assistant" });
  await flush();
  expect(h.snapshot().replyState).toBe("writing");
});
it("a conversation-failed writing reply never shows writing-overdue copy", async () => {
  const h = harness({
    messages: [user, writer],
    replyStatus: "failed",
    replyFailure: {
      id: "failure",
      forMessageId: "a",
      recovery: { kind: "regenerate", messageId: "a" },
    },
  });
  await h.client.ready;
  await h.manual.advance(60000);
  expect(h.snapshot().replyState).toBe("failed");
  expect(h.snapshot().replyPresentation).toBeUndefined();
  expect(h.client.canStopReply()).toBe(false);
  expect(h.manual.pending()).toBe(0);
});
it("sending while expected preserves the host busy label and control", async () => {
  const h = harness({ replyStatus: "expected", replyLabel: "Discussing" });
  await h.client.ready;
  await h.client.setDraft("Another question");
  await h.client.send();
  expect(h.snapshot().replyState).toBe("expected");
  expect(h.snapshot().replyBusy).toEqual({
    label: "Discussing",
    overdue: false,
  });
});
it("absent replyStatus keeps inferred waiting", async () => {
  const h = harness();
  await h.client.ready;
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(14000);
  expect(h.snapshot().replyState).toBe("overdue");
});
it("overdue Regenerate calls versions for the active writer", async () => {
  const h = harness({
    messages: [user, writer],
    replyOverdueFor: "a",
    replyOverdueVersion: 1,
    replyOverdueAt: 500,
  });
  await h.client.ready;
  await h.client.retryReply();
  expect(h.regenerate).toHaveBeenCalledOnce();
});

it.each(["user", "writer", "expected"] as const)(
  "two tabs with confirmed tails and settled sends resolve the same deadline owner (%s)",
  async (owner) => {
    const fields: Partial<HostConversation> = {
      messages: owner === "writer" ? [user, writer] : [user],
      replyOverdueFor:
        owner === "writer" ? "a" : owner === "user" ? "u" : "episode",
      replyOverdueVersion: owner === "expected" ? undefined : 1,
      replyStatus: owner === "expected" ? "expected" : undefined,
      replyExpectedId: owner === "expected" ? "episode" : undefined,
      replyOverdueAt: 3000,
    };
    const first = harness(fields);
    const second = harness(fields);
    await Promise.all([first.client.ready, second.client.ready]);
    expect(first.snapshot().pending).toEqual([]);
    expect(second.snapshot().pending).toEqual([]);
    expect(first.snapshot().replyState).toBe(second.snapshot().replyState);
    await first.manual.advance(2500);
    await second.manual.advance(2500);
    const overdue = owner === "expected" ? "expected-overdue" : "overdue";
    expect(first.snapshot().replyState).toBe(overdue);
    expect(second.snapshot().replyState).toBe(overdue);
    const reloaded = harness(fields);
    await reloaded.client.ready;
    await reloaded.manual.advance(2500);
    expect(reloaded.snapshot().replyState).toBe(overdue);
    expect(reloaded.snapshot().conversation?.replyOverdueAt).toBe(3000);
  },
);

it("an older read does not restore the previous version's blocks under a restarted reply", async () => {
  const old = {
    ...writer,
    blocks: [
      { id: "old-block", type: "unknown", fallback: "Old answer", body: {} },
    ],
  };
  const h = harness({ messages: [user, old] });
  await h.client.ready;
  h.set({ messages: [user, { ...old, versionCount: 7 }] });
  const release = h.hold();
  const read = h.client.refresh();
  await flush();
  h.frame({
    type: "message.start",
    messageId: "a",
    role: "assistant",
    versionIndex: 2,
  });
  h.frame({ type: "text.delta", messageId: "a", text: "New answer" });
  await flush();
  release();
  expect((await read).kind).toBe("loaded");
  expect(h.snapshot().conversation?.messages.at(-1)).toMatchObject({
    content: "New answer",
    blocks: [],
    versionIndex: 2,
    versionCount: 7,
    status: "writing",
  });
});

it.each(["end", "stale", "open", "reconnecting"] as const)(
  "end stale and reconnect keep their existing refresh paths (%s)",
  async (event) => {
    const h = harness(
      { messages: [user, writer] },
      false,
      ["reply-stop"],
      false,
    );
    await h.client.ready;
    const release = h.hold();
    const previous = h.client.refresh();
    await flush();
    const before = h.read.mock.calls.length;
    if (event === "end") h.frame({ type: "message.end", messageId: "a" });
    else if (event === "stale") h.frame({ type: "stale", reads: [] });
    else h.status(event);
    await flush();
    expect(h.read.mock.calls.length).toBe(before + 1);
    release();
    await previous;
  },
);

it("a reconnect read superseding another preserves newer frame overlays", async () => {
  const h = harness({ messages: [user, writer] }, false, ["reply-stop"], false);
  await h.client.ready;
  const releaseFirst = h.hold();
  const first = h.client.refresh();
  await flush();
  const releaseSecond = h.hold();
  const before = h.read.mock.calls.length;
  h.status("reconnecting");
  await flush();
  expect(h.read.mock.calls.length).toBe(before + 1);
  h.frame({ type: "text.delta", messageId: "a", text: " newer" });
  await flush();
  releaseFirst();
  await flush();
  expect(h.snapshot().conversation?.messages.at(-1)?.content).toBe(
    "Partial newer",
  );
  releaseSecond();
  expect((await first).kind).toBe("loaded");
  expect(h.snapshot().conversation?.messages.at(-1)?.content).toBe(
    "Partial newer",
  );
});

it("a host-completed turn ending in a notice does not wait for a reply", async () => {
  const h = harness({
    replyStatus: "complete",
    messages: [
      user,
      {
        id: "notice",
        role: "notice",
        content: "Request accepted",
        blocks: [],
        createdAt: 2,
      },
    ],
  });
  await h.client.ready;
  await h.manual.advance(60000);
  expect(h.snapshot().replyState).toBe("none");
  expect(h.manual.pending()).toBe(0);
});
it("expected with only notices shows the busy row", async () => {
  const h = harness({
    replyStatus: "expected",
    replyLabel: "Discussing",
    messages: [
      {
        id: "notice",
        role: "notice",
        content: "Request accepted",
        blocks: [],
        createdAt: 2,
      },
    ],
  });
  await h.client.ready;
  await h.manual.advance(60000);
  expect(h.snapshot().replyState).toBe("expected");
  expect(h.snapshot().replyBusy).toEqual({
    label: "Discussing",
    overdue: false,
  });
  expect(h.client.canStopReply()).toBe(false);
  expect(h.manual.pending()).toBe(0);
});

// Sent messages the chat waits on, with a host that answers with
// client-message-ids and echoes the id on the stored copy.
const awaited: AwaitedHost[] = [];
afterEach(() => awaited.splice(0).forEach((h) => h.client.dispose()));
function echoing(...args: Parameters<typeof awaitedHost>) {
  const h = awaitedHost(...args);
  awaited.push(h);
  return h;
}
const newest = (h: AwaitedHost) => h.snapshot().awaitedReplies?.at(-1);
const assistantStart = (h: AwaitedHost, messageId: string) =>
  h.frame({ type: "message.start", messageId, role: "assistant" });
const storedSend = async (h: AwaitedHost, content = "Question") => {
  await h.send(content);
  await flush(20);
  const entry = newest(h)!;
  expect(entry).toMatchObject({ status: "stored", state: "waiting" });
  return entry.messageId!;
};

it("a sent entry that waits makes the row waiting, overdue REPLY_STALL_MS after the acceptance, with Keep waiting and Retry", async () => {
  const h = echoing({ store: false });
  await h.ready();
  const states: (string | undefined)[] = [];
  h.client.subscribe(() => {
    if (h.snapshot().pending.length || h.snapshot().awaitedReplies?.length)
      states.push(h.snapshot().replyState);
  });
  await h.send("Question");
  await flush(20);
  expect(newest(h)).toMatchObject({ status: "sent", state: "waiting" });
  expect(states).not.toContain("none");
  expect(h.snapshot().replyPresentation).toBe("waiting");
  await h.manual.advance(14999);
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(1);
  expect(h.snapshot().replyState).toBe("overdue");
  expect(h.client.canRetryReply()).toBe(true);
  h.client.keepWaiting();
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(15000);
  expect(h.snapshot().replyState).toBe("overdue");
});

it("a reply that starts while the send is pending or sent makes the row writing; the entry stays waiting until a read shows the reply after its copy", async () => {
  const h = echoing();
  await h.ready();
  h.holdSends();
  await h.send("Question");
  assistantStart(h, "a1");
  expect(h.snapshot().replyState).toBe("writing");
  expect(h.snapshot().replyPresentation).toBe("writing");
  expect(newest(h)?.state).toBe("waiting");
  h.releaseSend();
  await flush(20);
  // The copy is stored; no read yet holds the reply.
  expect(newest(h)).toMatchObject({ status: "stored", state: "waiting" });
  h.push(reply("a1", "Partial", "writing", 2000));
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("answered");

  const g = echoing({ store: false });
  await g.ready();
  await g.send("Question");
  await flush(20);
  expect(newest(g)?.status).toBe("sent");
  assistantStart(g, "a1");
  expect(g.snapshot().replyState).toBe("writing");
  expect(newest(g)?.state).toBe("waiting");
  g.push(
    sent("m-copy", "Question", newest(g)!.id, 1000),
    reply("a1", "Partial", "writing", 2000),
  );
  await g.client.refresh();
  await flush();
  expect(newest(g)).toMatchObject({ status: "stored", state: "answered" });
});

it("a reply that ends before its read: the placeholder is drawn before the reply starts; the row is the base decision, with no waiting words or actions, until the read; that read answers the entry", async () => {
  const h = echoing();
  await h.ready();
  await storedSend(h);
  expect(h.snapshot().replyPresentation).toBe("waiting");
  assistantStart(h, "a1");
  h.frame({ type: "text.delta", messageId: "a1", text: "Done" });
  h.holdReads();
  h.frame({ type: "message.end", messageId: "a1" });
  await flush();
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  expect(h.snapshot().replyPresentation).not.toBe("waiting");
  expect(h.snapshot().replyState).not.toBe("overdue");
  h.push(reply("a1", "Done", "completed", 2000));
  h.releaseRead();
  await flush(20);
  if (h.heldReadCount()) h.releaseRead();
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("answered");
  expect(h.snapshot().unreadReplies).toEqual([]);
});

it("answered comes only from a read: an assistant message after the copy in its turn answers the entry, whatever its status; a message.start does not; a message from an older page or a new version of an earlier message does not", async () => {
  const h = echoing({
    messages: [
      sent("u0", "Earlier", "earlier-0", 0),
      reply("a0", "Earlier answer", "completed", 1),
    ],
  });
  await h.ready();
  const copy = await storedSend(h);
  assistantStart(h, "a1");
  expect(newest(h)?.state).toBe("waiting");
  // A new version of an earlier reply, and an older message before the
  // copy, are not after it in its turn.
  h.set({
    messages: [
      reply("a-older", "Older", "completed", -1),
      ...h
        .host()
        .messages.map((m) => (m.id === "a0" ? { ...m, versionIndex: 2 } : m)),
    ],
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("waiting");
  h.push(reply("a1", "Failed answer", "failed", 2000));
  await h.client.refresh();
  await flush();
  expect(newest(h)).toMatchObject({ messageId: copy, state: "answered" });
});

it("a reply after the copy in its turn that ends failed answers the entry; the placeholder is drawn before the reply starts; the row shows that failure from the conversation, with its actions, as at the base", async () => {
  const h = echoing();
  await h.ready();
  await storedSend(h);
  expect(h.snapshot().replyPresentation).toBe("waiting");
  h.push(reply("a1", "Broken", "failed", 2000));
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("answered");
  expect(h.snapshot().replyState).toBe("failed");
  expect(h.client.canRetryReply()).toBe(true);
});

it("two sends, the second made before the first reply starts: the row waits for the second on its own clock; the first reply's read does not answer the second when the host stores it in the first send's turn", async () => {
  const h = echoing();
  await h.ready();
  const first = await storedSend(h, "First");
  await h.manual.advance(5000);
  const second = await storedSend(h, "Second");
  expect(h.snapshot().awaitedReplies?.map((e) => e.content)).toEqual([
    "Second",
  ]);
  const messages = h.host().messages;
  const at = messages.findIndex((m) => m.id === first);
  h.set({
    messages: [
      ...messages.slice(0, at + 1),
      reply("a1", "For the first", "completed", 3000),
      ...messages.slice(at + 1),
    ],
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)).toMatchObject({
    messageId: second,
    state: "waiting",
    at: 6000 + 15000,
  });
  expect(h.snapshot().replyState).toBe("writing");
});

it("the same, when the first reply fails with a replyFailure anchored to it: the placeholder is drawn before the first reply starts; the row waits for the second; the failure stays on the first reply", async () => {
  const h = echoing();
  await h.ready();
  const first = await storedSend(h, "First");
  await storedSend(h, "Second");
  const messages = h.host().messages;
  const at = messages.findIndex((m) => m.id === first);
  h.set({
    messages: [
      ...messages.slice(0, at + 1),
      reply("a1", "Broken", "failed", 3000),
      ...messages.slice(at + 1),
    ],
    replyFailure: { id: "failure-1", forMessageId: "a1" },
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("waiting");
  expect(h.snapshot().replyState).toBe("writing");
  expect(h.snapshot().replyPresentation).toBe("waiting");
  const record = h
    .snapshot()
    .replyFailures?.find((f) => f.failure.id === "failure-1");
  expect(record).toMatchObject({ messageId: "a1", active: false });
});

it("an earlier reply's failure is not shown while the newest entry waits", async () => {
  for (const failure of [
    { replyFailure: { id: "failure-0", forMessageId: "a0" } },
    { replyStatus: "failed" as const },
  ]) {
    const h = echoing({
      messages: [
        sent("u0", "Earlier", "earlier-0", 0),
        reply("a0", "Broken", "failed", 1),
      ],
    });
    h.set(failure);
    await h.ready();
    expect(h.snapshot().replyState).toBe("failed");
    // The host reports the bare status only while the failed turn is last.
    if ("replyStatus" in failure) h.set({ replyStatus: undefined });
    const states: (string | undefined)[] = [];
    h.client.subscribe(() => {
      if (h.snapshot().pending.length || h.snapshot().awaitedReplies?.length)
        states.push(h.snapshot().replyState);
    });
    await storedSend(h);
    expect(states).not.toContain("failed");
    expect(h.snapshot().replyState).toBe("writing");
  }
});

it("a replyFailure anchored to the copy, or a failed replyStatus in a read whose tail is the copy, fails that entry only, with the placeholder drawn before the failure arrives; another device's user start after it is drawn, leaves lastStartRead unchanged and the entry failed, and the next read that holds that message after the copy makes the entry ended", async () => {
  for (const kind of ["anchored", "bare"]) {
    const h = echoing();
    await h.ready();
    const copy = await storedSend(h);
    expect(h.snapshot().replyPresentation).toBe("waiting");
    h.set(
      kind === "anchored"
        ? {
            replyStatus: "failed" as const,
            replyFailure: { id: "failure-1", forMessageId: copy },
          }
        : { replyStatus: "failed" },
    );
    await h.client.refresh();
    await flush();
    expect(newest(h)?.state).toBe("failed");
    expect(h.snapshot().replyState).toBe("failed");
    h.frame({
      type: "message.start",
      messageId: "m-other",
      role: "user",
      clientMessageId: "other-device",
    });
    expect(h.snapshot().conversation?.messages.at(-1)?.id).toBe("m-other");
    expect(newest(h)?.state).toBe("failed");
    h.push(sent("m-other", "From another device", "other-device", 2000));
    await h.client.refresh();
    await flush();
    expect(newest(h)?.state).toBe("ended");
  }
});

it("a read issued before a message.start that lands after it, still reporting a failure for the copy's turn, does not fail the entry; a read issued after the start that reports it does", async () => {
  const h = echoing();
  await h.ready();
  const copy = await storedSend(h);
  h.set({
    replyStatus: "failed" as const,
    replyFailure: { id: "failure-1", forMessageId: copy },
  });
  h.holdReads();
  const read = h.client.refresh();
  await flush();
  assistantStart(h, "a1");
  h.releaseRead();
  await read;
  await flush();
  expect(newest(h)?.state).toBe("waiting");
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("failed");
});

it("a failure the latest read no longer reports ends: the entry is waiting again on its own clock, overdue at once when past its deadline; the same for a replyFailure and a bare replyStatus failure", async () => {
  for (const kind of ["anchored", "bare"]) {
    const h = echoing();
    await h.ready();
    const copy = await storedSend(h);
    h.set(
      kind === "anchored"
        ? {
            replyStatus: "failed" as const,
            replyFailure: { id: "failure-1", forMessageId: copy },
          }
        : { replyStatus: "failed" },
    );
    await h.client.refresh();
    await flush();
    expect(newest(h)?.state).toBe("failed");
    await h.manual.advance(5000);
    h.set({ replyFailure: undefined, replyStatus: undefined });
    await h.client.refresh();
    await flush();
    expect(newest(h)).toMatchObject({ state: "waiting", at: 16000 });
    h.set({
      replyStatus: "failed" as const,
      replyFailure: { id: "failure-2", forMessageId: copy },
    });
    await h.client.refresh();
    await flush();
    await h.manual.advance(20000);
    h.set({ replyFailure: undefined, replyStatus: undefined });
    await h.client.refresh();
    await flush();
    expect(newest(h)?.state).toBe("overdue");
    expect(h.snapshot().replyState).toBe("overdue");
  }
});

it("the placeholder is drawn before the reply starts; a turn read as complete and then reported failed is failed with its Retry; a later read without the failure makes it ended again", async () => {
  const h = echoing();
  await h.ready();
  await storedSend(h);
  expect(h.snapshot().replyPresentation).toBe("waiting");
  h.set({ replyStatus: "complete" });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("ended");
  h.set({ replyStatus: "failed" });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("failed");
  expect(h.snapshot().replyState).toBe("failed");
  expect(h.client.canRetryReply()).toBe(true);
  h.set({ replyStatus: "complete" });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("ended");
});

it("an unowned replyOverdueAt 60 s ahead keeps the newest entry waiting 60 s, not 15 s", async () => {
  const h = echoing();
  h.set({ replyOverdueAt: 61000, replyOverdueFor: null });
  await h.ready();
  await storedSend(h);
  expect(newest(h)?.at).toBe(61000);
  await h.manual.advance(15000);
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(45000);
  expect(h.snapshot().replyState).toBe("overdue");
});

it("a replyOverdueAt owned by the copy, with replyOverdueVersion equal to its version, replaces the 15 s stall; a nonmatching owner contributes nothing", async () => {
  const h = echoing();
  await h.ready();
  const copy = await storedSend(h);
  h.set({
    replyOverdueAt: 6000,
    replyOverdueFor: copy,
    replyOverdueVersion: 1,
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.at).toBe(6000);
  h.set({ replyOverdueAt: 90000, replyOverdueFor: "someone-else" });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.at).toBe(16000);
  h.set({
    replyOverdueAt: 90000,
    replyOverdueFor: copy,
    replyOverdueVersion: 2,
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.at).toBe(16000);
});

it("a replyFailure anchored only by a resend target at the copy fails the entry", async () => {
  const h = echoing();
  await h.ready();
  const copy = await storedSend(h);
  h.set({
    replyStatus: "failed" as const,
    replyFailure: {
      id: "failure-1",
      recovery: { kind: "resend", messageId: copy },
    },
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("failed");
});

it("a replyFailure with no forMessageId and no recovery, first supplied in the read whose tail is the copy, fails the entry", async () => {
  const h = echoing();
  await h.ready();
  await storedSend(h);
  h.set({ replyStatus: "failed" as const, replyFailure: { id: "failure-1" } });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("failed");
});

it("the newest entry, waiting and sent, keeps an earlier turn's failure inactive", async () => {
  const h = echoing({
    store: false,
    messages: [
      sent("u0", "Earlier", "earlier-0", 0),
      reply("a0", "Broken", "failed", 1),
    ],
  });
  h.set({ replyFailure: { id: "failure-0", forMessageId: "a0" } });
  await h.ready();
  const record = () =>
    h.snapshot().replyFailures?.find((f) => f.failure.id === "failure-0");
  expect(record()?.active).toBe(true);
  await h.send("Question");
  await flush(20);
  expect(newest(h)).toMatchObject({ status: "sent", state: "waiting" });
  expect(record()?.active).toBe(false);
});

it("Retry for an overdue entry keeps waiting and refreshes; nothing regenerates or resends an earlier reply", async () => {
  const h = echoing({
    messages: [
      sent("u0", "Earlier", "earlier-0", 0),
      reply("a0", "Earlier answer", "completed", 1),
    ],
  });
  await h.ready();
  await storedSend(h);
  await h.manual.advance(15000);
  expect(h.snapshot().replyState).toBe("overdue");
  const reads = h.log.reads;
  const sends = structuredClone(h.log.sends);
  await h.client.retryReply();
  await flush(20);
  expect(h.snapshot().replyState).toBe("writing");
  expect(h.log.reads).toBeGreaterThan(reads);
  expect(h.log.sends).toEqual(sends);
  expect(h.log.regenerates).toEqual([]);
  expect(h.log.recovers).toEqual([]);
});

it("the placeholder is drawn before the failure arrives; Retry for an entry failed with a resend recovery resends the copy only", async () => {
  const h = echoing();
  await h.ready();
  const copy = await storedSend(h);
  expect(h.snapshot().replyPresentation).toBe("waiting");
  h.set({
    replyStatus: "failed" as const,
    replyFailure: {
      id: "failure-1",
      forMessageId: copy,
      recovery: { kind: "resend", messageId: copy },
    },
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("failed");
  expect(h.client.canRetryReply()).toBe(true);
  await h.client.retryReply();
  await flush(20);
  expect(h.log.recovers).toEqual([
    expect.objectContaining({ kind: "resend", messageId: copy }),
  ]);
  expect(h.log.regenerates).toEqual([]);
});

it("the placeholder is drawn before the failure arrives; an entry failed with no recovery or by a bare replyStatus failure offers Retry, which reads the conversation again and sets no state; a read that still reports the failure keeps the row failed", async () => {
  for (const kind of ["anchored", "bare"]) {
    const h = echoing();
    await h.ready();
    const copy = await storedSend(h);
    expect(h.snapshot().replyPresentation).toBe("waiting");
    h.set(
      kind === "anchored"
        ? {
            replyStatus: "failed" as const,
            replyFailure: { id: "failure-1", forMessageId: copy },
          }
        : { replyStatus: "failed" },
    );
    await h.client.refresh();
    await flush();
    expect(h.client.canRetryReply()).toBe(true);
    const reads = h.log.reads;
    await h.client.retryReply();
    await flush(20);
    expect(h.log.reads).toBe(reads + 1);
    expect(h.log.recovers).toEqual([]);
    expect(h.log.regenerates).toEqual([]);
    expect(h.snapshot().replyState).toBe("failed");
  }
});

it("the placeholder is drawn before the failure arrives; an entry failed with recovery kind none offers no Retry", async () => {
  const h = echoing();
  await h.ready();
  const copy = await storedSend(h);
  expect(h.snapshot().replyPresentation).toBe("waiting");
  h.set({
    replyStatus: "failed" as const,
    replyFailure: {
      id: "failure-1",
      forMessageId: copy,
      recovery: { kind: "none" },
    },
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("failed");
  expect(h.client.canRetryReply()).toBe(false);
});

it("the placeholder is drawn before the failure arrives; a failure whose regenerate recovery targets an assistant after the copy leaves the entry answered; the row is the base decision with its regenerate Retry", async () => {
  const h = echoing();
  await h.ready();
  await storedSend(h);
  expect(h.snapshot().replyPresentation).toBe("waiting");
  h.push(reply("a1", "Broken", "failed", 2000));
  h.set({
    replyFailure: {
      id: "failure-1",
      forMessageId: "a1",
      recovery: { kind: "regenerate", messageId: "a1" },
    },
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("answered");
  expect(h.snapshot().replyState).toBe("failed");
  await h.client.retryReply();
  await flush(20);
  expect(h.log.recovers).toEqual([
    expect.objectContaining({ kind: "regenerate", messageId: "a1" }),
  ]);
});

it("a host that recovers by itself after a failure: the placeholder is drawn before the failure arrives; the entry is answered at the read that shows the reply after the copy, not at message.start; the row drops Reply failed", async () => {
  const h = echoing();
  await h.ready();
  const copy = await storedSend(h);
  expect(h.snapshot().replyPresentation).toBe("waiting");
  h.set({
    replyStatus: "failed" as const,
    replyFailure: { id: "failure-1", forMessageId: copy },
  });
  await h.client.refresh();
  await flush();
  expect(h.snapshot().replyState).toBe("failed");
  assistantStart(h, "a1");
  expect(newest(h)?.state).not.toBe("answered");
  expect(h.snapshot().replyState).toBe("writing");
  h.set({ replyFailure: undefined, replyStatus: undefined });
  h.push(reply("a1", "Recovered", "completed", 2000));
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("answered");
  expect(h.snapshot().replyState).toBe("none");
});

const resendable = async (h: AwaitedHost) => {
  const copy = await storedSend(h);
  h.set({
    replyStatus: "failed" as const,
    replyFailure: {
      id: "failure-1",
      forMessageId: copy,
      recovery: { kind: "resend", messageId: copy },
    },
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("failed");
  return copy;
};
const heldRecover = (h: AwaitedHost) => {
  let settle!: (value: unknown) => void;
  let fail!: (error: unknown) => void;
  h.setRecover(
    () =>
      new Promise((resolve, reject) => {
        settle = resolve;
        fail = reject;
      }),
  );
  return {
    accept: () => settle({ accepted: true }),
    refuse: () =>
      settle({
        accepted: false,
        problem: { code: "refused", id: "recover-refused" },
      }),
    fail: (error: unknown) => fail(error),
  };
};

it("a Resend: no deadline while it is in flight; the clock starts when the port resolves, even while the follow-up read is held; with replyOverdueFor naming the copy, the host's 60 s deadline instead", async () => {
  for (const owned of [false, true]) {
    const h = echoing();
    await h.ready();
    const copy = await resendable(h);
    const port = heldRecover(h);
    const retried = h.client.retryReply();
    await flush(20);
    expect(h.log.recovers).toHaveLength(1);
    expect(newest(h)?.at).toBeUndefined();
    await h.manual.advance(2000);
    h.set({
      replyFailure: undefined,
      replyStatus: undefined,
      ...(owned && {
        replyOverdueAt: 3000 + 60000,
        replyOverdueFor: copy,
        replyOverdueVersion: 1,
      }),
    });
    h.holdReads();
    port.accept();
    await flush(20);
    await h.manual.advance(5000);
    h.releaseRead();
    await retried;
    await flush(20);
    expect(newest(h)).toMatchObject({
      state: "waiting",
      at: owned ? 63000 : 3000 + 15000,
    });
  }
});

it("a Resend refused, a Resend that throws, and a Resend not sent set no state: the reason is reported; the entry is failed while the latest read reports the failure and waiting once a read does not", async () => {
  for (const outcome of ["refused", "thrown"]) {
    const h = echoing();
    await h.ready();
    await resendable(h);
    const port = heldRecover(h);
    const retried = h.client.retryReply();
    await flush(20);
    if (outcome === "refused") port.refuse();
    else port.fail({ code: "retryable", id: "recover-failed" });
    await retried;
    await flush(20);
    expect(h.snapshot().problem?.code).toBe(
      outcome === "refused" ? "refused" : "retryable",
    );
    expect(newest(h)?.state).toBe("failed");
    h.set({ replyFailure: undefined, replyStatus: undefined });
    await h.client.refresh();
    await flush();
    expect(newest(h)?.state).toMatch(/waiting|overdue/);
  }
});

it("a Resend whose reply starts before its port throws: the placeholder is drawn while the Resend is in flight and the reply takes its element as the pending item; the read that holds it answers the entry; the error is only reported", async () => {
  const h = echoing();
  await h.ready();
  await resendable(h);
  const port = heldRecover(h);
  const retried = h.client.retryReply();
  await flush(20);
  assistantStart(h, "a1");
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  port.fail({ code: "retryable", id: "recover-failed" });
  await retried;
  await flush(20);
  expect(h.snapshot().problem?.code).toBe("retryable");
  h.set({ replyFailure: undefined, replyStatus: undefined });
  h.push(reply("a1", "Resent answer", "completed", 2000));
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("answered");
});

it("a refused Resend, a thrown one and an accepted one each release the gate: a send right after each is sent", async () => {
  for (const outcome of ["refused", "thrown", "accepted"]) {
    const h = echoing();
    await h.ready();
    // Found by its client id, as at the base, which has no entries.
    await h.send("Question");
    await flush(20);
    const copy = h
      .snapshot()
      .conversation!.messages.find(
        (m) => m.clientMessageId === h.log.sends[0]!.clientReplyId,
      )!.id;
    h.set({
      replyStatus: "failed",
      replyFailure: {
        id: "failure-1",
        forMessageId: copy,
        recovery: { kind: "resend", messageId: copy },
      },
    });
    await h.client.refresh();
    await flush();
    const port = heldRecover(h);
    const retried = h.client.retryReply();
    await flush(20);
    if (outcome === "refused") port.refuse();
    else if (outcome === "thrown")
      port.fail({ code: "retryable", id: "recover-failed" });
    else port.accept();
    await retried;
    await flush(20);
    expect(await h.send("Next")).toBe(true);
  }
});

it("Keep waiting pressed while a written reply is overdue and an entry waits holds the written reply only; the entry's deadline does not move", async () => {
  const h = echoing();
  await h.ready();
  await storedSend(h);
  const at = newest(h)!.at;
  assistantStart(h, "a1");
  await h.manual.advance(15000);
  expect(h.snapshot().replyPresentation).toBe("writing");
  expect(h.snapshot().replyState).toBe("overdue");
  h.client.keepWaiting();
  expect(h.snapshot().replyState).toBe("writing");
  expect(newest(h)?.at).toBe(at);
});

it("Keep waiting pressed before the read still holds after the read stores the send: the entry stays waiting, not overdue, until the held deadline", async () => {
  const h = echoing({ store: false });
  await h.ready();
  await h.send("Question");
  await flush(20);
  const id = newest(h)!.id;
  await h.manual.advance(15000);
  expect(h.snapshot().replyState).toBe("overdue");
  h.client.keepWaiting();
  expect(newest(h)).toMatchObject({ state: "waiting", at: 31000 });
  h.push(sent("m-copy", "Question", id, 1000));
  await h.client.refresh();
  await flush();
  expect(newest(h)).toMatchObject({
    status: "stored",
    state: "waiting",
    at: 31000,
  });
  await h.manual.advance(14999);
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(1);
  expect(h.snapshot().replyState).toBe("overdue");
});

it("an expected episode that ends with no message leaves nothing in the feed; the next send waits on its own clock", async () => {
  const h = echoing();
  h.set({ replyStatus: "expected", replyExpectedId: "episode-1" });
  await h.ready();
  expect(h.snapshot().replyState).toBe("expected");
  h.set({ replyStatus: undefined, replyExpectedId: undefined });
  await h.client.refresh();
  await flush();
  expect(h.snapshot().replyState).toBe("none");
  await h.manual.advance(3000);
  await storedSend(h);
  expect(newest(h)?.at).toBe(4000 + 15000);
});

it("a send whose transport throws after the host stored it, whose reply starts before Retry, with an echoing host and no user message.start for the copy: throw, then the assistant start (the pending item), then Retry pressed before any read holds the copy, then the host deduplicates and accepts, then the read: the reply is drawn at its stored position; one user message, no Sent message beside the echoed copy, and the entry is answered at that read; in another run the read that holds the copy by id lands before Retry: it removes the failed row with its Retry, as at the base, no entry is re-added, and nothing waits for that send", async () => {
  // The host stored the copy but the read right after the throw does not
  // show it yet; a resend under the same id is deduplicated.
  const storedThenThrown = async () => {
    const h = echoing();
    await h.ready();
    let thrown: Extract<Reply, { kind: "message" }> | undefined;
    h.script((sentReply) => {
      if (sentReply.kind === "message") thrown = sentReply;
      return { code: "retryable", id: "send-failed" };
    });
    await h.send("Question");
    await flush(20);
    const id = h.snapshot().pending[0]!.id;
    expect(h.snapshot().pending[0]!.failure?.code).toBe("retryable");
    h.storeUser(thrown!);
    assistantStart(h, "a1");
    expect(h.snapshot().unreadReplies).toEqual(["a1"]);
    return { h, id };
  };
  const users = (h: AwaitedHost) =>
    h.snapshot().conversation!.messages.filter((m) => m.role === "user");
  const one = await storedThenThrown();
  one.h.push(reply("a1", "Answer", "completed", 2000));
  await one.h.client.retry(one.id);
  await flush(20);
  expect(users(one.h)).toHaveLength(1);
  expect(one.h.snapshot().conversation!.messages.map((m) => m.id)).toEqual([
    users(one.h)[0]!.id,
    "a1",
  ]);
  expect(newest(one.h)).toMatchObject({ status: "stored", state: "answered" });

  const two = await storedThenThrown();
  await two.h.client.refresh();
  await flush();
  expect(two.h.snapshot().pending).toEqual([]);
  expect(two.h.snapshot().awaitedReplies).toEqual([]);
});

it("a send whose transport throws after the host stored it, then a second send before the first reply starts, with an echoing host storing the reply after the first copy and no user message.start for either copy: the reply is the pending item at message.start; a Retry of the first pressed while the second is in flight resolves without sending; the read that follows the second send holds the first copy by id and removes the first failed row, as at the base, so no entry is re-added for the first and nothing waits for it; that read draws the reply under the first copy; the second send keeps waiting", async () => {
  const h = echoing();
  await h.ready();
  let thrown: Extract<Reply, { kind: "message" }> | undefined;
  h.script((sentReply) => {
    if (sentReply.kind === "message") thrown = sentReply;
    return { code: "retryable", id: "send-failed" };
  });
  await h.send("First");
  await flush(20);
  const first = h.snapshot().pending[0]!.id;
  h.storeUser(thrown!);
  h.holdSends();
  await h.send("Second");
  assistantStart(h, "a1");
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  const sends = h.log.sends.length;
  await h.client.retry(first);
  await flush();
  expect(h.log.sends).toHaveLength(sends);
  h.push(reply("a1", "For the first", "completed", 2000));
  h.releaseSend();
  await flush(20);
  expect(h.snapshot().pending).toEqual([]);
  const messages = h.snapshot().conversation!.messages;
  expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(messages[0]!.clientMessageId).toBe(first);
  expect(h.snapshot().awaitedReplies?.map((e) => [e.content, e.state])).toEqual(
    [["Second", "waiting"]],
  );
});

it("a card answer while a send waits: its reply is the pending item at message.start and is drawn where the read places it; the send is answered when the host stored the reply after the send's copy in its turn; when the host stores the card answer as a user message after the copy, the send is ended at that read: no placeholder, no waiting row, and Retry is the base decision; it keeps waiting only while no read holds a reply or a user message after its copy", async () => {
  for (const stores of ["reply", "answer"]) {
    const h = echoing({
      messages: [
        sent("u0", "Earlier", "earlier-0", 0),
        reply("a0", "Pick one", "completed", 1),
      ],
    });
    await h.ready();
    await storedSend(h);
    const sends = h.log.sends.length;
    await h.client.reply({
      kind: "action",
      clientReplyId: "card-1",
      blockId: "choice",
      actionId: "accept",
    });
    await flush(20);
    expect(h.log.sends.length).toBe(sends + 1);
    expect(newest(h)?.state).toBe("waiting");
    assistantStart(h, "a-card");
    expect(h.snapshot().unreadReplies).toEqual(["a-card"]);
    h.push(
      stores === "reply"
        ? reply("a-card", "Accepted", "completed", 2000)
        : sent("u-card", "Accept", undefined, 2000),
      ...(stores === "answer"
        ? [reply("a-card", "Accepted", "completed", 2001)]
        : []),
    );
    await h.client.refresh();
    await flush();
    expect(newest(h)?.state).toBe(stores === "reply" ? "answered" : "ended");
    expect(h.snapshot().replyPresentation).not.toBe("waiting");
  }
});

it("a read answer whose stream ends before its port resolves, and a card answer refused for agreement, leave nothing behind: the next send waits and is answered by its own read", async () => {
  const h = echoing();
  await h.ready();
  h.holdSends();
  const answer = h.client.reply({
    kind: "tool-result",
    clientReplyId: "read-1",
    callId: "call-1",
    result: { ok: true },
  } as never);
  assistantStart(h, "a-read");
  h.frame({ type: "message.end", messageId: "a-read" });
  h.push(reply("a-read", "Read done", "completed", 2000));
  await flush(20);
  h.releaseSend();
  await answer;
  await flush(20);
  h.script(() => ({ code: "agreement-expired", id: "card-2" }));
  await h.client.reply({
    kind: "action",
    clientReplyId: "card-2",
    blockId: "choice",
    actionId: "accept",
  });
  await flush(20);
  expect(h.snapshot().awaitedReplies ?? []).toEqual([]);
  expect(h.snapshot().unreadReplies ?? []).toEqual([]);
  const copy = await storedSend(h);
  h.push(reply("a-next", "Answer", "completed", 3000));
  await h.client.refresh();
  await flush();
  expect(newest(h)).toMatchObject({ messageId: copy, state: "answered" });
});

it("editing a waiting send's own message: the edit's reply is the pending item, and the read that shows it after the copy answers the send", async () => {
  const h = echoing();
  await h.ready();
  const copy = await storedSend(h);
  await h.client.editMessage(copy, "Question, edited");
  await flush(20);
  expect(h.log.edits).toHaveLength(1);
  assistantStart(h, "a-edit");
  expect(h.snapshot().unreadReplies).toEqual(["a-edit"]);
  h.push(reply("a-edit", "Answer", "completed", 2000));
  await h.client.refresh();
  await flush();
  expect(newest(h)).toMatchObject({ messageId: copy, state: "answered" });
});

it("a Resend that throws without reaching the host, then a second send: the second send's reply is the pending item; its read answers the second send; once the second exists the first has no entry (it was stored, so the newer send removed it), and its failure stays on its own message and anchor in replyFailures", async () => {
  const h = echoing();
  await h.ready();
  const first = await resendable(h);
  h.setRecover(() => {
    throw { code: "retryable", id: "recover-failed" };
  });
  await h.client.retryReply();
  await flush(20);
  const second = await storedSend(h, "Second");
  expect(h.snapshot().awaitedReplies?.map((e) => e.messageId)).toEqual([
    second,
  ]);
  assistantStart(h, "a2");
  expect(h.snapshot().unreadReplies).toEqual(["a2"]);
  h.push(reply("a2", "Answer", "completed", 3000));
  await h.client.refresh();
  await flush();
  expect(newest(h)).toMatchObject({ messageId: second, state: "answered" });
  expect(
    h.snapshot().replyFailures?.find((f) => f.failure.id === "failure-1")
      ?.messageId,
  ).toBe(first);
});

it("a stream that ends before its read: no waiting placeholder below the ended reply and no waiting words in the row until the read", async () => {
  const h = echoing();
  await h.ready();
  await storedSend(h);
  h.holdReads();
  assistantStart(h, "a1");
  h.frame({ type: "message.end", messageId: "a1" });
  await flush();
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  expect(h.snapshot().replyPresentation).not.toBe("waiting");
  h.push(reply("a1", "Done", "completed", 2000));
  while (h.heldReadCount()) h.releaseRead();
  await flush(20);
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("answered");
  expect(h.snapshot().unreadReplies).toEqual([]);
});

it.each([0, 200, 201])(
  "normalizes Unicode host activity labels through conversation reads (%i characters)",
  async (length) => {
    const label = "😀".repeat(length);
    const h = harness({
      replyStatus: "expected",
      replyExpectedId: "host-work",
      replyLabel: label,
    });
    await h.client.ready;
    expect(h.snapshot().replyState).toBe("expected");
    expect(h.snapshot().replyBusy?.label).toBe(
      length <= 200 ? label : undefined,
    );
    h.set({ replyLabel: "Updated activity" });
    await h.client.refresh();
    expect(h.snapshot().replyBusy?.label).toBe("Updated activity");
  },
);

it("waits for the stored copy's own deadline after send acceptance", async () => {
  const h = echoing({ store: false });
  await h.ready();
  await h.send("Question");
  const id = newest(h)!.id;
  expect(newest(h)).toMatchObject({ status: "sent", state: "waiting" });
  await h.manual.advance(10000);
  h.push(sent("copy", "Question", id, 11000));
  await h.client.refresh();
  expect(newest(h)).toMatchObject({
    status: "stored",
    messageId: "copy",
    at: 26000,
  });
  await h.manual.advance(5000);
  expect(h.manual.clock.now()).toBe(16000);
  expect(newest(h)?.state).toBe("waiting");
  expect(h.snapshot().replyState).toBe("writing");
  await h.manual.advance(9999);
  expect(newest(h)?.state).toBe("waiting");
  await h.manual.advance(1);
  expect(h.manual.clock.now()).toBe(26000);
  expect(newest(h)?.state).toBe("overdue");
});
