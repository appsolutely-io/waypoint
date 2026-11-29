// One reply recovery attempt per message version: presses that repeat it,
// while it waits at the gate or while it runs, share it; one that waited
// past its message or version asks for nothing.
import { afterEach, expect, it, vi } from "vitest";
import {
  assistant,
  awaitedHost,
  flush,
  user,
  type AwaitedHost,
} from "../support/awaited";

const hosts: AwaitedHost[] = [];
afterEach(() => hosts.splice(0).forEach((h) => h.client.dispose()));
function host() {
  const h = awaitedHost();
  hosts.push(h);
  return h;
}
const newest = (h: AwaitedHost) => h.snapshot().awaitedReplies?.at(-1);
const temporary = { code: "availability", qualifier: "temporary" } as const;
// A failed reply the host would regenerate.
async function failedReply() {
  const h = host();
  h.push(user("u0", "Earlier", "earlier"), {
    ...assistant("a0", "Partial", "failed", 1),
    versionIndex: 1,
  });
  h.set({
    replyStatus: "failed",
    replyFailure: {
      id: "failure-1",
      reason: temporary,
      recovery: { kind: "regenerate", messageId: "a0" },
    },
  });
  await h.ready();
  return h;
}
// A message sent through `reply` waits on its held send, so the gate stays
// busy until `h.releaseSend()`. A send of the composer's own would offer no
// recovery while it is in flight.
async function gateHeld(h: AwaitedHost) {
  h.holdSends();
  const reply = h.client.reply({
    kind: "message",
    clientReplyId: "reply-held",
    clientMessageId: "held",
    content: "Via reply",
  });
  await flush();
  expect(h.snapshot().replying).toBe(true);
  expect(h.heldSendCount()).toBe(1);
  // Wrapped: an async function returning the promise would wait on it.
  return { reply };
}
// A read that no longer reports the failure: the entry then waits, with no
// deadline while its Resend is in flight and one from acceptance otherwise.
async function failureCleared(h: AwaitedHost) {
  h.set({ replyFailure: undefined, replyStatus: undefined });
  await h.client.refresh();
  await flush();
}
// A stored send whose reply failed, with a resend recovery for its copy.
async function failedSend() {
  const h = host();
  await h.ready();
  await h.send("Question");
  await flush(20);
  const copy = newest(h)!.messageId!;
  h.set({
    replyStatus: "failed",
    replyFailure: {
      id: "failure-1",
      reason: temporary,
      forMessageId: copy,
      recovery: { kind: "resend", messageId: copy },
    },
  });
  await h.client.refresh();
  await flush();
  expect(newest(h)?.state).toBe("failed");
  let release!: () => void;
  h.setRecover(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  return { h, release: () => release() };
}

it("two presses held at the gate share one attempt, which runs once the gate opens", async () => {
  const h = await failedReply();
  const { reply } = await gateHeld(h);
  const first = h.client.regenerate("a0");
  const second = h.client.regenerate("a0");
  expect(first).toBe(second);
  await flush();
  expect(h.recover).not.toHaveBeenCalled();
  h.releaseSend();
  await reply;
  await first;
  await flush();
  expect(h.recover).toHaveBeenCalledOnce();
});

it("a repeated row Retry of a resend shares one attempt, and the row's entry waits while it is dispatched", async () => {
  const { h, release } = await failedSend();
  const first = h.client.retryReply();
  const second = h.client.retryReply();
  await vi.waitFor(() => expect(h.recover).toHaveBeenCalledOnce());
  await failureCleared(h);
  expect(newest(h)?.state).toBe("waiting");
  expect(newest(h)?.at).toBeUndefined();
  release();
  await Promise.all([first, second]);
  await flush();
  expect(h.recover).toHaveBeenCalledOnce();
});

it("a row re-added under the same id between two Retry presses waits behind the attempt, which the live entry shows dispatched", async () => {
  const { h, release } = await failedSend();
  const id = newest(h)!.id;
  const first = h.client.retryReply();
  const readd = h.client.reply({
    kind: "message",
    clientReplyId: "reply-again",
    clientMessageId: id,
    content: "Question",
  });
  const second = h.client.retryReply();
  await vi.waitFor(() => expect(h.recover).toHaveBeenCalledOnce());
  await failureCleared(h);
  const live = h.snapshot().awaitedReplies?.filter((entry) => entry.id === id);
  expect(live).toHaveLength(1);
  expect(live?.[0]?.state).toBe("waiting");
  expect(live?.[0]?.at).toBeUndefined();
  expect(h.log.sends).toHaveLength(1);
  release();
  await Promise.all([first, second, readd]);
  await flush();
  expect(h.recover).toHaveBeenCalledOnce();
  expect(h.log.sends).toHaveLength(2);
});

it("a press held at the gate while its message starts a new version asks for nothing", async () => {
  const h = await failedReply();
  const { reply } = await gateHeld(h);
  const press = h.client.regenerate("a0");
  h.frame({ type: "message.start", messageId: "a0", role: "assistant" });
  await flush();
  h.releaseSend();
  await reply;
  await press;
  await flush();
  expect(h.recover).not.toHaveBeenCalled();
});

it("a press held at the gate while a read drops its message asks for nothing", async () => {
  const h = await failedReply();
  const { reply } = await gateHeld(h);
  const press = h.client.regenerate("a0");
  h.drop("a0");
  await h.client.refresh();
  await flush();
  expect(h.snapshot().conversation?.messages.some((m) => m.id === "a0")).toBe(
    false,
  );
  h.releaseSend();
  await reply;
  await press;
  await flush();
  expect(h.recover).not.toHaveBeenCalled();
});
