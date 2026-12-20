import { afterEach, expect, it, vi } from "vitest";
import samples from "../protocol/samples.json";
import {
  createMemoryStorage,
  type ClientSnapshot,
} from "../../src/core/client";
import { CAPABILITIES } from "../../src/protocol/index";
import {
  assistant,
  awaitedHost,
  ECHO,
  flush,
  user,
  type AwaitedHost,
} from "../support/awaited";

const hosts: AwaitedHost[] = [];
afterEach(() => hosts.splice(0).forEach((h) => h.client.dispose()));
function host(...args: Parameters<typeof awaitedHost>) {
  const h = awaitedHost(...args);
  hosts.push(h);
  return h;
}
const entries = (s: ClientSnapshot) => s.awaitedReplies ?? [];
const entry = (s: ClientSnapshot, index = -1) => entries(s).at(index);
const userMessages = (s: ClientSnapshot) =>
  (s.conversation?.messages ?? []).filter((m) => m.role === "user");
const refused = { code: "retryable", id: "send-refused" };

it("client-message-ids is offered in every negotiation; an entry exists only when the host answered with it; a renegotiation that drops it during a send clears awaitedReplies and unreadReplies, makes replying absent, sends an edit that was waiting behind the send at once, and moves focus from the placeholder to the box; one that adds it starts entries at the next send; a host that echoes the id in reads but does not negotiate the capability gets no entry", async () => {
  expect(CAPABILITIES).toContain(ECHO);
  const h = host({ messages: [user("u0", "Earlier", "earlier-0")] });
  await h.ready();
  expect(h.log.offers[0]).toEqual({
    capabilities: expect.arrayContaining([ECHO]),
  });
  // Loads the action code, so a waiting edit is held by the gate alone.
  await h.client.editMessage("u0", "Loaded");
  h.log.edits.length = 0;
  h.holdSends();
  expect(await h.send("First")).toBe(true);
  expect(entries(h.snapshot()).map((e) => e.status)).toEqual(["sending"]);
  // An edit made during the send waits behind it.
  const edit = h.client.editMessage("u0", "Changed");
  await flush();
  expect(h.log.edits).toHaveLength(0);
  // An assistant start while the send is in flight is an unread reply.
  h.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  await h.renegotiate(["reply-stop"]);
  expect(h.log.offers.at(-1)).toEqual({
    capabilities: expect.arrayContaining([ECHO]),
  });
  expect(h.snapshot().capabilities).not.toContain(ECHO);
  expect(h.snapshot().awaitedReplies).toBeUndefined();
  expect(h.snapshot().unreadReplies).toBeUndefined();
  expect(h.snapshot().replying).toBeUndefined();
  // The waiting edit goes on at once, as without the capability.
  await vi.waitFor(() => expect(h.log.edits).toHaveLength(1));
  expect(h.heldSendCount()).toBe(1);
  h.releaseSend();
  await edit;
  await flush();
  // A renegotiation that adds it starts entries at the next send.
  await h.renegotiate(["reply-stop", ECHO]);
  expect(h.snapshot().awaitedReplies ?? []).toEqual([]);
  await h.send("Second");
  expect(entries(h.snapshot()).map((e) => e.content)).toEqual(["Second"]);

  // A host that echoes in reads but answers without the capability.
  const plain = host({ capability: false });
  await plain.ready();
  await plain.send("Plain");
  await flush(20);
  expect(userMessages(plain.snapshot())[0]?.clientMessageId).toBeDefined();
  expect(plain.snapshot().awaitedReplies).toBeUndefined();
  expect(plain.snapshot().unreadReplies).toBeUndefined();
  expect(plain.snapshot().replying).toBeUndefined();
});

it("a host that answers with client-message-ids but stores the copy without the id: the entry stays sent, its Sent message is drawn beside the stored copy, no reply is counted for it, and the row goes overdue with Keep waiting and Retry", async () => {
  const h = host({ echo: false });
  await h.ready();
  await h.send("Question");
  await flush(20);
  expect(userMessages(h.snapshot())).toHaveLength(1);
  expect(entry(h.snapshot())).toMatchObject({
    status: "sent",
    state: "waiting",
  });
  expect(entry(h.snapshot())?.messageId).toBeUndefined();
  h.push(assistant("a1", "Answer", "completed"));
  await h.client.refresh();
  await flush();
  // A reply after the stored copy is never counted for the entry.
  expect(entry(h.snapshot())).toMatchObject({ status: "sent" });
  expect(entry(h.snapshot())?.state).not.toBe("answered");
  await h.manual.advance(15000);
  expect(entry(h.snapshot())?.state).toBe("overdue");
  expect(h.snapshot().replyState).toBe("overdue");
  expect(h.client.canRetryReply()).toBe(true);
});

it("a send has an entry from its first, in-doubt snapshot; a restored or other-tab row has none until retried here, then one under its own id", async () => {
  const h = host();
  await h.ready();
  const seen: ClientSnapshot[] = [];
  const stop = h.client.subscribe(() => seen.push(h.snapshot()));
  h.holdSends();
  await h.send("Question");
  stop();
  const first = seen.find((s) => s.pending.length);
  expect(first?.pending[0]?.failure?.code).toBe("in-doubt");
  expect(entries(first!)).toEqual([
    expect.objectContaining({ id: first!.pending[0]!.id, status: "sending" }),
  ]);
  h.failSend(new Error("network"));
  await flush(20);

  // Another client on the same storage restores the row without an entry.
  const storage = createMemoryStorage();
  const a = host({ config: { storage } });
  await a.ready();
  a.script(() => refused);
  await a.send("Restored");
  await flush(20);
  const id = a.snapshot().pending[0]!.id;
  const b = host({ config: { storage } });
  await b.ready();
  await flush(20);
  expect(b.snapshot().pending.map((row) => row.id)).toEqual([id]);
  expect(entries(b.snapshot())).toEqual([]);
  b.holdSends();
  await b.client.retry(id);
  await flush();
  expect(entries(b.snapshot())).toEqual([
    expect.objectContaining({ id, status: "sending", content: "Restored" }),
  ]);
});

it("client.reply with kind message adds an entry keyed by its clientMessageId; a failure without acceptance removes it", async () => {
  const h = host();
  await h.ready();
  h.holdSends();
  const reply = h.client.reply({
    kind: "message",
    clientReplyId: "own-1",
    clientMessageId: "own-1",
    content: "Through reply",
  });
  await flush();
  expect(entries(h.snapshot())).toEqual([
    expect.objectContaining({
      id: "own-1",
      status: "sending",
      content: "Through reply",
    }),
  ]);
  h.failSend(refused);
  expect(await reply).toBe(false);
  await flush(20);
  expect(entries(h.snapshot())).toEqual([]);
});

it("the entry is sent in the snapshot that drops the row", async () => {
  const h = host({ store: false });
  await h.ready();
  const seen: ClientSnapshot[] = [];
  h.client.subscribe(() => seen.push(h.snapshot()));
  await h.send("Question");
  await flush(20);
  const index = seen.findIndex(
    (s, at) => at > 0 && !s.pending.length && seen[at - 1]!.pending.length,
  );
  expect(index).toBeGreaterThan(0);
  expect(entry(seen[index]!)?.status).toBe("sent");
  expect(entry(seen[index - 1]!)?.status).toBe("sending");
});

it("with an echoing host, the copy is the message with the entry's clientMessageId, in a read or, in the snapshot that drops the row, in the shown conversation", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  const copy = userMessages(h.snapshot())[0]!;
  expect(copy.clientMessageId).toBe(entry(h.snapshot())!.id);
  expect(entry(h.snapshot())).toMatchObject({
    status: "stored",
    messageId: copy.id,
  });

  // The host stores the copy and a read shows it while the send is in
  // flight: the entry is stored in the snapshot that drops the row.
  const g = host();
  await g.ready();
  g.holdSends();
  await g.send("Question");
  const id = entry(g.snapshot())!.id;
  g.storeUser({
    kind: "message",
    clientReplyId: id,
    clientMessageId: id,
    content: "Question",
    protocol: "1.0",
  });
  const seen: ClientSnapshot[] = [];
  g.client.subscribe(() => seen.push(g.snapshot()));
  await g.client.refresh();
  await flush();
  expect(g.snapshot().pending).toEqual([]);
  const drop = seen.find((s) => !s.pending.length);
  expect(entry(drop!)).toMatchObject({ status: "stored" });
  g.releaseSend();
  await flush(20);
  expect(entry(g.snapshot())?.status).toBe("stored");
});

it("a paged host's receipt for a sent id leaves the entry sent until a read holds the copy by id; the latest read asks only about pending ids", async () => {
  const h = host({ paged: true, store: false });
  h.answerReceipts();
  await h.ready();
  h.holdSends();
  await h.send("Question");
  const id = entry(h.snapshot())!.id;
  await h.client.refresh();
  await flush();
  expect(h.log.pageInputs.at(-1)?.clientMessageIds).toEqual([id]);
  // The receipt removes the row; the entry has no copy.
  expect(h.snapshot().pending).toEqual([]);
  expect(entry(h.snapshot())).toMatchObject({ status: "sent" });
  h.releaseSend();
  await flush(20);
  expect(h.log.pageInputs.at(-1)?.clientMessageIds).toEqual([]);
  expect(entry(h.snapshot())).toMatchObject({ status: "sent" });
  h.push(user("m-copy", "Question", id, 1000));
  await h.client.refresh();
  await flush();
  expect(entry(h.snapshot())).toMatchObject({
    status: "stored",
    messageId: "m-copy",
  });
});

it("a stored entry is removed when a newer send is added; an entry not yet stored stays, sent", async () => {
  const h = host();
  await h.ready();
  await h.send("First");
  await flush(20);
  expect(entries(h.snapshot()).map((e) => e.status)).toEqual(["stored"]);
  await h.send("Second");
  await flush(20);
  expect(entries(h.snapshot()).map((e) => e.content)).toEqual(["Second"]);

  const g = host({ store: false });
  await g.ready();
  await g.send("First");
  await flush(20);
  await g.send("Second");
  await flush(20);
  expect(entries(g.snapshot()).map((e) => [e.content, e.status])).toEqual([
    ["First", "sent"],
    ["Second", "sent"],
  ]);
});

it("a send that fails without acceptance removes its entry; a retry here re-adds it under the same id", async () => {
  const h = host();
  await h.ready();
  h.script(() => refused);
  await h.send("Question");
  await flush(20);
  const id = h.snapshot().pending[0]!.id;
  expect(h.snapshot().pending[0]!.failure?.code).toBe("retryable");
  expect(entries(h.snapshot())).toEqual([]);
  h.holdSends();
  await h.client.retry(id);
  await flush();
  expect(entries(h.snapshot())).toEqual([
    expect.objectContaining({ id, status: "sending" }),
  ]);
});

it("a Retry that re-adds a failed older row while a newer send is stored (the older send was refused with retryable before the host stored it, so the newer send's read does not hold its copy and leaves its row): the re-added entry is last, the newer stored entry is removed first, and no copy is reserved for the removed entry", async () => {
  const h = host();
  await h.ready();
  h.script(() => refused);
  await h.send("Older");
  await flush(20);
  const older = h.snapshot().pending[0]!.id;
  await h.send("Newer");
  await flush(20);
  expect(entries(h.snapshot()).map((e) => [e.content, e.status])).toEqual([
    ["Newer", "stored"],
  ]);
  expect(h.snapshot().pending.map((row) => row.id)).toEqual([older]);
  h.holdSends();
  await h.client.retry(older);
  await flush();
  expect(entries(h.snapshot()).map((e) => [e.id, e.status])).toEqual([
    [older, "sending"],
  ]);
  h.releaseSend();
  await flush(20);
  // The newer copy is never taken for the older send.
  const olderCopy = userMessages(h.snapshot()).find(
    (m) => m.clientMessageId === older,
  )!;
  expect(entry(h.snapshot())).toMatchObject({
    id: older,
    status: "stored",
    messageId: olderCopy.id,
  });
});

it("the conversation becoming unavailable, by a missing read or by the stream, clears the entries and unreadReplies, which hold a waiting send's entry and an unread reply before", async () => {
  const h = host({ store: false });
  await h.ready();
  await h.send("Question");
  await flush(20);
  h.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  expect(entries(h.snapshot())).toHaveLength(1);
  expect(entry(h.snapshot())?.state).toBe("waiting");
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  h.read.mockImplementationOnce(async (id: string) => {
    const { ConversationReadError } = await import("../../src/core/client");
    throw new ConversationReadError(id, 404, {
      code: "unavailable",
      id: "conversation-read",
    });
  });
  await h.client.refresh();
  await flush();
  expect(h.snapshot().conversationUnavailable).toBe(true);
  expect(entries(h.snapshot())).toEqual([]);
  expect(h.snapshot().unreadReplies ?? []).toEqual([]);

  // The stream gives up on a conversation whose mode is not known yet:
  // its first read after a switch is still out.
  const g = host({ store: false });
  await g.ready();
  g.holdReads();
  const switched = g.client.switchConversation("conversation-b");
  await vi.waitFor(() => expect(g.heldReadCount()).toBe(1));
  // Held, so no read after it settles the mode.
  g.holdSends();
  await g.send("Question");
  expect(entries(g.snapshot())).toHaveLength(1);
  for (let index = 0; index < 128; index++)
    g.frame({ type: "tool.call", call: samples.ToolCall });
  expect(g.snapshot().conversationUnavailable).toBe(true);
  expect(entries(g.snapshot())).toEqual([]);
  g.releaseRead();
  g.releaseSend();
  await switched;
  await flush(20);
  expect(entries(g.snapshot())).toEqual([]);
});

it("a conversation change clears the list, which holds a waiting send's entry before", async () => {
  const h = host({ store: false });
  await h.ready();
  await h.send("Question");
  await flush(20);
  expect(entry(h.snapshot())).toMatchObject({
    status: "sent",
    state: "waiting",
  });
  await h.client.switchConversation("conversation-b");
  await flush();
  expect(entries(h.snapshot())).toEqual([]);
});

it("while a send waits, a host announcement leaves awaitedReplies at that one entry", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  expect(entries(h.snapshot())).toHaveLength(1);
  expect(entry(h.snapshot())?.state).toBe("waiting");
  h.set({ replyStatus: "expected", replyLabel: "Checking stock" });
  await h.client.refresh();
  await flush();
  expect(h.snapshot().replyState).toBe("expected");
  expect(entries(h.snapshot())).toHaveLength(1);
});

const startUser = (
  h: AwaitedHost,
  messageId: string,
  clientMessageId?: string,
) =>
  h.frame({
    type: "message.start",
    messageId,
    role: "user",
    ...(clientMessageId && { clientMessageId }),
  });
const userIds = (s: ClientSnapshot) => userMessages(s).map((m) => m.id);
const failedRow = async (h: AwaitedHost, content = "Question") => {
  h.script(() => refused);
  await h.send(content);
  await flush(20);
  const row = h.snapshot().pending.at(-1)!;
  expect(row.failure?.code).toBe("retryable");
  return row.id;
};

it("the start carrying the entry's id before the send's response: the message is drawn keyed message:<messageId>; the Sending article goes; the response changes nothing in the feed", async () => {
  const h = host({ store: false });
  await h.ready();
  h.holdSends();
  await h.send("Question");
  const id = entry(h.snapshot())!.id;
  startUser(h, "m-copy", id);
  expect(h.snapshot().pending[0]?.streamedAs).toBe("m-copy");
  expect(entry(h.snapshot())).toMatchObject({
    status: "sending",
    streamedAs: "m-copy",
  });
  expect(userIds(h.snapshot())).toEqual(["m-copy"]);
  h.holdReads();
  h.releaseSend();
  await flush(20);
  expect(h.snapshot().pending).toEqual([]);
  expect(entry(h.snapshot())).toMatchObject({
    status: "sent",
    streamedAs: "m-copy",
  });
  expect(userIds(h.snapshot())).toEqual(["m-copy"]);
  h.releaseRead();
  await flush(20);
});

it("the start after the send threw a scripted problem whose code is not `in-doubt`, for example `retryable` (a definite refusal, so a Withdraw also commits; the buttons are the ones the base draws for this failed row (Retry, Withdraw and Dismiss; no attachments)): the failed row is replaced by the message, and none of its three buttons is offered for it; a read that drops the message draws the failed row again with all three", async () => {
  const h = host({ store: false });
  await h.ready();
  const id = await failedRow(h);
  startUser(h, "m-copy", id);
  expect(h.snapshot().pending).toEqual([
    expect.objectContaining({ id, streamedAs: "m-copy" }),
  ]);
  expect(userIds(h.snapshot())).toEqual(["m-copy"]);
  await h.client.refresh();
  await flush();
  expect(userIds(h.snapshot())).toEqual([]);
  expect(h.snapshot().pending[0]?.failure?.code).toBe("retryable");
  expect(h.snapshot().pending[0]?.streamedAs).toBeUndefined();
});

it('Withdraw racing the start, after send A threw a scripted problem whose code is not `in-doubt`, for example `retryable` (a definite refusal, so the Withdraw commits): a start before the Withdraw commits replaces the row (the commit still restores it, as at the base); a start after the commit matches nothing and is drawn as at the base beside the restored item; in an in-doubt run (a network error), the Withdraw reports `{ code: "refused", id: "sending" }`, no restored item appears, and the row stays hidden behind the streamed message while the item exists', async () => {
  const h = host({ store: false });
  await h.ready();
  const id = await failedRow(h);
  const withdrawn = h.client.withdraw(id);
  startUser(h, "m-copy", id);
  expect(h.snapshot().pending[0]?.streamedAs).toBe("m-copy");
  await withdrawn;
  await flush();
  expect(h.snapshot().pending).toEqual([]);
  expect(h.snapshot().restored.map((item) => item.content)).toEqual([
    "Question",
  ]);
  expect(userIds(h.snapshot())).toEqual(["m-copy"]);
  expect(entries(h.snapshot())).toEqual([]);

  const g = host({ store: false });
  await g.ready();
  const other = await failedRow(g);
  await g.client.withdraw(other);
  await flush();
  startUser(g, "m-copy", other);
  expect(g.snapshot().pending).toEqual([]);
  expect(g.snapshot().restored).toHaveLength(1);
  expect(userIds(g.snapshot())).toEqual(["m-copy"]);
  expect(entries(g.snapshot()).some((e) => e.streamedAs)).toBe(false);

  const d = host({ store: false });
  await d.ready();
  d.holdSends();
  await d.send("Question");
  d.failSend(new Error("network"));
  await flush(20);
  const doubt = d.snapshot().pending[0]!;
  expect(doubt.failure?.code).toBe("in-doubt");
  startUser(d, "m-copy", doubt.id);
  await d.client.withdraw(doubt.id);
  await flush();
  expect(d.snapshot().problem).toMatchObject({
    code: "refused",
    id: "sending",
  });
  expect(d.snapshot().restored).toEqual([]);
  expect(d.snapshot().pending).toEqual([
    expect.objectContaining({ id: doubt.id, streamedAs: "m-copy" }),
  ]);
});

it("the capability dropped after the replacement: the message stays; a failed row is drawn again as at the base; the transport's read count equals the base's", async () => {
  const run = async (capability: boolean) => {
    const h = host({ store: false, capability });
    await h.ready();
    const id = await failedRow(h);
    startUser(h, "m-copy", id);
    expect(h.snapshot().pending[0]?.streamedAs).toBe(
      capability ? "m-copy" : undefined,
    );
    await h.renegotiate(["reply-stop"]);
    return h;
  };
  const echoed = await run(true);
  const base = await run(false);
  for (const h of [echoed, base]) {
    expect(h.snapshot().pending[0]?.streamedAs).toBeUndefined();
    expect(h.snapshot().pending[0]?.failure?.code).toBe("retryable");
    expect(userIds(h.snapshot())).toEqual(userIds(base.snapshot()));
  }
  expect(echoed.log.reads).toBe(base.log.reads);
});

it("the read that later holds the copy by id: one message, the same element, keyed message:<messageId>; the entry is stored and the row settled by that read; the message never carries the clientMessageId before that read", async () => {
  const h = host({ store: false });
  await h.ready();
  h.holdSends();
  await h.send("Question");
  const id = entry(h.snapshot())!.id;
  startUser(h, "m-copy", id);
  expect(userMessages(h.snapshot())[0]?.clientMessageId).toBeUndefined();
  h.push(user("m-copy", "Question", id, 1000));
  h.releaseSend();
  await flush(20);
  expect(userIds(h.snapshot())).toEqual(["m-copy"]);
  expect(userMessages(h.snapshot())[0]?.clientMessageId).toBe(id);
  expect(entry(h.snapshot())).toMatchObject({
    status: "stored",
    messageId: "m-copy",
    state: "waiting",
  });
  expect(entry(h.snapshot())?.streamedAs).toBeUndefined();
  expect(h.snapshot().replyPresentation).toBe("waiting");
});

it("a start whose clientMessageId matches no entry or row: send A is refused with a scripted problem whose code is not `in-doubt`, for example `retryable` (its failed row; a definite refusal, so a Withdraw also commits; the buttons are the ones the base draws for this failed row (Retry, Withdraw and Dismiss; no attachments)), send B is accepted and its read lands without its copy (B sent), then a user start carrying a third id: the start is drawn as at the base, and B's Sent message and A's failed row stay drawn with Retry, Withdraw and Dismiss beside it, neither carrying streamedAs", async () => {
  const h = host({ store: false });
  await h.ready();
  const a = await failedRow(h, "A");
  await h.send("B");
  await flush(20);
  expect(entries(h.snapshot()).map((e) => [e.content, e.status])).toEqual([
    ["B", "sent"],
  ]);
  startUser(h, "m-other", "third-id");
  expect(userIds(h.snapshot())).toEqual(["m-other"]);
  expect(h.snapshot().pending.map((row) => [row.id, row.streamedAs])).toEqual([
    [a, undefined],
  ]);
  expect(entry(h.snapshot())?.streamedAs).toBeUndefined();
});

it("sends A then B; B's start arrives and A's is missed: B's message is drawn after A's Sent message, in send order, until a read holds them", async () => {
  const h = host({ store: false });
  await h.ready();
  await h.send("A");
  await flush(20);
  await h.send("B");
  await flush(20);
  const [a, b] = entries(h.snapshot());
  startUser(h, "m-b", b!.id);
  expect(entries(h.snapshot()).map((e) => [e.id, e.streamedAs])).toEqual([
    [a!.id, undefined],
    [b!.id, "m-b"],
  ]);
});

it("a sent entry whose start carries its id: awaitedReplies' entry carries streamedAs with the message id; a read that drops the message clears it and draws the Sent message again; in another run, the read that holds the copy by id clears it, stores the entry, and the message is drawn once, in part 1, as the same element; in a third run, a read issued before the start and adopted after it, without the copy, leaves streamedAs set: exactly one user message is drawn and the Sent message is not; on a paged host, a read issued before the start and adopted after it, whose outline holds the message with a later stored message after it and whose latest body page does not hold the message: the read is adopted (the later message is drawn), streamedAs stays, and exactly one user message is drawn for the send", async () => {
  const sent = async (options: Parameters<typeof awaitedHost>[0] = {}) => {
    const h = host({ store: false, ...options });
    await h.ready();
    await h.send("Question");
    await flush(20);
    expect(entry(h.snapshot())?.status).toBe("sent");
    return { h, id: entry(h.snapshot())!.id };
  };
  const one = await sent();
  startUser(one.h, "m-copy", one.id);
  expect(entry(one.h.snapshot())?.streamedAs).toBe("m-copy");
  await one.h.client.refresh();
  await flush();
  expect(userIds(one.h.snapshot())).toEqual([]);
  expect(entry(one.h.snapshot())).toMatchObject({ status: "sent" });
  expect(entry(one.h.snapshot())?.streamedAs).toBeUndefined();

  const two = await sent();
  startUser(two.h, "m-copy", two.id);
  two.h.push(user("m-copy", "Question", two.id, 1000));
  await two.h.client.refresh();
  await flush();
  expect(userIds(two.h.snapshot())).toEqual(["m-copy"]);
  expect(entry(two.h.snapshot())).toMatchObject({
    status: "stored",
    messageId: "m-copy",
  });
  expect(entry(two.h.snapshot())?.streamedAs).toBeUndefined();

  const three = await sent();
  three.h.holdReads();
  const read = three.h.client.refresh();
  await flush();
  startUser(three.h, "m-copy", three.id);
  three.h.releaseRead();
  await read;
  await flush();
  expect(userIds(three.h.snapshot())).toEqual(["m-copy"]);
  expect(entry(three.h.snapshot())?.streamedAs).toBe("m-copy");

  const four = await sent({ paged: true });
  four.h.push(
    user("m-copy", "Question", four.id, 1000),
    assistant("a-later", "Later", "completed", 1001),
  );
  four.h.holdReads();
  const paged = four.h.client.refresh();
  await flush();
  startUser(four.h, "m-copy", four.id);
  four.h.omitBodies("m-copy");
  four.h.releaseRead();
  await paged;
  await flush();
  expect(
    four.h.snapshot().conversation?.messages.some((m) => m.id === "a-later"),
  ).toBe(true);
  expect(userIds(four.h.snapshot())).toEqual(["m-copy"]);
  expect(entry(four.h.snapshot())?.streamedAs).toBe("m-copy");
});

it("a send that throws a scripted problem whose code is not `in-doubt`, for example `retryable` (a definite refusal, so a Withdraw also commits; the buttons are the ones the base draws for this failed row (Retry, Withdraw and Dismiss; no attachments)), then its start carrying its id: snapshot.pending's failed row carries streamedAs; a read that drops the message clears it and the failed row is drawn with Retry, Withdraw and Dismiss; in another run, the read that holds the copy clears it and settles the row; in a third run, a read issued before the start and adopted after it, without the copy, leaves streamedAs set: exactly one user message is drawn and the failed row is not; in a fourth run, a paged read issued before the start lands with a receipt for the row's id but without the message's body: the receipt removes the row and the item stays, so no row carries streamedAs and the message is drawn once, in part 1 (the mutation \"exclude from part 1 whenever an item exists\" draws it nowhere)", async () => {
  const failed = async (options: Parameters<typeof awaitedHost>[0] = {}) => {
    const h = host({ store: false, ...options });
    await h.ready();
    return { h, id: await failedRow(h) };
  };
  const one = await failed();
  startUser(one.h, "m-copy", one.id);
  expect(one.h.snapshot().pending[0]?.streamedAs).toBe("m-copy");
  await one.h.client.refresh();
  await flush();
  expect(one.h.snapshot().pending[0]?.streamedAs).toBeUndefined();
  expect(userIds(one.h.snapshot())).toEqual([]);

  const two = await failed();
  startUser(two.h, "m-copy", two.id);
  two.h.push(user("m-copy", "Question", two.id, 1000));
  await two.h.client.refresh();
  await flush();
  expect(two.h.snapshot().pending).toEqual([]);
  expect(userIds(two.h.snapshot())).toEqual(["m-copy"]);

  const three = await failed();
  three.h.holdReads();
  const read = three.h.client.refresh();
  await flush();
  startUser(three.h, "m-copy", three.id);
  three.h.releaseRead();
  await read;
  await flush();
  expect(three.h.snapshot().pending[0]?.streamedAs).toBe("m-copy");
  expect(userIds(three.h.snapshot())).toEqual(["m-copy"]);

  const four = await failed({ paged: true });
  four.h.answerReceipts();
  four.h.holdReads();
  const paged = four.h.client.refresh();
  await flush();
  startUser(four.h, "m-copy", four.id);
  four.h.releaseRead();
  await paged;
  await flush();
  expect(four.h.snapshot().pending).toEqual([]);
  expect(userIds(four.h.snapshot())).toEqual(["m-copy"]);
  expect(entries(four.h.snapshot()).some((e) => e.streamedAs)).toBe(false);
});

it("a replaced failed row is persisted and restored by a new client without streamedAs: snapshot.pending's row carries streamedAs before the persist; the stored outbox record never contains the field", async () => {
  const memory = createMemoryStorage();
  const written: string[] = [];
  const storage = {
    ...memory,
    set: (key: string, value: string) => {
      written.push(value);
      return memory.set(key, value);
    },
    compareAndSet: (key: string, expected: string | null, value: string) => {
      written.push(value);
      return memory.compareAndSet!(key, expected, value);
    },
  };
  const a = host({ store: false, config: { storage } });
  await a.ready();
  const id = await failedRow(a);
  startUser(a, "m-copy", id);
  expect(a.snapshot().pending[0]?.streamedAs).toBe("m-copy");
  await a.client.setDraft("Next");
  await flush(20);
  expect(written.length).toBeGreaterThan(0);
  expect(written.some((value) => value.includes("streamedAs"))).toBe(false);
  const b = host({ store: false, config: { storage } });
  await b.ready();
  await flush(20);
  expect(b.snapshot().pending.map((row) => row.id)).toEqual([id]);
  expect(b.snapshot().pending[0]?.streamedAs).toBeUndefined();
});

it("a replaced failed row, then a custom UI's client.retry, then the host accepts: at the acceptance snapshot, before any read lands, one user message, no Sent message, AwaitedReply.streamedAs set; then the read issued after the acceptance is released holding the copy by id: one user message, the item is gone, streamedAs is absent and the message is drawn once in part 1, as the same element", async () => {
  const h = host({ store: false });
  await h.ready();
  const id = await failedRow(h);
  startUser(h, "m-copy", id);
  h.holdSends();
  await h.client.retry(id);
  await flush();
  expect(entry(h.snapshot())).toMatchObject({
    id,
    status: "sending",
    streamedAs: "m-copy",
  });
  h.push(user("m-copy", "Question", id, 1000));
  h.holdReads();
  h.releaseSend();
  await flush(20);
  expect(h.snapshot().pending).toEqual([]);
  expect(entry(h.snapshot())).toMatchObject({
    status: "sent",
    streamedAs: "m-copy",
  });
  expect(userIds(h.snapshot())).toEqual(["m-copy"]);
  h.releaseRead();
  await flush(20);
  expect(userIds(h.snapshot())).toEqual(["m-copy"]);
  expect(entry(h.snapshot())).toMatchObject({ status: "stored" });
  expect(entry(h.snapshot())?.streamedAs).toBeUndefined();
});

it("the same order, but the read after the acceptance lands without the copy: the base drops the message, the item ends, streamedAs is absent, and the entry's Sent message is drawn exactly once", async () => {
  const h = host({ store: false });
  await h.ready();
  const id = await failedRow(h);
  startUser(h, "m-copy", id);
  h.holdSends();
  await h.client.retry(id);
  await flush();
  h.releaseSend();
  await flush(20);
  expect(userIds(h.snapshot())).toEqual([]);
  expect(entry(h.snapshot())).toMatchObject({ id, status: "sent" });
  expect(entry(h.snapshot())?.streamedAs).toBeUndefined();
});

it('the start carrying the entry\'s id while the send is in flight, then the transport throws a scripted problem whose code is not `in-doubt`, for example `retryable` (a definite refusal, so a Withdraw also commits; the buttons are the ones the base draws for this failed row (Retry, Withdraw and Dismiss; no attachments)): one user message, no failed row, none of its buttons, snapshot.pending\'s row carries streamedAs; a read that drops the message draws the failed row with Retry, Withdraw and Dismiss; in another run the throw is a network error (the row\'s failure is `in-doubt`): after the drop the failed row is drawn as at the base, with Retry, Withdraw and Dismiss, and pressing Withdraw leaves the row and reports `{ code: "refused", id: "sending" }` (no test asserts Withdraw absent from a failed row the base draws, only from one that `streamedAs` hides); in another run, the read that holds the copy by id ends the item, settles the row, and the message is drawn once in part 1, as the same element', async () => {
  const thrown = async (problem: unknown) => {
    const h = host({ store: false });
    await h.ready();
    h.holdSends();
    await h.send("Question");
    const id = entry(h.snapshot())!.id;
    startUser(h, "m-copy", id);
    h.failSend(problem);
    await flush(20);
    expect(userIds(h.snapshot())).toEqual(["m-copy"]);
    expect(h.snapshot().pending).toEqual([
      expect.objectContaining({ id, streamedAs: "m-copy" }),
    ]);
    return { h, id };
  };
  const one = await thrown(refused);
  await one.h.client.refresh();
  await flush();
  expect(one.h.snapshot().pending[0]).toMatchObject({
    failure: { code: "retryable" },
  });
  expect(one.h.snapshot().pending[0]?.streamedAs).toBeUndefined();

  const two = await thrown(new Error("network"));
  await two.h.client.refresh();
  await flush();
  expect(two.h.snapshot().pending[0]?.failure?.code).toBe("in-doubt");
  expect(two.h.snapshot().pending[0]?.streamedAs).toBeUndefined();
  await two.h.client.withdraw(two.id);
  await flush();
  expect(two.h.snapshot().problem).toMatchObject({
    code: "refused",
    id: "sending",
  });
  expect(two.h.snapshot().pending.map((row) => row.id)).toEqual([two.id]);

  const three = await thrown(refused);
  three.h.push(user("m-copy", "Question", three.id, 1000));
  await three.h.client.refresh();
  await flush();
  expect(three.h.snapshot().pending).toEqual([]);
  expect(userIds(three.h.snapshot())).toEqual(["m-copy"]);
});

it("a start with versionIndex 1 carrying replyOverdueFor its messageId and a deadline 60 s ahead, or one already past: after the send's response it applies at once, and a read issued after the start without a deadline replaces it, as at the base; before the send's response it is dropped, as at the base", async () => {
  for (const ahead of [60000, -1000]) {
    const after = host({ store: false });
    await after.ready();
    await after.send("Question");
    await flush(20);
    const id = entry(after.snapshot())?.id ?? after.log.sends[0]!.clientReplyId;
    const at = after.manual.clock.now() + ahead;
    after.frame({
      type: "message.start",
      messageId: "m-copy",
      role: "user",
      clientMessageId: id,
      versionIndex: 1,
      replyOverdueFor: "m-copy",
      replyOverdueAt: at,
    });
    expect(after.snapshot().conversation?.replyOverdueAt).toBe(at);
    after.push(user("m-copy", "Question", id, 1000));
    await after.client.refresh();
    await flush();
    expect(after.snapshot().conversation?.replyOverdueAt).toBeUndefined();

    const before = host({ store: false });
    await before.ready();
    before.holdSends();
    await before.send("Question");
    const pendingId = before.snapshot().pending[0]!.id;
    before.frame({
      type: "message.start",
      messageId: "m-copy",
      role: "user",
      clientMessageId: pendingId,
      versionIndex: 1,
      replyOverdueFor: "m-copy",
      replyOverdueAt: before.manual.clock.now() + ahead,
    });
    expect(before.snapshot().conversation?.replyOverdueAt).toBeUndefined();
    before.releaseSend();
    await flush(20);
  }
});

it("a send whose transport throws, then the start carrying its id: the failed row is replaced and offers no Retry; a send whose transport throws, then the deduplicated Retry, then the start carrying the same id: the re-added entry's Sent message is replaced by the message; one user message after every step until the read stores the entry", async () => {
  const h = host({ store: false });
  await h.ready();
  const id = await failedRow(h);
  startUser(h, "m-copy", id);
  expect(h.snapshot().pending[0]?.streamedAs).toBe("m-copy");
  expect(userIds(h.snapshot())).toEqual(["m-copy"]);

  const g = host({ store: false });
  await g.ready();
  const again = await failedRow(g);
  await g.client.retry(again);
  await flush(20);
  expect(entry(g.snapshot())).toMatchObject({ id: again, status: "sent" });
  startUser(g, "m-copy", again);
  expect(entry(g.snapshot())?.streamedAs).toBe("m-copy");
  expect(userIds(g.snapshot())).toEqual(["m-copy"]);
  g.push(user("m-copy", "Question", again, 1000));
  await g.client.refresh();
  await flush();
  expect(userIds(g.snapshot())).toEqual(["m-copy"]);
  expect(entry(g.snapshot())).toMatchObject({ status: "stored" });
});

it("under client-message-ids, another device's user start, with no message.end and no read, is drawn at once where the base draws it, and asks for no read; a user start with no clientMessageId while a send is unshown is drawn at once too; without the capability both are drawn as at the base", async () => {
  for (const capability of [true, false]) {
    const h = host({ store: false, capability });
    await h.ready();
    const reads = h.log.reads;
    startUser(h, "m-other", "other-device");
    expect(userIds(h.snapshot())).toEqual(["m-other"]);
    expect(h.log.reads).toBe(reads);
    await h.send("Question");
    await flush(20);
    const after = h.log.reads;
    startUser(h, "m-plain");
    expect(userIds(h.snapshot())).toContain("m-plain");
    expect(h.log.reads).toBe(after);
  }
});

it("another device's user message and its reply stored after the copy: the placeholder is drawn before that read; after that read the entry is ended, no placeholder is drawn, the row is not waiting, and Retry is the base decision", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  expect(entry(h.snapshot())).toMatchObject({
    status: "stored",
    state: "waiting",
  });
  h.push(
    user("m-other", "From another device", "other-device", 2000),
    assistant("a-other", "Answer", "completed", 2001),
  );
  await h.client.refresh();
  await flush();
  expect(entry(h.snapshot())?.state).toBe("ended");
  expect(h.snapshot().replyState).toBe("none");
  expect(h.snapshot().replyPresentation).toBeUndefined();
});

it("one read that reports a failure for the copy's turn (replyFailure with forMessageId the copy and a resend recovery) and holds a later user message from another device: the placeholder is drawn before that read; the entry is ended, the row shows no Reply failed, and Retry is the base decision, never a Resend of the older message", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  const copy = entry(h.snapshot())!.messageId!;
  expect(entry(h.snapshot())?.state).toBe("waiting");
  h.push(user("m-other", "From another device", "other-device", 2000));
  h.set({
    replyFailure: {
      id: "failure-1",
      forMessageId: copy,
      recovery: { kind: "resend", messageId: copy },
    },
  });
  await h.client.refresh();
  await flush();
  expect(entry(h.snapshot())?.state).toBe("ended");
  expect(h.snapshot().replyState).not.toBe("failed");
  await h.client.retryReply();
  await flush(20);
  expect(h.log.recovers).toEqual([]);
});

it("unreadReplies holds a message a message.start appended until a read's own list holds it with a status other than writing; a read that holds it writing keeps it at the end; a read issued before the start, adopted after it, without the message keeps it; a reply that finished before its read, without versionIndex, leaves the list at that read", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  h.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  h.push(assistant("a1", "Partial", "writing", 2000));
  await h.client.refresh();
  await flush();
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  h.set({
    messages: h
      .host()
      .messages.map((m) => (m.id === "a1" ? { ...m, status: "completed" } : m)),
  });
  await h.client.refresh();
  await flush();
  expect(h.snapshot().unreadReplies).toEqual([]);

  const g = host();
  await g.ready();
  await g.send("Question");
  await flush(20);
  g.holdReads();
  const read = g.client.refresh();
  await flush();
  g.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  g.releaseRead();
  await read;
  await flush();
  expect(g.snapshot().unreadReplies).toEqual(["a1"]);

  const f = host();
  await f.ready();
  await f.send("Question");
  await flush(20);
  f.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  f.frame({ type: "message.end", messageId: "a1" });
  f.push(assistant("a1", "Done", "completed", 2000));
  await f.client.refresh();
  await flush();
  expect(f.snapshot().unreadReplies).toEqual([]);
});

it("lastStartRead survives the read that confirms a start: after it, a read issued before the latest start and adopted later reports no failure for entries, and a read issued before a pending item's own start and adopted later does not end that item; a read issued after that item's own start and before a later start, which drops it, ends it", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  const copy = entry(h.snapshot())!.messageId!;
  h.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  // The read that confirms the start.
  h.push(assistant("a1", "Partial", "writing", 2000));
  await h.client.refresh();
  await flush();
  // A failure reported by a read issued before a later start.
  h.set({
    messages: h.host().messages.filter((m) => m.id !== "a1"),
    replyFailure: { id: "failure-1", forMessageId: copy },
  });
  h.holdReads();
  const early = h.client.refresh();
  await flush();
  h.frame({ type: "message.start", messageId: "a2", role: "assistant" });
  h.releaseRead();
  await early;
  await flush();
  expect(entry(h.snapshot())?.state).not.toBe("failed");
  expect(h.snapshot().unreadReplies).toContain("a2");

  // A read issued after a2's start, without it, ends it, even with a later
  // start after the read was issued.
  h.set({ replyFailure: undefined });
  h.holdReads();
  const late = h.client.refresh();
  await flush();
  h.frame({ type: "message.start", messageId: "a3", role: "assistant" });
  h.releaseRead();
  await late;
  await flush();
  expect(h.snapshot().unreadReplies).not.toContain("a2");
  expect(h.snapshot().unreadReplies).toContain("a3");
});

it("a streamed reply that a read issued after its start does not hold leaves unreadReplies and the feed at that read; then a new send shows the placeholder and the row's waiting state, goes overdue with Keep waiting and Retry", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  h.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  expect(h.snapshot().unreadReplies).toEqual(["a1"]);
  await h.client.refresh();
  await flush();
  expect(h.snapshot().unreadReplies).toEqual([]);
  expect(h.snapshot().conversation?.messages.some((m) => m.id === "a1")).toBe(
    false,
  );
  await h.send("Again");
  await flush(20);
  expect(entry(h.snapshot())).toMatchObject({
    content: "Again",
    state: "waiting",
  });
  expect(h.snapshot().replyPresentation).toBe("waiting");
  await h.manual.advance(15000);
  expect(h.snapshot().replyState).toBe("overdue");
  expect(h.client.canRetryReply()).toBe(true);
});

it("reloading while a reply is written: no entry and no unreadReplies; the read's writing message is drawn where the read places it", async () => {
  const h = host({
    messages: [
      user("u1", "Question", "earlier-1", 0),
      assistant("a1", "Partial", "writing", 1),
    ],
  });
  await h.ready();
  expect(entries(h.snapshot())).toEqual([]);
  expect(h.snapshot().unreadReplies ?? []).toEqual([]);
  expect(h.snapshot().conversation?.messages.map((m) => m.id)).toEqual([
    "u1",
    "a1",
  ]);
  expect(h.snapshot().replyState).toBe("writing");
});
it("an answered entry names the assistant message that answered it in answeredBy; a waiting or ended entry names none", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  expect(entry(h.snapshot())).toMatchObject({ state: "waiting" });
  expect(entry(h.snapshot())).not.toHaveProperty("answeredBy");
  h.push(assistant("a1", "Answer", "completed", 2000));
  await h.client.refresh();
  await flush();
  expect(entry(h.snapshot())).toMatchObject({
    state: "answered",
    answeredBy: "a1",
  });

  const g = host();
  await g.ready();
  await g.send("Question");
  await flush(20);
  g.push(
    user("m-other", "From another device", "other-device", 2000),
    assistant("a-other", "Answer", "completed", 2001),
  );
  await g.client.refresh();
  await flush();
  expect(entry(g.snapshot())?.state).toBe("ended");
  expect(entry(g.snapshot())).not.toHaveProperty("answeredBy");
});

it("keeps unread replies in start order without adding restarted messages", async () => {
  const h = host();
  await h.ready();
  h.frame({ type: "message.start", messageId: "z", role: "assistant" });
  h.frame({ type: "message.start", messageId: "a", role: "assistant" });
  expect(h.snapshot().unreadReplies).toEqual(["z", "a"]);
  h.frame({ type: "message.start", messageId: "z", role: "assistant" });
  expect(h.snapshot().unreadReplies).toEqual(["z", "a"]);
});

it("names the first assistant in a read as the answer to a stored send", async () => {
  const h = host();
  await h.ready();
  await h.send("Question");
  const copy = entry(h.snapshot())!.messageId;
  expect(copy).toBeDefined();
  h.push(
    assistant("first", "First answer", "completed"),
    assistant("second", "Second answer", "completed"),
  );
  await h.client.refresh();
  expect(entry(h.snapshot())).toMatchObject({
    messageId: copy,
    state: "answered",
    answeredBy: "first",
  });
});
