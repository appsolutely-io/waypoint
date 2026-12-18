// A walk to an older message that a newer read of the same conversation
// visit overtakes is not a failure: once that read settles, the walk goes
// on from the history then current.
import { describe, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type ConversationPageInput,
  type TransportEvent,
} from "../../src/core/client";
import type {
  ConversationPage,
  Frame,
  Message,
  OutlineMessage,
} from "../../src/protocol/generated";
import { config } from "../support/client";

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
const message = (id: string, createdAt: number): Message => ({
  id,
  role: id === "reply" ? "assistant" : "user",
  content: `Body ${id}`,
  blocks: [],
  createdAt,
});
const entry = (row: Message): OutlineMessage => ({
  id: row.id,
  role: row.role,
  text: row.content,
  revision: "1",
});
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}
// A paged host whose older page can be held, whose latest page can be held,
// told to fail, told to bring the older body, or told to drop it from the
// outline, and whose stream can deliver reply frames.
function host() {
  const state = {
    olderHold: undefined as ReturnType<typeof deferred> | undefined,
    // Latest-page fetches consume these gates in call order.
    latestGates: [] as ReturnType<typeof deferred>[],
    olderError: undefined as unknown,
    latestError: undefined as unknown,
    withOlderBody: false,
    withoutOlder: false,
    withReply: false,
  };
  let listener: ((event: TransportEvent) => void) | undefined;
  const outline = (): OutlineMessage[] =>
    [
      ...(!state.withoutOlder ? [message("old", 1)] : []),
      message("latest", 2),
      ...(state.withReply ? [message("reply", 3)] : []),
    ].map(entry);
  const readPage = vi.fn(
    async (
      id: string,
      input: ConversationPageInput,
    ): Promise<ConversationPage> => {
      if (input.cursor) {
        await state.olderHold?.promise;
        if (state.olderError !== undefined) throw state.olderError;
        return {
          conversation: {
            protocol: "1.0",
            id,
            title: "Chat",
            messages: [message("old", 1)],
          },
          snapshotId: "snapshot",
          outline: outline(),
          olderCursor: null,
          heldClientMessageIds: [],
        };
      }
      const gate = state.latestGates.shift();
      if (gate) await gate.promise;
      if (state.latestError !== undefined) throw state.latestError;
      return {
        conversation: {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            ...(state.withOlderBody ? [message("old", 1)] : []),
            message("latest", 2),
            ...(state.withReply ? [message("reply", 3)] : []),
          ],
        },
        snapshotId: "snapshot",
        outline: outline(),
        olderCursor: "older",
        heldClientMessageIds: [],
      };
    },
  );
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      readPage,
      subscribe: (_id, fn) => {
        listener = fn;
        return () => {};
      },
    },
  });
  let sequence = 0;
  const frame = (value: Partial<Frame>) =>
    listener!({
      type: "frame",
      frame: { protocol: "1.0", sequence: ++sequence, ...value } as Frame,
    });
  const calls = (older: boolean) =>
    readPage.mock.calls.filter(([, input]) => !!input.cursor === older).length;
  return { client, state, frame, calls };
}

describe("an older-message walk overtaken by a newer read", () => {
  it("a reply that ends during the page read does not fail the walk", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    // The finished reply's read cancels the held page and raises the token.
    h.state.withReply = true;
    h.frame({ type: "message.start", messageId: "reply", role: "assistant" });
    h.frame({ type: "text.delta", messageId: "reply", text: "Fresh" });
    h.frame({ type: "message.end", messageId: "reply", status: "completed" });
    await tick();
    h.state.olderHold.release();
    expect(await walking).toBe(true);
    expect(
      h.client
        .getSnapshot()
        .conversation?.messages.some((row) => row.id === "reply"),
    ).toBe(true);
    h.client.dispose();
  });
  it("a reply that starts or streams during the page read leaves the walk alone", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const reads = h.calls(false);
    h.frame({ type: "message.start", messageId: "reply", role: "assistant" });
    h.frame({ type: "text.delta", messageId: "reply", text: "Partial" });
    await tick();
    // No read follows a start or a delta, so the page read is not cancelled.
    expect(h.calls(false)).toBe(reads);
    h.state.olderHold.release();
    expect(await walking).toBe(true);
    h.client.dispose();
  });
  it("an explicit refresh during the page read does not fail the walk", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const refreshing = h.client.refresh();
    await tick();
    h.state.olderHold.release();
    await refreshing;
    expect(await walking).toBe(true);
    h.client.dispose();
  });
  it("two newer reads in a row still end in a loaded walk", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const [firstGate, secondGate] = [deferred(), deferred()];
    h.state.latestGates = [firstGate, secondGate];
    const first = h.client.refresh();
    await tick();
    const second = h.client.refresh();
    await tick();
    firstGate.release();
    secondGate.release();
    h.state.olderHold.release();
    await Promise.all([first, second]);
    expect(await walking).toBe(true);
    // Two cancelled page reads and the one that lands; three latest reads.
    expect(h.calls(true)).toBe(2);
    expect(h.calls(false)).toBe(3);
    h.client.dispose();
  });
  it("a newer read that fails does not fail the walk", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    h.state.latestError = new ConversationReadError("conversation-a", 500);
    await h.client.refresh();
    expect(h.client.getSnapshot().problem?.id).toBe("conversation-read");
    h.state.olderHold.release();
    expect(await walking).toBe(true);
    h.client.dispose();
  });
  it("a newer read that already brings the message ends the walk by membership", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const olderReads = h.calls(true);
    h.state.withOlderBody = true;
    await h.client.refresh();
    h.state.olderHold.release();
    expect(await walking).toBe(true);
    expect(h.calls(true)).toBe(olderReads);
    h.client.dispose();
  });
  it("a newer read that removes the message from the outline fails the walk truthfully", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    h.state.withoutOlder = true;
    await h.client.refresh();
    h.state.olderHold.release();
    expect(await walking).toBe(false);
    expect(h.client.getSnapshot().problem).toMatchObject({
      code: "retryable",
      id: "conversation-read",
    });
    h.client.dispose();
  });
});

describe("the wait for the read that overtook the walk", () => {
  const settledWithin = <T>(value: Promise<T>) =>
    Promise.race([
      value,
      new Promise((resolve) => setTimeout(() => resolve("pending"), 100)),
    ]);
  it("disposal ends the walk while the newer read is still held", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const held = deferred();
    h.state.latestGates = [held];
    void h.client.refresh();
    await tick();
    h.client.dispose();
    expect(await settledWithin(walking)).toBe(false);
    held.release();
    h.state.olderHold.release();
  });
  it("a conversation switch ends the walk while the newer read is still held", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const held = deferred();
    h.state.latestGates = [held];
    void h.client.refresh();
    await tick();
    const switching = h.client.switchConversation("conversation-b");
    expect(await settledWithin(walking)).toBe(false);
    held.release();
    h.state.olderHold.release();
    await switching;
    h.client.dispose();
  });
  it("a newer walk ends it while the newer read is still held", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const held = deferred();
    h.state.latestGates = [held];
    void h.client.refresh();
    await tick();
    const second = h.client.loadMessage("old");
    expect(await settledWithin(walking)).toBe(false);
    h.state.olderHold.release();
    expect(await second).toBe(true);
    held.release();
    h.client.dispose();
  });
  it("a read that starts during the wait extends it", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const [firstGate, secondGate] = [deferred(), deferred()];
    h.state.latestGates = [firstGate, secondGate];
    const first = h.client.refresh();
    await tick();
    const second = h.client.refresh();
    await tick();
    firstGate.release();
    await tick();
    await tick();
    // The walk asks for no page until the newest read has settled.
    expect(h.calls(true)).toBe(1);
    secondGate.release();
    await Promise.all([first, second]);
    await tick();
    h.state.olderHold.release();
    expect(await walking).toBe(true);
    h.client.dispose();
  });
  it("a read started from a listener during a read's start is the one awaited", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    let armed = true;
    const unsubscribe = h.client.subscribe(() => {
      if (!armed) return;
      armed = false;
      void h.client.refresh();
    });
    // The listener's read starts inside the outer read's synchronous start,
    // so its fetch is the first of the two gates. The outer read's own page
    // fetch cancels it, and it settles on its own while both fetches are
    // still held; the walk must not be left waiting for the outer one.
    const [innerGate, outerGate] = [deferred(), deferred()];
    h.state.latestGates = [innerGate, outerGate];
    const outer = h.client.refresh();
    await tick();
    // Both fetches are still held, yet the newest read has settled, so the
    // walk has already asked for its next page.
    expect(h.calls(true)).toBe(2);
    unsubscribe();
    h.state.olderHold.release();
    expect(await walking).toBe(true);
    innerGate.release();
    outerGate.release();
    await outer;
    h.client.dispose();
  });
});

describe("the endings that still fail the walk", () => {
  it("a page read that really failed", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderError = new ConversationReadError("conversation-a", 429, {
      id: "conversation-read",
      code: "rate-limited",
      retryAfter: 30,
    });
    expect(await h.client.loadMessage("old")).toBe(false);
    expect(h.client.getSnapshot().history?.failed).toBe(true);
    expect(h.client.getSnapshot().problem?.code).toBe("rate-limited");
    h.client.dispose();
  });
  it("a conversation switch", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    const switching = h.client.switchConversation("conversation-b");
    expect(await walking).toBe(false);
    h.state.olderHold.release();
    await switching;
    h.client.dispose();
  });
  it("disposal", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    h.client.dispose();
    expect(await walking).toBe(false);
  });
  it("a newer loadMessage", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const first = h.client.loadMessage("old");
    await tick();
    const second = h.client.loadMessage("old");
    expect(await first).toBe(false);
    h.state.olderHold.release();
    expect(await second).toBe(true);
    h.client.dispose();
  });
  it("a changed agreement", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderError = Object.assign(new Error("Agreement expired"), {
      code: "agreement-expired",
    });
    const olderReads = h.calls(true);
    expect(await h.client.loadMessage("old")).toBe(false);
    expect(h.calls(true)).toBe(olderReads + 1);
    h.client.dispose();
  });
  it("an unavailable conversation", async () => {
    const h = host();
    await h.client.ready;
    h.state.olderHold = deferred();
    const walking = h.client.loadMessage("old");
    await tick();
    h.state.latestError = new ConversationReadError("conversation-a", 404);
    await h.client.refresh();
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
    h.state.olderHold.release();
    expect(await walking).toBe(false);
    h.client.dispose();
  });
  it("a message the outline does not have", async () => {
    const h = host();
    await h.client.ready;
    expect(await h.client.loadMessage("absent")).toBe(false);
    expect(h.client.getSnapshot().problem).toMatchObject({
      code: "retryable",
      id: "conversation-read",
    });
    h.client.dispose();
  });
});
