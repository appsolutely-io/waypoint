import { afterEach, expect, it, vi } from "vitest";
import samples from "../protocol/samples.json";
import type { ManifestEntry } from "../../src/protocol/generated";
import { deferred } from "../support/client";
import { memoryStorage } from "../support/storage";
import {
  assistant,
  awaitedHost,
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
const earlier = [
  user("u0", "Earlier", "earlier-0", 0),
  assistant("a0", "Earlier answer", "completed", 1),
];
// Loads the action code, so what follows waits on the gate alone.
const loaded = async (h: AwaitedHost) => {
  await h.client.editMessage("u0", "Loaded");
  h.log.edits.length = 0;
};

it("an edit, a regenerate and a client.reply message made while a send is in flight go after the send's read", async () => {
  const h = host({ messages: earlier });
  await h.ready();
  await loaded(h);
  h.holdSends();
  await h.send("Question");
  const sends = h.log.sends.length;
  const edit = h.client.editMessage("u0", "Changed");
  const regenerate = h.client.regenerate("a0");
  const message = h.client.reply({
    kind: "message",
    clientReplyId: "own-1",
    clientMessageId: "own-1",
    content: "Through reply",
  });
  await flush(20);
  expect(h.log.edits).toEqual([]);
  expect(h.log.regenerates).toEqual([]);
  expect(h.log.sends).toHaveLength(sends);
  // The send's read is held: still nothing goes.
  h.holdReads();
  h.releaseSend();
  await flush(20);
  expect(h.log.edits).toEqual([]);
  expect(h.log.regenerates).toEqual([]);
  expect(h.log.sends).toHaveLength(sends);
  expect(h.snapshot().replying).toBe(false);
  h.releaseRead();
  await Promise.all([edit, regenerate, message]);
  await vi.waitFor(() => {
    expect(h.log.edits).toHaveLength(1);
    expect(h.log.regenerates).toHaveLength(1);
    expect(h.log.sends).toHaveLength(sends + 1);
  });
});

it("a send made while one of them is in flight returns false and keeps the draft; a retry made then resolves without sending and the row stays failed with its Retry; replying is true meanwhile", async () => {
  const h = host({ store: false });
  await h.ready();
  h.script(() => ({ code: "retryable", id: "send-refused" }));
  await h.send("Failed");
  await flush(20);
  const failed = h.snapshot().pending[0]!.id;
  h.holdSends();
  const message = h.client.reply({
    kind: "message",
    clientReplyId: "own-1",
    clientMessageId: "own-1",
    content: "Through reply",
  });
  await flush(20);
  expect(h.snapshot().replying).toBe(true);
  const sends = h.log.sends.length;
  expect(await h.send("Blocked")).toBe(false);
  expect(h.snapshot().draft).toBe("Blocked");
  await h.client.retry(failed);
  await flush();
  expect(h.log.sends).toHaveLength(sends);
  expect(h.snapshot().pending[0]).toMatchObject({
    id: failed,
    failure: { code: "retryable" },
  });
  h.releaseSend();
  await message;
  await flush(20);
  expect(h.snapshot().replying).toBe(false);
  expect(await h.send("Blocked")).toBe(true);

  // A Resend in flight holds a send the same way.
  const g = host();
  await g.ready();
  await g.send("Question");
  await flush(20);
  const copy = g.snapshot().awaitedReplies!.at(-1)!.messageId!;
  g.set({
    replyStatus: "failed",
    replyFailure: {
      id: "failure-1",
      forMessageId: copy,
      recovery: { kind: "resend", messageId: copy },
    },
  });
  await g.client.refresh();
  await flush();
  let accept!: () => void;
  g.setRecover(
    () =>
      new Promise((resolve) => {
        accept = () => resolve({ accepted: true });
      }),
  );
  const resend = g.client.retryReply();
  await flush(20);
  expect(g.log.recovers).toHaveLength(1);
  expect(g.snapshot().replying).toBe(true);
  expect(await g.send("Blocked")).toBe(false);
  expect(g.snapshot().draft).toBe("Blocked");
  accept();
  await resend;
  await flush(20);
  expect(g.snapshot().replying).toBe(false);
  expect(await g.send("Blocked")).toBe(true);
});

it("card answers, plan confirmations, read answers, form-fill and stop are sent at once during a send and never hold a send", async () => {
  const h = host({ messages: earlier });
  await h.ready();
  h.holdSends();
  await h.send("Question");
  const answers = [
    {
      kind: "action",
      clientReplyId: "card-1",
      blockId: "choice",
      actionId: "accept",
    },
    { kind: "confirm", clientReplyId: "confirm-1", planId: "plan-1" },
    {
      kind: "tool-result",
      clientReplyId: "read-1",
      callId: "call-1",
      result: { ok: true },
    },
    { kind: "stop", clientReplyId: "stop-1", messageId: "a0" },
  ];
  const before = h.log.sends.length;
  const sent = answers.map((answer) => h.client.reply(answer as never));
  await flush(20);
  expect(h.log.sends.slice(before).map((reply) => reply.kind)).toEqual(
    answers.map((answer) => answer.kind),
  );
  await Promise.all(sent);
  h.releaseSend();
  await flush(20);
  expect(await h.send("Next")).toBe(true);
});

it("a read frame in a reply that starts before the acknowledgement is answered at once, with a host that resolves send only after the reply ends", async () => {
  const request = vi.fn(async () => ({ title: "Safe" }));
  const h = host({
    config: {
      reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
    },
  });
  await h.ready();
  h.holdSends();
  await h.send("Question");
  h.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  h.frame({ type: "tool.call", messageId: "a1", call: samples.ToolCall });
  await vi.waitFor(() =>
    expect(h.log.sends.some((reply) => reply.kind === "tool-result")).toBe(
      true,
    ),
  );
  h.frame({ type: "message.end", messageId: "a1" });
  h.releaseSend();
  await flush(20);
});

it("does not prepare a direct reply when a switch starts before preparation", async () => {
  const write = deferred<void>();
  let holding = false;
  const save = vi.fn(async () => {
    if (holding) await write.promise;
  });
  const h = host({ config: { storage: memoryStorage(save).storage } });
  await h.ready();
  save.mockClear();
  holding = true;
  const drafted = h.client.setDraft("Waiting for storage");
  const replyEvent = vi.fn();
  h.client.on((event) => {
    if (event.type === "reply") replyEvent(event);
  });
  await vi.waitFor(() => expect(save).toHaveBeenCalled());
  const reply = h.client.reply({
    kind: "message",
    clientReplyId: "unsent",
    clientMessageId: "unsent",
    content: "Do not prepare",
  });
  // Let the reply enter the send gate, where it captures navigation before awaiting ready.
  await Promise.resolve();
  const switching = h.client.switchConversation("conversation-b");
  try {
    await expect(reply).resolves.toBe(false);
    expect(h.snapshot().conversationId).toBe("conversation-a");
    expect(h.log.sends).toEqual([]);
    expect(replyEvent).not.toHaveBeenCalled();
    expect(h.snapshot().awaitedReplies).toEqual([]);
  } finally {
    write.resolve();
    await Promise.all([drafted, switching, reply]);
  }
  expect(h.snapshot().conversationId).toBe("conversation-b");
});

it("does not send when a reply observer starts a switch that has not landed", async () => {
  const write = deferred<void>();
  let holding = false;
  const save = vi.fn(async () => {
    if (holding) await write.promise;
  });
  const h = host({
    messages: earlier,
    config: { storage: memoryStorage(save).storage },
  });
  await h.ready();
  save.mockClear();
  holding = true;
  const drafted = h.client.setDraft("Waiting for storage");
  let switching: ReturnType<typeof h.client.switchConversation> | undefined;
  const observed = deferred<void>();
  h.client.on((event) => {
    if (event.type === "reply") {
      switching = h.client.switchConversation("conversation-b");
      observed.resolve();
    }
  });
  try {
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    const reply = h.client.replyOutcome({
      kind: "message",
      clientReplyId: "observer-reply",
      clientMessageId: "observer-reply",
      content: "Do not send",
    });
    await observed.promise;
    expect(switching).toBeDefined();
    expect(h.snapshot().conversationId).toBe("conversation-a");
    expect(h.log.sends).toEqual([]);
    await expect(reply).resolves.toEqual({ accepted: false });
    expect(h.snapshot().awaitedReplies).toEqual([]);
  } finally {
    write.resolve();
    await Promise.all([drafted, switching]);
  }
  expect(h.snapshot().conversationId).toBe("conversation-b");
  expect(h.log.sends).toEqual([]);
});

it("queues a message with the same ID sent again by the reply observer until the first is withdrawn", async () => {
  const write = deferred<void>();
  const save = vi.fn(async () => write.promise);
  const h = host({ config: { storage: memoryStorage(save).storage } });
  await h.ready();
  const drafted = h.client.setDraft("Waiting for storage");
  const message = {
    kind: "message",
    clientReplyId: "observer-reply",
    clientMessageId: "observer-reply",
    content: "Do not send",
  } as const;
  let switching: Promise<unknown> | undefined;
  let resent: Promise<unknown> | undefined;
  const shown: string[][] = [];
  h.client.subscribe(() => {
    const contents = (h.snapshot().awaitedReplies ?? []).map(
      (row) => row.content,
    );
    if (contents.join() !== shown.at(-1)?.join()) shown.push(contents);
  });
  h.holdSends();
  h.client.on((event) => {
    if (event.type !== "reply" || switching) return;
    switching = h.client.switchConversation("conversation-b");
    resent = h.client.replyOutcome({ ...message, content: "Send again" });
  });
  try {
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    await expect(h.client.replyOutcome(message)).resolves.toEqual({
      accepted: false,
    });
    await vi.waitFor(() => expect(h.log.sends).toHaveLength(1));
    expect(h.snapshot().awaitedReplies).toMatchObject([
      { id: message.clientMessageId, content: "Send again" },
    ]);
    // The queued message appears only after the first one was withdrawn.
    expect(
      shown.slice(shown.findIndex((contents) => contents.length > 0)),
    ).toEqual([["Do not send"], [], ["Send again"]]);
  } finally {
    h.releaseSend();
    write.resolve();
    await Promise.all([drafted, switching, resent]);
  }
});

it("a waiting request is not sent after a conversation change", async () => {
  const h = host({ messages: earlier });
  await h.ready();
  await loaded(h);
  h.holdSends();
  await h.send("Question");
  const edit = h.client.editMessage("u0", "Changed");
  await flush();
  await h.client.switchConversation("conversation-b");
  await edit;
  h.releaseSend();
  await flush(20);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(h.log.edits).toEqual([]);
});
it("a client.reply message whose port has not answered when the conversation changes holds nothing in the next conversation: its port's signal is aborted, send and a failed send's retry go at once, and its late answer is not accepted and changes nothing", async () => {
  const h = host({ messages: earlier });
  await h.ready();
  h.holdSends();
  const message = h.client.reply({
    kind: "message",
    clientReplyId: "own-1",
    clientMessageId: "own-1",
    content: "Through reply",
  });
  await flush(20);
  expect(h.snapshot().replying).toBe(true);
  const signal = h.log.sendSignals[0];
  expect(signal?.aborted).toBe(false);
  await h.client.switchConversation("conversation-b");
  await flush(20);
  expect(signal?.aborted).toBe(true);
  expect(h.snapshot().replying).toBe(false);
  h.script(() => ({ code: "retryable", id: "send-refused" }));
  expect(await h.send("Next")).toBe(true);
  await flush(20);
  const failed = h.snapshot().pending[0]!.id;
  expect(h.snapshot().pending[0]!.failure?.code).toBe("retryable");
  const sends = h.log.sends.length;
  await h.client.retry(failed);
  await flush(20);
  expect(h.log.sends).toHaveLength(sends + 1);
  const before = {
    reads: h.log.reads,
    awaited: h.snapshot().awaitedReplies,
    replying: h.snapshot().replying,
  };
  h.releaseSend();
  expect(await message).toBe(false);
  await flush(20);
  expect({
    reads: h.log.reads,
    awaited: h.snapshot().awaitedReplies,
    replying: h.snapshot().replying,
  }).toEqual(before);
  // The late answer released no hold of B's: a new request here holds it.
  h.holdSends();
  const next = h.client.reply({
    kind: "message",
    clientReplyId: "own-2",
    clientMessageId: "own-2",
    content: "In B",
  });
  await flush(20);
  expect(h.snapshot().replying).toBe(true);
  expect(await h.send("Blocked")).toBe(false);
  h.releaseSend();
  expect(await next).toBe(true);
});
it("a direct reply without a transport signal ends locally on a conversation change for confirmations, card answers, stops and messages without client-message-ids", async () => {
  const answers = [
    {
      kind: "confirm",
      clientReplyId: "confirm-1",
      planId: "plan-1",
      confirmationToken: "token-1",
    },
    {
      kind: "action",
      clientReplyId: "action-1",
      blockId: "block-1",
      actionId: "yes",
    },
    { kind: "stop", clientReplyId: "stop-1", messageId: "a0" },
  ] as const;
  const cases = [
    ...answers.map((reply) => ({ capability: true, reply })),
    {
      capability: false,
      reply: {
        kind: "message",
        clientReplyId: "own-1",
        clientMessageId: "own-1",
        content: "Without the capability",
      } as const,
    },
  ];
  for (const { capability, reply } of cases) {
    const h = host({ messages: earlier, capability });
    await h.ready();
    h.holdSends();
    const outcome = h.client.replyOutcome(reply);
    await flush(20);
    expect(h.log.sends.map((sent) => sent.kind)).toEqual([reply.kind]);
    await h.client.switchConversation("conversation-b");
    h.releaseSend();
    expect(await outcome).toEqual({ accepted: false });
    expect(h.log.sendSignals).toEqual([undefined]);
  }
});
it("revisiting the current conversation counts as leaving it for a held client.reply message, as a revisit retires the conversation's other work: its signal is aborted, it resolves false, its entry is gone and the gate is free; a read after the host's late answer shows the stored copy", async () => {
  const h = host({ messages: earlier });
  await h.ready();
  h.holdSends();
  const message = h.client.reply({
    kind: "message",
    clientReplyId: "own-1",
    clientMessageId: "own-1",
    content: "Through reply",
  });
  await flush(20);
  expect(h.snapshot().awaitedReplies?.map((entry) => entry.id)).toEqual([
    "own-1",
  ]);
  await h.client.switchConversation(h.snapshot().conversationId!);
  await flush(20);
  expect(h.log.sendSignals[0]?.aborted).toBe(true);
  expect(h.snapshot().replying).toBe(false);
  expect(h.snapshot().awaitedReplies).toEqual([]);
  h.releaseSend();
  expect(await message).toBe(false);
  await h.client.refresh();
  await flush(20);
  expect(
    h
      .snapshot()
      .conversation?.messages.some(
        (stored) => stored.clientMessageId === "own-1",
      ),
  ).toBe(true);
});

it("a held client.reply message whose transport rejects once the conversation is left resolves not sent, with no problem", async () => {
  const h = host({ messages: earlier });
  await h.ready();
  h.holdSends();
  const outcome = h.client.replyOutcome({
    kind: "message",
    clientReplyId: "own-1",
    clientMessageId: "own-1",
    content: "Through reply",
  });
  await flush(20);
  await h.client.switchConversation("conversation-b");
  await flush(20);
  expect(h.log.sendSignals[0]?.aborted).toBe(true);
  h.failSend(new DOMException("The request was cancelled.", "AbortError"));
  expect(await outcome).toEqual({ accepted: false });
});
