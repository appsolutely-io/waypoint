import { expect, it, vi } from "vitest";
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
