import { afterEach, expect, it, vi } from "vitest";
import { harness, user, writer, deferred } from "../support/reply-version";
import * as actionModule from "../../src/core/on-demand";

const createActions = actionModule.createOnDemand;
let stopWait: Promise<void> | undefined;
let releaseStop: (() => void) | undefined;
vi.spyOn(actionModule, "createOnDemand").mockImplementation((context) => {
  const actions = createActions(context);
  return {
    ...actions,
    async stopReply(...args: Parameters<typeof actions.stopReply>) {
      await stopWait;
      return actions.stopReply(...args);
    },
  };
});
afterEach(() => {
  releaseStop?.();
  stopWait = undefined;
  releaseStop = undefined;
});

it("coalesced acceptance reads retain every selected message's historical display", async () => {
  const h = await harness({ ...writer, versionIndex: 3 });
  const live = {
    ...h.client.getSnapshot().conversation!,
    messages: [
      user,
      { ...writer, versionIndex: 3 },
      { ...writer, id: "other", versionIndex: 3 },
    ],
  };
  h.setConversation(live);
  await h.client.refresh();
  const accepted = deferred<void>();
  h.select.mockImplementation(() => accepted.promise);
  const first = h.client.selectVersion("other", 1);
  await vi.waitFor(() => expect(h.select).toHaveBeenCalledOnce());
  await h.client.switchConversation("conversation-b");
  await h.client.switchConversation("conversation-a");
  const second = h.client.selectVersion("a", 1);
  await vi.waitFor(() => expect(h.select).toHaveBeenCalledTimes(2));
  await h.client.switchConversation("conversation-b");
  await h.client.switchConversation("conversation-a");
  const reads = h.reads();
  const waiting = h.holdRead();
  const refreshed = h.client.refresh();
  await vi.waitFor(() => expect(h.reads()).toBe(reads + 1));
  h.setConversation({
    ...live,
    messages: live.messages.map((message) =>
      message.role === "assistant"
        ? {
            ...message,
            content: `History ${message.id}`,
            versionIndex: 1,
            status: "completed" as const,
          }
        : message,
    ),
  });
  accepted.resolve();
  await Promise.all([first, second]);
  h.releaseReads();
  waiting.resolve(live);
  await refreshed;
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().conversation?.messages.at(-1)?.content).toBe(
      "History other",
    ),
  );
  expect(h.reads()).toBe(reads + 2);
  h.frame({
    type: "message.start",
    messageId: "other",
    role: "assistant",
    versionIndex: 4,
  });
  h.frame({ type: "text.delta", messageId: "other", text: "New live text" });
  expect(h.client.getSnapshot().conversation?.messages.at(-1)).toMatchObject({
    content: "History other",
    versionIndex: 1,
    status: "completed",
  });
});

it("selected history remains host-owned while the live attempt streams", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({ type: "text.delta", text: "Live" });
  await h.client.selectVersion("a", 1);
  const history = structuredClone(h.shown());
  h.frame({ type: "text.delta", text: "+" });
  h.frame({
    type: "step",
    step: { id: "live", status: "running", label: "Live work" },
  });
  h.holdRead();
  h.frame({ type: "message.end", status: "failed" });
  expect(h.shown()).toEqual(history);
  expect(h.client.canStopReply()).toBe(false);
});

it("returning to live retains streamed text once", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({ type: "text.delta", text: "Live" });
  await h.client.selectVersion("a", 1);
  h.frame({ type: "text.delta", text: "+" });
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "text.delta", text: "!" });
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, { ...writer, content: "Host" }],
  });
  await refreshing;
  expect(h.shown().content).toBe("Live+!");
});

it("completed selected history permits feedback over a writing live store", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  await h.client.sendFeedback("a", "positive");
  expect(h.feedback).toHaveBeenCalledTimes(1);
  expect(h.feedback).toHaveBeenCalledWith(
    expect.objectContaining({ versionIndex: 1 }),
  );
});

it("selected host count allows selecting a version absent from the live count", async () => {
  const h = await harness({ ...writer, versionCount: 2 });
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  await h.client.selectVersion("a", 3);
  expect(h.select.mock.calls.map(([input]) => input.index)).toEqual([1, 3]);
});

for (const liveFirst of [false, true]) {
  for (const outcome of ["pending", "handoff", "refused", "unknown"] as const) {
    it(`Stop projection belongs to its press display: liveFirst=${liveFirst}, outcome=${outcome}`, async () => {
      const h = await harness();
      h.history("writing");
      h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
      h.frame({ type: "text.delta", text: "Live" });
      if (!liveFirst) await h.client.selectVersion("a", 1);
      const send = h.holdSend();
      if (outcome === "pending") {
        const gate = deferred<void>();
        stopWait = gate.promise;
        releaseStop = () => gate.resolve();
      }
      const stopping = h.client.stopReply();
      if (outcome !== "pending")
        await vi.waitFor(() => expect(h.sends).toHaveLength(1));
      if (liveFirst) await h.client.selectVersion("a", 1);
      if (outcome === "pending") {
        expect(h.shown().content).toBe("History 1");
        expect(h.shown().status).toBe("writing");
        expect(h.sends).toHaveLength(0);
        expect(h.client.isStoppingReply()).toBe(true);
      } else {
        if (outcome === "refused") send.reject({ code: "refused", id: "stop" });
        if (outcome === "unknown")
          send.reject(new Error("Delivery unavailable"));
        if (outcome !== "handoff") await stopping;
        expect(h.shown().content).toBe("History 1");
        // A refused Stop's freeze ends at the read that follows the refusal,
        // which shows the pressed display's own host fields again.
        expect(h.shown().status).toBe(
          liveFirst || outcome === "refused" ? "writing" : "stopped",
        );
        if (outcome !== "refused") {
          expect(h.client.canStopReply()).toBe(false);
          await h.client.stopReply();
          expect(h.sends).toHaveLength(1);
        } else {
          // The read releases the live reply only when Stop was pressed on
          // it; pressed on the history display, the live reply stays stopped
          // and Stop is not offered for it.
          expect(h.client.isStoppingReply()).toBe(false);
          expect(h.client.canStopReply()).toBe(liveFirst);
          if (liveFirst) {
            const again = h.holdSend();
            const second = h.client.stopReply();
            await vi.waitFor(() => expect(h.sends).toHaveLength(2));
            expect(h.sends[1]).toMatchObject({ kind: "stop", messageId: "a" });
            expect(h.sends[1]!.clientReplyId).not.toBe(
              h.sends[0]!.clientReplyId,
            );
            again.resolve({ id: "stop-again" });
            await second;
          } else {
            await h.client.stopReply();
            expect(h.sends).toHaveLength(1);
          }
        }
      }
      releaseStop?.();
      send.resolve({ id: "stop" });
      await stopping;
    });
  }
}

for (const index of [1, 2]) {
  for (const outcome of ["pending", "handoff", "refused", "unknown"] as const) {
    it(`Stop never transfers its display projection to a new selection: index=${index}, outcome=${outcome}`, async () => {
      const h = await harness({ ...writer, versionIndex: 3 });
      h.history("writing");
      h.frame({ type: "message.start", role: "assistant", versionIndex: 3 });
      await h.client.selectVersion("a", 1);
      const send = h.holdSend();
      if (outcome === "pending") {
        const wait = deferred<void>();
        stopWait = wait.promise;
        releaseStop = () => wait.resolve();
      }
      const stopping = h.client.stopReply();
      if (outcome !== "pending")
        await vi.waitFor(() => expect(h.sends).toHaveLength(1));
      await h.client.selectVersion("a", index);
      expect(h.shown()).toMatchObject({
        content: `History ${index}`,
        status: "writing",
        versionIndex: index,
      });
      if (outcome === "pending") {
        expect(h.client.isStoppingReply()).toBe(true);
        releaseStop?.();
        await vi.waitFor(() => expect(h.sends).toHaveLength(1));
      }
      if (outcome === "refused") send.reject({ code: "refused", id: "stop" });
      else if (outcome === "unknown")
        send.reject(new Error("Delivery unavailable"));
      else send.resolve({ id: "stop" });
      await stopping;
      expect(h.shown()).toMatchObject({
        content: `History ${index}`,
        status: "writing",
      });
      expect(h.client.canStopReply()).toBe(false);
      expect(h.sends).toHaveLength(1);
      expect(h.sends[0]).toMatchObject({ kind: "stop", versionIndex: 3 });
    });
  }
}

it("a new live attempt retires the historical Stop projection", async () => {
  const h = await harness();
  h.history("writing");
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  await h.client.stopReply();
  expect(h.shown().status).toBe("stopped");
  h.frame({ type: "message.start", role: "assistant", versionIndex: 3 });
  expect(h.shown()).toMatchObject({ content: "History 1", status: "writing" });
  expect(h.client.canStopReply()).toBe(true);
});

for (const outcome of ["pending", "accepted", "unknown", "refused"] as const) {
  it(`historical Stop keeps separate live and history handoff text: ${outcome}`, async () => {
    const h = await harness();
    h.history("writing");
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    h.frame({ type: "text.delta", text: "Live" });
    await h.client.selectVersion("a", 1);
    const send = h.holdSend();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(h.sends).toHaveLength(1));
    expect(h.shown()).toMatchObject({
      content: "History 1",
      status: "stopped",
      versionIndex: 1,
    });
    expect(h.sends[0]).toMatchObject({ kind: "stop", versionIndex: 2 });
    if (outcome === "accepted") send.resolve({ id: "stop" });
    if (outcome === "unknown") send.reject(new Error("Uncertain delivery"));
    if (outcome === "refused") send.reject({ code: "refused" });
    if (outcome !== "pending") await stopping;
    const live = { ...writer, content: "Live whole", versionIndex: 2 };
    h.set(live);
    const read = h.holdRead();
    const reads = h.reads();
    const refreshing = h.client.refresh();
    await vi.waitFor(() => expect(h.reads()).toBe(reads + 1));
    h.frame({ type: "text.delta", text: "hidden" });
    read.resolve({
      protocol: "1.2",
      id: "conversation-a",
      title: "Chat",
      messages: [user, live],
    });
    await refreshing;
    h.releaseReads();
    expect(h.shown()).toMatchObject({
      versionIndex: 2,
      content: "Live",
      status: "stopped",
    });
    expect(h.client.canStopReply()).toBe(false);
    await h.client.refresh();
    expect(h.shown()).toMatchObject({
      content: outcome === "refused" ? "Live whole" : "Live",
      status: outcome === "refused" ? "writing" : "stopped",
    });
    expect(h.client.canStopReply()).toBe(outcome === "refused");
    expect(h.sends).toHaveLength(1);
    send.resolve({ id: "stop" });
    await stopping;
  });
}

it("historical Stop captures live progress and historical text at dispatch", async () => {
  const h = await harness();
  h.history("writing");
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({ type: "text.delta", text: "Live" });
  await h.client.selectVersion("a", 1);
  const gate = deferred<void>();
  stopWait = gate.promise;
  releaseStop = () => gate.resolve();
  const stopping = h.client.stopReply();
  h.frame({ type: "text.delta", text: " before dispatch" });
  h.set({ ...writer, content: "Updated history", versionIndex: 1 });
  await h.client.refresh();
  releaseStop();
  await vi.waitFor(() => expect(h.sends).toHaveLength(1));
  await stopping;
  expect(h.shown()).toMatchObject({
    content: "Updated history",
    status: "stopped",
  });
  h.set({ ...writer, content: "Live host body", versionIndex: 2 });
  await h.client.refresh();
  expect(h.shown()).toMatchObject({
    content: "Live before dispatch",
    status: "stopped",
    versionIndex: 2,
  });
});
