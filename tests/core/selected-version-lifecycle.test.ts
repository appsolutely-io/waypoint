import { expect, it, vi } from "vitest";
import type { Message } from "../../src/protocol/generated";
import { harness, user, writer, deferred } from "../support/reply-version";

it("completed history supplies reply state and host steps to every snapshot consumer", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({
    type: "step",
    step: { id: "live", status: "running", label: "Live work" },
  });
  await h.client.selectVersion("a", 1);
  const snapshot = h.client.getSnapshot();
  expect(snapshot.replyState).toBe("none");
  expect(snapshot.toolSteps).toEqual(h.shown().steps);
  expect(h.client.getSnapshot()).toBe(snapshot);
  expect(h.client.canStopReply()).toBe(false);
});

it("ordinary historical content progress restarts its inactivity deadline", async () => {
  const h = await harness();
  h.history("writing");
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  await h.clock.advance(10000);
  h.set({ ...writer, versionIndex: 1, content: "History progress" });
  await h.client.refresh();
  expect(h.select).toHaveBeenCalledTimes(1);
  await h.clock.advance(5000);
  expect(h.client.getSnapshot().replyState).toBe("writing");
  await h.clock.advance(9999);
  expect(h.client.getSnapshot().replyState).toBe("writing");
  await h.clock.advance(1);
  expect(h.client.getSnapshot().replyState).toBe("overdue");
});

it("an ordinary read publishes updated selected historical fields", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  expect(h.shown().content).toBe("History 1");
  const blocks: Message["blocks"] = [
    {
      id: "updated-block",
      type: "markdown",
      fallback: "Updated block",
      body: { text: "Updated block" },
    },
  ];
  const steps = [
    { id: "updated-step", status: "done" as const, label: "Updated work" },
  ];
  h.set({
    ...writer,
    versionIndex: 1,
    versionCount: 4,
    content: "Updated history",
    status: "stopped",
    blocks,
    steps,
  });
  await h.client.refresh();
  expect(h.select).toHaveBeenCalledTimes(1);
  expect(h.shown().content).toBe("Updated history");
  expect(h.shown()).toMatchObject({
    versionIndex: 1,
    versionCount: 4,
    status: "stopped",
    blocks,
    steps,
  });
  expect(h.client.getSnapshot().toolSteps).toEqual(steps);
});

it("failed reselection retains the preceding display and its live append base", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  const before = structuredClone(h.shown());
  h.select.mockRejectedValueOnce(new Error("Selection unavailable"));
  await h.client.selectVersion("a", 2);
  h.frame({ type: "text.delta", text: "+" });
  expect(h.shown()).toEqual(before);
});

it("a failed post-selection read cannot establish a held version", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  const read = h.holdRead();
  const selecting = h.client.selectVersion("a", 1);
  await vi.waitFor(() => expect(h.select).toHaveBeenCalledTimes(1));
  read.reject(new Error("Read unavailable"));
  await selecting;
  expect(h.shown().versionIndex).toBe(2);
  h.frame({ type: "text.delta", text: "+" });
  expect(h.shown().content).toBe("+");
});

it("another read winning a selection cannot borrow its historical display provenance", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  const read = h.holdRead();
  const initialReads = h.reads();
  const selecting = h.client.selectVersion("a", 1);
  await vi.waitFor(() => expect(h.reads()).toBe(initialReads + 1));
  h.releaseReads();
  h.set({
    ...writer,
    versionIndex: 1,
    content: "Unrelated lower read",
    status: "completed",
  });
  await h.client.refresh();
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [
      user,
      { ...writer, versionIndex: 1, content: "Selection result" },
    ],
  });
  await selecting;
  h.frame({ type: "text.delta", text: "+" });
  expect(h.shown().content).toBe("Unrelated lower read+");
});

it("visit changes discard historical display provenance", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  h.set({ ...writer, content: "Other visit" });
  await h.client.switchConversation("other");
  expect(h.shown().content).toBe("Other visit");
  h.frame({ type: "text.delta", text: "+" });
  expect(h.shown().content).toBe("Other visit+");
});

it("recovery shares a selected version and separates different selected versions", async () => {
  const h = await harness();
  const gate = deferred<void>();
  h.regenerate.mockImplementation(() => gate.promise);
  h.frame({ type: "message.start", role: "assistant", versionIndex: 3 });
  await h.client.selectVersion("a", 1);
  const first = h.client.regenerate("a");
  try {
    expect(h.client.regenerate("a")).toBe(first);
    await vi.waitFor(() => expect(h.regenerate).toHaveBeenCalledTimes(1));
    await h.client.selectVersion("a", 2);
    const second = h.client.regenerate("a");
    expect(second).not.toBe(first);
    await vi.waitFor(() => expect(h.regenerate).toHaveBeenCalledTimes(2));
    expect(h.regenerate.mock.calls[0]![0].clientReplyId).not.toBe(
      h.regenerate.mock.calls[1]![0].clientReplyId,
    );
    gate.resolve();
    await Promise.all([first, second]);
  } finally {
    gate.resolve();
  }
});

it.each([false, true])(
  "reconnect infers the next live attempt from the store (read first: %s)",
  async (readFirst) => {
    const h = await harness();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    if (readFirst) {
      h.event({ type: "status", status: "reconnecting" });
      h.set({ ...writer, status: undefined });
      await h.client.refresh();
    }
    await h.client.selectVersion("a", 1);
    if (!readFirst) {
      h.event({ type: "status", status: "reconnecting" });
      await h.client.refresh();
    }
    h.frame({ type: "message.start", role: "assistant" });
    h.frame({ type: "text.delta", text: "Next" });
    expect(h.shown().content).toBe("History 1");
    h.set({
      ...writer,
      versionIndex: readFirst ? 3 : 2,
      content: "Confirmed",
      status: "writing",
    });
    await h.client.refresh();
    const sending = h.holdSend();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(h.sends).toHaveLength(1));
    expect(h.sends[0]).toMatchObject({
      kind: "stop",
      versionIndex: readFirst ? 3 : 2,
    });
    sending.resolve({ id: "stopped" });
    await stopping;
  },
);

it.each([false, true])(
  "replacement retains the live append base once (selected: %s)",
  async (selected) => {
    const h = await harness();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    h.frame({ type: "text.delta", text: "Live" });
    if (selected) await h.client.selectVersion("a", 1);
    const read = h.holdRead();
    h.failRead("agreement-expired", true);
    const refreshing = h.client.refresh();
    await vi.waitFor(() => expect(h.subscriptions()).toBe(2));
    h.frame({ type: "text.delta", text: "+" });
    read.resolve({
      protocol: "1.2",
      id: "conversation-a",
      title: "Chat",
      messages: [user, { ...writer, content: "Host" }],
    });
    await refreshing;
    expect(h.shown().content).toBe("Live+");
  },
);

it("covering absence clears the selection without resurrecting it on reappearance", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  h.setConversation({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user],
  });
  await h.client.refresh();
  expect(
    h.client.getSnapshot().conversation?.messages.map((m) => m.id),
  ).toEqual(["u"]);
  h.set({ ...writer, content: "Reappeared" });
  await h.client.refresh();
  expect(h.shown().content).toBe("Reappeared");
});

it("writing history keeps its own inactivity deadline while hidden live text progresses", async () => {
  const h = await harness();
  h.history("writing");
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  await h.clock.advance(10000);
  h.frame({ type: "text.delta", text: "Live progress" });
  await h.clock.advance(5000);
  expect(h.client.getSnapshot().replyState).toBe("overdue");
  h.client.keepWaiting();
  expect(h.client.getSnapshot().replyState).toBe("writing");
  await h.clock.advance(10000);
  h.frame({ type: "text.delta", text: "+" });
  await h.clock.advance(5000);
  expect(h.client.getSnapshot().replyState).toBe("overdue");
  await h.client.retryReply();
  expect(h.regenerate).toHaveBeenCalledTimes(1);
});

it("a cached page body cannot establish a selection until its own body is fetched", async () => {
  let revision = "1";
  let selected = false;
  const tail = {
    ...writer,
    id: "tail",
    content: "Tail",
    status: "completed" as const,
  };
  const page = vi.fn(async (_id, input: { aroundMessageId?: string }) => {
    const body = selected
      ? {
          ...writer,
          versionIndex: 1,
          content: "Paged history",
          status: "completed" as const,
        }
      : writer;
    return {
      conversation: {
        protocol: "1.2",
        id: "conversation-a",
        title: "Chat",
        messages: input.aroundMessageId
          ? [body]
          : selected
            ? [tail]
            : [body, tail],
      },
      snapshotId: "snapshot",
      olderCursor: null,
      outline: [
        { id: "a", role: "assistant" as const, text: "Answer", revision },
        { id: "tail", role: "assistant" as const, text: "Tail", revision: "1" },
      ],
      heldClientMessageIds: [],
    };
  });
  const h = await harness(writer, true, page);
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({ type: "text.delta", text: "Live" });
  h.select.mockImplementation(async () => {
    selected = true;
  });
  await h.client.selectVersion("a", 1);
  expect(h.shown().versionIndex).toBe(2);
  revision = "2";
  await h.client.selectVersion("a", 1);
  expect(h.shown()).toMatchObject({
    content: "Paged history",
    versionIndex: 1,
    status: "completed",
  });
  expect(
    page.mock.calls.some(([, input]) => input.aroundMessageId === "a"),
  ).toBe(true);
  await h.client.refresh();
  h.frame({ type: "text.delta", text: "+" });
  expect(h.shown().content).toBe("Paged history");
});
