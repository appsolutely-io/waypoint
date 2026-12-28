import { afterEach, expect, it, vi } from "vitest";
import {
  createWaypointClient,
  createMemoryStorage,
  type ClientConfig,
  type WaypointClient,
} from "../../src/core/client";
import type { Conversation } from "../../src/protocol/generated";
import { createFormSession } from "../../src/core/form-session";
import { config, deferred, flush } from "../support/client";

const stagedSend = vi.hoisted(() => ({
  pause: undefined as Promise<void> | undefined,
  called: 0,
}));
vi.mock("../../src/core/attachment-upload", async (importOriginal) => {
  const chunk =
    await importOriginal<typeof import("../../src/core/attachment-upload")>();
  return {
    ...chunk,
    stage: async (...args: Parameters<typeof chunk.stage>) => {
      const value = chunk.stage(...args);
      if (stagedSend.pause) {
        stagedSend.called++;
        await stagedSend.pause;
      }
      return value;
    },
  };
});

const clients: WaypointClient[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.dispose()));
const actions = [
  "edit",
  "select",
  "recover",
  "send",
  "card",
  "stop",
  "confirm",
] as const;
type Action = (typeof actions)[number] | "message" | "form";

function harness(
  action: Action,
  formSession?: ReturnType<typeof createFormSession>,
  paged = false,
  storage?: ClientConfig["storage"],
) {
  let accepted = false;
  let form = action === "form";
  let invalidate = () => {};
  const held = deferred<void>();
  const host = vi.fn(() => held.promise);
  const conversation = (id = "conversation-a"): Conversation => ({
    protocol: "1.1",
    id,
    title: "Chat",
    ...(form && { mode: "form-fill" as const }),
    messages: [
      {
        id: "u",
        role: "user",
        content: accepted ? "Edited" : "Original",
        blocks: [],
        createdAt: 0,
      },
      {
        id: "a",
        role: "assistant",
        content: accepted ? "Accepted" : "Old answer",
        blocks: [],
        createdAt: 1,
        status: accepted
          ? "completed"
          : action === "recover"
            ? "failed"
            : "writing",
        versionIndex: accepted ? 2 : 1,
        versionCount: 2,
      },
    ],
    ...(!accepted &&
      action === "recover" && {
        replyStatus: "failed" as const,
        replyFailure: {
          id: "failure",
          recovery: { kind: "regenerate" as const, messageId: "a" },
        },
      }),
  });
  const cfg = config({
    storage,
    versions: { edit: host, select: host, regenerate: host },
    replies: { recover: host },
    formSession:
      formSession ??
      (action === "form"
        ? createFormSession({
            fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
            ids: () => "form-request",
          })
        : undefined),
  });
  const read = vi.fn(async (id: string) => conversation(id));
  cfg.transport = {
    ...cfg.transport,
    negotiate: async () => ({
      protocol: "1.1",
      capabilities: ["reply-stop", "form-fill"],
      agreementId: "binding",
    }),
    read,
    ...(paged && {
      readPage: async (id: string) => {
        const value = await read(id);
        return {
          snapshotId: id,
          olderCursor: null,
          heldClientMessageIds: [],
          outline: value.messages.map((message) => ({
            id: message.id,
            role: message.role,
            text: message.content,
            revision: "1",
          })),
          conversation: value,
        };
      },
    }),
    subscribe: (_id, listener) => {
      invalidate = () => listener({ type: "invalidate" });
      return () => {};
    },
    send: async (reply) => {
      await host();
      return { id: reply.clientReplyId };
    },
  };
  const client = createWaypointClient(cfg);
  clients.push(client);
  const run = () => {
    switch (action) {
      case "edit":
        return client.editMessage("u", "Edited");
      case "select":
        return client.selectVersion("a", 2);
      case "recover":
        return client.retryReply();
      case "send":
        return client.setDraft("New message").then(() => client.send());
      case "card":
        return client.reply({
          kind: "action",
          clientReplyId: "card",
          blockId: "card",
          actionId: "accept",
        });
      case "stop":
        return client.stopReply();
      case "message":
        return client.reply({
          kind: "message",
          clientReplyId: "direct",
          clientMessageId: "direct",
          content: "Direct message",
        });
      case "form": {
        const request = cfg.formSession!.begin({
          text: "Original instruction",
        });
        return client.reply({
          kind: "form-fill",
          clientReplyId: request.requestId,
          request,
        });
      }
      case "confirm":
        return client.reply({
          kind: "confirm",
          clientReplyId: "confirm",
          planId: "plan",
          confirmationToken: "token",
        });
    }
  };
  return {
    cfg,
    client,
    read,
    host,
    session: cfg.formSession,
    run,
    conversation,
    invalidate: () => invalidate(),
    accept() {
      accepted = true;
      held.resolve();
    },
    refuse() {
      held.reject({ code: "refused", id: "old-action" });
    },
    form() {
      form = true;
    },
  };
}

it.each(actions)(
  "shows a late accepted %s after leaving and returning",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
      "Original",
    );
    h.accept();
    await pending;
    await flush();
    expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
      "Edited",
    );
    expect(h.client.getSnapshot().conversation?.messages[1]?.content).toBe(
      "Accepted",
    );
  },
);

it.each(["edit", "select"] as const)(
  "shows the accepted %s after an older read and its queued read end",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    const old = h.conversation();
    const read = deferred<Conversation>();
    const background = deferred<Conversation>();
    const reads = h.read.mock.calls.length;
    h.read
      .mockImplementationOnce(() => read.promise)
      .mockImplementationOnce(() => background.promise);
    const stale = h.client.refresh();
    h.accept();
    await pending;
    expect(h.read).toHaveBeenCalledTimes(reads + 1);
    read.resolve(old);
    await stale;
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 2));
    background.resolve(h.conversation());
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Edited",
      ),
    );
  },
);

it.each(
  actions.flatMap((action) =>
    ["away", "disposed"].map((state) => ({ action, state })),
  ),
)(
  "does not read after accepted $action while $state",
  async ({ action, state }) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    if (state !== "away") await h.client.switchConversation("conversation-a");
    if (state === "disposed") h.client.dispose();
    const reads = h.read.mock.calls.length;
    h.accept();
    await pending;
    await flush();
    expect(h.read).toHaveBeenCalledTimes(reads);
  },
);

it.each(["same", "return"] as const)(
  "an accepted edit refreshes a form without disturbing its draft in the %s visit",
  async (visit) => {
    const session = createFormSession({
      fields: [
        { name: "title", label: "Title", tier: "low", value: "Initial" },
      ],
      ids: () => "fill-request",
    });
    const h = harness("edit", session);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    if (visit === "return") {
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
    }
    h.form();
    await h.client.refresh();
    session.begin({ text: "Fill title" });
    session.edit("title", "Typed title");
    await h.client.setDraft("Current form instruction");
    const before = session.getSnapshot();
    const reads = h.read.mock.calls.length;
    h.accept();
    await pending;
    expect(h.read).toHaveBeenCalledTimes(reads + 1);
    expect(session.getSnapshot()).toBe(before);
    expect(session.getSnapshot().fields.title?.value).toBe("Typed title");
    expect(session.getSnapshot().pending).toBe(true);
    expect(h.client.getSnapshot().draft).toBe("Current form instruction");
    expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
      "Edited",
    );
  },
);

it.each(["edit", "select"] as const)(
  "a late accepted %s keeps the return visit's newer edit and problem",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    const newer = deferred<void>();
    h.host.mockImplementationOnce(() => newer.promise);
    let settled = false;
    const next = h.client.editMessage("u", "Second edit").then((result) => {
      settled = true;
      return result;
    });
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledTimes(2));
    await h.client.setDraft("Current draft");
    h.accept();
    await pending;
    expect(settled).toBe(false);
    expect(h.client.getSnapshot().draft).toBe("Current draft");
    newer.reject({ code: "refused", id: "newer-edit" });
    expect(await next).toBe(false);
    const problem = h.client.getSnapshot().problem;
    expect(problem?.code).toBe("refused");
    await h.client.refresh();
    expect(h.client.getSnapshot().problem).toBe(problem);
    expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
      "Edited",
    );
  },
);

it.each(["edit", "select"] as const)(
  "a late accepted %s does not clear a newer edit's refusal",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    h.host.mockRejectedValueOnce({ code: "refused", id: "newer-edit" });
    expect(await h.client.editMessage("u", "Second edit")).toBe(false);
    const problem = h.client.getSnapshot().problem;
    h.accept();
    await pending;
    expect(h.client.getSnapshot().problem).toBe(problem);
    expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
      "Edited",
    );
  },
);

it.each(["edit", "select", "recover"] as const)(
  "does not report an old %s refusal in the return visit",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    h.refuse();
    await pending;
    await flush();
    expect(h.client.getSnapshot().problem).toBeNull();
  },
);

it.each(
  actions.flatMap((action) =>
    ["return", "current"].map((visit) => ({ action, visit })),
  ),
)(
  "a failing acceptance read preserves the return visit problem: $action/$visit",
  async ({ action, visit }) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    if (visit === "return") {
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
    }
    h.host.mockRejectedValueOnce({ code: "refused", id: "newer-edit" });
    expect(await h.client.editMessage("u", "Second edit")).toBe(false);
    const problem = h.client.getSnapshot().problem;
    expect(problem?.code).toBe("refused");
    const reads = h.read.mock.calls.length;
    h.read.mockRejectedValueOnce(new Error("read offline"));
    h.accept();
    await pending;
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 1));
    await flush();
    if (visit === "return")
      expect(h.client.getSnapshot().problem).toBe(problem);
    else
      expect(h.client.getSnapshot().problem).toMatchObject({
        id: "conversation-read",
      });
  },
);

it.each(actions)(
  "a failing late accepted %s read reports when no problem is shown",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    expect(h.client.getSnapshot().problem).toBeNull();
    h.read.mockRejectedValueOnce(new Error("read offline"));
    h.accept();
    await pending;
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().problem).toMatchObject({
        id: "conversation-read",
      }),
    );
  },
);

it.each(
  (["edit", "select", "card"] as const).flatMap((action) =>
    ["return", "current"].map((visit) => ({ action, visit })),
  ),
)(
  "acceptance completion does not wait for a return visit read: $action/$visit",
  async ({ action, visit }) => {
    const h = harness(action);
    await h.client.ready;
    let settled = false;
    const pending = h.run().then((result) => {
      settled = true;
      return result;
    });
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    if (visit === "return") {
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
    }
    const heldRead = deferred<Conversation>();
    const reads = h.read.mock.calls.length;
    h.read.mockImplementationOnce(() => heldRead.promise);
    try {
      h.accept();
      await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 1));
      if (visit === "return")
        await vi.waitFor(() => expect(settled).toBe(true));
      else expect(settled).toBe(false);
    } finally {
      heldRead.resolve(h.conversation());
      await pending;
    }
  },
);

it.each(["draft", "restored"] as const)(
  "a background read keeps carried %s ownership until the next ordinary write",
  async (kind) => {
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    const memory = createMemoryStorage();
    await memory.set(
      key,
      JSON.stringify({
        revision: 1,
        draft: "Saved",
        draftRevision: 3,
        draftWriter: "seed",
        pending: [],
        restored: [{ id: "restored", content: "Recovered" }],
      }),
    );
    let broken = false;
    const get = vi.fn((at: string) => memory.get(at));
    const h = harness("edit", undefined, false, {
      ...memory,
      get,
      compareAndSet: async (at, expected, value) => {
        if (broken) throw new Error("Unwritten carried draft");
        return memory.compareAndSet!(at, expected, value);
      },
    });
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    broken = true;
    if (kind === "draft") await h.client.setDraft("Unwritten local");
    else await h.client.editRestored("restored");
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    expect(h.client.getSnapshot().draft).toBe(
      kind === "draft" ? "Unwritten local" : "Saved\n\nRecovered",
    );
    expect(h.client.getSnapshot().problem?.id).toBe("storage-write");
    const other = createWaypointClient(config({ storage: memory }));
    clients.push(other);
    await other.ready;
    await other.setDraft("Other tab");
    broken = false;
    const gets = get.mock.calls.length;
    h.accept();
    await pending;
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(gets + 1));
    await h.client.refresh();
    const saved = JSON.parse((await memory.get(key))!) as { draft: string };
    expect(saved.draft).toBe("Other tab");
    expect(h.client.getSnapshot().draft).toBe("Other tab");
  },
);

it.each([false, true])(
  "a background storage failure preserves a shown problem (shown=%s)",
  async (shown) => {
    const memory = createMemoryStorage();
    let broken = false;
    const get = vi.fn(async (key: string) => {
      if (broken) throw new Error("Background storage read failed");
      return memory.get(key);
    });
    const h = harness("edit", undefined, false, { ...memory, get });
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    if (shown) {
      h.host.mockRejectedValueOnce({ code: "refused", id: "newer-edit" });
      expect(await h.client.editMessage("u", "Second edit")).toBe(false);
    }
    const problem = h.client.getSnapshot().problem;
    const gets = get.mock.calls.length;
    broken = true;
    h.accept();
    await pending;
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(gets + 1));
    await flush();
    if (shown) expect(h.client.getSnapshot().problem).toBe(problem);
    else
      expect(h.client.getSnapshot().problem).toMatchObject({
        code: "unavailable",
        id: "storage-write",
      });
  },
);

it.each(["shared", "separate", "ordinary-fails"] as const)(
  "a background storage failure leaves reporting to a %s user write",
  async (kind) => {
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    const memory = createMemoryStorage();
    await memory.set(
      key,
      JSON.stringify({
        revision: 1,
        draft: "",
        draftRevision: 1,
        draftWriter: "seed",
        pending: [],
        restored: [{ id: "restored", content: "Recovered" }],
      }),
    );
    let holding = false;
    let failNext = false;
    let failures = 0;
    const entered = deferred<void>();
    const release = deferred<void>();
    const h = harness("edit", undefined, false, {
      ...memory,
      get: async (at) => {
        if (at === key && holding) {
          holding = false;
          entered.resolve();
          await release.promise;
        } else if (at === key && failNext) {
          failNext = kind === "ordinary-fails";
          failures++;
          throw new Error("Storage batch failed");
        }
        return memory.get(at);
      },
    });
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    holding = true;
    const blocked = h.client.setDraft("Held write");
    await entered.promise;
    try {
      h.accept();
      await pending;
      await vi.waitFor(() =>
        expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
          "Edited",
        ),
      );
      const writing =
        kind !== "separate"
          ? h.client.discardRestored("restored")
          : h.client.setDraft("Own queued draft");
      h.host.mockRejectedValueOnce({ code: "refused", id: "newer-edit" });
      expect(await h.client.editMessage("u", "Second edit")).toBe(false);
      const problem = h.client.getSnapshot().problem;
      expect(problem?.code).toBe("refused");
      failNext = true;
      release.resolve();
      await Promise.all([blocked, writing]);
      await flush();
      expect(failures).toBe(kind === "ordinary-fails" ? 2 : 1);
      if (kind === "ordinary-fails") {
        expect(h.client.getSnapshot().problem).toMatchObject({
          code: "unavailable",
          id: "storage-write",
        });
      } else {
        expect(h.client.getSnapshot().problem).toBe(problem);
        if (kind === "shared") {
          expect(h.client.getSnapshot().restored).toEqual([]);
          const stored = JSON.parse((await memory.get(key))!) as {
            restored: unknown[];
          };
          expect(stored.restored).toEqual([]);
        } else expect(h.client.getSnapshot().draft).toBe("Own queued draft");
      }
    } finally {
      release.resolve();
      await blocked;
    }
  },
);

it.each(["acceptance", "hint"] as const)(
  "coalesces a background acceptance and an ordinary hint: %s first",
  async (first) => {
    const h = harness("edit");
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    h.host.mockRejectedValueOnce({ code: "refused", id: "newer-edit" });
    expect(await h.client.editMessage("u", "Second edit")).toBe(false);
    const current = deferred<Conversation>();
    const reads = h.read.mock.calls.length;
    h.read
      .mockImplementationOnce(() => current.promise)
      .mockRejectedValueOnce(new Error("Hint read failed"));
    const refreshed = h.client.refresh();
    if (first === "hint") h.invalidate();
    h.accept();
    await pending;
    if (first === "acceptance") h.invalidate();
    current.resolve(h.conversation());
    await refreshed;
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().problem).toMatchObject({
        code: "unavailable",
        id: "conversation-read",
      }),
    );
    expect(h.read).toHaveBeenCalledTimes(reads + 2);
  },
);

it.each(["loaded", "unavailable"] as const)(
  "a user refresh keeps its own %s result when a background read fails",
  async (kind) => {
    const h = harness("edit");
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    h.host.mockRejectedValueOnce({ code: "refused", id: "newer-edit" });
    expect(await h.client.editMessage("u", "Second edit")).toBe(false);
    const refusal = h.client.getSnapshot().problem;
    const before = h.conversation();
    const current = deferred<Conversation>();
    const background = deferred<Conversation>();
    h.read
      .mockImplementationOnce(() => current.promise)
      .mockImplementationOnce(() => background.promise);
    let result: Awaited<ReturnType<WaypointClient["refresh"]>> | undefined;
    const refreshed = h.client.refresh().then((value) => {
      result = value;
      return value;
    });
    h.accept();
    await pending;
    try {
      if (kind === "loaded") current.resolve(before);
      else current.reject(new Error("User read failed"));
      await vi.waitFor(() => expect(result).toMatchObject({ kind }));
      background.reject(new Error("Background read failed"));
      await flush();
      expect(await refreshed).toMatchObject({
        kind,
        conversationId: "conversation-a",
      });
      if (kind === "loaded") {
        expect(result).toMatchObject({ conversation: before });
        expect(h.client.getSnapshot().problem).toBe(refusal);
      } else
        expect(h.client.getSnapshot().problem).toMatchObject({
          code: "unavailable",
          id: "conversation-read",
        });
    } finally {
      current.resolve(before);
      background.resolve(h.conversation());
      await refreshed;
    }
  },
);

it.each(["edit", "switch"] as const)(
  "a current %s read settles before a queued background read ends",
  async (action) => {
    const h = harness("edit");
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    if (action === "edit") {
      await h.client.switchConversation("conversation-a");
      h.host.mockResolvedValueOnce(undefined);
    }
    const reads = h.read.mock.calls.length;
    const current = deferred<Conversation>();
    const background = deferred<Conversation>();
    h.read
      .mockImplementationOnce(() => current.promise)
      .mockImplementationOnce(() => background.promise);
    let settled = false;
    const next = (
      action === "edit"
        ? h.client.editMessage("u", "Second edit")
        : h.client.switchConversation("conversation-a")
    ).then((result) => {
      settled = true;
      return result;
    });
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 1));
    h.accept();
    await pending;
    try {
      expect(h.read).toHaveBeenCalledTimes(reads + 1);
      current.resolve(h.conversation());
      await vi.waitFor(() => expect(settled).toBe(true));
      await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 2));
      if (action === "edit") expect(await next).toBe(true);
      else
        expect(await next).toMatchObject({
          kind: "loaded",
          conversationId: "conversation-a",
        });
    } finally {
      current.resolve(h.conversation());
      background.resolve(h.conversation());
      await next;
    }
  },
);

it.each(["edit", "select"] as const)(
  "coalesces accepted %s operations behind a current read",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    const first = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    const second = h.client.editMessage("u", "Another edit");
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledTimes(2));
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    const before = h.conversation();
    const current = deferred<Conversation>();
    const reads = h.read.mock.calls.length;
    h.read.mockImplementationOnce(() => current.promise);
    const refreshed = h.client.refresh();
    h.accept();
    await Promise.all([first, second]);
    try {
      expect(h.read).toHaveBeenCalledTimes(reads + 1);
    } finally {
      current.resolve(before);
      await refreshed;
    }
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Edited",
      ),
    );
    expect(h.read).toHaveBeenCalledTimes(reads + 2);
  },
);

it.each(["leave", "dispose"] as const)(
  "drops a queued acceptance read on %s",
  async (ending) => {
    const h = harness("edit");
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    const current = deferred<Conversation>();
    const before = h.conversation();
    const reads = h.read.mock.calls.length;
    h.read.mockImplementationOnce(() => current.promise);
    const refreshed = h.client.refresh();
    h.accept();
    await pending;
    if (ending === "leave") await h.client.switchConversation("conversation-b");
    else h.client.dispose();
    current.resolve(before);
    await refreshed;
    await flush();
    expect(h.read).toHaveBeenCalledTimes(reads + (ending === "leave" ? 2 : 1));
    expect(h.client.getSnapshot().conversationId).toBe(
      ending === "leave" ? "conversation-b" : "conversation-a",
    );
  },
);

it("acceptance ignores an older read once the newest refresh has ended", async () => {
  const h = harness("edit");
  await h.client.ready;
  const pending = h.run();
  await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
  await h.client.switchConversation("conversation-b");
  await h.client.switchConversation("conversation-a");
  const before = h.conversation();
  const first = deferred<Conversation>();
  const second = deferred<Conversation>();
  const reads = h.read.mock.calls.length;
  h.read
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise);
  const one = h.client.refresh();
  const two = h.client.refresh();
  h.accept();
  await pending;
  second.resolve(before);
  try {
    expect((await two).kind).toBe("loaded");
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Edited",
      ),
    );
    expect(h.read).toHaveBeenCalledTimes(reads + 3);
  } finally {
    first.resolve(before);
    await one;
  }
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
      "Edited",
    ),
  );
  expect(h.read).toHaveBeenCalledTimes(reads + 3);
});

it("acceptance ignores a direct replacement-agreement read after refresh ended", async () => {
  const h = harness("edit");
  await h.client.ready;
  const pending = h.run();
  await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
  await h.client.switchConversation("conversation-b");
  await h.client.switchConversation("conversation-a");
  const current = deferred<Conversation>();
  const reads = h.read.mock.calls.length;
  h.read
    .mockRejectedValueOnce({ code: "agreement-expired", id: "binding" })
    .mockImplementationOnce(() => current.promise);
  const refreshed = h.client.refresh();
  await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 2));
  expect((await h.client.refresh()).kind).toBe("loaded");
  h.accept();
  await pending;
  try {
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Edited",
      ),
    );
    expect(h.read).toHaveBeenCalledTimes(reads + 4);
  } finally {
    current.resolve(h.conversation());
    await refreshed;
  }
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
      "Edited",
    ),
  );
  expect(h.read).toHaveBeenCalledTimes(reads + 4);
});

it.each(["success", "failure"] as const)(
  "a newer user read supersedes a background %s",
  async (outcome) => {
    const h = harness("edit");
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    const before = h.conversation();
    const background = deferred<Conversation>();
    const current = deferred<Conversation>();
    const reads = h.read.mock.calls.length;
    h.read
      .mockImplementationOnce(() => background.promise)
      .mockImplementationOnce(() => current.promise);
    h.accept();
    await pending;
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 1));
    const refreshed = h.client.refresh();
    current.resolve(h.conversation());
    expect(await refreshed).toMatchObject({
      kind: "loaded",
      conversationId: "conversation-a",
    });
    const shown = h.client.getSnapshot();
    if (outcome === "success") background.resolve(before);
    else background.reject(new Error("Superseded background read failed"));
    await flush();
    expect(h.client.getSnapshot().conversation).toBe(shown.conversation);
    expect(h.client.getSnapshot().problem).toBe(shown.problem);
  },
);

it("a detached acceptance read observes an unexpected rejection", async () => {
  const h = harness("edit");
  await h.client.ready;
  const pending = h.run();
  await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
  await h.client.switchConversation("conversation-b");
  await h.client.switchConversation("conversation-a");
  h.read.mockRejectedValueOnce({
    get code(): never {
      throw new Error("Cannot classify read failure");
    },
  });
  h.accept();
  await pending;
  await flush();
  // Unhandled rejections are emitted on the next event-loop turn.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(h.client.getSnapshot().problem).toMatchObject({
    id: "conversation-read",
  });
});

it.each([false, true])(
  "a switch never adopts a different conversation from its form listener (paged=%s)",
  async (paged) => {
    const session = createFormSession({ fields: [], ids: () => "request" });
    const h = harness("edit", session, paged);
    await h.client.ready;
    const previous = deferred<Conversation>();
    const next = deferred<Conversation>();
    h.read.mockImplementation((id) =>
      id === "conversation-b" ? next.promise : previous.promise,
    );
    let reading: ReturnType<WaypointClient["refresh"]> | undefined;
    const unsubscribe = session.subscribe(() => {
      reading ??= h.client.refresh();
    });
    try {
      const switched = h.client.switchConversation("conversation-b");
      await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(3));
      const before = h.client.getSnapshot();
      previous.resolve(h.conversation());
      expect(await reading).toEqual({
        kind: "superseded",
        conversationId: "conversation-a",
      });
      const shown = h.client.getSnapshot();
      expect(shown.conversationId).toBe("conversation-b");
      expect(shown.conversation).toBeNull();
      expect(shown.history).toBe(before.history);
      expect(shown.problem).toBe(before.problem);
      next.resolve(h.conversation("conversation-b"));
      expect(await switched).toMatchObject({
        kind: "loaded",
        conversationId: "conversation-b",
      });
    } finally {
      unsubscribe();
    }
  },
);

it("a failed switch never borrows another conversation's loaded result", async () => {
  const session = createFormSession({ fields: [], ids: () => "request" });
  const h = harness("edit", session);
  await h.client.ready;
  const previous = deferred<Conversation>();
  const missing = deferred<Conversation>();
  h.read.mockImplementation((id) =>
    id === "conversation-b" ? missing.promise : previous.promise,
  );
  let reading: ReturnType<WaypointClient["refresh"]> | undefined;
  const unsubscribe = session.subscribe(() => {
    reading ??= h.client.refresh();
  });
  try {
    const switched = h.client.switchConversation("conversation-b");
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(3));
    previous.resolve(h.conversation());
    await reading;
    missing.reject(new Error("Cannot read conversation"));
    expect(await switched).toEqual({
      kind: "unavailable",
      conversationId: "conversation-b",
    });
    expect(await reading).toEqual({
      kind: "superseded",
      conversationId: "conversation-a",
    });
  } finally {
    unsubscribe();
  }
});

it("a refresh started by a switch form listener keeps its original conversation identity", async () => {
  const session = createFormSession({ fields: [], ids: () => "request" });
  const h = harness("edit", session);
  await h.client.ready;
  let reading: ReturnType<WaypointClient["refresh"]> | undefined;
  const unsubscribe = session.subscribe(() => {
    reading ??= h.client.refresh();
  });
  try {
    await h.client.switchConversation("conversation-b");
    expect(reading).toBeDefined();
    expect(await reading).toEqual({
      kind: "superseded",
      conversationId: "conversation-a",
    });
    expect(h.client.getSnapshot().conversationId).toBe("conversation-b");
  } finally {
    unsubscribe();
  }
});

it.each(["message", "form"] as const)(
  "direct %s acceptance after revisiting refreshes facts without replacing current work",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    const pending = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    if (action === "form") {
      h.session!.begin({ text: "Current instruction" });
      h.session!.edit("title", "Current field");
    }
    await h.client.setDraft("Current draft");
    await h.client.editMessage("missing", "New edit");
    const problem = h.client.getSnapshot().problem;
    expect(problem?.code).toBe("refused");
    const form = h.session?.getSnapshot();
    const reads = h.read.mock.calls.length;
    h.accept();
    await pending;
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Edited",
      ),
    );
    expect(h.read).toHaveBeenCalledTimes(reads + 1);
    expect(h.client.getSnapshot().draft).toBe("Current draft");
    expect(h.client.getSnapshot().problem).toBe(problem);
    if (action === "form") expect(h.session!.getSnapshot()).toBe(form);
  },
);

it.each([
  "superseded-refresh",
  "background",
  "background-then-refresh",
] as const)("a host hint ignores a hanging %s", async (running) => {
  const h = harness("edit");
  await h.client.ready;
  let accepted: ReturnType<typeof h.run> | undefined;
  if (running !== "superseded-refresh") {
    accepted = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
  }
  const before = h.conversation();
  const hanging = deferred<Conversation>();
  const reads = h.read.mock.calls.length;
  h.read.mockImplementationOnce(() => hanging.promise);
  const oldest =
    running === "superseded-refresh" ? h.client.refresh() : undefined;
  if (running !== "superseded-refresh") {
    h.accept();
    await accepted;
  }
  await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 1));
  if (running !== "background")
    expect((await h.client.refresh()).kind).toBe("loaded");
  const latest: Conversation = {
    ...h.conversation(),
    messages: h.conversation().messages.map((message) => ({
      ...message,
      content: "Host hint text",
    })),
  };
  h.read.mockResolvedValue(latest);
  try {
    h.invalidate();
    h.invalidate();
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Host hint text",
      ),
    );
  } finally {
    hanging.resolve(before);
    await oldest;
  }
  await flush();
  expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
    "Host hint text",
  );
});

it.each(["refresh", "switch", "edit"] as const)(
  "an ordinary hint cannot take over a current %s caller",
  async (action) => {
    const h = harness("edit");
    await h.client.ready;
    if (action === "switch")
      await h.client.switchConversation("conversation-b");
    if (action === "edit") h.host.mockResolvedValueOnce(undefined);
    const current = deferred<Conversation>();
    const trailing = deferred<Conversation>();
    const reads = h.read.mock.calls.length;
    h.read
      .mockImplementationOnce(() => current.promise)
      .mockImplementationOnce(() => trailing.promise);
    let result: unknown;
    const pending = (
      action === "refresh"
        ? h.client.refresh()
        : action === "switch"
          ? h.client.switchConversation("conversation-a")
          : h.client.editMessage("u", "Edited")
    ).then((value) => {
      result = value;
      return value;
    });
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 1));
    h.invalidate();
    try {
      current.resolve(h.conversation());
      await vi.waitFor(() =>
        action === "edit"
          ? expect(result).toBe(true)
          : expect(result).toMatchObject({
              kind: "loaded",
              conversationId: "conversation-a",
            }),
      );
      await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 2));
    } finally {
      current.resolve(h.conversation());
      trailing.resolve(h.conversation());
      await pending;
    }
  },
);

it("three consecutive hints never make an answered refresh follow their reads", async () => {
  const h = harness("edit");
  await h.client.ready;
  const replies = Array.from({ length: 4 }, () => deferred<Conversation>());
  for (const reply of replies)
    h.read.mockImplementationOnce(() => reply.promise);
  const reads = h.read.mock.calls.length;
  let result: Awaited<ReturnType<WaypointClient["refresh"]>> | undefined;
  const refreshed = h.client.refresh().then((value) => {
    result = value;
    return value;
  });
  try {
    for (let index = 0; index < 3; index++) {
      h.invalidate();
      replies[index]!.resolve(h.conversation());
      await vi.waitFor(() =>
        expect(h.read).toHaveBeenCalledTimes(reads + index + 2),
      );
      expect(result).toMatchObject({
        kind: "loaded",
        conversationId: "conversation-a",
      });
    }
    const latest: Conversation = {
      ...h.conversation(),
      messages: h.conversation().messages.map((message) => ({
        ...message,
        content: "Final host text",
      })),
    };
    replies[3]!.resolve(latest);
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Final host text",
      ),
    );
  } finally {
    for (const reply of replies) reply.resolve(h.conversation());
    await refreshed;
  }
});

it("a hint still waits for the newest refresh even when an older refresh ends", async () => {
  const h = harness("edit");
  await h.client.ready;
  const first = deferred<Conversation>();
  const newest = deferred<Conversation>();
  const reads = h.read.mock.calls.length;
  h.read
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => newest.promise);
  const one = h.client.refresh();
  const two = h.client.refresh();
  h.invalidate();
  h.invalidate();
  first.resolve(h.conversation());
  await flush();
  expect(h.read).toHaveBeenCalledTimes(reads + 2);
  newest.resolve(h.conversation());
  await Promise.all([one, two]);
  await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 3));
});

async function durableAcceptance(
  formSession?: ReturnType<typeof createFormSession>,
) {
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  const memory = createMemoryStorage();
  let broken = false;
  const get = vi.fn((at: string) => memory.get(at));
  const h = harness("edit", formSession, false, {
    ...memory,
    get,
    compareAndSet: async (at, expected, value) => {
      if (broken) throw new Error("Storage temporarily unavailable");
      return memory.compareAndSet!(at, expected, value);
    },
  });
  await h.client.ready;
  return {
    ...h,
    get,
    memory,
    fail(value: boolean) {
      broken = value;
    },
    async stored() {
      return JSON.parse((await memory.get(key))!) as {
        draft: string;
        pending: { id: string; content: string }[];
        restored: { id: string; content: string }[];
      };
    },
    async reload() {
      const reader = createWaypointClient(config({ storage: memory }));
      clients.push(reader);
      await reader.ready;
      return reader.getSnapshot();
    },
  };
}

function storedCopies(
  value: {
    draft: string;
    pending: readonly { content: string }[];
    restored: readonly { content: string }[];
  },
  text: string,
): number {
  return [
    value.draft,
    ...value.pending.map((row) => row.content),
    ...value.restored.map((row) => row.content),
  ].filter((content) => content === text).length;
}

it.each([
  "restored",
  "typed",
  "two-restored",
  "discard-first",
  "plain-discard",
] as const)(
  "a background write preserves durable text across %s operations",
  async (kind) => {
    const h = await durableAcceptance();
    const text = "Only restored text";
    const other = "Other restored text";
    const texts =
      kind === "restored" || kind === "typed" ? [text] : [text, other];
    for (const content of texts) {
      h.host.mockRejectedValueOnce({ code: "refused", id: "send-refused" });
      await h.client.setDraft(content);
      expect(await h.client.send()).toBe(true);
      await vi.waitFor(() =>
        expect(
          h.client.getSnapshot().pending.find((row) => row.content === content)
            ?.failure?.code,
        ).toBe("refused"),
      );
      const row = h.client
        .getSnapshot()
        .pending.find((item) => item.content === content)!;
      await h.client.withdraw(row.id);
    }
    const first = h.client
      .getSnapshot()
      .restored.find((item) => item.content === text)!;
    const second = h.client
      .getSnapshot()
      .restored.find((item) => item.content === other);
    const calls = h.host.mock.calls.length;
    const accepted = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledTimes(calls + 1));
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    h.fail(true);
    if (kind === "discard-first") await h.client.discardRestored(second!.id);
    if (kind !== "plain-discard") {
      if (kind === "typed") await h.client.setDraft(text);
      else await h.client.editRestored(first.id);
      await h.client.discardRestored(first.id);
    }
    if (kind === "two-restored" || kind === "plain-discard")
      await h.client.discardRestored(second!.id);
    expect(h.client.getSnapshot().problem?.id).toBe("storage-write");
    h.fail(false);
    const gets = h.get.mock.calls.length;
    h.accept();
    await accepted;
    await vi.waitFor(() =>
      expect(h.get.mock.calls.length).toBeGreaterThan(gets),
    );
    await flush();
    const stored = await h.stored();
    expect(stored.draft).toBe("");
    expect(storedCopies(stored, text)).toBe(1);
    expect(stored.restored.some((item) => item.id === first.id)).toBe(true);
    if (second)
      expect(stored.restored.some((item) => item.id === second.id)).toBe(
        kind === "two-restored" || kind === "discard-first",
      );
    expect(storedCopies(await h.reload(), text)).toBe(1);
    await h.client.setDraft(h.client.getSnapshot().draft);
    const written = await h.stored();
    expect(storedCopies(written, text)).toBe(1);
    expect(written.draft).toBe(kind === "plain-discard" ? "" : text);
    expect(written.restored.some((item) => item.id === first.id)).toBe(
      kind === "plain-discard",
    );
    if (second)
      expect(written.restored.some((item) => item.id === second.id)).toBe(
        false,
      );
    expect(storedCopies(await h.reload(), text)).toBe(1);
  },
);

it.each(["send-check", "unwritten-draft"] as const)(
  "a background read does not publish the present visit's %s",
  async (kind) => {
    const h = await durableAcceptance();
    await h.client.setDraft("Previously saved");
    const accepted = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    h.fail(true);
    const text =
      kind === "send-check"
        ? "New send still being checked"
        : "Unwritten present visit";
    await h.client.setDraft(text);
    expect(h.client.getSnapshot().draft).toBe(text);
    expect((await h.stored()).draft).toBe("Previously saved");
    h.fail(false);
    const check = deferred<false>();
    const beforeSend = vi.fn(() => check.promise);
    h.cfg.beforeSend = beforeSend;
    let sending: Promise<boolean> | undefined;
    try {
      if (kind === "send-check") {
        sending = h.client.send();
        await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
        expect(h.client.getSnapshot().sending).toBe(true);
      }
      const gets = h.get.mock.calls.length;
      h.accept();
      await accepted;
      await vi.waitFor(() =>
        expect(h.get.mock.calls.length).toBeGreaterThan(gets),
      );
      await flush();
      expect((await h.stored()).draft).toBe("Previously saved");
      expect((await h.reload()).draft).toBe("Previously saved");
      expect(h.client.getSnapshot().draft).toBe(text);
      if (kind === "send-check") {
        expect(h.client.getSnapshot().sending).toBe(true);
        expect(h.host).toHaveBeenCalledOnce();
      }
    } finally {
      check.resolve(false);
      await sending;
    }
    await h.client.setDraft(text);
    expect((await h.stored()).draft).toBe(text);
    expect((await h.reload()).draft).toBe(text);
  },
);

it("a background write cannot dismiss pending text before its draft is durable", async () => {
  const h = await durableAcceptance();
  const text = "Pending text copied into draft";
  h.host.mockRejectedValueOnce({ code: "refused", id: "send-refused" });
  await h.client.setDraft(text);
  expect(await h.client.send()).toBe(true);
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
  );
  const row = h.client.getSnapshot().pending[0]!;
  const accepted = h.run();
  await vi.waitFor(() => expect(h.host).toHaveBeenCalledTimes(2));
  await h.client.switchConversation("conversation-b");
  await h.client.switchConversation("conversation-a");
  const entered = deferred<void>();
  const release = deferred<void>();
  const port = h.cfg.storage!;
  const get = port.get;
  const compareAndSet = port.compareAndSet!;
  let hold = true;
  let broken = true;
  port.get = async (key) => {
    if (hold) {
      hold = false;
      entered.resolve();
      await release.promise;
    }
    return get(key);
  };
  port.compareAndSet = async (key, expected, value) => {
    const next = JSON.parse(value) as { draft: string };
    if (broken && next.draft === text)
      throw new Error("Later ordinary write failed");
    return compareAndSet(key, expected, value);
  };
  const first = h.client.setDraft("Different durable draft");
  let draft: Promise<void> | undefined;
  let dismissed: Promise<void> | undefined;
  try {
    await entered.promise;
    h.accept();
    await accepted;
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Edited",
      ),
    );
    await flush();
    draft = h.client.setDraft(text);
    dismissed = h.client.dismiss(row.id);
    release.resolve();
    await Promise.all([first, draft, dismissed]);
    const stored = await h.stored();
    expect(stored.draft).toBe("Different durable draft");
    expect(storedCopies(stored, text)).toBe(1);
    expect(stored.pending.some((pending) => pending.id === row.id)).toBe(true);
    expect(storedCopies(await h.reload(), text)).toBe(1);
    broken = false;
    await h.client.dismiss(row.id);
    const written = await h.stored();
    expect(written.draft).toBe(text);
    expect(written.pending).toEqual([]);
    expect(storedCopies(written, text)).toBe(1);
    expect(storedCopies(await h.reload(), text)).toBe(1);
  } finally {
    release.resolve();
    await Promise.allSettled([first, draft, dismissed]);
  }
});

it.each(["withdraw", "dismiss"] as const)(
  "an ordinary %s survives a failed background storage write",
  async (kind) => {
    const h = await durableAcceptance();
    const text = "Text owned by the pending operation";
    h.host.mockRejectedValueOnce({ code: "refused", id: "send-refused" });
    await h.client.setDraft(text);
    expect(await h.client.send()).toBe(true);
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
    );
    const row = h.client.getSnapshot().pending[0]!;
    const accepted = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledTimes(2));
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    const entered = deferred<void>();
    const release = deferred<void>();
    const port = h.cfg.storage!;
    const get = port.get;
    let reads = 0;
    port.get = async (key) => {
      reads++;
      if (reads === 1) {
        entered.resolve();
        await release.promise;
      } else if (reads === 2) throw new Error("Background storage failed once");
      return get(key);
    };
    const blocked = h.client.setDraft("An earlier ordinary write");
    let writing: Promise<void> | undefined;
    try {
      await entered.promise;
      h.accept();
      await accepted;
      await vi.waitFor(() =>
        expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
          "Edited",
        ),
      );
      await flush();
      writing =
        kind === "withdraw"
          ? h.client.withdraw(row.id)
          : h.client.dismiss(row.id);
      release.resolve();
      await Promise.all([blocked, writing]);
      expect(reads).toBe(3);
      expect(h.client.getSnapshot().pending).toEqual([]);
      const stored = await h.stored();
      expect(stored.pending).toEqual([]);
      expect(stored.restored).toHaveLength(kind === "withdraw" ? 1 : 0);
      expect(storedCopies(stored, text)).toBe(kind === "withdraw" ? 1 : 0);
      const reloaded = await h.reload();
      expect(reloaded.pending).toEqual([]);
      expect(storedCopies(reloaded, text)).toBe(kind === "withdraw" ? 1 : 0);
    } finally {
      release.resolve();
      await Promise.allSettled([blocked, writing]);
    }
  },
);

it.each(["draft", "restored"] as const)(
  "a background write leaves a queued %s send as one durable copy",
  async (kind) => {
    const h = await durableAcceptance();
    const text = "Send this text once";
    await h.client.setDraft(text);
    if (kind === "restored") {
      h.host.mockRejectedValueOnce({ code: "refused", id: "send-refused" });
      expect(await h.client.send()).toBe(true);
      await vi.waitFor(() =>
        expect(h.client.getSnapshot().pending[0]?.failure?.code).toBe(
          "refused",
        ),
      );
      await h.client.withdraw(h.client.getSnapshot().pending[0]!.id);
    }
    const calls = h.host.mock.calls.length;
    const accepted = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledTimes(calls + 1));
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    h.fail(true);
    if (kind === "restored")
      await h.client.editRestored(h.client.getSnapshot().restored[0]!.id);
    expect(await h.client.send()).toBe(true);
    await vi.waitFor(() => expect(h.client.getSnapshot().sending).toBe(false));
    expect(h.host).toHaveBeenCalledTimes(calls + 1);
    h.fail(false);
    const reads = h.get.mock.calls.length;
    h.accept();
    await accepted;
    await vi.waitFor(() =>
      expect(h.get.mock.calls.length).toBeGreaterThan(reads),
    );
    await flush();
    h.client.dispose();
    const ids: string[] = [];
    const cfg = config({ storage: h.memory, platform: h.cfg.platform });
    cfg.transport.send = async (request) => {
      if (request.kind === "message") ids.push(request.clientMessageId);
      return { id: request.clientReplyId };
    };
    const fresh = createWaypointClient(cfg);
    clients.push(fresh);
    await fresh.ready;
    const before = fresh.getSnapshot();
    const rows = before.pending.filter((row) => row.content === text);
    const restored = before.restored.filter((row) => row.content === text);
    for (const item of restored) {
      await fresh.editRestored(item.id);
      await fresh.discardRestored(item.id);
    }
    const count = Number(fresh.getSnapshot().draft === text) + rows.length;
    if (fresh.getSnapshot().draft === text) {
      expect(await fresh.send()).toBe(true);
      await vi.waitFor(() => expect(fresh.getSnapshot().sending).toBe(false));
    }
    for (const row of rows) await fresh.retry(row.id);
    await vi.waitFor(() => expect(ids).toHaveLength(count));
    expect(ids.every((id) => typeof id === "string")).toBe(true);
    expect(new Set(ids).size).toBe(1);
    expect(ids).toHaveLength(1);
    expect(storedCopies(before, text)).toBe(1);
  },
);

it.each(
  (["hydrate", "write"] as const).flatMap((path) =>
    (["restored", "typed"] as const).flatMap((kind) =>
      (["changed", "discard-first", "unchanged"] as const).map(
        (order) => [path, kind, order] as const,
      ),
    ),
  ),
)(
  "%s reconciliation respects carried %s text with %s draft ownership",
  async (path, kind, order) => {
    const h = await durableAcceptance();
    const text = "Carried text must remain recoverable";
    const other = "Discarded before the carried draft";
    for (const content of order === "discard-first" ? [text, other] : [text]) {
      h.host.mockRejectedValueOnce({ code: "refused", id: "send-refused" });
      await h.client.setDraft(content);
      expect(await h.client.send()).toBe(true);
      await vi.waitFor(() =>
        expect(
          h.client.getSnapshot().pending.find((row) => row.content === content)
            ?.failure?.code,
        ).toBe("refused"),
      );
      const row = h.client
        .getSnapshot()
        .pending.find((item) => item.content === content)!;
      await h.client.withdraw(row.id);
    }
    const original = h.client
      .getSnapshot()
      .restored.find((item) => item.content === text)!;
    h.fail(true);
    if (order === "discard-first")
      await h.client.discardRestored(
        h.client.getSnapshot().restored.find((item) => item.content === other)!
          .id,
      );
    if (kind === "restored") await h.client.editRestored(original.id);
    else await h.client.setDraft(text);
    await h.client.discardRestored(original.id);
    await h.client.switchConversation("conversation-b");
    const tab = createWaypointClient(
      config({ storage: h.memory, platform: h.cfg.platform }),
    );
    clients.push(tab);
    await tab.ready;
    const foreign = "Draft saved by the other tab";
    if (order !== "unchanged") {
      if (path === "hydrate") await tab.setDraft(foreign);
      else {
        const port = h.cfg.storage!;
        const get = port.get;
        const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
        let changed = false;
        port.get = async (at) => {
          const raw = await get(at);
          if (at === key && !changed) {
            changed = true;
            await tab.setDraft(foreign);
          }
          return raw;
        };
      }
    }
    h.fail(false);
    await h.client.switchConversation("conversation-a");
    expect(h.client.getSnapshot().draft).toBe(
      order === "unchanged" ? text : foreign,
    );
    const copies = kind === "typed" && order !== "unchanged" ? 0 : 1;
    expect(storedCopies(h.client.getSnapshot(), text)).toBe(copies);
    const stored = await h.stored();
    expect(storedCopies(stored, text)).toBe(copies);
    expect(stored.restored.some((item) => item.id === original.id)).toBe(
      kind === "restored" && order !== "unchanged",
    );
    if (order === "discard-first") expect(storedCopies(stored, other)).toBe(0);
    expect(storedCopies(await h.reload(), text)).toBe(copies);
    await h.client.setDraft(h.client.getSnapshot().draft);
    expect(storedCopies(await h.stored(), text)).toBe(copies);
  },
);

it.each(
  (["withdraw", "dismiss"] as const).flatMap((kind) =>
    (["overtaken", "ended", "ended-rejection"] as const).map(
      (order) => [kind, order] as const,
    ),
  ),
)("an ordinary %s owns its staged operation when %s", async (kind, order) => {
  const h = await durableAcceptance();
  const text = "Text owned by the ordinary caller";
  h.host.mockRejectedValueOnce({ code: "refused", id: "send-refused" });
  await h.client.setDraft(text);
  expect(await h.client.send()).toBe(true);
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
  );
  const row = h.client.getSnapshot().pending[0]!;
  const act = () =>
    kind === "withdraw" ? h.client.withdraw(row.id) : h.client.dismiss(row.id);
  if (order !== "overtaken") {
    if (order === "ended") {
      h.fail(true);
      await act();
      expect(h.client.getSnapshot().problem?.id).toBe("storage-write");
      h.fail(false);
    } else {
      const descriptor = Object.getOwnPropertyDescriptor(h.cfg, "storage")!;
      Object.defineProperty(h.cfg, "storage", {
        configurable: true,
        get() {
          throw new Error("Cannot read storage port");
        },
      });
      try {
        await expect(act()).rejects.toThrow("Cannot read storage port");
      } finally {
        Object.defineProperty(h.cfg, "storage", descriptor);
      }
    }
    expect(
      h.client.getSnapshot().pending.some((item) => item.id === row.id),
    ).toBe(true);
    await h.client.setDraft("An unrelated later write");
    const stored = await h.stored();
    expect(stored.pending.some((item) => item.id === row.id)).toBe(true);
    expect(stored.restored).toEqual([]);
    expect((await h.reload()).pending.some((item) => item.id === row.id)).toBe(
      true,
    );
    return;
  }
  const entered = deferred<void>();
  const release = deferred<void>();
  const port = h.cfg.storage!;
  const get = port.get;
  let reads = 0;
  port.get = async (key) => {
    reads++;
    if (reads === 1) {
      entered.resolve();
      await release.promise;
    } else if (reads === 2) throw new Error("Earlier ordinary write failed");
    return get(key);
  };
  const first = h.client.setDraft("First ordinary writer");
  let second: Promise<void> | undefined;
  let writing: Promise<void> | undefined;
  try {
    await entered.promise;
    second = h.client.setDraft("Second ordinary writer");
    await flush();
    writing = act();
    release.resolve();
    await Promise.all([first, second, writing]);
    expect(reads).toBe(3);
    expect(h.client.getSnapshot().pending).toEqual([]);
    const stored = await h.stored();
    expect(stored.pending).toEqual([]);
    expect(stored.restored).toHaveLength(kind === "withdraw" ? 1 : 0);
    expect(storedCopies(stored, text)).toBe(kind === "withdraw" ? 1 : 0);
    expect((await h.reload()).pending).toEqual([]);
  } finally {
    release.resolve();
    await Promise.allSettled([first, second, writing]);
  }
});

const restoredSource = "Restored source to send once";
const separateSource = "Separately discarded source";

async function restoredSendFixture(
  typed = false,
  discard: "same" | "other" | "none" = "same",
  formSession?: ReturnType<typeof createFormSession>,
) {
  const h = await durableAcceptance(formSession);
  for (const content of [
    restoredSource,
    "Earlier discarded source",
    separateSource,
  ]) {
    h.host.mockRejectedValueOnce({ code: "refused", id: "send-refused" });
    await h.client.setDraft(content);
    expect(await h.client.send()).toBe(true);
    await vi.waitFor(() =>
      expect(h.client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
    );
    await h.client.withdraw(h.client.getSnapshot().pending[0]!.id);
  }
  const items = h.client.getSnapshot().restored;
  const original = items.find((item) => item.content === restoredSource)!;
  const earlier = items.find(
    (item) => item.content === "Earlier discarded source",
  )!;
  const separate = items.find((item) => item.content === separateSource)!;
  h.fail(true);
  await h.client.discardRestored(earlier.id);
  await h.client.editRestored(original.id);
  const content = typed
    ? restoredSource + " with additional typing"
    : restoredSource;
  if (typed) await h.client.setDraft(content);
  if (discard !== "none")
    await h.client.discardRestored(
      discard === "same" ? original.id : separate.id,
    );
  const delivered: string[] = [];
  h.cfg.transport.send = async (request) => {
    if (request.kind === "message" && request.content.includes(restoredSource))
      delivered.push(request.clientMessageId);
    return { id: request.clientReplyId };
  };
  const upload = vi.fn(async (_data: Uint8Array) => ({ id: "uploaded-file" }));
  h.cfg.attachments = { upload };
  const tab = createWaypointClient(
    config({ storage: h.memory, platform: h.cfg.platform }),
  );
  clients.push(tab);
  await tab.ready;
  return { ...h, original, separate, content, delivered, upload, tab };
}

function restoredSourceCopies(
  snapshot: ReturnType<WaypointClient["getSnapshot"]>,
): number {
  return [
    snapshot.draft,
    ...snapshot.restored.map((row) => row.content),
    ...snapshot.pending.map((row) => row.content),
  ].filter((content) => content.includes(restoredSource)).length;
}

async function verifyRestoredDelivery(
  h: Awaited<ReturnType<typeof restoredSendFixture>>,
  files = false,
  keep = false,
) {
  const cfg = config({ storage: h.memory, platform: h.cfg.platform });
  cfg.transport.send = h.cfg.transport.send;
  const fresh = createWaypointClient(cfg);
  clients.push(fresh);
  await fresh.ready;
  const before = fresh.getSnapshot();
  const rows = before.pending.filter((row) =>
    row.content.includes(restoredSource),
  );
  const restored = before.restored.filter((row) =>
    row.content.includes(restoredSource),
  );
  if (!files && !keep) {
    for (const item of restored) {
      await fresh.editRestored(item.id);
      await fresh.discardRestored(item.id);
    }
    if (fresh.getSnapshot().draft.includes(restoredSource)) {
      expect(await fresh.send()).toBe(true);
      await vi.waitFor(() => expect(fresh.getSnapshot().sending).toBe(false));
    }
  }
  for (const row of rows) {
    await (files ? h.client : fresh).retry(row.id);
    await flush();
  }
  await vi.waitFor(() => expect(h.delivered).toHaveLength(1));
  expect(new Set(h.delivered).size).toBe(1);
  expect(restoredSourceCopies(before)).toBe(keep ? 2 : 1);
  expect(restored).toHaveLength(keep ? 1 : 0);
  if (files) {
    expect(h.upload).toHaveBeenCalledOnce();
    expect(h.upload.mock.calls[0]![0]).toEqual(
      new TextEncoder().encode("file bytes"),
    );
  }
}

it.each([false, true])(
  "a sent restored edit with typing %s does not revive its discarded source",
  async (typed) => {
    const h = await restoredSendFixture(typed);
    expect(await h.client.send()).toBe(true);
    await vi.waitFor(() => expect(h.client.getSnapshot().sending).toBe(false));
    await h.client.switchConversation("conversation-b");
    await h.tab.setDraft("Other tab draft");
    h.fail(false);
    await h.client.switchConversation("conversation-a");
    await verifyRestoredDelivery(h);
  },
);

it.each(
  (["beforeSend", "files"] as const).flatMap((wait) =>
    [false, true].map((typed) => [wait, typed] as const),
  ),
)(
  "a waiting %s send with typing %s repeats its discard after an outgoing write",
  async (wait, typed) => {
    const h = await restoredSendFixture(typed);
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    await h.tab.setDraft("Other tab draft");
    const check = deferred<void>();
    const beforeSend = vi.fn(() => check.promise);
    if (wait === "beforeSend") h.cfg.beforeSend = beforeSend;
    else {
      stagedSend.pause = check.promise;
      stagedSend.called = 0;
    }
    const file = {
      name: "proof.txt",
      mediaType: "text/plain",
      data: new TextEncoder().encode("file bytes"),
    };
    const sending = h.client.send(wait === "files" ? [file] : undefined);
    const release = deferred<void>();
    let entered = false;
    const port = h.cfg.storage!;
    const cas = port.compareAndSet!;
    port.compareAndSet = async (at, expected, value) => {
      if (!entered && at.endsWith('"conversation-a"]')) {
        entered = true;
        await release.promise;
      }
      return cas(at, expected, value);
    };
    let switching: ReturnType<WaypointClient["switchConversation"]> | undefined;
    try {
      await vi.waitFor(() =>
        expect(
          wait === "files" ? stagedSend.called : beforeSend.mock.calls.length,
        ).toBe(1),
      );
      h.fail(false);
      switching = h.client.switchConversation("conversation-b");
      await vi.waitFor(() => expect(entered).toBe(true));
      check.resolve();
      expect(await sending).toBe(true);
      expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
      release.resolve();
      await switching;
      await h.client.switchConversation("conversation-a");
      await flush();
      stagedSend.pause = undefined;
      await verifyRestoredDelivery(h, wait === "files");
    } finally {
      check.resolve();
      release.resolve();
      stagedSend.pause = undefined;
      await Promise.allSettled([sending, switching]);
    }
  },
);

it.each([
  "after-switch",
  "return-write",
  "return-hydrate",
  "no-discard",
  "refused",
  "changed",
  "late-discard",
] as const)(
  "an accepted restored send preserves discard ownership during %s",
  async (mode) => {
    const h = await restoredSendFixture(
      false,
      mode === "no-discard" || mode === "late-discard" ? "none" : "same",
    );
    await h.client.switchConversation("conversation-b");
    const returning =
      mode === "return-write" ||
      mode === "return-hydrate" ||
      mode === "refused" ||
      mode === "late-discard";
    if (!returning) await h.client.switchConversation("conversation-a");
    const check = deferred<false | void>();
    const beforeSend = vi.fn(() => check.promise);
    h.cfg.beforeSend = beforeSend;
    const release = deferred<void>();
    let entered = false;
    const port = h.cfg.storage!;
    const cas = port.compareAndSet!;
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    if (mode === "return-hydrate") {
      h.get.mockImplementation(async (at) => {
        const raw = await h.memory.get(at);
        if (at === key && !entered) {
          entered = true;
          await release.promise;
        }
        return raw;
      });
      await h.tab.setDraft("Other tab draft");
    } else {
      if (returning) {
        let changed = false;
        h.get.mockImplementation(async (at) => {
          const raw = await h.memory.get(at);
          if (at === key && !changed) {
            changed = true;
            await h.tab.setDraft("Other tab draft");
          }
          return raw;
        });
      } else await h.tab.setDraft("Other tab draft");
      port.compareAndSet = async (at, expected, value) => {
        if (at === key && !entered) {
          entered = true;
          await release.promise;
        }
        return cas(at, expected, value);
      };
    }
    if (returning) {
      const deliver = h.cfg.transport.send;
      let first = true;
      h.cfg.transport.send = async (...args: Parameters<typeof deliver>) => {
        if (first) {
          first = false;
          throw { code: "refused", id: "send-refused" };
        }
        return deliver(...args);
      };
    }
    h.fail(false);
    let sending: Promise<boolean> | undefined;
    let discarding: Promise<void> | undefined;
    const switching = h.client.switchConversation(
      returning ? "conversation-a" : "conversation-b",
    );
    try {
      await vi.waitFor(() => expect(entered).toBe(true));
      sending = h.client.send();
      await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
      if (mode === "late-discard")
        discarding = h.client.discardRestored(h.original.id);
      if (returning || mode === "changed") {
        release.resolve();
        await switching;
        await discarding;
      }
      check.resolve(mode === "refused" ? false : undefined);
      expect(await sending).toBe(mode !== "refused" && mode !== "changed");
      release.resolve();
      await switching;
      if (!returning) await h.client.switchConversation("conversation-a");
      await flush();
      if (mode === "refused" || mode === "changed") {
        const snap = await h.reload();
        expect(restoredSourceCopies(snap)).toBe(1);
        expect(snap.restored.some((item) => item.id === h.original.id)).toBe(
          true,
        );
        expect(
          snap.pending.some((row) => row.content.includes(restoredSource)),
        ).toBe(false);
        expect(h.delivered).toHaveLength(0);
      } else {
        if (returning)
          await vi.waitFor(() =>
            expect(h.client.getSnapshot().sending).toBe(false),
          );
        if (h.delivered.length === 0)
          await verifyRestoredDelivery(h, false, mode === "no-discard");
        else {
          const snap = await h.reload();
          expect(restoredSourceCopies(snap)).toBe(1);
          expect(snap.restored.some((item) => item.id === h.original.id)).toBe(
            false,
          );
          expect(h.delivered).toHaveLength(1);
        }
      }
    } finally {
      check.resolve();
      release.resolve();
      await Promise.allSettled([sending, switching, discarding]);
    }
  },
);

it.each(
  (["beforeSend", "files"] as const).flatMap((wait) =>
    [false, true].flatMap((typed) =>
      (["same", "other"] as const).map(
        (discard) => [wait, typed, discard] as const,
      ),
    ),
  ),
)(
  "a cancelled %s send with typing %s respects a %s discard",
  async (wait, typed, discard) => {
    const h = await restoredSendFixture(typed, discard);
    const check = deferred<void>();
    const beforeSend = vi.fn(() => check.promise);
    if (wait === "beforeSend") h.cfg.beforeSend = beforeSend;
    else {
      stagedSend.pause = check.promise;
      stagedSend.called = 0;
    }
    const sending = h.client.send(
      wait === "files"
        ? [
            {
              name: "proof.txt",
              mediaType: "text/plain",
              data: new Uint8Array([1]),
            },
          ]
        : undefined,
    );
    try {
      await vi.waitFor(() =>
        expect(
          wait === "files" ? stagedSend.called : beforeSend.mock.calls.length,
        ).toBe(1),
      );
      await h.client.switchConversation("conversation-b");
      await h.tab.setDraft("Other tab draft");
      h.fail(false);
      await h.client.switchConversation("conversation-a");
      check.resolve();
      expect(await sending).toBe(false);
      const snap = await h.reload();
      expect(restoredSourceCopies(snap)).toBe(1);
      expect(snap.restored.some((item) => item.id === h.separate.id)).toBe(
        discard !== "other",
      );
      expect(h.delivered).toHaveLength(0);
    } finally {
      check.resolve();
      stagedSend.pause = undefined;
      await sending;
    }
  },
);

it.each(["during-write", "after-write"] as const)(
  "late form acceptance during %s repeats a discard made after Send in a newer carried visit",
  async (mode) => {
    const session = createFormSession({
      fields: [{ name: "title", label: "Title", tier: "low", value: "Value" }],
      ids: () => "accepted-form-request",
    });
    const h = await restoredSendFixture(false, "none", session);
    h.read.mockImplementation(async (id) => ({
      ...h.conversation(id),
      mode: "form-fill" as const,
    }));
    await h.client.refresh();
    const acceptance = deferred<void>();
    const formSend = vi.fn(
      async (request: Parameters<ClientConfig["transport"]["send"]>[0]) => {
        await acceptance.promise;
        return { id: request.clientReplyId };
      },
    );
    h.cfg.transport.send = formSend;
    const sending = h.client.send();
    void sending.catch(() => {});
    const release = deferred<void>();
    let switching: ReturnType<WaypointClient["switchConversation"]> | undefined;
    try {
      await vi.waitFor(() => expect(formSend).toHaveBeenCalledOnce());
      const request = formSend.mock.calls[0]![0];
      expect(request.kind).toBe("form-fill");
      if (request.kind === "form-fill")
        expect(request.request.text).toBe(restoredSource);
      await h.client.discardRestored(h.original.id);
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
      await h.tab.setDraft("Other tab draft");
      const port = h.cfg.storage!;
      const cas = port.compareAndSet!;
      let entered = false;
      port.compareAndSet = async (at, expected, value) => {
        if (!entered && at.endsWith('"conversation-a"]')) {
          entered = true;
          await release.promise;
        }
        return cas(at, expected, value);
      };
      h.fail(false);
      switching = h.client.switchConversation("conversation-b");
      await vi.waitFor(() => expect(entered).toBe(true));
      if (mode === "after-write") {
        release.resolve();
        await switching;
      }
      acceptance.resolve();
      expect(await sending).toBe(true);
      if (mode === "during-write") {
        await vi.waitFor(() => expect(h.client.getSnapshot().draft).toBe(""));
        release.resolve();
        await switching;
      }
      await flush(30);
      const snap = await h.reload();
      expect(restoredSourceCopies(snap)).toBe(0);
      expect(snap.draft).toBe("Other tab draft");
      expect(formSend).toHaveBeenCalledOnce();
    } finally {
      acceptance.resolve();
      release.resolve();
      await Promise.allSettled([sending, switching]);
    }
  },
);

it("form acceptance preserves restored text edited and discarded only after Send", async () => {
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "Value" }],
    ids: () => "later-edit-form",
  });
  const h = await restoredSendFixture(false, "none", session);
  h.read.mockImplementation(async (id) => ({
    ...h.conversation(id),
    mode: "form-fill" as const,
  }));
  await h.client.refresh();
  const acceptance = deferred<void>();
  const formSend = vi.fn(
    async (request: Parameters<ClientConfig["transport"]["send"]>[0]) => {
      await acceptance.promise;
      return { id: request.clientReplyId };
    },
  );
  h.cfg.transport.send = formSend;
  const sending = h.client.send();
  void sending.catch(() => {});
  try {
    await vi.waitFor(() => expect(formSend).toHaveBeenCalledOnce());
    const request = formSend.mock.calls[0]![0];
    expect(request.kind).toBe("form-fill");
    if (request.kind === "form-fill")
      expect(request.request.text).toBe(restoredSource);
    await h.client.editRestored(h.separate.id);
    await h.client.discardRestored(h.separate.id);
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    await h.tab.setDraft("Other tab draft");
    h.fail(false);
    acceptance.resolve();
    expect(await sending).toBe(true);
    await flush(30);
    const snap = await h.reload();
    expect(storedCopies(snap, separateSource)).toBe(1);
    expect(snap.restored.some((item) => item.id === h.separate.id)).toBe(true);
    expect(snap.draft).toBe("Other tab draft");
    expect(formSend).toHaveBeenCalledOnce();
  } finally {
    acceptance.resolve();
    await sending;
  }
});

it.each(["refused", "unanswered"] as const)(
  "a %s form does not replay a captured edit's later discard",
  async (mode) => {
    const session = createFormSession({
      fields: [{ name: "title", label: "Title", tier: "low", value: "Value" }],
      ids: () => "unaccepted-form",
    });
    const h = await restoredSendFixture(false, "none", session);
    h.read.mockImplementation(async (id) => ({
      ...h.conversation(id),
      mode: "form-fill" as const,
    }));
    await h.client.refresh();
    const response = deferred<void>();
    let answered = false;
    const formSend = vi.fn(async () => {
      await response.promise;
      answered = true;
      throw { code: "refused", id: "form-refused" };
    });
    h.cfg.transport.send = formSend;
    const sending = h.client.send();
    void sending.catch(() => {});
    try {
      await vi.waitFor(() => expect(formSend).toHaveBeenCalledOnce());
      await h.client.discardRestored(h.original.id);
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
      await h.tab.setDraft("Other tab draft");
      h.fail(false);
      await h.client.switchConversation("conversation-b");
      if (mode === "refused") {
        response.resolve();
        await sending;
        await flush();
      }
      expect(answered).toBe(mode === "refused");
      const snap = await h.reload();
      expect(restoredSourceCopies(snap)).toBe(1);
      expect(snap.restored.some((item) => item.id === h.original.id)).toBe(
        true,
      );
      expect(
        snap.pending.some((row) => row.content.includes(restoredSource)),
      ).toBe(false);
      expect(h.delivered).toHaveLength(0);
    } finally {
      response.resolve();
      await sending;
    }
  },
);

it.each(["captured", "later"] as const)(
  "a %s restored edit survives a waiting message cancelled by navigation",
  async (kind) => {
    const h = await restoredSendFixture(false, "none");
    const check = deferred<void>();
    const beforeSend = vi.fn(() => check.promise);
    h.cfg.beforeSend = beforeSend;
    const sending = h.client.send();
    const target = kind === "captured" ? h.original : h.separate;
    try {
      await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
      if (kind === "later") await h.client.editRestored(target.id);
      await h.client.discardRestored(target.id);
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
      await h.tab.setDraft("Other tab draft");
      h.fail(false);
      await h.client.switchConversation("conversation-b");
      check.resolve();
      expect(await sending).toBe(false);
      const snap = await h.reload();
      expect(storedCopies(snap, target.content)).toBe(1);
      expect(snap.restored.some((item) => item.id === target.id)).toBe(true);
      expect(h.delivered).toHaveLength(0);
    } finally {
      check.resolve();
      await sending;
    }
  },
);

it("a discard made after its restored edit was dropped lands without a captured edit", async () => {
  const h = await restoredSendFixture(false, "none");
  await h.client.switchConversation("conversation-b");
  await h.tab.setDraft("Other tab draft");
  h.fail(false);
  await h.client.switchConversation("conversation-a");
  expect(
    h.client.getSnapshot().restored.some((item) => item.id === h.original.id),
  ).toBe(true);
  await h.client.discardRestored(h.original.id);
  expect(storedCopies(await h.reload(), restoredSource)).toBe(0);
});

async function refusedRestoredText(
  session?: ReturnType<typeof createFormSession>,
) {
  const h = await durableAcceptance(session);
  h.host.mockRejectedValueOnce({ code: "refused", id: "send-refused" });
  await h.client.setDraft(restoredSource);
  expect(await h.client.send()).toBe(true);
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
  );
  await h.client.withdraw(h.client.getSnapshot().pending[0]!.id);
  const original = h.client.getSnapshot().restored[0]!;
  const tab = createWaypointClient(
    config({ storage: h.memory, platform: h.cfg.platform }),
  );
  clients.push(tab);
  await tab.ready;
  return { ...h, original, tab };
}

it.each(["once", "again", "committed"] as const)(
  "a discard during a held return cannot erase its dropped unsaved restored edit with another restoration %s",
  async (kind) => {
    const again = kind !== "once";
    const h = await refusedRestoredText();
    h.fail(true);
    await h.client.editRestored(h.original.id);
    await h.client.switchConversation("conversation-b");
    await h.tab.setDraft("Other tab draft");
    const release = deferred<void>();
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    let held = false;
    h.get.mockImplementation(async (at) => {
      if (at === key && !held) {
        held = true;
        await release.promise;
      }
      return h.memory.get(at);
    });
    if (!again) h.fail(false);
    const returning = h.client.switchConversation("conversation-a");
    try {
      await vi.waitFor(() => expect(held).toBe(true));
      if (kind === "committed") {
        const port = h.cfg.storage!;
        const cas = port.compareAndSet!;
        let lose = true;
        port.compareAndSet = async (at, expected, value) => {
          const committed = await cas(at, expected, value);
          if (committed && lose) {
            lose = false;
            throw new Error("Acknowledgement lost after commit");
          }
          return committed;
        };
        h.fail(false);
      }
      if (again) await h.client.editRestored(h.original.id);
      if (kind === "committed") h.fail(true);
      await h.client.discardRestored(h.original.id);
      if (kind === "committed") {
        await h.client.switchConversation("conversation-b");
        release.resolve();
        await returning;
        await h.tab.setDraft(
          (await h.stored()).draft + " with another addition",
        );
      }
      h.fail(false);
      release.resolve();
      await returning;
      if (kind === "committed")
        await h.client.switchConversation("conversation-a");
      const fresh = await h.reload();
      expect(restoredSourceCopies(fresh)).toBe(1);
      expect(fresh.draft.includes(restoredSource)).toBe(again);
      expect(fresh.restored.some((item) => item.id === h.original.id)).toBe(
        !again,
      );
    } finally {
      release.resolve();
      await returning;
    }
  },
);

it.each(["extends", "replaces"] as const)(
  "a committed restored edit with a lost acknowledgement stays committed when another tab %s the draft",
  async (kind) => {
    const h = await refusedRestoredText();
    const port = h.cfg.storage!;
    const cas = port.compareAndSet!;
    let lose = true;
    port.compareAndSet = async (at, expected, value) => {
      const committed = await cas(at, expected, value);
      if (committed && lose) {
        lose = false;
        throw new Error("Acknowledgement lost after commit");
      }
      return committed;
    };
    await h.client.editRestored(h.original.id);
    expect((await h.stored()).draft).toBe(restoredSource);
    expect(h.client.getSnapshot().problem?.id).toBe("storage-write");
    h.fail(true);
    await h.client.discardRestored(h.original.id);
    await h.client.switchConversation("conversation-b");
    const foreign =
      kind === "extends"
        ? restoredSource + " with another tab's addition"
        : "Other tab replacement";
    await h.tab.setDraft(foreign);
    h.fail(false);
    await h.client.switchConversation("conversation-a");
    const fresh = await h.reload();
    expect(fresh.draft).toBe(foreign);
    expect(fresh.restored.some((item) => item.id === h.original.id)).toBe(
      false,
    );
    expect(restoredSourceCopies(fresh)).toBe(kind === "extends" ? 1 : 0);
  },
);

it("restoring the same item again after form Send keeps exactly that unsent item", async () => {
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "Value" }],
    ids: () => "second-restoration-form",
  });
  const h = await refusedRestoredText(session);
  h.read.mockImplementation(async (id) => ({
    ...h.conversation(id),
    mode: "form-fill" as const,
  }));
  await h.client.refresh();
  h.fail(true);
  await h.client.editRestored(h.original.id);
  const accepted = deferred<void>();
  const send = vi.fn(
    async (request: Parameters<ClientConfig["transport"]["send"]>[0]) => {
      await accepted.promise;
      return { id: request.clientReplyId };
    },
  );
  h.cfg.transport.send = send;
  const sending = h.client.send();
  void sending.catch(() => {});
  try {
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    const request = send.mock.calls[0]![0];
    expect(request.kind).toBe("form-fill");
    if (request.kind === "form-fill")
      expect(request.request.text).toBe(restoredSource);
    await h.client.switchConversation("conversation-b");
    await h.tab.setDraft("Other tab draft");
    await h.client.switchConversation("conversation-a");
    await h.client.editRestored(h.original.id);
    await h.client.discardRestored(h.original.id);
    await h.client.switchConversation("conversation-b");
    await h.tab.setDraft("Other tab replacement");
    h.fail(false);
    await h.client.switchConversation("conversation-a");
    accepted.resolve();
    expect(await sending).toBe(true);
    await flush(30);
    const fresh = await h.reload();
    expect(
      fresh.restored.filter((item) => item.id === h.original.id),
    ).toHaveLength(1);
    expect(storedCopies(fresh, restoredSource)).toBe(1);
    expect(send).toHaveBeenCalledOnce();
  } finally {
    accepted.resolve();
    await sending;
  }
});
