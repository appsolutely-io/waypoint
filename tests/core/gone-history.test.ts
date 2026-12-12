// A conversation that reads as gone keeps no history, and an older page that
// lands after it went missing is dropped.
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
  role: "user",
  content: `Body ${id}`,
  blocks: [],
  createdAt,
});
const outline: OutlineMessage[] = ["old", "latest"].map((id) => ({
  id,
  role: "user",
  text: `Body ${id}`,
  revision: "1",
}));
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}
// A read failure the host answers with a whole-second wait: a rate limit,
// which readProblem reports as "rate-limited", not "unavailable".
const rateLimited = () =>
  new ConversationReadError("conversation-a", 429, {
    id: "conversation-read",
    code: "rate-limited",
    retryAfter: 30,
  });
// A paged host whose latest page and older page can be held, and whose
// latest page can start to fail as missing.
function pagedHost() {
  const state = {
    missing: false,
    latestHold: undefined as ReturnType<typeof deferred> | undefined,
    olderHold: undefined as ReturnType<typeof deferred> | undefined,
    olderError: undefined as unknown,
  };
  const readPage = vi.fn(
    async (
      id: string,
      input: ConversationPageInput,
    ): Promise<ConversationPage> => {
      if (input.cursor) {
        await state.olderHold?.promise;
        if (state.olderError !== undefined) throw state.olderError;
      } else {
        await state.latestHold?.promise;
        if (state.missing) throw new ConversationReadError(id, 404);
      }
      return {
        conversation: {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [input.cursor ? message("old", 1) : message("latest", 2)],
        },
        snapshotId: "snapshot",
        outline,
        olderCursor: input.cursor ? null : "older",
        heldClientMessageIds: [],
      };
    },
  );
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, readPage },
  });
  return { client, readPage, state };
}

describe("a paged conversation that is gone", () => {
  it("a gone conversation leaves no history, and Load older reads nothing", async () => {
    const h = pagedHost();
    await h.client.ready;
    expect(h.client.getSnapshot().history?.hasOlder).toBe(true);
    h.state.missing = true;
    await h.client.refresh();
    const snapshot = h.client.getSnapshot();
    expect(snapshot.conversationUnavailable).toBe(true);
    expect(snapshot.conversation).toBeNull();
    expect(snapshot.history).toBeUndefined();
    const reads = h.readPage.mock.calls.length;
    expect(await h.client.loadOlder()).toBe(false);
    expect(h.readPage).toHaveBeenCalledTimes(reads);
    h.client.dispose();
  });
  it("a late failure of Load older does not replace the unavailable problem", async () => {
    const h = pagedHost();
    await h.client.ready;
    // The refresh read is held; Load older starts under the same generation,
    // so the token check cannot hide a failure that lands after the 404.
    h.state.latestHold = deferred();
    h.state.missing = true;
    const refreshing = h.client.refresh();
    await tick();
    h.state.olderHold = deferred();
    h.state.olderError = rateLimited();
    const older = h.client.loadOlder();
    await tick();
    // The refresh reads as gone first: unavailable is the reported problem.
    h.state.latestHold.release();
    await refreshing;
    expect(h.client.getSnapshot().problem?.code).toBe("unavailable");
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
    // The older page then rejects with a rate-limited error of its own.
    h.state.olderHold.release();
    expect(await older).toBe(false);
    expect(h.client.getSnapshot().problem?.code).toBe("unavailable");
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
    h.client.dispose();
  });
  it("a loadMessage walk whose page fails after the conversation went missing keeps the unavailable problem", async () => {
    const h = pagedHost();
    await h.client.ready;
    h.state.latestHold = deferred();
    h.state.missing = true;
    const refreshing = h.client.refresh();
    await tick();
    h.state.olderHold = deferred();
    h.state.olderError = rateLimited();
    // The walk's only post-await failure report is Load older's own.
    const walking = h.client.loadMessage("old");
    await tick();
    h.state.latestHold.release();
    await refreshing;
    expect(h.client.getSnapshot().problem?.code).toBe("unavailable");
    h.state.olderHold.release();
    expect(await walking).toBe(false);
    expect(h.client.getSnapshot().problem?.code).toBe("unavailable");
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
    h.client.dispose();
  });
  it("loadMessage does not report a retryable read over an unavailable conversation", async () => {
    const h = pagedHost();
    await h.client.ready;
    h.state.missing = true;
    await h.client.refresh();
    expect(await h.client.loadMessage("old")).toBe(false);
    expect(h.client.getSnapshot().problem?.code).toBe("unavailable");
    h.client.dispose();
  });
  it("an older page that arrives after a refresh went 404 is dropped", async () => {
    const h = pagedHost();
    await h.client.ready;
    h.state.latestHold = deferred();
    h.state.missing = true;
    const refreshing = h.client.refresh();
    await tick();
    h.state.olderHold = deferred();
    const older = h.client.loadOlder();
    await tick();
    h.state.latestHold.release();
    await refreshing;
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
    h.state.olderHold.release();
    expect(await older).toBe(false);
    const snapshot = h.client.getSnapshot();
    expect(snapshot.conversationUnavailable).toBe(true);
    expect(snapshot.conversation).toBeNull();
    expect(snapshot.history).toBeUndefined();
    expect(snapshot.problem?.id).toBe("conversation-read");
    h.client.dispose();
  });
});

describe("a stream that stopped before its conversation was read", () => {
  it("Load older reads nothing and is not offered after the held-frame stop", async () => {
    let listener: ((event: TransportEvent) => void) | undefined;
    const hold = deferred();
    const base = config();
    const readPage = vi.fn(async (id: string): Promise<ConversationPage> => {
      if (id === "conversation-b") await hold.promise;
      return {
        conversation: {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [message("latest", 2)],
        },
        snapshotId: "snapshot",
        outline,
        olderCursor: "older",
        heldClientMessageIds: [],
      };
    });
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
    await client.ready;
    expect(client.getSnapshot().history?.hasOlder).toBe(true);
    void client.switchConversation("conversation-b");
    await tick();
    // As many sensitive frames as the client holds before it gives up.
    for (let sequence = 1; sequence <= 128; sequence++)
      listener!({
        type: "frame",
        frame: {
          protocol: "1.0",
          sequence,
          type: "tool.call",
          call: { id: `call-${sequence}`, name: "read", arguments: {} },
        } as unknown as Frame,
      });
    const snapshot = client.getSnapshot();
    expect(snapshot.conversationUnavailable).toBe(true);
    expect(snapshot.history).toBeUndefined();
    const reads = readPage.mock.calls.length;
    expect(await client.loadOlder()).toBe(false);
    expect(readPage).toHaveBeenCalledTimes(reads);
    hold.release();
    await tick();
    expect(client.getSnapshot().history).toBeUndefined();
    client.dispose();
  });
});
