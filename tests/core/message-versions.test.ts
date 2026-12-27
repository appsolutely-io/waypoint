import { afterEach, expect, it, vi } from "vitest";
import {
  createWaypointClient,
  type MessageVersionInput,
  type TransportEvent,
  type WaypointClient,
  type WaypointEvent,
  versionWalk,
} from "../../src/core/client";
import type {
  Conversation,
  Frame,
  Message,
} from "../../src/protocol/generated";
import { config } from "../support/client";

const clients: WaypointClient[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.dispose()));
it("releases version ownership after a synchronous failure and throwing problem publication", async () => {
  const h = harness();
  await h.client.ready;
  h.versions.edit.mockImplementationOnce(() => {
    throw { code: "unavailable", id: "version-failure" };
  });
  const error = new Error("version-subscriber");
  const off = h.client.subscribe(() => {
    if (h.client.getSnapshot().problem?.code === "unavailable") throw error;
  });
  await expect(h.client.editMessage("u", "Edited")).resolves.toBe(false);
  off();
  await expect(h.client.editMessage("u", "Edited")).resolves.toBe(true);
  expect(h.versions.edit).toHaveBeenCalledTimes(2);
});

const refused = { code: "refused", id: "message-version" };
const user: Message = {
  id: "u",
  role: "user",
  content: "Question",
  blocks: [],
  createdAt: 0,
};
const assistant: Message = {
  id: "a",
  role: "assistant",
  content: "Answer",
  blocks: [],
  createdAt: 1,
  status: "completed",
  versionIndex: 1,
  versionCount: 2,
};
const notice = {
  id: "n",
  role: "notice",
  content: "Review started",
  blocks: [],
  createdAt: 2,
} as Message;

function harness(
  messages: Message[] = [user, assistant, notice],
  options: {
    versions?: boolean;
    replies?: boolean;
    fields?: Partial<Conversation>;
    // Reply steps on messages need protocol 1.2.
    protocol?: string;
  } = {},
) {
  const base = config();
  const protocol = options.protocol ?? "1.0";
  let current: Conversation = {
    protocol,
    id: "conversation-a",
    title: "Chat",
    messages,
    ...options.fields,
  };
  let receive: (event: TransportEvent) => void = () => {};
  let sequence = 0;
  const versions = {
    regenerate: vi.fn(async (_input: MessageVersionInput) => {}),
    edit: vi.fn(
      async (_input: MessageVersionInput & { content: string }) => {},
    ),
    select: vi.fn(
      async (_input: MessageVersionInput & { index: number }) => {},
    ),
  };
  const replies = { recover: vi.fn(async () => {}) };
  const client = createWaypointClient({
    ...base,
    ...(options.versions !== false && { versions }),
    ...(options.replies && { replies }),
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol,
        capabilities: ["reply-stop", "notice-messages"],
        agreementId: "binding",
      }),
      read: async () => structuredClone(current),
      subscribe: (_id, listener) => {
        receive = listener;
        return () => {};
      },
    },
  });
  clients.push(client);
  const events: WaypointEvent[] = [];
  client.on((event) => events.push(event));
  const problems = () =>
    events.filter(
      (event) =>
        event.type === "problem" && event.problemId === "message-version",
    ).length;
  return {
    client,
    versions,
    replies,
    events,
    problems,
    set(value: Partial<Conversation>) {
      current = { ...current, ...value };
    },
    frame(value: Record<string, unknown>) {
      receive({
        type: "frame",
        frame: { protocol, sequence: ++sequence, ...value } as Frame,
      });
    },
  };
}
const snapshot = (client: WaypointClient) => client.getSnapshot();
const message = (client: WaypointClient, id: string) =>
  snapshot(client).conversation?.messages.find((entry) => entry.id === id);

it("regenerate refuses a missing message, a user message and a notice without asking the host", async () => {
  for (const id of ["missing", "u", "n"]) {
    const h = harness();
    await h.client.ready;
    await h.client.regenerate(id);
    expect(snapshot(h.client).problem).toEqual(refused);
    expect(h.problems()).toBe(1);
    expect(h.versions.regenerate).not.toHaveBeenCalled();
  }
});

it("regenerate refuses a reply it has no way to ask for again", async () => {
  const h = harness(undefined, { versions: false });
  await h.client.ready;
  await h.client.regenerate("a");
  expect(snapshot(h.client).problem).toEqual(refused);
  expect(h.problems()).toBe(1);
});

it("regenerate refuses a reply whose failure allows no recovery", async () => {
  const h = harness([user, { ...assistant, status: "failed" }], {
    fields: {
      replyStatus: "failed",
      replyFailure: { id: "f1", recovery: { kind: "none" } },
    },
  });
  await h.client.ready;
  expect(snapshot(h.client).replyFailures).toMatchObject([{ active: true }]);
  await h.client.regenerate("a");
  expect(snapshot(h.client).problem).toEqual(refused);
  expect(h.problems()).toBe(1);
  expect(h.versions.regenerate).not.toHaveBeenCalled();
});

it("regenerate refuses a user message the failure asks to resend, and canRegenerate agrees", async () => {
  const h = harness([user], {
    replies: true,
    fields: {
      replyStatus: "failed",
      replyFailure: { id: "f2", recovery: { kind: "resend", messageId: "u" } },
    },
  });
  await h.client.ready;
  expect(snapshot(h.client).replyFailures).toMatchObject([{ active: true }]);
  expect(h.client.canRegenerate?.("u")).toBe(false);
  await h.client.regenerate("u");
  expect(snapshot(h.client).problem).toEqual(refused);
  expect(h.replies.recover).not.toHaveBeenCalled();
  expect(h.problems()).toBe(1);
  expect(h.versions.regenerate).not.toHaveBeenCalled();
});

it("a destroyed client regenerates, edits and selects nothing and reports nothing", async () => {
  const h = harness();
  await h.client.ready;
  h.client.dispose();
  for (const id of ["missing", "u", "a", "n"]) {
    await h.client.regenerate(id);
    await h.client.editMessage(id, "Edited");
    await h.client.selectVersion(id, 2);
    await h.client.selectVersion(id, 0);
  }
  expect(h.versions.regenerate).not.toHaveBeenCalled();
  expect(h.versions.edit).not.toHaveBeenCalled();
  expect(h.versions.select).not.toHaveBeenCalled();
  expect(snapshot(h.client).problem).toBeNull();
  expect(h.problems()).toBe(0);
});

it("a regenerate refusal is not reported once its conversation was left", async () => {
  const h = harness();
  await h.client.ready;
  const regenerate = h.client.regenerate("missing");
  await h.client.switchConversation("conversation-b");
  await regenerate;
  expect(h.problems()).toBe(0);
});

it("form-fill mode reports no regenerate refusal", async () => {
  const cfg = config();
  cfg.transport.read = async () => ({
    protocol: "1.0",
    id: "conversation-a",
    title: "Form",
    mode: "form-fill",
    subject: {
      key: "draft-a",
      resource: "items",
      label: "Item",
      route: "/items/new",
      state: "pending",
    },
    messages: [],
  });
  const regenerate = vi.fn();
  cfg.versions = { regenerate, edit: vi.fn(), select: vi.fn() };
  const client = createWaypointClient(cfg);
  clients.push(client);
  await client.ready;
  await client.regenerate("missing");
  expect(regenerate).not.toHaveBeenCalled();
  expect(client.getSnapshot().problem).toBeNull();
});

it("form-fill mode refuses a version selection and reports it", async () => {
  const cfg = config();
  cfg.transport.read = async () => ({
    protocol: "1.0",
    id: "conversation-a",
    title: "Form",
    mode: "form-fill",
    messages: [{ ...assistant, versionIndex: 2, versionCount: 2 }],
  });
  const select = vi.fn();
  cfg.versions = { regenerate: vi.fn(), edit: vi.fn(), select };
  const client = createWaypointClient(cfg);
  clients.push(client);
  await client.ready;
  await client.selectVersion(assistant.id, 1);
  expect(select).not.toHaveBeenCalled();
  expect(client.getSnapshot().problem).toEqual({
    code: "refused",
    id: "message-version",
  });
});

it("an identical edit joins the request in flight after the conversation turned to form-fill", async () => {
  const cfg = config();
  let form = false;
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  cfg.transport.read = async () => ({
    protocol: "1.1",
    id: "conversation-a",
    title: "Form",
    ...(form && { mode: "form-fill" as const }),
    messages: [user],
  });
  let accept!: () => void;
  const edit = vi.fn(() => new Promise<void>((resolve) => (accept = resolve)));
  cfg.versions = { regenerate: vi.fn(), edit, select: vi.fn() };
  const client = createWaypointClient(cfg);
  clients.push(client);
  await client.ready;
  const first = client.editMessage("u", "Edited");
  await vi.waitFor(() => expect(edit).toHaveBeenCalledOnce());
  form = true;
  await client.refresh();
  expect(client.getSnapshot().conversation?.mode).toBe("form-fill");
  const problems: unknown[] = [];
  client.subscribe(() => problems.push(client.getSnapshot().problem?.id));
  const second = client.editMessage("u", "Edited");
  await new Promise((resolve) => setTimeout(resolve, 0));
  accept();
  expect(await Promise.all([first, second])).toEqual([true, true]);
  expect(edit).toHaveBeenCalledOnce();
  expect(problems).not.toContain("message-version");
});

it("Retry on an ended reply with only a retired failure record reports nothing", async () => {
  const failed = { ...assistant, status: "failed" as const };
  const h = harness([user, failed], {
    fields: {
      replyStatus: "failed",
      replyFailure: {
        id: "f3",
        recovery: { kind: "regenerate", messageId: "a" },
      },
    },
  });
  await h.client.ready;
  h.frame({ type: "message.start", messageId: "a", role: "assistant" });
  h.frame({ type: "message.end", messageId: "a", status: "failed" });
  await h.client.refresh();
  expect(snapshot(h.client).replyFailures).toMatchObject([{ active: false }]);
  await h.client.retryReply();
  expect(h.versions.regenerate).not.toHaveBeenCalled();
  expect(snapshot(h.client).problem).toBeNull();
  expect(h.problems()).toBe(0);
});

it("edit refuses what is not a user message, and select an index outside 1..count", async () => {
  const h = harness([
    user,
    assistant,
    notice,
    { ...assistant, id: "b", versionCount: undefined },
  ]);
  await h.client.ready;
  for (const id of ["missing", "a", "n"])
    await h.client.editMessage(id, "Edited");
  for (const index of [0, 1.5, Number.NaN, 3])
    await h.client.selectVersion("a", index);
  await h.client.selectVersion("b", 2);
  await h.client.selectVersion("n", 1);
  await h.client.selectVersion("missing", 1);
  expect(h.problems()).toBe(10);
  expect(snapshot(h.client).problem).toEqual(refused);
  expect(h.versions.edit).not.toHaveBeenCalled();
  expect(h.versions.select).not.toHaveBeenCalled();
});

it("edit and select refuse without a versions port", async () => {
  const h = harness(undefined, { versions: false });
  await h.client.ready;
  await h.client.editMessage("u", "Edited");
  await h.client.selectVersion("a", 1);
  expect(h.problems()).toBe(2);
});

it("select and regenerate act on a reply still being written", async () => {
  const h = harness([user, { ...assistant, status: "writing" }]);
  await h.client.ready;
  await h.client.selectVersion("a", 2);
  await h.client.regenerate("a");
  expect(h.versions.select).toHaveBeenCalledOnce();
  expect(h.versions.regenerate).toHaveBeenCalledOnce();
  expect(h.problems()).toBe(0);
});

it("edit, select and regenerate show only what the next read says", async () => {
  const h = harness([user, assistant]);
  await h.client.ready;
  await h.client.editMessage("u", "Edited");
  await h.client.selectVersion("a", 2);
  await h.client.regenerate("a");
  expect(h.versions.edit).toHaveBeenCalledOnce();
  expect(h.versions.select).toHaveBeenCalledOnce();
  expect(h.versions.regenerate).toHaveBeenCalledOnce();
  expect(h.problems()).toBe(0);
  expect(snapshot(h.client).conversation?.messages).toHaveLength(2);
  expect(message(h.client, "u")).toMatchObject({ content: "Question" });
  expect(message(h.client, "a")).toMatchObject({
    content: "Answer",
    versionIndex: 1,
    versionCount: 2,
  });
});

it("identical edits and selects in flight share one request", async () => {
  const h = harness([user, assistant]);
  await h.client.ready;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.versions.edit.mockImplementation(() => held);
  h.versions.select.mockImplementation(() => held);
  const edits = [
    h.client.editMessage("u", "Edited"),
    h.client.editMessage("u", "Edited"),
  ];
  const selects = [
    h.client.selectVersion("a", 2),
    h.client.selectVersion("a", 2),
  ];
  const settled: string[] = [];
  edits.forEach((call, at) => void call.then(() => settled.push(`edit ${at}`)));
  selects.forEach(
    (call, at) => void call.then(() => settled.push(`select ${at}`)),
  );
  await vi.waitFor(() => {
    expect(h.versions.edit).toHaveBeenCalledOnce();
    expect(h.versions.select).toHaveBeenCalledOnce();
  });
  // Held at the host: neither call has resolved yet.
  await Promise.resolve();
  expect(settled).toEqual([]);
  release();
  await Promise.all([...edits, ...selects]);
  expect(settled).toHaveLength(4);
  expect(h.versions.edit).toHaveBeenCalledOnce();
  expect(h.versions.select).toHaveBeenCalledOnce();
  // Both calls of each pair are the one request: one reply id each, the
  // one the host received.
  const replies = h.events
    .filter((event) => event.type === "reply")
    .map((event) => (event as { replyId: string }).replyId);
  expect(replies).toEqual([
    h.versions.edit.mock.calls[0]![0].clientReplyId,
    h.versions.select.mock.calls[0]![0].clientReplyId,
  ]);
});

it.each([
  "newer",
  "same",
  "unnumbered",
  "dispose",
  "switch",
  "unchanged",
] as const)(
  "regenerate rechecks its press after a reply observer acts (%s)",
  async (action) => {
    const h = harness([user, assistant]);
    await h.client.ready;
    let switching: Promise<unknown> | undefined;
    let replies = 0;
    h.client.on((event) => {
      if (event.type !== "reply") return;
      replies++;
      if (action === "dispose") h.client.dispose();
      if (action === "switch")
        switching = h.client.switchConversation("conversation-b");
      if (["newer", "same", "unnumbered"].includes(action))
        h.frame({
          type: "message.start",
          messageId: "a",
          role: "assistant",
          ...(action !== "unnumbered" && {
            versionIndex: action === "newer" ? 2 : 1,
          }),
        });
    });
    expect(await h.client.regenerate("a")).toBeUndefined();
    await switching;
    expect(replies).toBe(1);
    expect(h.versions.regenerate).toHaveBeenCalledTimes(
      action === "unchanged" ? 1 : 0,
    );
    expect(h.problems()).toBe(0);
    if (action === "unchanged")
      expect(h.versions.regenerate.mock.calls[0]![0]).toMatchObject({
        conversationId: "conversation-a",
        messageId: "a",
      });
  },
);

it.each(["dispose", "switch", "newer", "unchanged"] as const)(
  "host-selected regeneration rechecks its press after a reply observer acts (%s)",
  async (action) => {
    const h = harness([user, { ...assistant, status: "failed" }], {
      replies: true,
      fields: {
        replyStatus: "failed",
        replyFailure: {
          id: "failure",
          recovery: { kind: "regenerate", messageId: "a" },
        },
      },
    });
    await h.client.ready;
    let switching: Promise<unknown> | undefined;
    let replies = 0;
    h.client.on((event) => {
      if (event.type !== "reply") return;
      replies++;
      if (action === "dispose") h.client.dispose();
      if (action === "switch")
        switching = h.client.switchConversation("conversation-b");
      if (action === "newer")
        h.frame({
          type: "message.start",
          messageId: "a",
          role: "assistant",
          versionIndex: 2,
        });
    });
    expect(await h.client.regenerate("a")).toBeUndefined();
    await switching;
    expect(replies).toBe(1);
    expect(h.replies.recover).toHaveBeenCalledTimes(
      action === "unchanged" ? 1 : 0,
    );
    expect(h.versions.regenerate).not.toHaveBeenCalled();
    expect(h.problems()).toBe(0);
  },
);

it("a failed edit keeps its id and a succeeded one gives the next request a new id", async () => {
  const h = harness([user, assistant]);
  await h.client.ready;
  const ids: string[] = [];
  h.versions.edit.mockImplementationOnce(async (input) => {
    ids.push(input.clientReplyId);
    throw new Error("retry");
  });
  h.versions.edit.mockImplementation(async (input) => {
    ids.push(input.clientReplyId);
  });
  await h.client.editMessage("u", "Edited");
  await h.client.editMessage("u", "Edited");
  await h.client.editMessage("u", "Edited");
  expect(ids).toHaveLength(3);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[1]);
});

it("versionWalk offers previous and next only within range", () => {
  expect(versionWalk({})).toBeNull();
  expect(versionWalk({ versionCount: 1 })).toBeNull();
  expect(versionWalk({ versionIndex: 1, versionCount: 3 })).toEqual({
    index: 1,
    count: 3,
    previous: null,
    next: 2,
  });
  expect(versionWalk({ versionIndex: 2, versionCount: 3 })).toMatchObject({
    previous: 1,
    next: 3,
  });
  expect(versionWalk({ versionIndex: 3, versionCount: 3 })).toMatchObject({
    previous: 2,
    next: null,
  });
  for (const value of [
    { versionIndex: 0, versionCount: 3 },
    { versionIndex: 4, versionCount: 3 },
    { versionIndex: 1.5, versionCount: 3 },
    { versionIndex: 1, versionCount: 2.5 },
  ])
    expect(versionWalk(value)).toBeNull();
  expect(versionWalk({ versionIndex: null, versionCount: 2 })).toMatchObject({
    index: 1,
    count: 2,
  });
});

it("an accepted start replaces text, blocks and steps, and the end keeps the new steps", async () => {
  const h = harness(
    [
      user,
      {
        ...assistant,
        content: "Old",
        blocks: [
          {
            type: "markdown",
            id: "b1",
            fallback: "Old block",
            body: { text: "Old block" },
          },
        ],
        steps: [{ id: "old", status: "done" }],
      } as Message,
    ],
    { protocol: "1.2" },
  );
  await h.client.ready;
  h.frame({
    type: "message.start",
    messageId: "a",
    role: "assistant",
    versionIndex: 2,
  });
  h.frame({
    type: "step",
    messageId: "a",
    step: { id: "s", status: "running" },
  });
  h.frame({ type: "text.delta", messageId: "a", text: "New" });
  expect(message(h.client, "a")).toMatchObject({
    content: "New",
    blocks: [],
    steps: [{ id: "s", status: "running" }],
  });
  h.frame({ type: "message.end", messageId: "a", status: "completed" });
  expect(message(h.client, "a")).toMatchObject({
    status: "completed",
    steps: [{ id: "s", status: "running" }],
  });
});

it("a start for an older version is not accepted", async () => {
  const h = harness([user, { ...assistant, versionIndex: 2 }]);
  await h.client.ready;
  h.frame({
    type: "message.start",
    messageId: "a",
    role: "assistant",
    versionIndex: 1,
  });
  expect(message(h.client, "a")).toMatchObject({
    content: "Answer",
    status: "completed",
    versionIndex: 2,
  });
});
