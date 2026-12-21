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

for (const terminal of [false, true]) {
  it(`retiring an old mark preserves every newer read publication: terminal=${terminal}`, async () => {
    const h = await harness();
    if (terminal) h.frame({ type: "message.end", status: "stopped" });
    else h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    await flush();
    const newer: Message = {
      ...writer,
      versionIndex: 3,
      content: "New host body",
      status: terminal ? "completed" : "writing",
    };
    h.set(newer);
    await h.client.refresh();
    const publications: Message[] = [];
    h.client.subscribe(() => publications.push(structuredClone(h.shown())));
    h.failRead("agreement-expired", true);
    await h.client.refresh();
    expect(publications.length).toBeGreaterThan(0);
    for (const message of publications) expect(message).toEqual(newer);
    expect(h.shown()).toEqual(newer);
    expect(h.client.canStopReply()).toBe(!terminal);
  });
}

it("giving up recovery never restores an old mark over a newer writing read", async () => {
  const h = await harness({ ...writer, status: "completed", versionIndex: 1 });
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({ type: "message.end", status: "completed" });
  await flush();
  const newer = { ...writer, versionIndex: 3, content: "New host body" };
  h.set(newer);
  await h.client.refresh();
  const publications: Message[] = [];
  h.client.subscribe(() => publications.push(structuredClone(h.shown())));
  const reads = h.reads();
  h.failRead("unavailable");
  h.event({ type: "status", status: "unavailable" });
  await h.clock.advance(7750);
  expect(h.reads() - reads).toBe(5);
  expect(h.client.getSnapshot().streamUnavailable).toBe(true);
  expect(publications.length).toBeGreaterThan(0);
  for (const message of publications) expect(message).toEqual(newer);
  expect(h.shown()).toEqual(newer);
});

for (const numbered of [false, true]) {
  it(`a delayed newer read owns a repeated start and its later text: numbered=${numbered}`, async () => {
    const h = await harness();
    const read = h.holdRead();
    const refreshing = h.client.refresh();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    const newer: Message = {
      ...writer,
      versionIndex: 3,
      content: "Read3",
      blocks: [
        {
          type: "markdown",
          id: "read-block",
          fallback: "Read block",
          body: { text: "Read block" },
        },
      ],
      steps: [{ id: "read", status: "running", label: "Read step" }],
    };
    read.resolve({
      protocol: "1.2",
      id: "conversation-a",
      title: "Chat",
      messages: [user, newer],
      replyStatus: "failed",
      replyLabel: "Read failure",
    });
    await refreshing;
    expect(h.shown()).toEqual(newer);
    const before = structuredClone(h.client.getSnapshot());
    const publications: (typeof before)[] = [];
    h.client.subscribe(() =>
      publications.push(structuredClone(h.client.getSnapshot())),
    );
    h.frame({
      type: "message.start",
      role: "assistant",
      ...(numbered && { versionIndex: 2 }),
    });
    if (numbered) {
      for (const snapshot of publications) expect(snapshot).toEqual(before);
      expect(h.client.getSnapshot()).toEqual(before);
      h.frame({ type: "text.delta", text: "Old text" });
      h.frame({ type: "step", step: { id: "old", status: "running" } });
      for (const snapshot of publications) expect(snapshot).toEqual(before);
      expect(h.client.getSnapshot()).toEqual(before);
    } else {
      const restarted = { ...newer, content: "", blocks: [], steps: [] };
      expect(publications.length).toBeGreaterThan(0);
      for (const snapshot of publications) {
        const message = snapshot.conversation!.messages.find(
          (m) => m.id === "a",
        )!;
        expect(message).toEqual(
          message.content === "Read3" ? newer : restarted,
        );
      }
      expect(h.shown()).toEqual(restarted);
      publications.length = 0;
      h.frame({ type: "text.delta", text: "New text" });
      const written = { ...restarted, content: "New text" };
      expect(h.shown()).toEqual(written);
      expect(publications.length).toBeGreaterThan(0);
      for (const snapshot of publications)
        expect(
          snapshot.conversation!.messages.find((m) => m.id === "a"),
        ).toEqual(written);
      await h.client.stopReply();
      expect(h.sends.at(-1)).toMatchObject({ kind: "stop", versionIndex: 3 });
    }
  });
}

it("retiring a mark keeps a delayed newer read's writing deadline", async () => {
  const h = await harness();
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, { ...writer, versionIndex: 3 }],
    replyOverdueFor: "a",
    replyOverdueVersion: 3,
    replyOverdueAt: h.clock.clock.now() - 1,
  });
  await refreshing;
  expect(h.client.getSnapshot().replyState).toBe("overdue");
  const states: string[] = [];
  h.client.subscribe(() => states.push(h.client.getSnapshot().replyState));
  h.failRead("agreement-expired", true);
  await h.client.refresh();
  expect(states.length).toBeGreaterThan(0);
  for (const state of states) expect(state).toBe("overdue");
});

it("a delayed newer read supplies the writing deadline and Stop version", async () => {
  const h = await harness();
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, { ...writer, versionIndex: 3 }],
    replyOverdueFor: "a",
    replyOverdueVersion: 3,
    replyOverdueAt: h.clock.clock.now() - 1,
  });
  await refreshing;
  expect(h.client.getSnapshot().replyState).toBe("overdue");
  await h.client.stopReply();
  expect(h.sends.at(-1)).toMatchObject({ kind: "stop", versionIndex: 3 });
});

it("an older start cannot withdraw a Stop pressed on a delayed newer read", async () => {
  const h = await harness();
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, { ...writer, versionIndex: 3 }],
  });
  await refreshing;
  const stopping = h.client.stopReply();
  expect(h.client.isStoppingReply()).toBe(true);
  const before = structuredClone(h.client.getSnapshot());
  const publications: (typeof before)[] = [];
  h.client.subscribe(() =>
    publications.push(structuredClone(h.client.getSnapshot())),
  );
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  for (const snapshot of publications) expect(snapshot).toEqual(before);
  expect(h.client.isStoppingReply()).toBe(true);
  await stopping;
  expect(h.sends).toHaveLength(1);
  expect(h.sends[0]).toMatchObject({ kind: "stop", versionIndex: 3 });
});

it("giving up recovery never restores an earlier version's failure", async () => {
  const h = await harness({ ...writer, versionIndex: 7, versionCount: 9 });
  h.frame({ type: "message.start", role: "assistant", versionIndex: 7 });
  h.set({ ...writer, versionIndex: 7, versionCount: 9, status: "failed" });
  await h.client.refresh();
  await flush();
  expect(h.shown().status).toBe("failed");
  h.frame({ type: "message.start", role: "assistant", versionIndex: 8 });
  await flush();
  const publications: Message["status"][] = [];
  h.client.subscribe(() => publications.push(h.shown().status));
  const reads = h.reads();
  h.failRead("unavailable");
  h.event({ type: "status", status: "unavailable" });
  await h.clock.advance(7750);
  await flush();
  expect(h.reads() - reads).toBe(5);
  expect(h.client.getSnapshot().streamUnavailable).toBe(true);
  expect(publications.length).toBeGreaterThan(0);
  expect(publications.at(-1)).toBeUndefined();
  expect(h.shown().status).toBeUndefined();
});

for (const versionIndex of [1, 2]) {
  it(`giving up recovery retains same and lower read status restoration: read=${versionIndex}`, async () => {
    const h = await harness();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    const message = { ...writer, versionIndex, content: "Read body" };
    h.set(message);
    await h.client.refresh();
    h.holdRead();
    h.frame({ type: "message.end", status: "failed" });
    await flush();
    expect(h.shown().status).toBe("failed");
    const publications: Message[] = [];
    h.client.subscribe(() => publications.push(structuredClone(h.shown())));
    h.failRead("unavailable");
    h.event({ type: "status", status: "unavailable" });
    await h.clock.advance(7750);
    expect(h.client.getSnapshot().streamUnavailable).toBe(true);
    for (const publication of publications)
      expect(publication).toEqual({
        ...message,
        status: publication.status === "failed" ? "failed" : "writing",
      });
    expect(h.shown()).toEqual(message);
  });

  it(`a delayed lower or same read keeps the stream version and append base: read=${versionIndex}`, async () => {
    const h = await harness();
    const read = h.holdRead();
    const refreshing = h.client.refresh();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    const message = { ...writer, versionIndex, content: "Read body" };
    read.resolve({
      protocol: "1.2",
      id: "conversation-a",
      title: "Chat",
      messages: [user, message],
    });
    await refreshing;
    const before = structuredClone(h.shown());
    const publications: Message[] = [];
    h.client.subscribe(() => publications.push(structuredClone(h.shown())));
    h.frame({ type: "text.delta", text: "+" });
    expect(publications.length).toBeGreaterThan(0);
    for (const publication of publications)
      expect(publication).toEqual({ ...before, content: `${before.content}+` });
    await h.client.stopReply();
    expect(h.sends.at(-1)).toMatchObject({ kind: "stop", versionIndex: 2 });
  });
}

it("a lower read after a newer read retains the original start identity", async () => {
  const h = await harness();
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, { ...writer, versionIndex: 3 }],
  });
  await refreshing;
  const lower = { ...writer, versionIndex: 1, content: "Lower" };
  const nextRead = h.holdRead();
  const nextRefresh = h.client.refresh();
  nextRead.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, lower],
  });
  await nextRefresh;
  expect(h.shown()).toEqual(lower);
  h.frame({ type: "text.delta", text: "+" });
  expect(h.shown().content).toBe("Lower+");
  await h.client.stopReply();
  expect(h.sends.at(-1)).toMatchObject({ kind: "stop", versionIndex: 2 });
});

it("a second terminal read publishes its own authoritative status", async () => {
  const h = await harness({ ...writer, versionIndex: 7, versionCount: 9 });
  h.frame({ type: "message.start", role: "assistant", versionIndex: 7 });
  h.set({ ...writer, versionIndex: 7, versionCount: 9, status: "completed" });
  await h.client.refresh();
  await flush();
  expect(h.shown().status).toBe("completed");
  const publications: Message["status"][] = [];
  h.client.subscribe(() => publications.push(h.shown().status));
  h.set({ ...writer, versionIndex: 7, versionCount: 9, status: "failed" });
  await h.client.refresh();
  await flush();
  expect(publications.length).toBeGreaterThan(0);
  expect(publications.at(-1)).toBe("failed");
  expect(h.shown().status).toBe("failed");
});

for (const versionIndex of [undefined, 1, 2]) {
  it(`a terminal newer read reconciles the mark before a lower or same read: version=${versionIndex ?? "absent"}`, async () => {
    const h = await harness();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    const newer: Message = {
      ...writer,
      versionIndex: 4,
      versionCount: 4,
      status: "completed",
      content: "Finished newer reply",
    };
    h.set(newer);
    await h.client.refresh();
    expect(h.shown()).toEqual(newer);
    const lower: Message = {
      id: "a",
      role: "assistant",
      content: "Earlier body",
      blocks: [],
      createdAt: 1,
      ...(versionIndex !== undefined && { versionIndex }),
    };
    const expected = { ...lower, status: "completed" };
    const publications: { message: Message; stop: boolean }[] = [];
    h.client.subscribe(() =>
      publications.push({
        message: structuredClone(h.shown()),
        stop: h.client.canStopReply(),
      }),
    );
    h.set(lower);
    await h.client.refresh();
    expect(publications.length).toBeGreaterThan(0);
    for (const publication of publications) {
      expect([newer, expected]).toContainEqual(publication.message);
      expect(publication.stop).toBe(false);
    }
    expect(h.shown()).toEqual(expected);
    expect(h.client.canStopReply()).toBe(false);
  });
}

it("retiring a mark preserves a newer writing read issued before its start", async () => {
  const h = await harness();
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  const newer = { ...writer, versionIndex: 3, content: "New host body" };
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, newer],
  });
  await refreshing;
  expect(h.shown()).toEqual(newer);
  const publications: Message[] = [];
  h.client.subscribe(() => publications.push(structuredClone(h.shown())));
  h.failRead("unavailable");
  h.event({ type: "status", status: "unavailable" });
  await h.clock.advance(7750);
  expect(h.client.getSnapshot().streamUnavailable).toBe(true);
  expect(publications.length).toBeGreaterThan(0);
  for (const message of publications) expect(message).toEqual(newer);
  expect(h.shown()).toEqual(newer);
});

it("an unknown unnumbered attempt retains its existing read inference", async () => {
  const h = await harness(
    { ...writer, status: "completed", versionIndex: 1 },
    false,
  );
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "message.start", role: "assistant" });
  const newer = {
    ...writer,
    versionIndex: 5,
    versionCount: 5,
    content: "Host five",
  };
  const publications: Message[] = [];
  h.client.subscribe(() => publications.push(structuredClone(h.shown())));
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, newer],
  });
  await refreshing;
  expect(publications.length).toBeGreaterThan(0);
  for (const message of publications) expect(message.content).toBe("");
  expect(h.shown()).toMatchObject({
    content: "",
    versionIndex: 5,
    status: "writing",
  });
  await h.client.stopReply();
  expect(h.sends.at(-1)).not.toHaveProperty("versionIndex");
});

for (const previous of [
  undefined,
  "completed",
  "failed",
  "unavailable",
  "stopped",
] as const) {
  for (const replacement of [undefined, "writing", "failed"] as const) {
    it(`renewal never restores an earlier version's read status: previous=${previous ?? "absent"}, replacement=${replacement ?? "absent"}`, async () => {
      const h = await harness({ ...writer, versionIndex: 1 });
      h.frame({ type: "message.start", role: "assistant", versionIndex: 1 });
      h.set({ ...writer, versionIndex: 1, status: previous });
      await h.client.refresh();
      h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
      h.frame({ type: "text.delta", text: "Second" });
      const publications: Message[] = [];
      h.client.subscribe(() => publications.push(structuredClone(h.shown())));
      const read = h.holdRead();
      h.failRead("agreement-expired", true);
      const refreshing = h.client.refresh();
      await flush(32);
      const beforeAdoption = [...publications];
      const next = {
        ...writer,
        versionIndex: 2,
        content: "Second whole",
        status: replacement,
      };
      read.resolve({
        protocol: "1.2",
        id: "conversation-a",
        title: "Chat",
        messages: [user, next],
      });
      await refreshing;
      await flush(32);
      expect(h.subscriptions()).toBe(2);
      expect(beforeAdoption.length).toBeGreaterThan(0);
      expect(
        beforeAdoption.every(
          (message) =>
            message.versionIndex === 2 &&
            (message.status === "writing" || message.status === undefined),
        ),
      ).toBe(true);
      expect(h.shown()).toEqual(next);
      expect(h.client.canStopReply()).toBe(replacement === "writing");
    });
  }
}

for (const status of [
  "completed",
  "failed",
  "unavailable",
  "stopped",
] as const) {
  it(`a lower terminal read cannot finish the current stream version: ${status}`, async () => {
    const h = await harness();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    h.frame({ type: "text.delta", text: "Second" });
    const lower = {
      ...writer,
      versionIndex: 1,
      content: "First ended",
      status,
    };
    h.set(lower);
    await h.client.refresh();
    expect(h.shown()).toEqual(lower);
    const live = { ...writer, versionIndex: 2, content: "Second whole" };
    h.set(live);
    await h.client.refresh();
    expect(h.shown()).toEqual(live);
    expect(h.client.canStopReply()).toBe(true);
  });
}

for (const status of [
  "completed",
  "failed",
  "unavailable",
  "stopped",
] as const) {
  it(`an ignored older start's end cannot finish the current writer: ${status}`, async () => {
    const h = await harness();
    h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
    h.frame({ type: "text.delta", text: "Second" });
    h.frame({ type: "message.start", role: "assistant", versionIndex: 1 });
    const before = structuredClone(h.shown());
    const reads = h.reads();
    const read = h.holdRead();
    h.frame({ type: "message.end", status });
    const immediate = structuredClone(h.shown());
    await flush();
    read.resolve({
      protocol: "1.2",
      id: "conversation-a",
      title: "Chat",
      messages: [user, before],
    });
    await flush();
    expect(h.reads()).toBe(reads + 1);
    expect(immediate).toEqual(before);
    expect(h.shown()).toEqual(before);
    expect(h.client.canStopReply()).toBe(true);
  });
}
