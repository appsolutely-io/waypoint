// One reply recovery attempt per message version: presses that repeat it,
// while it waits at the gate or while it runs, share it; one that waited
// past its message or version asks for nothing.
import { afterEach, expect, it, vi } from "vitest";
import { config } from "../support/client";
import {
  assistant,
  awaitedHost,
  flush,
  user,
  type AwaitedHost,
  type HostOptions,
} from "../support/awaited";

const hosts: AwaitedHost[] = [];
afterEach(() => hosts.splice(0).forEach((h) => h.client.dispose()));
function host(options: HostOptions = {}) {
  const h = awaitedHost(options);
  hosts.push(h);
  return h;
}
const newest = (h: AwaitedHost) => h.snapshot().awaitedReplies?.at(-1);
const temporary = { code: "availability", qualifier: "temporary" } as const;
// A failed reply the host would regenerate.
async function failedReply(options: HostOptions = {}) {
  const h = host({ store: false, ...options });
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
    clientMessageId: "earlier",
    content: "Earlier",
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

it.each(["kind", "target"] as const)(
  "a queued Retry sends nothing when the recovery %s changes",
  async (change) => {
    const base = config();
    const ids = vi.fn(base.platform.ids);
    const h = await failedReply({
      config: { platform: { ...base.platform, ids } },
    });
    const original = h.host();
    h.holdReads();
    const edit = h.client.editMessage("u0", "Earlier");
    await vi.waitFor(() => expect(h.heldReadCount()).toBe(1));
    expect(h.snapshot().replying).toBe(true);
    expect(h.client.canRetryReply()).toBe(true);
    const events: string[] = [];
    h.client.on((event) => events.push(event.type));
    ids.mockClear();
    const press = h.client.retryReply();
    await flush();
    expect(h.recover).not.toHaveBeenCalled();

    const kind = change === "kind" ? "resend" : "regenerate";
    const messageId = change === "kind" ? "a0" : "a1";
    if (change === "kind")
      h.set({
        messages: original.messages.map((message) =>
          message.id === "a0" ? { ...message, role: "user" as const } : message,
        ),
      });
    else
      h.push({
        ...assistant("a1", "Another partial reply", "failed", 2),
        versionIndex: 1,
      });
    h.set({
      replyFailure: {
        ...original.replyFailure!,
        recovery: { kind, messageId },
      },
    });
    await h.client.refresh();
    expect(h.snapshot().replyFailures).toMatchObject([
      {
        active: true,
        failure: { id: "failure-1", recovery: { kind, messageId } },
      },
    ]);
    expect(h.client.canRetryReply()).toBe(true);
    h.releaseRead();
    await edit;
    await press;
    expect(h.recover).not.toHaveBeenCalled();
    expect(events).not.toContain("reply");
    expect(ids).not.toHaveBeenCalled();
    expect(events).not.toContain("problem");
    expect(h.snapshot().problem).toBeNull();
    expect(h.snapshot().replying).toBe(false);

    const fresh = h.client.retryReply();
    expect(h.client.retryReply()).toBe(fresh);
    await fresh;
    expect(h.recover).toHaveBeenCalledOnce();
    expect(h.recover).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind, messageId }),
    );
    expect(ids).toHaveBeenCalledOnce();
    expect(events.filter((type) => type === "reply")).toHaveLength(1);
    expect(events).not.toContain("problem");
    expect(h.snapshot().problem).toBeNull();
    expect(h.snapshot().replying).toBe(false);
  },
);

it.each(["withdrawal", "later turn", "replacement episode"] as const)(
  "a queued Regenerate checks the current offer after %s",
  async (change) => {
    const h = await failedReply();
    const original = h.host();
    const { reply } = await gateHeld(h);
    const events: string[] = [];
    h.client.on((event) => events.push(event.type));
    const press = h.client.regenerate("a0");
    expect(h.client.regenerate("a0")).toBe(press);
    await flush();
    expect(h.recover).not.toHaveBeenCalled();
    if (change === "withdrawal")
      h.set({
        replyFailure: {
          ...original.replyFailure!,
          recovery: { kind: "none" },
        },
      });
    else if (change === "later turn") h.push(user("u1", "Another question"));
    else
      h.set({ replyFailure: { ...original.replyFailure!, id: "failure-2" } });
    await h.client.refresh();
    expect(h.client.canRegenerate?.("a0")).toBe(
      change === "replacement episode",
    );
    h.releaseSend();
    await reply;
    await press;
    expect(h.recover).not.toHaveBeenCalled();
    expect(h.log.regenerates).toEqual([]);
    expect(events).not.toContain("reply");
    expect(events).not.toContain("problem");
    expect(h.snapshot().problem).toBeNull();

    h.set({
      messages: original.messages,
      replyFailure: { ...original.replyFailure!, id: "failure-3" },
    });
    await h.client.refresh();
    expect(h.client.canRegenerate?.("a0")).toBe(true);
    const fresh = h.client.regenerate("a0");
    expect(h.client.regenerate("a0")).toBe(fresh);
    await fresh;
    expect(h.recover).toHaveBeenCalledOnce();
    expect(events.filter((type) => type === "reply")).toHaveLength(1);
    expect(h.snapshot().problem).toBeNull();
  },
);

it("a queued Regenerate with only versions does not send a withdrawn offer", async () => {
  const h = await failedReply({ replies: false });
  const original = h.host();
  const { reply } = await gateHeld(h);
  const events: string[] = [];
  h.client.on((event) => events.push(event.type));
  const press = h.client.regenerate("a0");
  h.set({
    replyFailure: { ...original.replyFailure!, recovery: { kind: "none" } },
  });
  await h.client.refresh();
  expect(h.client.canRegenerate?.("a0")).toBe(false);
  h.releaseSend();
  await reply;
  await press;
  expect(h.log.regenerates).toEqual([]);
  expect(events).not.toContain("reply");
  expect(events).not.toContain("problem");
  expect(h.snapshot().problem).toBeNull();
  h.set({ replyFailure: { ...original.replyFailure!, id: "failure-2" } });
  await h.client.refresh();
  await h.client.regenerate("a0");
  expect(h.log.regenerates).toHaveLength(1);
});

it("an unchanged queued offer keeps the replay id of its earlier unknown outcome", async () => {
  const h = await failedReply();
  h.setRecover(() => {
    throw new Error("Outcome unknown");
  });
  await h.client.regenerate("a0");
  const original = h.recover.mock.calls[0]![0];
  const { reply } = await gateHeld(h);
  const press = h.client.regenerate("a0");
  expect(h.client.regenerate("a0")).toBe(press);
  await flush();
  expect(h.recover).toHaveBeenCalledOnce();
  h.releaseSend();
  await reply;
  await press;
  expect(h.recover).toHaveBeenCalledTimes(2);
  expect(h.recover.mock.calls[1]![0]).toMatchObject({
    clientReplyId: (original as { clientReplyId: string }).clientReplyId,
  });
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
