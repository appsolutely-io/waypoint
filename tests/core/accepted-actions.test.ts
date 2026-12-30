import { afterEach, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  createMemoryStorage,
  type ClientConfig,
  type MessageVersionPort,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import type {
  Conversation,
  ManifestEntry,
  PlanRecord,
} from "../../src/protocol/generated";
import { createFormSession } from "../../src/core/form-session";
import { editProblems } from "../../src/core/client-visit";
import { config, deferred, flush } from "../support/client";
import { memoryStorage } from "../support/storage";
import samples from "../protocol/samples.json";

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
    refuse(error: unknown = { code: "refused", id: "old-action" }) {
      held.reject(error);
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

it.each(["lands", "is overtaken"] as const)(
  "keeps a confirmation refusal within its visit when a switch %s",
  async (ending) => {
    const write = deferred<void>();
    let holding = false;
    const save = vi.fn(async () => {
      if (holding) await write.promise;
    });
    const h = harness("confirm", undefined, false, memoryStorage(save).storage);
    const flow = vi
      .fn()
      .mockResolvedValueOnce({ conversationId: "conversation-b" });
    h.cfg.flowSource = {
      list: async () => [],
      setFavourite: async () => {},
      run: flow,
    };
    await h.client.ready;
    const plan = structuredClone(samples.PlanRecord) as PlanRecord;
    plan.state = "awaiting-confirmation";
    h.client.setPlan(plan);
    const pressed = h.client.confirmPlan();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    save.mockClear();
    holding = true;
    const drafted = h.client.setDraft("Wait for storage");
    const switching = h.client.runFlow("leave", {});
    const refusal = { code: "refused", confirmation: { reason: "expired" } };
    try {
      await vi.waitFor(() => expect(save).toHaveBeenCalled());
      await vi.waitFor(() => expect(flow).toHaveBeenCalledOnce());
      await flush();
      expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
      if (ending === "is overtaken") {
        await h.client.runFlow("stay", {});
        expect(flow).toHaveBeenCalledTimes(2);
        h.refuse(refusal);
        await vi.waitFor(() =>
          expect(h.client.getSnapshot().problem).toMatchObject(refusal),
        );
        write.resolve();
        await Promise.all([switching, pressed]);
        const { problem, confirmationRefusal } = h.client.getSnapshot();
        expect(confirmationRefusal).toEqual({
          token: samples.PlanRecord.confirmation.token,
          problemId: problem?.id,
        });
        expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
      } else {
        write.resolve();
        await switching;
        expect(h.client.getSnapshot().conversationId).toBe("conversation-b");
        h.refuse(refusal);
        await pressed;
        await flush();
        expect(h.client.getSnapshot().problem).toBeNull();
        expect(h.client.getSnapshot().confirmationRefusal).toBeUndefined();
        await h.client.switchConversation("conversation-a");
        expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
        expect(h.client.getSnapshot().problem).toBeNull();
        expect(h.client.getSnapshot().confirmationRefusal).toBeUndefined();
      }
    } finally {
      write.resolve();
      h.refuse(refusal);
      await Promise.all([drafted, switching, pressed]);
    }
  },
);

it.each(["stopped", "still open"] as const)(
  "keeps the newer confirmation refusal when the older plan is %s",
  async (olderPlan) => {
    const cfg = config();
    const firstSend = deferred<void>();
    const secondSend = deferred<void>();
    const firstRead = deferred<void>();
    const secondRead = deferred<void>();
    const send = vi
      .fn<ClientConfig["transport"]["send"]>()
      .mockImplementationOnce(async (reply) => {
        await firstSend.promise;
        return { id: reply.clientReplyId };
      })
      .mockImplementationOnce(async (reply) => {
        await secondSend.promise;
        return { id: reply.clientReplyId };
      });
    const read = vi.fn(cfg.transport.read);
    const client = createWaypointClient({
      ...cfg,
      transport: { ...cfg.transport, send, read },
    });
    clients.push(client);
    await client.ready;
    await flush();

    const planA = structuredClone(samples.PlanRecord) as PlanRecord;
    planA.state = "awaiting-confirmation";
    const planId = "plan-b";
    const token = "token-b";
    const planB = {
      ...planA,
      id: planId,
      plan: { ...planA.plan, id: planId },
      confirmation: { ...samples.PlanRecord.confirmation, planId, token },
    };
    client.setPlan(planA);
    const older = client.confirmPlan();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    if (olderPlan === "stopped") client.stopPlan(planA.id);
    client.setPlan(planB);
    const newer = client.confirmPlan();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    const [reply] = send.mock.calls[1]!;
    expect(reply).toMatchObject({ kind: "confirm", planId });

    read.mockClear();
    read
      .mockImplementationOnce(async (...args) => {
        await firstRead.promise;
        return cfg.transport.read(...args);
      })
      .mockImplementationOnce(async (...args) => {
        await secondRead.promise;
        return cfg.transport.read(...args);
      });
    const refusal = { code: "refused", confirmation: { reason: "expired" } };
    firstSend.reject(refusal);
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    secondSend.reject(refusal);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    if (olderPlan === "stopped") {
      firstRead.resolve();
      await flush();
      secondRead.resolve();
    } else {
      secondRead.resolve();
      await newer;
      firstRead.resolve();
    }
    await Promise.all([older, newer]);

    const { problem, confirmationRefusal } = client.getSnapshot();
    expect(problem).toMatchObject({ ...refusal, id: reply.clientReplyId });
    expect(confirmationRefusal).toEqual({ token, problemId: problem!.id });
    if (olderPlan === "still open") {
      client.report({ code: "retryable", id: reply.clientReplyId });
      expect(client.getSnapshot().confirmationRefusal).toEqual(
        confirmationRefusal,
      );
      client.report({ code: "retryable", id: "another-problem" });
      expect(client.getSnapshot().confirmationRefusal).toEqual(
        confirmationRefusal,
      );
    }
  },
);

it.each(["accepted", "refused", "read failed", "switch lands during read"])(
  "settles a direct reply while navigation waits: %s",
  async (outcome) => {
    const write = deferred<void>();
    const read = deferred<Conversation>();
    let holding = false;
    const save = vi.fn(async () => {
      if (holding) await write.promise;
    });
    const h = harness("message", undefined, false, memoryStorage(save).storage);
    const flow = vi
      .fn()
      .mockResolvedValueOnce({ conversationId: "conversation-b" });
    h.cfg.flowSource = {
      list: async () => [],
      setFavourite: async () => {},
      run: flow,
    };
    await h.client.ready;
    save.mockClear();
    holding = true;
    const reply = h.client.replyOutcome({
      kind: "message",
      clientReplyId: "direct",
      clientMessageId: "direct",
      content: "Direct message",
    });
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    const drafted = h.client.setDraft("pending");
    const switching =
      outcome === "accepted"
        ? h.client.runFlow("first", {})
        : h.client.switchConversation("conversation-b");
    const diagnostic =
      outcome === "refused"
        ? vi.spyOn(console, "error").mockImplementation(() => {})
        : undefined;
    try {
      await vi.waitFor(() => expect(save).toHaveBeenCalled());
      if (outcome === "accepted") {
        await vi.waitFor(() => expect(flow).toHaveBeenCalledOnce());
        await flush();
        await h.client.runFlow("second", {});
        expect(flow).toHaveBeenCalledTimes(2);
      }
      const reads = h.read.mock.calls.length;
      if (outcome === "read failed")
        h.read.mockRejectedValueOnce(new Error("Read failed"));
      if (outcome === "switch lands during read")
        h.read.mockImplementationOnce(() => read.promise);
      if (outcome === "refused") h.refuse();
      else h.accept();
      await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 1));
      if (outcome === "switch lands during read") {
        write.resolve();
        await switching;
        await expect(reply).resolves.toEqual({ accepted: false });
        const destination = h.client.getSnapshot().conversation;
        read.resolve(h.conversation());
        await flush();
        expect(h.client.getSnapshot().conversation).toBe(destination);
      } else {
        if (outcome === "refused") {
          expect(h.client.getSnapshot().problem).toMatchObject({
            code: "refused",
            id: "direct",
          });
          expect(diagnostic?.mock.calls).toEqual([
            [
              "Waypoint transport.send failed",
              { code: "refused", id: "old-action" },
            ],
          ]);
          expect(h.client.getSnapshot().pending).toEqual([]);
        } else if (outcome === "read failed") {
          await expect(reply).resolves.toEqual({ accepted: true });
          expect(h.client.getSnapshot().problem?.id).toBe("conversation-read");
        } else {
          expect(
            h.client.getSnapshot().conversation?.messages[1]?.content,
          ).toBe("Accepted");
          write.resolve();
          await expect(reply).resolves.toEqual({ accepted: true });
          await switching;
          expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
        }
      }
      expect(h.host).toHaveBeenCalledOnce();
    } finally {
      diagnostic?.mockRestore();
      read.resolve(h.conversation());
      write.resolve();
      await Promise.all([drafted, switching, reply]);
    }
  },
);

it.each(["lands", "is overtaken"] as const)(
  "settles a reply agreement refusal before a switch %s",
  async (ending) => {
    const write = deferred<void>();
    const renewal = deferred<void>();
    const local = deferred<null>();
    const destination = "conversation-b";
    const load = vi.fn(() => local.promise);
    let holding = false;
    const save = vi.fn(async () => {
      if (holding) await write.promise;
    });
    const { storage } = memoryStorage(save);
    const h = harness("message", undefined, false, {
      ...storage,
      get: (key) =>
        key.includes(`"${destination}"`) && !load.mock.calls.length
          ? load()
          : storage.get(key),
    });
    const flow = vi.fn().mockResolvedValueOnce({ conversationId: destination });
    h.cfg.flowSource = {
      list: async () => [],
      setFavourite: async () => {},
      run: flow,
    };
    await h.client.ready;
    const negotiate = vi.fn(async () => {
      await renewal.promise;
      return { protocol: "1.1", capabilities: [], agreementId: "replacement" };
    });
    h.cfg.transport.negotiate = negotiate;
    save.mockClear();
    holding = true;
    const reply = h.client.replyOutcome({
      kind: "message",
      clientReplyId: "direct",
      clientMessageId: "direct",
      content: "Direct message",
    });
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    const drafted = h.client.setDraft("pending");
    const switching = h.client.runFlow("first", {});
    try {
      await vi.waitFor(() => expect(flow).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(save).toHaveBeenCalled());
      await flush();
      expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
      h.refuse({ code: "agreement-expired" });
      const problem = { code: "agreement-expired", id: "direct" };
      await expect(reply).resolves.toMatchObject({ accepted: false, problem });
      expect(h.client.getSnapshot().problem).toMatchObject(problem);
      expect(h.client.getSnapshot().pending).toEqual([]);
      expect(negotiate).toHaveBeenCalledOnce();

      if (ending === "lands") {
        write.resolve();
        await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
        expect(h.client.getSnapshot().problem).toBeNull();
      } else {
        await h.client.runFlow("second", {});
        expect(flow).toHaveBeenCalledTimes(2);
      }
      const shown = ending === "lands" ? destination : "conversation-a";
      renewal.resolve();
      await vi.waitFor(() =>
        expect(h.read).toHaveBeenLastCalledWith(
          shown,
          expect.objectContaining({ agreementId: "replacement" }),
        ),
      );
      write.resolve();
      local.resolve(null);
      await switching;
      expect(h.client.getSnapshot().conversation?.id).toBe(shown);
      if (ending === "lands") expect(h.client.getSnapshot().problem).toBeNull();
      expect(h.host).toHaveBeenCalledOnce();
    } finally {
      write.resolve();
      renewal.resolve();
      local.resolve(null);
      await Promise.all([drafted, switching, reply]);
    }
  },
);

it("does not read after an accepted tool reply if only its connection closed", async () => {
  const base = config();
  const waiting = deferred<void>();
  const renewal = deferred<{
    protocol: string;
    capabilities: string[];
    agreementId: string;
  }>();
  const answer = { protocol: "1.0", capabilities: [], agreementId: "original" };
  const renegotiate = vi.fn(() => renewal.promise);
  const read = vi.fn(base.transport.read);
  const send = vi.fn<typeof base.transport.send>(async (reply) => {
    await waiting.promise;
    return { id: reply.clientReplyId };
  });
  let event!: (input: TransportEvent) => void;
  const client = createWaypointClient({
    ...base,
    reads: {
      manifest: [samples.ManifestEntry as ManifestEntry],
      request: async () => ({ title: "Safe" }),
    },
    transport: {
      ...base.transport,
      negotiate: vi
        .fn<typeof base.transport.negotiate>()
        .mockResolvedValueOnce(answer)
        .mockImplementation(renegotiate),
      read,
      send,
      subscribe: (_id, listener) => {
        event = listener;
        return () => {};
      },
    },
  });
  clients.push(client);
  await client.ready;
  event({
    type: "frame",
    frame: {
      protocol: "1.0",
      sequence: 1,
      type: "tool.call",
      call: samples.ToolCall,
    },
  });
  try {
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0].kind).toBe("tool-result");
    read.mockRejectedValueOnce({ code: "agreement-expired" });
    await client.refresh();
    await vi.waitFor(() => expect(renegotiate).toHaveBeenCalledOnce());
    const reads = read.mock.calls.length;
    waiting.resolve();
    await flush();
    expect(client.getSnapshot().conversationId).toBe("conversation-a");
    expect(read).toHaveBeenCalledTimes(reads);
  } finally {
    waiting.resolve();
    renewal.resolve({ ...answer, agreementId: "replacement" });
  }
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

it.each(["edit", "select"] as const)(
  "gives a joined %s refusal only to the visit that heard it",
  async (action) => {
    const h = harness(action);
    const press = () =>
      action === "edit"
        ? h.client.editMessage("u", "Edited")
        : h.client.selectVersion("a", 2);
    const problems: string[] = [];
    const sent: string[] = [];
    const retry = deferred<void>();
    let reentered: ReturnType<typeof press> | undefined;
    h.client.on((event) => {
      if (event.type === "reply") sent.push(event.replyId);
      if (event.type === "problem") {
        problems.push(event.problemId);
        reentered ??= press();
      }
    });
    await h.client.ready;
    const original = press();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("other");
    await h.client.switchConversation("conversation-a");
    const reads = h.read.mock.calls.length;
    const one = press();
    const two = press();
    await flush();
    expect(h.host).toHaveBeenCalledOnce();
    h.host.mockImplementationOnce(() => retry.promise);
    const result = action === "edit" ? false : undefined;
    h.refuse();
    expect(await Promise.all([original, one, two])).toEqual([
      result,
      result,
      result,
    ]);
    const problem = h.client.getSnapshot().problem;
    expect(problem).toMatchObject({ code: "refused" });
    expect(problems).toEqual([problem?.id]);
    expect(h.read).toHaveBeenCalledTimes(reads);
    if (action === "edit") {
      expect(editProblems.get(original)).toBeUndefined();
      expect(editProblems.get(one)).toBe(problem);
      expect(editProblems.get(two)).toBe(problem);
    }
    expect(reentered).toBeDefined();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledTimes(2));
    expect(sent).toEqual([problem?.id, problem?.id]);
    retry.resolve();
    await reentered;
  },
);

it.each(["edit", "select"] as const)(
  "logs one %s refusal for live participants and none after they leave",
  async (action) => {
    for (const participation of ["origin", "joined", "left"] as const) {
      const h = harness(action);
      const diagnostic = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      try {
        await h.client.ready;
        const original = h.run();
        await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
        if (participation !== "origin") {
          await h.client.switchConversation("other");
          await h.client.switchConversation("conversation-a");
        }
        const calls = [original];
        if (participation === "joined") calls.push(h.run(), h.run());
        await flush();
        expect(h.host).toHaveBeenCalledOnce();
        const refusal = { code: "refused" };
        h.refuse(refusal);
        await Promise.all(calls);
        expect(diagnostic.mock.calls).toEqual(
          participation === "left"
            ? []
            : [[`Waypoint versions.${action} failed`, refusal]],
        );
      } finally {
        diagnostic.mockRestore();
      }
    }
  },
);

it.each(["edit", "select"] as const)(
  "does not call the %s port if a reply observer disposes the client",
  async (action) => {
    const h = harness(action);
    await h.client.ready;
    h.client.on((event) => {
      if (event.type === "reply") h.client.dispose();
    });
    const result = action === "edit" ? false : undefined;
    const attempt = h.run();
    await flush();
    h.accept();
    expect(h.host).not.toHaveBeenCalled();
    await expect(attempt).resolves.toBe(result);
  },
);

it.each([
  ["edit", false],
  ["select", false],
  ["edit", true],
  ["select", true],
] as const)(
  "settles an old %s after another revisit (joined again: %s)",
  async (action, joinsAgain) => {
    const h = harness(action);
    await h.client.ready;
    const original = h.run();
    await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
    await h.client.switchConversation("other");
    await h.client.switchConversation("conversation-a");
    const joined = h.run();
    await flush();
    await h.client.switchConversation("other");
    await h.client.switchConversation("conversation-a");
    const latest = joinsAgain ? h.run() : undefined;
    await flush();
    h.refuse(new Error("Reply lost"));
    const result = action === "edit" ? false : undefined;
    expect(await Promise.all([original, joined])).toEqual([result, result]);
    if (latest) {
      await expect(latest).resolves.toBe(result);
      const problem = h.client.getSnapshot().problem;
      expect(problem).toMatchObject({ code: "in-doubt" });
      if (action === "edit") {
        expect(editProblems.get(original)).toBeUndefined();
        expect(editProblems.get(joined)).toBeUndefined();
        expect(editProblems.get(latest)).toBe(problem);
      }
    } else expect(h.client.getSnapshot().problem).toBeNull();
    expect(h.host).toHaveBeenCalledOnce();
  },
);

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

it("a refresh started inside the read port owns the trailing hint", async () => {
  const h = harness("edit");
  await h.client.ready;
  const first = deferred<Conversation>();
  const newest = deferred<Conversation>();
  const reads = h.read.mock.calls.length;
  let inner: ReturnType<WaypointClient["refresh"]> | undefined;
  h.read
    .mockImplementationOnce(() => {
      inner = h.client.refresh();
      return first.promise;
    })
    .mockImplementationOnce(() => newest.promise);
  const outer = h.client.refresh();
  try {
    expect(inner).toBeDefined();
    h.invalidate();
    first.resolve(h.conversation());
    await flush();
    expect(h.read).toHaveBeenCalledTimes(reads + 2);
    newest.resolve(h.conversation());
    await outer;
    await vi.waitFor(() => expect(h.read).toHaveBeenCalledTimes(reads + 3));
  } finally {
    first.resolve(h.conversation());
    newest.resolve(h.conversation());
    await Promise.all([outer, inner]);
  }
});

it("an older hydration cannot release the new visit's first read", async () => {
  const other = deferred<null>();
  const returning = deferred<null>();
  let back = false;
  const getOther = vi
    .fn<() => Promise<null>>()
    .mockImplementationOnce(() => other.promise)
    .mockResolvedValue(null);
  const getReturning = vi
    .fn<() => Promise<null>>()
    .mockImplementationOnce(() => returning.promise)
    .mockResolvedValue(null);
  const h = harness("edit", undefined, false, {
    ...memoryStorage().storage,
    get: (key) =>
      key.includes('"other"') ? getOther() : back ? getReturning() : null,
  });
  await h.client.ready;
  const edited = h.run();
  await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
  const leaving = h.client.switchConversation("other");
  await vi.waitFor(() => expect(getOther).toHaveBeenCalledOnce());
  back = true;
  const comingBack = h.client.switchConversation("conversation-a");
  try {
    await vi.waitFor(() => expect(getReturning).toHaveBeenCalledOnce());
    other.resolve(null);
    expect((await leaving).kind).toBe("superseded");
    const reads = h.read.mock.calls.length;
    h.accept();
    await expect(edited).resolves.toBe(true);
    await flush();
    expect(h.read).toHaveBeenCalledTimes(reads);
    returning.resolve(null);
    expect((await comingBack).kind).toBe("loaded");
    expect(h.read).toHaveBeenCalledTimes(reads + 1);
    expect(h.client.getSnapshot().conversation?.messages[0]?.content).toBe(
      "Edited",
    );
  } finally {
    other.resolve(null);
    returning.resolve(null);
    h.accept();
    await Promise.all([leaving, comingBack, edited]);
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

it.each(["withdraw", "dismiss"] as const)(
  "a failed %s after navigation releases its inactive outbox",
  async (kind) => {
    const records = new Map<string, string>();
    const storage: NonNullable<ClientConfig["storage"]> = {
      get: async (key) => records.get(key) ?? null,
      set: async (key, value) => {
        records.set(key, value);
      },
      remove: async (key) => {
        records.delete(key);
      },
    };
    const h = harness("edit", undefined, false, storage);
    h.host.mockRejectedValue({ code: "refused", id: "send-refused" });
    await h.client.ready;
    await h.client.setDraft("Pending text that was deleted elsewhere");
    expect(await h.client.send()).toBe(true);
    await vi.waitFor(() => {
      expect(h.client.getSnapshot().pending[0]?.failure?.code).toBe("refused");
      expect(h.client.getSnapshot().sending).toBe(false);
    });
    await flush();
    const row = h.client.getSnapshot().pending[0]!;
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    const gate = deferred<void>();
    const get = storage.get;
    let reads = 0;
    let failing = true;
    storage.get = async (at) => {
      if (at === key && failing) {
        if (++reads === 1) await gate.promise;
        else throw new Error("Storage unavailable after navigation");
      }
      return get(at);
    };
    const leaving = h.client.switchConversation("conversation-b");
    let removing: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(reads).toBe(1));
      removing =
        kind === "withdraw"
          ? h.client.withdraw(row.id)
          : h.client.dismiss(row.id);
      await flush();
      gate.resolve();
      await leaving;
      await removing;
      expect(reads).toBeGreaterThan(1);
      failing = false;
      records.delete(key);
      await h.client.switchConversation("conversation-a");
      expect(h.client.getSnapshot().pending).toEqual([]);
      expect(h.client.getSnapshot().restored).toEqual([]);
      expect(h.client.getSnapshot().draft).toBe("");
      expect(records.get(key)?.includes(row.content) ?? false).toBe(false);
    } finally {
      gate.resolve();
      await Promise.allSettled([leaving, removing]);
    }
  },
);

it.each([false, true])(
  "retires settled version ids after accepted regenerate with navigation %s",
  async (navigate) => {
    const h = harness("recover");
    const select = vi.fn(
      async (
        _input: Parameters<NonNullable<ClientConfig["versions"]>["select"]>[0],
      ) => {},
    );
    select.mockRejectedValueOnce({
      code: "unavailable",
      id: "selection-unknown",
    });
    h.cfg.versions!.select = select;
    await h.client.ready;
    await h.client.selectVersion("a", 2);
    expect(select).toHaveBeenCalledOnce();
    const firstId = select.mock.calls[0]![0].clientReplyId;
    const recovering = h.run();
    try {
      await vi.waitFor(() => expect(h.host).toHaveBeenCalledOnce());
      if (navigate) {
        await h.client.switchConversation("conversation-b");
        await h.client.switchConversation("conversation-a");
      }
      h.accept();
      await recovering;
      await flush();
      await h.client.selectVersion("a", 2);
      expect(select).toHaveBeenCalledTimes(2);
      expect(select.mock.calls[1]![0].clientReplyId).not.toBe(firstId);
    } finally {
      h.accept();
      await recovering;
    }
  },
);

type RecoveryResult = Awaited<
  ReturnType<NonNullable<ClientConfig["replies"]>["recover"]>
>;
const recoveryOrders = (["accepted", "refused", "unknown"] as const).flatMap(
  (outcome) =>
    (["here", "away", "returned"] as const).flatMap((visit) =>
      (
        ["none", "in-flight", "settled-before", "settled-after"] as const
      ).flatMap((second) =>
        [false, true].flatMap((episode) =>
          [false, true].map((numbered) => ({
            outcome,
            visit,
            second,
            episode,
            numbered,
          })),
        ),
      ),
    ),
);
it.each(recoveryOrders)(
  "recovery replay ownership: $outcome/$visit/$second/episode=$episode/numbered=$numbered",
  async ({ outcome, visit, second, episode, numbered }) => {
    const h = harness("recover");
    h.read.mockImplementation(async (id) => {
      const value = h.conversation(id);
      return {
        ...value,
        replyStatus: episode ? "failed" : undefined,
        replyFailure: episode ? value.replyFailure : undefined,
        messages: value.messages.map((message) => ({
          ...message,
          status: "completed" as const,
          versionIndex: numbered ? 1 : undefined,
          versionCount: numbered ? 3 : undefined,
        })),
      };
    });
    const attempts: {
      input: { clientReplyId: string };
      held: ReturnType<typeof deferred<RecoveryResult>>;
    }[] = [];
    const host = vi.fn((input: { clientReplyId: string }) => {
      const held = deferred<RecoveryResult>();
      attempts.push({ input, held });
      return held.promise;
    });
    h.cfg.replies = { recover: host };
    h.cfg.versions = {
      ...h.cfg.versions!,
      // The declared result is void; a host may still answer with a refusal.
      regenerate: host as MessageVersionPort["regenerate"],
    };
    const calls: Promise<void>[] = [];
    const press = async () => {
      const count = attempts.length;
      const done = h.client.regenerate("a");
      calls.push(done);
      await vi.waitFor(() => expect(attempts).toHaveLength(count + 1));
      return { done, request: attempts[count]! };
    };
    const revisit = async () => {
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
    };
    const refuse = (request: (typeof attempts)[number]) =>
      request.held.resolve({
        accepted: false,
        problem: { code: "refused", id: "recovery-refused" },
      });
    const checkId = (id: string, reference: string, retained: boolean) => {
      if (retained) expect(id).toBe(reference);
      else expect(id).not.toBe(reference);
    };
    await h.client.ready;
    try {
      const first = await press();
      const original = first.request.input.clientReplyId;
      let reference = original;
      let retained =
        outcome === "unknown" || (outcome === "accepted" && episode);
      let late: (typeof attempts)[number] | undefined;
      if (visit === "here") {
        if (second !== "none") {
          const joined = h.client.regenerate("a");
          expect(joined).toBe(first.done);
          expect(attempts).toHaveLength(1);
        }
      } else {
        if (second === "none") {
          await h.client.switchConversation("conversation-b");
          if (visit === "returned")
            await h.client.switchConversation("conversation-a");
        } else {
          await revisit();
          const next = await press();
          late = next.request;
          expect(late.input.clientReplyId).toBe(original);
          if (second === "settled-before") {
            refuse(late);
            await next.done;
            const newer = await press();
            reference = newer.request.input.clientReplyId;
            expect(reference).not.toBe(original);
            retained = true;
          }
          if (second !== "settled-before") retained = true;
          if (visit === "away")
            await h.client.switchConversation("conversation-b");
        }
      }
      if (outcome === "refused") refuse(first.request);
      else if (outcome === "unknown")
        first.request.held.reject({
          code: "unavailable",
          id: "outcome-unknown",
        });
      else first.request.held.resolve(undefined);
      await flush();
      await first.done;
      if (second === "settled-after" && visit !== "here") {
        await revisit();
        const newer = await press();
        checkId(newer.request.input.clientReplyId, reference, retained);
        reference = newer.request.input.clientReplyId;
        retained = true;
        refuse(late!);
        await flush();
      }
      await revisit();
      const next = await press();
      checkId(next.request.input.clientReplyId, reference, retained);
    } finally {
      h.client.dispose();
      for (const attempt of attempts) attempt.held.resolve(undefined);
      await Promise.all(calls);
    }
  },
);

const recoverySettlementOrders = (
  ["accepted", "refused", "unknown"] as const
).flatMap((firstOutcome) =>
  (["accepted", "refused", "unknown"] as const).flatMap((secondOutcome) =>
    (["first-before-second", "second-before-first"] as const).flatMap((order) =>
      [false, true].flatMap((episode) =>
        [false, true].map((numbered) => ({
          firstOutcome,
          secondOutcome,
          order,
          episode,
          numbered,
        })),
      ),
    ),
  ),
);
it.each(recoverySettlementOrders)(
  "recovery replay settlements: $firstOutcome/$secondOutcome/$order/episode=$episode/numbered=$numbered",
  async ({ firstOutcome, secondOutcome, order, episode, numbered }) => {
    const h = harness("recover");
    h.read.mockImplementation(async (id) => {
      const value = h.conversation(id);
      return {
        ...value,
        replyStatus: episode ? "failed" : undefined,
        replyFailure: episode ? value.replyFailure : undefined,
        messages: value.messages.map((message) => ({
          ...message,
          status: "completed" as const,
          versionIndex: numbered ? 1 : undefined,
          versionCount: numbered ? 3 : undefined,
        })),
      };
    });
    const attempts: {
      input: Parameters<MessageVersionPort["regenerate"]>[0];
      held: ReturnType<typeof deferred<RecoveryResult>>;
    }[] = [];
    const host = vi.fn(
      (
        input: Parameters<MessageVersionPort["regenerate"]>[0],
      ): Promise<RecoveryResult> => {
        const held = deferred<RecoveryResult>();
        attempts.push({ input, held });
        return held.promise;
      },
    );
    h.cfg.replies = { recover: host };
    h.cfg.versions = {
      ...h.cfg.versions!,
      // The declared result is void; a host may still answer with a refusal.
      regenerate: host as MessageVersionPort["regenerate"],
    };
    const calls: Promise<void>[] = [];
    const press = async () => {
      const count = attempts.length;
      const done = h.client.regenerate("a");
      calls.push(done);
      await vi.waitFor(() => expect(attempts).toHaveLength(count + 1));
      return { done, request: attempts[count]! };
    };
    const unknown = new Error("Recovery answer lost");
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const settle = (
      request: (typeof attempts)[number],
      outcome: "accepted" | "refused" | "unknown",
    ) => {
      if (outcome === "unknown") request.held.reject(unknown);
      else
        request.held.resolve(
          outcome === "refused"
            ? {
                accepted: false,
                problem: { code: "refused", id: "recovery-refused" },
              }
            : undefined,
        );
    };
    await h.client.ready;
    try {
      const first = await press();
      const original = first.request.input.clientReplyId;
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
      const second = await press();
      expect(second.request.input.clientReplyId).toBe(original);
      if (order === "first-before-second") {
        settle(first.request, firstOutcome);
        await flush();
      }
      settle(second.request, secondOutcome);
      await second.done;
      if (secondOutcome === "unknown") {
        expect(h.client.getSnapshot().problem).toEqual({
          code: "in-doubt",
          id: original,
        });
        expect(diagnostic).toHaveBeenCalledWith(
          `Waypoint ${episode ? "replies.recover" : "versions.regenerate"} failed`,
          unknown,
        );
      }
      expect(diagnostic).toHaveBeenCalledTimes(
        secondOutcome === "unknown" ? 1 : 0,
      );
      if (order === "second-before-first") {
        settle(first.request, firstOutcome);
        await flush();
      }
      const third = await press();
      const retained =
        secondOutcome === "unknown" ||
        (secondOutcome === "accepted" && episode);
      if (retained) expect(third.request.input.clientReplyId).toBe(original);
      else expect(third.request.input.clientReplyId).not.toBe(original);
      settle(third.request, "refused");
      await third.done;
      const fourth = await press();
      expect(fourth.request.input.clientReplyId).not.toBe(
        third.request.input.clientReplyId,
      );
    } finally {
      h.client.dispose();
      for (const attempt of attempts) attempt.held.resolve(undefined);
      await Promise.all(calls);
      diagnostic.mockRestore();
    }
  },
);

it.each([false, true])(
  "uses a new replay id for another accepted reply after return with version numbers %s",
  async (numbered) => {
    const h = harness("recover");
    let selected = 1;
    h.read.mockImplementation(async (id) => {
      const value = h.conversation(id);
      return {
        ...value,
        replyStatus: undefined,
        replyFailure: undefined,
        messages: value.messages.map((message) => ({
          ...message,
          content: message.id === "a" ? `Reply ${selected}` : message.content,
          status: "completed" as const,
          versionIndex: numbered ? selected : undefined,
          versionCount: numbered ? 3 : undefined,
        })),
      };
    });
    const pending: ReturnType<typeof deferred<void>>[] = [];
    const regenerate = vi.fn((_input: { clientReplyId: string }) => {
      const held = deferred<void>();
      pending.push(held);
      return held.promise;
    });
    h.cfg.versions = {
      edit: async () => {},
      select: async (input) => {
        selected = input.index!;
      },
      regenerate,
    };
    await h.client.ready;
    const first = h.client.regenerate("a");
    try {
      await vi.waitFor(() => expect(regenerate).toHaveBeenCalledOnce());
      const original = regenerate.mock.calls[0]![0].clientReplyId;
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
      selected = 3;
      pending[0]!.resolve(undefined);
      await vi.waitFor(() =>
        expect(h.client.getSnapshot().conversation?.messages[1]?.content).toBe(
          "Reply 3",
        ),
      );
      if (numbered) await h.client.selectVersion("a", 1);
      const next = h.client.regenerate("a");
      await vi.waitFor(() => expect(regenerate).toHaveBeenCalledTimes(2));
      expect(regenerate.mock.calls[1]![0].clientReplyId).not.toBe(original);
      pending[1]!.resolve(undefined);
      await next;
    } finally {
      h.client.dispose();
      for (const held of pending) held.resolve(undefined);
      await first;
    }
  },
);

it.each([404, 410] as const)(
  "an accepted recovery keeps its replay id while its conversation cannot be read (%s)",
  async (status) => {
    const h = harness("recover");
    let gone = false;
    h.read.mockImplementation(async (id) => {
      if (gone) throw new ConversationReadError(id, status, null);
      return h.conversation(id);
    });
    const recover = vi.fn(async (_input: { clientReplyId: string }) => {});
    h.cfg.replies = { recover };
    await h.client.ready;
    recover.mockImplementationOnce(async () => {
      gone = true;
    });
    await h.client.regenerate("a");
    expect(recover).toHaveBeenCalledOnce();
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
    gone = false;
    await h.client.refresh();
    expect(h.client.getSnapshot().conversation?.replyFailure?.id).toBe(
      "failure",
    );
    await h.client.regenerate("a");
    expect(recover).toHaveBeenCalledTimes(2);
    expect(recover.mock.calls[1]![0].clientReplyId).toBe(
      recover.mock.calls[0]![0].clientReplyId,
    );
  },
);

it("a press that was never sent leaves the replay id with the sent request", async () => {
  const h = harness("recover");
  h.read.mockImplementation(async (id) => {
    const value = h.conversation(id);
    return {
      ...value,
      replyStatus: undefined,
      replyFailure: undefined,
      messages: value.messages.map((message) => ({
        ...message,
        status: "completed" as const,
      })),
    };
  });
  const held = deferred<void>();
  const regenerate = vi.fn((_input: { clientReplyId: string }) => held.promise);
  h.cfg.versions = { ...h.cfg.versions!, regenerate };
  await h.client.ready;
  const first = h.client.regenerate("a");
  let left: Promise<unknown> | undefined;
  let stop = () => {};
  let last: Promise<void> | undefined;
  try {
    await vi.waitFor(() => expect(regenerate).toHaveBeenCalledOnce());
    await h.client.switchConversation("conversation-b");
    await h.client.switchConversation("conversation-a");
    stop = h.client.on((event) => {
      if (event.type === "reply")
        left ??= h.client.switchConversation("conversation-b");
    });
    await h.client.regenerate("a");
    stop();
    expect(left).toBeDefined();
    await left;
    expect(regenerate).toHaveBeenCalledOnce();
    await h.client.switchConversation("conversation-a");
    held.resolve(undefined);
    await flush();
    last = h.client.regenerate("a");
    await vi.waitFor(() => expect(regenerate).toHaveBeenCalledTimes(2));
    expect(regenerate.mock.calls[1]![0].clientReplyId).not.toBe(
      regenerate.mock.calls[0]![0].clientReplyId,
    );
  } finally {
    stop();
    h.client.dispose();
    held.resolve(undefined);
    await Promise.all([first, left, last]);
  }
});
