import { expect, it, vi } from "vitest";
import {
  createWaypointClient,
  type ConversationPageInput,
  type TransportEvent,
} from "../../src/core/client";
import type {
  ConversationPage,
  Message,
  OutlineMessage,
  Frame,
  ManifestEntry,
} from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { config, flush } from "../support/client";

const ids = ["old", "middle", "latest"];
function message(id: string, content = id): Message {
  return { id, role: "assistant", content, blocks: [], createdAt: 1 };
}
function outline(revisions: Record<string, string> = {}): OutlineMessage[] {
  return ids.map((id) => ({
    id,
    role: "assistant",
    text: id,
    revision: revisions[id] ?? "1",
  }));
}
function page(
  messages = [message("latest")],
  extra: Partial<Exclude<ConversationPage, { stale: true }>> = {},
): ConversationPage {
  return {
    conversation: {
      protocol: "1.0",
      id: "conversation-a",
      title: "Latest title",
      messages,
    },
    snapshotId: "snapshot-a",
    olderCursor: "middle-cursor",
    outline: outline(),
    heldClientMessageIds: [],
    ...extra,
  };
}
function setup() {
  const cfg = config();
  let listener: (event: TransportEvent) => void = () => {};
  cfg.transport.subscribe = (_id, next) => {
    listener = next;
    return () => {};
  };
  let sequence = 0;
  const readPage = vi.fn(
    async (
      _id: string,
      input: ConversationPageInput,
    ): Promise<ConversationPage> => {
      if (input.cursor === "middle-cursor")
        return page([message("middle"), message("latest")], {
          olderCursor: "old-cursor",
        });
      if (input.cursor === "old-cursor")
        return page([message("old"), message("middle")], { olderCursor: null });
      return page();
    },
  );
  cfg.transport.readPage = readPage;
  return {
    cfg,
    readPage,
    invalidate: () => listener({ type: "invalidate" }),
    frame(frame: Record<string, unknown>) {
      listener({
        type: "frame",
        frame: { protocol: "1.0", sequence: ++sequence, ...frame } as Frame,
      });
    },
  };
}
it.each(["acceptance", "host"] as const)(
  "a %s hint reads host text while an older page hangs",
  async (hint) => {
    const h = setup();
    const accepted = deferred<{ id: string }>();
    const send = vi.fn(() => accepted.promise);
    h.cfg.transport.send = send;
    h.cfg.transport.readPage = async (id, input) => {
      const response = await h.readPage(id, input);
      return "stale" in response
        ? response
        : { ...response, conversation: { ...response.conversation, id } };
    };
    const client = createWaypointClient(h.cfg);
    const older = deferred<ConversationPage>();
    let pending: Promise<unknown> | undefined;
    try {
      await client.ready;
      if (hint === "acceptance") {
        pending = client.reply({
          kind: "action",
          clientReplyId: "card",
          blockId: "card",
          actionId: "accept",
        });
        await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
        await client.switchConversation("conversation-b");
        await client.switchConversation("conversation-a");
      }
      const reads = h.readPage.mock.calls.length;
      h.readPage
        .mockImplementationOnce(() => older.promise)
        .mockResolvedValueOnce(
          page([message("latest", "Host hint text")], {
            outline: outline({ latest: "2" }),
          }),
        );
      const loading = client.loadOlder();
      await vi.waitFor(() =>
        expect(h.readPage).toHaveBeenCalledTimes(reads + 1),
      );
      if (hint === "acceptance") {
        accepted.resolve({ id: "card" });
        await pending;
      } else h.invalidate();
      await vi.waitFor(() =>
        expect(client.getSnapshot().conversation?.messages[0]?.content).toBe(
          "Host hint text",
        ),
      );
      expect(h.readPage).toHaveBeenCalledTimes(reads + 2);
      expect(client.getSnapshot().history?.loading).toBe(false);
      older.resolve(
        page([message("middle"), message("latest")], {
          olderCursor: "old-cursor",
        }),
      );
      expect(await loading).toBe(false);
      expect(client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Host hint text",
      );
    } finally {
      older.resolve(page());
      accepted.resolve({ id: "card" });
      client.dispose();
      await pending;
    }
  },
);

for (const always of [false, true])
  it(`renews a refused older-page read despite background subscriber errors, always=${always}`, async () => {
    const h = setup();
    const subscriptions: ((event: TransportEvent) => void)[] = [];
    let negotiations = 0;
    let refuse = true;
    h.cfg.transport.negotiate = async () => ({
      protocol: "1.0",
      capabilities: [],
      agreementId: `agreement-${++negotiations}`,
    });
    h.cfg.transport.subscribe = (_id, listener) => {
      subscriptions.push(listener);
      return () => {};
    };
    h.cfg.transport.readPage = async (id, input) => {
      if (input.cursor && refuse) {
        refuse = false;
        throw { code: "agreement-expired", id: "older-read" };
      }
      return h.readPage(id, input);
    };
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const note = (error: unknown): void => {
      unhandled.push(error);
    };
    process.on("unhandledRejection", note);
    const client = createWaypointClient(h.cfg);
    try {
      await client.ready;
      const original = new Error("snapshot subscriber");
      let failures = 0;
      client.subscribe(() => {
        if (negotiations > 1 && (always || failures === 0)) {
          failures++;
          throw original;
        }
      });
      const healthy = vi.fn();
      client.subscribe(healthy);
      await client.loadOlder();
      await flush(20);
      expect(subscriptions).toHaveLength(2);
      subscriptions.at(-1)!({
        type: "frame",
        frame: {
          type: "message.start",
          protocol: "1.0",
          sequence: 1,
          messageId: "after-renewal",
          role: "assistant",
        },
      });
      expect(client.getSnapshot().conversation?.messages.at(-1)?.id).toBe(
        "after-renewal",
      );
      expect(failures).toBeGreaterThan(0);
      expect(healthy).toHaveBeenCalled();
      expect(
        diagnostics.mock.calls.filter(
          ([name]) => name === "Waypoint subscribe failed",
        ),
      ).toEqual(
        Array.from({ length: failures }, () => [
          "Waypoint subscribe failed",
          original,
        ]),
      );
      expect(unhandled).toEqual([]);
    } finally {
      client.dispose();
      await flush();
      process.off("unhandledRejection", note);
      diagnostics.mockRestore();
    }
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

for (const older of [false, true])
  it(`keeps a successful ${older ? "historical" : "latest"} page when its subscriber throws`, async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = setup();
    const client = createWaypointClient(h.cfg);
    try {
      await client.ready;
      const original = new Error("page publication subscriber");
      const off = client.subscribe(() => {
        if (client.getSnapshot().history?.loading) return;
        off();
        throw original;
      });
      if (older) expect(await client.loadOlder()).toBe(true);
      else expect(await client.refresh()).toMatchObject({ kind: "loaded" });
      expect(client.getSnapshot().problem).toBeNull();
      expect(client.getSnapshot().history?.loading).toBe(false);
      expect(
        client.getSnapshot().conversation?.messages.map((item) => item.id),
      ).toEqual(older ? ["middle", "latest"] : ["latest"]);
      expect(error.mock.calls).toEqual([
        ["Waypoint subscribe failed", original],
      ]);
    } finally {
      client.dispose();
      error.mockRestore();
    }
  });

it("finishes history loading when a subscriber throws", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  try {
    await client.ready;
    const error = new Error("page-subscriber");
    const off = client.subscribe(() => {
      if (client.getSnapshot().history?.loading) throw error;
    });
    await expect(client.loadOlder()).resolves.toBe(true);
    off();
    expect(client.getSnapshot().history?.loading).toBe(false);
    expect(h.readPage).toHaveBeenCalledTimes(2);
  } finally {
    client.dispose();
  }
});

it("adopts optional host steps from latest and historical bodies without rejecting malformed siblings", async () => {
  const h = setup();
  h.cfg.transport.negotiate = async () => ({
    protocol: "1.2",
    capabilities: [],
  });
  h.readPage.mockImplementation(async (_id, input) => {
    const messages = input.cursor
      ? [message("middle"), message("latest")]
      : [message("latest")];
    const bodies = messages.map((m) => ({
      ...m,
      steps: [
        null,
        { id: m.id, status: "done" },
        { id: "invalid", status: "other" },
      ],
    })) as Message[];
    return page(bodies, {
      olderCursor: input.cursor ? null : "middle-cursor",
      conversation: {
        protocol: "1.2",
        id: "conversation-a",
        title: "Chat",
        messages: bodies,
      },
    });
  });
  const client = createWaypointClient(h.cfg);
  await client.ready;
  expect(client.getSnapshot().toolSteps).toEqual([
    { id: "latest", status: "done" },
  ]);
  expect(await client.loadOlder()).toBe(true);
  expect(client.getSnapshot().toolSteps.map((s) => s.id)).toEqual([
    "latest",
    "middle",
  ]);
  expect(
    client
      .getSnapshot()
      .conversation?.messages.every((m) => m.steps?.length === 1),
  ).toBe(true);
  expect(client.getSnapshot().problem).toBeNull();
  client.dispose();
});

it.each([false, true])(
  "uses the full user boundary while older bodies load (user body: %s)",
  async (includeUser) => {
    const h = setup();
    h.cfg.transport.negotiate = async () => ({
      protocol: "1.2",
      capabilities: [],
    });
    let finish!: (value: unknown) => void;
    const request = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    h.cfg.reads = {
      manifest: [samples.ManifestEntry as ManifestEntry],
      request,
    };
    const old = {
      ...message("old"),
      steps: [{ id: "old-step", status: "done" as const }],
    };
    const user: Message = { ...message("middle"), role: "user" };
    const latest = {
      ...message("latest"),
      status: "writing" as const,
      steps: [{ id: "current-step", status: "running" as const }],
    };
    const index = outline().map((entry) =>
      entry.id === user.id ? { ...entry, role: "user" as const } : entry,
    );
    h.readPage.mockImplementation(async (_id, input) => {
      const messages = input.cursor
        ? [old, ...(includeUser ? [user] : [])]
        : [latest];
      return page(messages, {
        conversation: {
          protocol: "1.2",
          id: "conversation-a",
          title: "Chat",
          messages,
        },
        outline: index,
        olderCursor: input.cursor ? null : "middle-cursor",
      });
    });
    const client = createWaypointClient(h.cfg);
    await client.ready;
    expect(client.getSnapshot().toolSteps).toEqual([
      { id: "current-step", status: "running" },
    ]);
    h.frame({
      protocol: "1.2",
      type: "tool.call",
      call: { ...samples.ToolCall, id: "current-local" },
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(await client.loadOlder()).toBe(true);
    expect(client.getSnapshot().toolSteps).toEqual([
      { id: "current-step", status: "running" },
      { id: "current-local", status: "running" },
    ]);
    finish({ title: "A" });
    await vi.waitFor(() =>
      expect(client.getSnapshot().toolSteps).toEqual([
        { id: "current-step", status: "running" },
        { id: "current-local", status: "done" },
      ]),
    );
    expect(client.getSnapshot().problem).toBeNull();
    client.dispose();
  },
);

it("latest page keeps every outline entry without loading older bodies", async () => {
  const h = setup();
  const fullRead = vi.spyOn(h.cfg.transport, "read");
  const client = createWaypointClient(h.cfg);
  await client.ready;
  expect(
    client.getSnapshot().history?.outline.map((entry) => entry.id),
  ).toEqual(ids);
  expect(
    client.getSnapshot().conversation?.messages.map((entry) => entry.id),
  ).toEqual(["latest"]);
  expect(h.readPage).toHaveBeenCalledOnce();
  expect(fullRead).not.toHaveBeenCalled();
  expect(h.readPage.mock.calls[0]![1]).toMatchObject({
    clientMessageIds: [],
    signal: { aborted: false },
  });
  client.dispose();
});
it("scrolling older merges one complete page without duplicate messages", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  expect(await client.loadOlder()).toBe(true);
  expect(
    client.getSnapshot().conversation?.messages.map((entry) => entry.id),
  ).toEqual(["middle", "latest"]);
  expect(h.readPage).toHaveBeenCalledTimes(2);
  expect(await client.loadOlder()).toBe(true);
  expect(
    client.getSnapshot().conversation?.messages.map((entry) => entry.id),
  ).toEqual(ids);
  expect(client.getSnapshot().history?.hasOlder).toBe(false);
  client.dispose();
});
it("an unloaded outline target loads before navigation", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  expect(await client.loadMessage("old")).toBe(true);
  expect(h.readPage.mock.calls.slice(1).map((call) => call[1].cursor)).toEqual([
    "middle-cursor",
    "old-cursor",
  ]);
  expect(client.getSnapshot().conversation?.messages[0]?.id).toBe("old");
  client.dispose();
});
it("latest refresh retains loaded history and streamed text", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  await client.loadOlder();
  h.frame({ type: "text.delta", messageId: "latest", text: " streamed" });
  h.readPage.mockImplementationOnce(async () =>
    page([message("latest", "latest streamed")], { snapshotId: "snapshot-b" }),
  );
  await client.refresh();
  expect(
    client.getSnapshot().conversation?.messages.map((entry) => entry.id),
  ).toEqual(["middle", "latest"]);
  expect(client.getSnapshot().conversation?.messages.at(-1)?.content).toBe(
    "latest streamed",
  );
  expect(h.readPage).toHaveBeenCalledTimes(3);
  client.dispose();
});
it("paged receipts acknowledge an older pending send without duplicating it", async () => {
  const h = setup();
  h.cfg.transport.send = async () => {
    throw { code: "in-doubt" };
  };
  const client = createWaypointClient(h.cfg);
  await client.ready;
  await client.setDraft("Request");
  await client.send();
  const id = client.getSnapshot().pending[0]!.id;
  h.readPage.mockImplementationOnce(async (_id, input) => {
    expect(input.clientMessageIds).toEqual([id]);
    return page(undefined, { heldClientMessageIds: [id] });
  });
  await client.refresh();
  expect(client.getSnapshot().pending).toEqual([]);
  expect(client.getSnapshot().conversation?.messages).toHaveLength(1);
  client.dispose();
});
it.each([
  "duplicate outline",
  "foreign receipt",
  "foreign conversation",
  "body outside outline",
])(
  "failed pages cannot partially publish messages or settle the outbox (%s)",
  async (fault) => {
    const h = setup();
    h.cfg.transport.send = async () => {
      throw { code: "in-doubt" };
    };
    const client = createWaypointClient(h.cfg);
    await client.ready;
    await client.setDraft("Request");
    await client.send();
    const before = client.getSnapshot().conversation;
    const id = client.getSnapshot().pending[0]!.id;
    h.readPage.mockImplementationOnce(async () => {
      const result = page(undefined, { heldClientMessageIds: [id] });
      if ("stale" in result) throw new Error("fixture shape");
      result.conversation.title = "Must not publish";
      if (fault === "duplicate outline")
        result.outline.push(result.outline[0]!);
      if (fault === "foreign receipt")
        result.heldClientMessageIds.push("not-requested");
      if (fault === "foreign conversation") result.conversation.id = "another";
      if (fault === "body outside outline")
        result.conversation.messages.push(message("not-indexed"));
      return result;
    });
    expect((await client.refresh()).kind).toBe("unavailable");
    expect(client.getSnapshot().conversation).toBe(before);
    expect(client.getSnapshot().pending.map((entry) => entry.id)).toEqual([id]);
    client.dispose();
  },
);
it("stale page requests cancel and cannot alter the next conversation", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  const held = deferred<ConversationPage>();
  let input: ConversationPageInput | undefined;
  h.readPage.mockImplementationOnce(async (_id, next) => {
    input = next;
    return held.promise;
  });
  const loading = client.loadOlder();
  await vi.waitFor(() => expect(input).toBeDefined());
  h.readPage.mockImplementationOnce(async (id) => {
    const next = page();
    if (!("stale" in next)) next.conversation.id = id;
    return next;
  });
  await client.switchConversation("another");
  expect(input!.signal.aborted).toBe(true);
  expect(await loading).toBe(false);
  held.resolve(page([message("old")], { olderCursor: null }));
  await flush();
  expect(client.getSnapshot().conversation?.id).toBe("another");
  client.dispose();
});
it("a page fetched before a frame edit cannot replace the newer body", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  const held = deferred<ConversationPage>();
  h.readPage.mockImplementationOnce(async () => held.promise);
  const loading = client.loadOlder();
  await vi.waitFor(() => expect(h.readPage).toHaveBeenCalledTimes(2));
  h.frame({ type: "text.delta", messageId: "latest", text: " streamed" });
  held.resolve(
    page([message("middle"), message("latest")], { olderCursor: "old-cursor" }),
  );
  expect(await loading).toBe(true);
  expect(client.getSnapshot().conversation?.messages.at(-1)?.content).toBe(
    "latest streamed",
  );
  client.dispose();
});
it("editing or selecting an older loaded message adopts its authoritative version after a latest-page refresh", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  await client.loadOlder();
  const before = client.getSnapshot().conversation;
  const changed = outline({ middle: "2" });
  const held = deferred<ConversationPage>();
  h.readPage.mockImplementationOnce(async () =>
    page(undefined, { snapshotId: "snapshot-b", outline: changed }),
  );
  h.readPage.mockImplementationOnce(async (_id, input) => {
    expect(input.aroundMessageId).toBe("middle");
    return held.promise;
  });
  const snapshots: string[] = [];
  const off = client.subscribe(() =>
    snapshots.push(client.getSnapshot().conversation?.title ?? ""),
  );
  const refreshing = client.refresh();
  await vi.waitFor(() => expect(h.readPage).toHaveBeenCalledTimes(4));
  expect(client.getSnapshot().conversation).toBe(before);
  held.resolve(
    page([message("middle", "Edited"), message("latest")], {
      snapshotId: "snapshot-b",
      outline: changed,
    }),
  );
  await refreshing;
  expect(client.getSnapshot().conversation?.messages[0]?.content).toBe(
    "Edited",
  );
  expect(snapshots.every((title) => title === "Latest title")).toBe(true);
  off();
  client.dispose();
});
it("invalid cursor chains stop without losing loaded history", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  const before = client.getSnapshot().conversation;
  h.readPage.mockImplementationOnce(async () =>
    page([message("middle"), message("latest")]),
  );
  expect(await client.loadMessage("old")).toBe(false);
  expect(h.readPage).toHaveBeenCalledTimes(2);
  expect(client.getSnapshot().conversation).toBe(before);
  expect(client.getSnapshot().history?.failed).toBe(true);
  client.dispose();
});
it("an older page from a superseded snapshot cannot replace a newer body", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  const held = deferred<ConversationPage>();
  let input: ConversationPageInput | undefined;
  h.readPage.mockImplementationOnce(async (_id, next) => {
    input = next;
    return held.promise;
  });
  const loading = client.loadOlder();
  await vi.waitFor(() => expect(input).toBeDefined());
  h.readPage.mockImplementationOnce(async () =>
    page([message("latest", "New body")], {
      snapshotId: "snapshot-b",
      outline: outline({ latest: "2" }),
    }),
  );
  await client.refresh();
  expect(input!.signal.aborted).toBe(true);
  held.resolve(page([message("middle"), message("latest")]));
  await loading;
  expect(client.getSnapshot().conversation?.messages.at(-1)?.content).toBe(
    "New body",
  );
  client.dispose();
});
it("whole-conversation hosts preserve their read behavior", async () => {
  const cfg = config();
  const read = vi.spyOn(cfg.transport, "read");
  const client = createWaypointClient(cfg);
  await client.ready;
  expect(read).toHaveBeenCalledWith("conversation-a", undefined);
  expect(client.getSnapshot().history).toBeUndefined();
  client.dispose();
});

it("paged receipt adoption publishes messages and outbox together", async () => {
  const h = setup();
  h.cfg.transport.send = async () => {
    throw { code: "in-doubt" };
  };
  const client = createWaypointClient(h.cfg);
  await client.ready;
  await client.setDraft("Request");
  await client.send();
  const id = client.getSnapshot().pending[0]!.id;
  const seen: { title?: string; pending: number }[] = [];
  const off = client.subscribe(() =>
    seen.push({
      title: client.getSnapshot().conversation?.title,
      pending: client.getSnapshot().pending.length,
    }),
  );
  h.readPage.mockImplementationOnce(async () => {
    const result = page(undefined, { heldClientMessageIds: [id] });
    if (!("stale" in result)) result.conversation.title = "Adopted";
    return result;
  });
  await client.refresh();
  expect(
    seen.some((state) => state.title === "Adopted" && state.pending === 0),
  ).toBe(true);
  expect(
    seen.some((state) => state.title === "Adopted" && state.pending > 0),
  ).toBe(false);
  off();
  client.dispose();
});
it("changed history bodies on one page share an around read", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  await client.loadMessage("old");
  const changed = outline({ old: "2", middle: "2" });
  h.readPage.mockImplementationOnce(async () =>
    page(undefined, { snapshotId: "snapshot-b", outline: changed }),
  );
  h.readPage.mockImplementationOnce(async () =>
    page([message("old", "Old edited"), message("middle", "Middle edited")], {
      snapshotId: "snapshot-b",
      outline: changed,
    }),
  );
  const before = h.readPage.mock.calls.length;
  await client.refresh();
  expect(h.readPage.mock.calls.length - before).toBe(2);
  expect(
    client.getSnapshot().conversation?.messages.map((entry) => entry.content),
  ).toEqual(["Old edited", "Middle edited", "latest"]);
  client.dispose();
});
it("a failed private body refresh retains the complete visible snapshot and receipts", async () => {
  const h = setup();
  h.cfg.transport.send = async () => {
    throw { code: "in-doubt" };
  };
  const client = createWaypointClient(h.cfg);
  await client.ready;
  await client.loadOlder();
  await client.setDraft("Request");
  await client.send();
  const id = client.getSnapshot().pending[0]!.id;
  const before = client.getSnapshot().conversation;
  h.readPage.mockImplementationOnce(async () =>
    page(undefined, {
      snapshotId: "snapshot-b",
      outline: outline({ middle: "2" }),
      heldClientMessageIds: [id],
    }),
  );
  h.readPage.mockImplementationOnce(async () => {
    throw new Error("Body unavailable");
  });
  expect((await client.refresh()).kind).toBe("unavailable");
  expect(client.getSnapshot().conversation).toBe(before);
  expect(client.getSnapshot().pending.map((entry) => entry.id)).toEqual([id]);
  client.dispose();
});
it("equivalent outline and sender objects do not depend on JSON key order", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  h.readPage.mockImplementationOnce(async () =>
    page([message("middle"), message("latest")], {
      outline: outline().map(
        (entry) =>
          Object.fromEntries(Object.entries(entry).reverse()) as OutlineMessage,
      ),
      olderCursor: "old-cursor",
    }),
  );
  expect(await client.loadOlder()).toBe(true);
  client.dispose();
});
it("a typed stale cursor preserves history and allows an explicit retry", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  const before = client.getSnapshot().conversation;
  h.readPage.mockImplementationOnce(async () => ({ stale: true }));
  expect(await client.loadOlder()).toBe(false);
  expect(client.getSnapshot().conversation).toBe(before);
  expect(await client.loadOlder()).toBe(true);
  client.dispose();
});
it("historical pages cannot overwrite newer conversation metadata", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  h.readPage.mockImplementationOnce(async () => {
    const result = page([message("middle"), message("latest")], {
      olderCursor: "old-cursor",
    });
    if (!("stale" in result)) {
      result.conversation.title = "Obsolete";
      result.conversation.replyStatus = "failed";
    }
    return result;
  });
  await client.loadOlder();
  expect(client.getSnapshot().conversation?.title).toBe("Latest title");
  expect(client.getSnapshot().conversation?.replyStatus).toBeUndefined();
  client.dispose();
});
it("live-only messages acquire a host body before newer outline adoption", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  h.frame({ type: "message.start", messageId: "live", role: "assistant" });
  h.frame({ type: "text.delta", messageId: "live", text: "Live body" });
  const indexed: OutlineMessage[] = [
    ...outline(),
    { id: "live", role: "assistant", text: "Live body", revision: "1" },
    { id: "tail", role: "notice", text: "Notice", revision: "1" },
  ];
  const tail = { ...message("tail"), role: "notice" as const };
  h.readPage.mockImplementationOnce(async () =>
    page([tail], { snapshotId: "snapshot-b", outline: indexed }),
  );
  h.readPage.mockImplementationOnce(async (_id, input) => {
    expect(input.aroundMessageId).toBe("live");
    return page([message("live", "Live body"), tail], {
      snapshotId: "snapshot-b",
      outline: indexed,
    });
  });
  await client.refresh();
  expect(
    client
      .getSnapshot()
      .conversation?.messages.some(
        (entry) => entry.id === "live" && entry.content === "Live body",
      ),
  ).toBe(true);
  client.dispose();
});
it("page requests carry the negotiated binding and abort without waiting for an adapter", async () => {
  const h = setup();
  h.cfg.transport.negotiate = async () => ({
    protocol: "1.0",
    capabilities: [],
    agreementId: "binding",
  });
  const client = createWaypointClient(h.cfg);
  await client.ready;
  expect(h.readPage.mock.calls[0]![1].context).toEqual({
    agreementId: "binding",
  });
  const held = deferred<ConversationPage>();
  let input: ConversationPageInput | undefined;
  h.readPage.mockImplementationOnce(async (_id, next) => {
    input = next;
    return held.promise;
  });
  const loading = client.loadOlder();
  await vi.waitFor(() => expect(input).toBeDefined());
  client.dispose();
  expect(input!.signal.aborted).toBe(true);
  expect(await loading).toBe(false);
});

it("a newer outline navigation cancels the previous target page", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  const held = deferred<ConversationPage>();
  let input: ConversationPageInput | undefined;
  h.readPage.mockImplementationOnce(async (_id, next) => {
    input = next;
    return held.promise;
  });
  const previous = client.loadMessage("old");
  await vi.waitFor(() => expect(input).toBeDefined());
  expect(await client.loadMessage("latest")).toBe(true);
  expect(input!.signal.aborted).toBe(true);
  expect(await previous).toBe(false);
  expect(client.getSnapshot().history?.loading).toBe(false);
  client.dispose();
});

it("a successful older-page retry clears its read failure", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  h.readPage.mockImplementationOnce(async () => ({ stale: true }));
  expect(await client.loadOlder()).toBe(false);
  expect(client.getSnapshot().problem?.id).toBe("conversation-read");
  expect(await client.loadOlder()).toBe(true);
  expect(client.getSnapshot().problem).toBeNull();
  client.dispose();
});

it("a changed history revision replaces its predecessor cursor boundary", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  await client.loadOlder();
  const changed = outline({ middle: "2" });
  h.readPage.mockImplementationOnce(async () =>
    page(undefined, {
      snapshotId: "snapshot-b",
      outline: changed,
      olderCursor: "old-b",
    }),
  );
  h.readPage.mockImplementationOnce(async () =>
    page([message("middle", "Edited"), message("latest")], {
      snapshotId: "snapshot-b",
      outline: changed,
    }),
  );
  await client.refresh();
  h.readPage.mockImplementationOnce(async (_id, input) => {
    if (input.snapshotId !== "snapshot-b" || input.cursor !== "old-b")
      return { stale: true };
    return page([message("old"), message("middle", "Edited")], {
      snapshotId: "snapshot-b",
      outline: changed,
      olderCursor: null,
    });
  });
  expect(await client.loadOlder()).toBe(true);
  expect(
    client.getSnapshot().conversation?.messages.map((entry) => entry.content),
  ).toEqual(["old", "Edited", "latest"]);
  client.dispose();
});

it("rejects a page whose message carries an attachment the protocol does not allow", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  const before = client.getSnapshot().conversation;
  // The host's page is untrusted: one entry is malformed.
  const untrusted = [
    { id: "file-1", name: "notes.txt", mediaType: "text/plain", size: 5 },
    { name: "broken.txt", mediaType: "text/plain", size: 5 },
  ] as Message["attachments"];
  h.readPage.mockImplementationOnce(async () =>
    page([{ ...message("old"), attachments: untrusted }]),
  );
  expect(await client.loadMessage("old")).toBe(false);
  expect(client.getSnapshot().history?.failed).toBe(true);
  expect(client.getSnapshot().conversation).toBe(before);
  client.dispose();
});

it("rejects a page whose message carries more attachments than the protocol allows", async () => {
  const h = setup();
  const client = createWaypointClient(h.cfg);
  await client.ready;
  const before = client.getSnapshot().conversation;
  const many = Array.from({ length: 21 }, (_, at) => ({
    id: `file-${at}`,
    name: `notes-${at}.txt`,
    mediaType: "text/plain",
    size: 5,
  }));
  h.readPage.mockImplementationOnce(async () =>
    page([{ ...message("old"), attachments: many }]),
  );
  expect(await client.loadMessage("old")).toBe(false);
  expect(client.getSnapshot().history?.failed).toBe(true);
  expect(client.getSnapshot().conversation).toBe(before);
  client.dispose();
});

async function pageHint(kind: "acceptance" | "host") {
  const h = setup();
  const accepted = deferred<void>();
  const sent = deferred<void>();
  const edit = vi.fn(() => {
    sent.resolve();
    return accepted.promise;
  });
  h.cfg.versions = { edit, select: async () => {}, regenerate: async () => {} };
  let changed = false;
  const response = (
    id: string,
    snapshotId: string,
    older: boolean,
  ): ConversationPage => {
    const latest: Message = {
      ...message(
        "latest",
        snapshotId === "updated" ? "Host update" : "Original",
      ),
      role: "user",
    };
    const bodies = [
      message("old", `${snapshotId} old`),
      message("middle"),
      latest,
    ];
    return page(older ? bodies : [latest], {
      conversation: {
        protocol: "1.0",
        id,
        title: "Chat",
        messages: older ? bodies : [latest],
      },
      snapshotId,
      olderCursor: older ? null : "middle-cursor",
      outline: bodies.map((body) => ({
        id: body.id,
        role: body.role,
        text: body.content,
        revision: `${snapshotId}-${body.id}`,
      })),
    });
  };
  h.readPage.mockImplementation(async (id, input) =>
    response(
      id,
      input.snapshotId ?? (changed ? "updated" : "original"),
      input.cursor !== undefined,
    ),
  );
  const client = createWaypointClient(h.cfg);
  await client.ready;
  let action: Promise<boolean | void> | undefined;
  if (kind === "acceptance") {
    action = client.editMessage("latest", "Host update");
    await sent.promise;
    await client.switchConversation("conversation-b");
    await client.switchConversation("conversation-a");
  }
  return {
    client,
    readPage: h.readPage,
    latest: () => response("conversation-a", "updated", false),
    older: (snapshotId: string) => response("conversation-a", snapshotId, true),
    async fire() {
      changed = true;
      if (kind === "acceptance") {
        accepted.resolve();
        await action;
      } else h.invalidate();
    },
  };
}

it.each(
  (["acceptance", "host"] as const).flatMap((kind) =>
    (["loadMessage", "loadOlder"] as const).flatMap((via) =>
      (["page", "read"] as const).flatMap((first) =>
        (["page", "read"] as const).flatMap((ending) =>
          (["success", "failure"] as const).map((outcome) => ({
            kind,
            via,
            first,
            ending,
            outcome,
          })),
        ),
      ),
    ),
  ),
)(
  "$kind hint with $via: $first starts first, $ending ends first, page $outcome",
  async ({ kind, via, first, ending, outcome }) => {
    const h = await pageHint(kind);
    const reading = deferred<ConversationPage>();
    const paging = deferred<ConversationPage>();
    const reads = h.readPage.mock.calls.length;
    let walk: Promise<boolean> | undefined;
    const start = () =>
      via === "loadMessage"
        ? h.client.loadMessage("old")
        : h.client.loadOlder();
    const finishPage = () =>
      outcome === "success"
        ? paging.resolve(h.older("original"))
        : paging.reject({
            code: "rate-limited",
            id: "conversation-read",
            retryAfter: 30,
          });
    try {
      if (first === "page") {
        h.readPage
          .mockImplementationOnce(() => paging.promise)
          .mockImplementationOnce(() => reading.promise);
        walk = start();
        await vi.waitFor(() =>
          expect(h.readPage).toHaveBeenCalledTimes(reads + 1),
        );
        await h.fire();
      } else {
        h.readPage
          .mockImplementationOnce(() => reading.promise)
          .mockImplementationOnce(() => paging.promise);
        await h.fire();
        await vi.waitFor(() =>
          expect(h.readPage).toHaveBeenCalledTimes(reads + 1),
        );
        walk = start();
      }
      await vi.waitFor(() =>
        expect(h.readPage.mock.calls.length).toBeGreaterThanOrEqual(reads + 2),
      );
      const overtaken = first === "page" || ending === "read";
      if (ending === "page") {
        finishPage();
        await flush();
        if (!overtaken && outcome === "failure")
          expect(h.client.getSnapshot().problem).toMatchObject({
            code: "rate-limited",
            retryAfter: 30,
          });
        else expect(h.client.getSnapshot().problem).toBeNull();
        reading.resolve(h.latest());
      } else {
        reading.resolve(h.latest());
        await vi.waitFor(() =>
          expect(
            h.client
              .getSnapshot()
              .conversation?.messages.find((body) => body.id === "latest")
              ?.content,
          ).toBe("Host update"),
        );
        finishPage();
      }
      expect(await walk).toBe(
        via === "loadMessage"
          ? outcome === "success" || overtaken
          : outcome === "success" && !overtaken,
      );
      await vi.waitFor(() =>
        expect(
          h.client
            .getSnapshot()
            .conversation?.messages.find((body) => body.id === "latest")
            ?.content,
        ).toBe("Host update"),
      );
      if (via === "loadOlder" && overtaken)
        expect(await h.client.loadOlder()).toBe(true);
      expect(
        h.client
          .getSnapshot()
          .history?.outline.find((body) => body.id === "latest")?.text,
      ).toBe("Host update");
      expect(h.client.getSnapshot().history?.failed).toBe(false);
      expect(h.client.getSnapshot().history?.loading).toBe(false);
      expect(h.client.getSnapshot().problem).toBeNull();
    } finally {
      reading.resolve(h.latest());
      paging.resolve(h.older("original"));
      h.client.dispose();
      await walk;
    }
  },
);

it.each(
  (["acceptance", "host"] as const).flatMap((kind) =>
    (["loadMessage", "loadOlder"] as const).flatMap((via) =>
      (["success", "failure"] as const).map((outcome) => ({
        kind,
        via,
        outcome,
      })),
    ),
  ),
)(
  "$kind hint read fails before its $via page $outcome",
  async ({ kind, via, outcome }) => {
    const h = await pageHint(kind);
    const reading = deferred<ConversationPage>();
    const paging = deferred<ConversationPage>();
    const reads = h.readPage.mock.calls.length;
    h.readPage
      .mockImplementationOnce(() => reading.promise)
      .mockImplementationOnce(() => paging.promise);
    let walk: Promise<boolean> | undefined;
    try {
      await h.fire();
      await vi.waitFor(() =>
        expect(h.readPage).toHaveBeenCalledTimes(reads + 1),
      );
      walk =
        via === "loadMessage"
          ? h.client.loadMessage("old")
          : h.client.loadOlder();
      await vi.waitFor(() =>
        expect(h.readPage).toHaveBeenCalledTimes(reads + 2),
      );
      reading.reject(new Error("Latest read failed"));
      await flush();
      expect(h.client.getSnapshot().problem).toMatchObject({
        code: "unavailable",
        id: "conversation-read",
      });
      if (outcome === "success") paging.resolve(h.older("original"));
      else
        paging.reject({
          code: "rate-limited",
          id: "conversation-read",
          retryAfter: 30,
        });
      expect(await walk).toBe(outcome === "success");
      if (outcome === "success")
        expect(h.client.getSnapshot().problem).toBeNull();
      else
        expect(h.client.getSnapshot().problem).toMatchObject({
          code: "rate-limited",
          retryAfter: 30,
        });
      expect(h.client.getSnapshot().history?.failed).toBe(
        outcome === "failure",
      );
      expect(h.client.getSnapshot().history?.loading).toBe(false);
    } finally {
      reading.resolve(h.latest());
      paging.resolve(h.older("original"));
      h.client.dispose();
      await walk;
    }
  },
);

it.each(
  (["acceptance", "host"] as const).flatMap((kind) =>
    (["loadMessage", "loadOlder"] as const).flatMap((via) =>
      (["leave", "dispose"] as const).map((ending) => ({ kind, via, ending })),
    ),
  ),
)(
  "$kind hint with $via retires on $ending during the walk",
  async ({ kind, via, ending }) => {
    const h = await pageHint(kind);
    const reading = deferred<ConversationPage>();
    const paging = deferred<ConversationPage>();
    h.readPage
      .mockImplementationOnce(() => paging.promise)
      .mockImplementationOnce(() => reading.promise);
    const reads = h.readPage.mock.calls.length;
    const walk =
      via === "loadMessage"
        ? h.client.loadMessage("old")
        : h.client.loadOlder();
    try {
      await vi.waitFor(() =>
        expect(h.readPage).toHaveBeenCalledTimes(reads + 1),
      );
      await h.fire();
      await vi.waitFor(() =>
        expect(h.readPage.mock.calls.length).toBeGreaterThanOrEqual(reads + 2),
      );
      if (ending === "leave")
        await h.client.switchConversation("conversation-b");
      else h.client.dispose();
      expect(await walk).toBe(false);
      paging.reject({
        code: "rate-limited",
        id: "conversation-read",
        retryAfter: 30,
      });
      reading.resolve(h.latest());
      await flush();
      expect(h.client.getSnapshot().problem).toBeNull();
      expect(h.client.getSnapshot().history?.failed).not.toBe(true);
      expect(h.client.getSnapshot().conversationId).toBe(
        ending === "leave" ? "conversation-b" : "conversation-a",
      );
    } finally {
      paging.resolve(h.older("original"));
      reading.resolve(h.latest());
      h.client.dispose();
      await walk;
    }
  },
);

it.each(["acceptance", "host"] as const)(
  "a %s hint lets a newer message walk replace the first",
  async (kind) => {
    const h = await pageHint(kind);
    const firstPage = deferred<ConversationPage>();
    const reading = deferred<ConversationPage>();
    const secondPage = deferred<ConversationPage>();
    h.readPage
      .mockImplementationOnce(() => firstPage.promise)
      .mockImplementationOnce(() => reading.promise)
      .mockImplementationOnce(() => secondPage.promise);
    const reads = h.readPage.mock.calls.length;
    const first = h.client.loadMessage("old");
    let second: Promise<boolean> | undefined;
    try {
      await vi.waitFor(() =>
        expect(h.readPage).toHaveBeenCalledTimes(reads + 1),
      );
      await h.fire();
      await vi.waitFor(() =>
        expect(h.readPage.mock.calls.length).toBeGreaterThanOrEqual(reads + 2),
      );
      second = h.client.loadMessage("old");
      await vi.waitFor(() =>
        expect(h.readPage.mock.calls.length).toBeGreaterThanOrEqual(reads + 3),
      );
      reading.resolve(h.latest());
      await vi.waitFor(() =>
        expect(
          h.client
            .getSnapshot()
            .conversation?.messages.find((body) => body.id === "latest")
            ?.content,
        ).toBe("Host update"),
      );
      secondPage.resolve(h.older("original"));
      firstPage.resolve(h.older("original"));
      expect(await first).toBe(false);
      expect(await second).toBe(true);
      expect(
        h.client
          .getSnapshot()
          .conversation?.messages.find((body) => body.id === "old")?.content,
      ).toBe("updated old");
      expect(h.client.getSnapshot().problem).toBeNull();
    } finally {
      firstPage.resolve(h.older("original"));
      reading.resolve(h.latest());
      secondPage.resolve(h.older("original"));
      h.client.dispose();
      await Promise.all([first, second]);
    }
  },
);

it.each(["acceptance", "host"] as const)(
  "a %s hint makes a new older-page call use the adopted base",
  async (kind) => {
    const h = await pageHint(kind);
    const reading = deferred<ConversationPage>();
    const firstPage = deferred<ConversationPage>();
    const secondPage = deferred<ConversationPage>();
    h.readPage
      .mockImplementationOnce(() => reading.promise)
      .mockImplementationOnce(() => firstPage.promise)
      .mockImplementationOnce(() => secondPage.promise);
    const reads = h.readPage.mock.calls.length;
    let first: Promise<boolean> | undefined;
    let second: Promise<boolean> | undefined;
    try {
      await h.fire();
      await vi.waitFor(() =>
        expect(h.readPage).toHaveBeenCalledTimes(reads + 1),
      );
      first = h.client.loadOlder();
      await vi.waitFor(() =>
        expect(h.readPage).toHaveBeenCalledTimes(reads + 2),
      );
      reading.resolve(h.latest());
      await vi.waitFor(() =>
        expect(
          h.client
            .getSnapshot()
            .conversation?.messages.find((body) => body.id === "latest")
            ?.content,
        ).toBe("Host update"),
      );
      second = h.client.loadOlder();
      await vi.waitFor(() =>
        expect(h.readPage).toHaveBeenCalledTimes(reads + 3),
      );
      firstPage.resolve(h.older("original"));
      expect(await first).toBe(false);
      expect(h.client.getSnapshot().history?.loading).toBe(true);
      secondPage.resolve(h.older("updated"));
      expect(await second).toBe(true);
      expect(h.client.getSnapshot().history?.loading).toBe(false);
      expect(h.client.getSnapshot().history?.failed).toBe(false);
      expect(h.client.getSnapshot().problem).toBeNull();
      expect(
        h.client
          .getSnapshot()
          .conversation?.messages.find((body) => body.id === "latest")?.content,
      ).toBe("Host update");
    } finally {
      reading.resolve(h.latest());
      firstPage.resolve(h.older("original"));
      secondPage.resolve(h.older("updated"));
      h.client.dispose();
      await Promise.all([first, second]);
    }
  },
);
