import { expect, it } from "vitest";
import type { Message } from "../../src/protocol/generated";
import { harness, user, writer } from "../support/reply-version";
import { flush } from "../support/client";

for (const ended of [false, true]) {
  for (const startNumbered of ended ? [false, true] : [false]) {
    for (const readNumbered of [false, true]) {
      for (const status of [undefined, "completed"] as const) {
        it(`unassociated nonwriting end preserves read: ended=${ended}, startVersion=${startNumbered}, readVersion=${readNumbered}, status=${status ?? "absent"}`, async () => {
          const h = await harness();
          if (ended) {
            h.frame({
              type: "message.start",
              role: "assistant",
              ...(startNumbered && { versionIndex: 2 }),
            });
            h.frame({ type: "message.end", status: "completed" });
            await flush();
          }
          const message: Message = {
            id: "a",
            role: "assistant",
            content: "Whole answer",
            blocks: [],
            createdAt: 1,
            ...(status !== undefined && { status }),
            ...(readNumbered && { versionIndex: 2, versionCount: 2 }),
          };
          h.set(message);
          await h.client.refresh();
          const before = structuredClone(h.shown());
          h.holdRead();
          const reads = h.reads();
          h.frame({ type: "message.end", status: "failed" });
          await flush();
          expect(h.shown()).toEqual(before);
          expect(h.client.canStopReply()).toBe(false);
          expect(h.reads()).toBe(reads + 1);
        });
      }
    }
  }
}

for (const numbered of [false, true]) {
  it(`read-only writing end applies terminal status: version=${numbered}`, async () => {
    const message: Message = {
      id: "a",
      role: "assistant",
      content: "Partial",
      blocks: [],
      createdAt: 1,
      status: "writing",
      ...(numbered && { versionIndex: 2 }),
    };
    const h = await harness(message);
    h.holdRead();
    const reads = h.reads();
    h.frame({ type: "message.end", status: "failed" });
    await flush();
    expect(h.shown()).toEqual({ ...message, status: "failed" });
    expect(h.client.canStopReply()).toBe(false);
    expect(h.reads()).toBe(reads + 1);
  });
}

for (const endFirst of [false, true]) {
  it(`old owner cannot finish a newer writing read: endFirst=${endFirst}`, async () => {
    const h = await harness();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    if (endFirst) {
      h.frame({ type: "message.end", status: "completed" });
      await flush();
    }
    const newer = { ...writer, content: "New host body", versionIndex: 3 };
    h.set(newer);
    await h.client.refresh();
    h.holdRead();
    if (!endFirst) h.frame({ type: "message.end", status: "failed" });
    await flush();
    expect(h.shown()).toEqual(newer);
    expect(h.client.canStopReply()).toBe(true);
  });
}

it("old subscription fields cannot contaminate a newer read issued across a frame", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "text.delta", text: "Old" });
  h.frame({
    type: "step",
    step: { id: "old", status: "running", label: "Old work" },
  });
  const newer = {
    ...writer,
    content: "New host body",
    versionIndex: 3,
    steps: [],
  };
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, newer],
  });
  await refreshing;
  h.frame({ type: "text.delta", text: "+" });
  h.frame({
    type: "step",
    step: { id: "old", status: "done", label: "Old work" },
  });
  expect(h.shown()).toEqual(newer);
});
