import { it, expect, vi } from "vitest";
import {
  createWaypointClient,
  versionWalk,
  type MessageVersionInput,
} from "../../src/core/client";
import { config, deferred, flush } from "../support/client";
import type { Conversation } from "../../src/protocol/generated";
it("replays a failed edit id but retires it after another edit is accepted", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const calls: (MessageVersionInput & { content: string })[] = [];
  const base = config();
  const client = createWaypointClient({
    ...base,
    versions: {
      edit: async (input) => {
        calls.push(input);
        if (input.content === "A" && calls.length < 3)
          throw new Error("Response lost");
      },
      select: async () => {},
      regenerate: async () => {},
    },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [
          {
            id: "user-a",
            role: "user",
            content: "Original",
            blocks: [],
            createdAt: 1,
          },
        ],
      }),
    },
  });
  try {
    await client.ready;
    expect(await client.editMessage("user-a", "A")).toBe(false);
    expect(await client.editMessage("user-a", "A")).toBe(false);
    expect(calls[1]!.clientReplyId).toBe(calls[0]!.clientReplyId);
    expect(await client.editMessage("user-a", "B")).toBe(true);
    expect(await client.editMessage("user-a", "A")).toBe(true);
    expect(calls[3]!.clientReplyId).not.toBe(calls[0]!.clientReplyId);
  } finally {
    client.dispose();
    error.mockRestore();
  }
});
it.each([false, true])(
  "clears only the retried edit's problem with another problem=%s",
  async (another) => {
    const base = config();
    const edit = vi
      .fn()
      .mockRejectedValueOnce({ code: "refused" })
      .mockResolvedValue(undefined);
    const client = createWaypointClient({
      ...base,
      versions: { edit, select: async () => {}, regenerate: async () => {} },
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "user",
              role: "user",
              content: "Original",
              blocks: [],
              createdAt: 1,
            },
          ],
        }),
      },
    });
    try {
      await client.ready;
      expect(await client.editMessage("user", "Changed")).toBe(false);
      expect(client.getSnapshot().problem?.code).toBe("refused");
      const unrelated = { code: "unavailable" as const, id: "unrelated" };
      if (another) client.report(unrelated);
      expect(await client.editMessage("user", "Changed")).toBe(true);
      expect(client.getSnapshot().problem).toBe(another ? unrelated : null);
    } finally {
      client.dispose();
    }
  },
);
it.each([false, true])(
  "retires only the selected message's edit ids after selection succeeds=%s",
  async (accepted) => {
    const calls: MessageVersionInput[] = [];
    const base = config();
    const client = createWaypointClient({
      ...base,
      versions: {
        edit: async (input) => {
          calls.push(input);
          throw { code: "unavailable" };
        },
        select: async () => {
          if (!accepted) throw { code: "unavailable" };
        },
        regenerate: async () => {},
      },
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: ["first", "second"].map((messageId) => ({
            id: messageId,
            role: "user" as const,
            content: "Original",
            blocks: [],
            createdAt: 1,
            versionIndex: 1,
            versionCount: 2,
          })),
        }),
      },
    });
    try {
      await client.ready;
      await client.editMessage("first", "Changed");
      await client.editMessage("second", "Changed");
      await client.selectVersion("first", 2);
      await client.editMessage("first", "Changed");
      await client.editMessage("second", "Changed");
      if (accepted)
        expect(calls[2]!.clientReplyId).not.toBe(calls[0]!.clientReplyId);
      else expect(calls[2]!.clientReplyId).toBe(calls[0]!.clientReplyId);
      expect(calls[3]!.clientReplyId).toBe(calls[1]!.clientReplyId);
    } finally {
      client.dispose();
    }
  },
);
it("reports accepted edits as true even if their follow-up read fails", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  let accepted = false;
  const base = config();
  const client = createWaypointClient({
    ...base,
    versions: {
      edit: async () => {
        accepted = true;
      },
      select: async () => {},
      regenerate: async () => {},
    },
    transport: {
      ...base.transport,
      read: async (id) => {
        if (accepted) throw new Error("Read failed");
        return {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "user-a",
              role: "user",
              content: "Original",
              blocks: [],
              createdAt: 1,
            },
          ],
        };
      },
    },
  });
  try {
    await client.ready;
    expect(await client.editMessage("user-a", "Edited")).toBe(true);
    expect(client.getSnapshot().problem?.id).toBe("conversation-read");
    expect(await client.editMessage("missing", "Edited")).toBe(false);
    client.dispose();
    expect(await client.editMessage("user-a", "Edited")).toBe(false);
  } finally {
    client.dispose();
    error.mockRestore();
  }
});
it("edit, regenerate and version selection use host operations and refetch authoritative siblings", async () => {
  const base = config();
  const history: Conversation = {
    protocol: "1.0",
    id: "conversation-a",
    title: "Chat",
    messages: [
      {
        id: "user-a",
        role: "user",
        content: "Before",
        blocks: [],
        createdAt: 0,
        versionIndex: 1,
        versionCount: 1,
      },
      {
        id: "assistant-a",
        role: "assistant",
        content: "Original",
        blocks: [],
        createdAt: 1,
        versionIndex: 1,
        versionCount: 1,
      },
    ],
  };
  const calls: unknown[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: async () => structuredClone(history),
    },
    versions: {
      edit: (input) => {
        calls.push(input);
        Object.assign(history.messages[0]!, {
          content: input.content,
          versionIndex: 2,
          versionCount: 2,
        });
      },
      regenerate: (input) => {
        calls.push(input);
        Object.assign(history.messages[1]!, {
          content: "Regenerated",
          versionIndex: 2,
          versionCount: 2,
        });
      },
      select: (input) => {
        calls.push(input);
        Object.assign(history.messages[1]!, {
          content: "Original",
          versionIndex: input.index,
        });
      },
    },
  });
  await client.ready;
  await client.editMessage("user-a", "Edited");
  await client.regenerate("assistant-a");
  expect(client.getSnapshot().conversation?.messages[0]?.content).toBe(
    "Edited",
  );
  expect(client.getSnapshot().conversation?.messages[1]?.content).toBe(
    "Regenerated",
  );
  await client.selectVersion("assistant-a", 1);
  expect(versionWalk(client.getSnapshot().conversation!.messages[1]!)).toEqual({
    index: 1,
    count: 2,
    previous: null,
    next: 2,
  });
  expect(calls).toHaveLength(3);
  expect(calls[0]).toMatchObject({
    conversationId: "conversation-a",
    messageId: "user-a",
    content: "Edited",
  });
  client.dispose();
});

for (const accepted of ["edit", "select"] as const) {
  it(`keeps an overlapping unknown edit id after another ${accepted} is accepted`, async () => {
    const calls: (MessageVersionInput & { content: string })[] = [];
    const requests: ReturnType<typeof deferred<void>>[] = [];
    const base = config();
    const client = createWaypointClient({
      ...base,
      versions: {
        edit: (input) => {
          calls.push(input);
          const request = deferred<void>();
          requests.push(request);
          return request.promise;
        },
        select: async () => {},
        regenerate: async () => {},
      },
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "user",
              role: "user" as const,
              content: "Original",
              versionCount: 2,
              versionIndex: 1,
              blocks: [],
              createdAt: 1,
            },
          ],
        }),
      },
    });
    try {
      await client.ready;
      const first =
        accepted === "edit" ? client.editMessage("user", "A") : undefined;
      if (first) await vi.waitFor(() => expect(calls).toHaveLength(1));
      const unknown = client.editMessage("user", "B");
      const index = accepted === "edit" ? 1 : 0;
      await vi.waitFor(() => expect(calls).toHaveLength(index + 1));
      if (first) {
        requests[0]!.resolve();
        expect(await first).toBe(true);
      } else await client.selectVersion("user", 2);
      requests[index]!.reject(new Error("Response lost"));
      expect(await unknown).toBe(false);
      const retry = client.editMessage("user", "B");
      await vi.waitFor(() => expect(calls).toHaveLength(index + 2));
      expect(calls[index + 1]!.clientReplyId).toBe(calls[index]!.clientReplyId);
      requests[index + 1]!.resolve();
      expect(await retry).toBe(true);
    } finally {
      for (const request of requests) request.resolve();
      client.dispose();
    }
  });
}

it.each(
  (["edit", "select"] as const).flatMap((previous) =>
    (["edit", "select"] as const).map((accepted) => ({ previous, accepted })),
  ),
)(
  "ends settled $previous attempts after an accepted $accepted of the same message",
  async ({ previous, accepted }) => {
    const calls: MessageVersionInput[] = [];
    let changed = false;
    const base = config();
    const client = createWaypointClient({
      ...base,
      versions: {
        edit: async (input) => {
          calls.push(input);
          if (input.content === "B") changed = true;
          else if (!changed || input.messageId === "second")
            throw { code: "unavailable" };
        },
        select: async (input) => {
          calls.push(input);
          if (input.index === 3) changed = true;
          else if (!changed || input.messageId === "second")
            throw { code: "unavailable" };
        },
        regenerate: async () => {},
      },
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: ["first", "second"].map((messageId) => ({
            id: messageId,
            role: "user" as const,
            content: "Original",
            blocks: [],
            createdAt: 1,
            versionIndex: 2,
            versionCount: 3,
          })),
        }),
      },
    });
    const perform = (
      operation: "edit" | "select",
      id: string,
      success = false,
    ) =>
      operation === "edit"
        ? client.editMessage(id, success ? "B" : "A")
        : client.selectVersion(id, success ? 3 : 1);
    try {
      await client.ready;
      await perform(previous, "first");
      const first = calls.at(-1)!.clientReplyId;
      await perform(previous, "first");
      expect(calls.at(-1)!.clientReplyId).toBe(first);
      await perform(previous, "second");
      const second = calls.at(-1)!.clientReplyId;
      await perform(accepted, "first", true);
      await perform(previous, "first");
      expect(calls.at(-1)!.clientReplyId).not.toBe(first);
      await perform(previous, "second");
      expect(calls.at(-1)!.clientReplyId).toBe(second);
    } finally {
      client.dispose();
    }
  },
);

it.each(["edit", "select"] as const)(
  "keeps an active select id after another %s succeeds",
  async (accepted) => {
    const waiting = deferred<void>();
    const calls: MessageVersionInput[] = [];
    let hold = true;
    const base = config();
    const client = createWaypointClient({
      ...base,
      versions: {
        edit: async () => {},
        select: async (input) => {
          calls.push(input);
          if (input.index === 1 && hold) await waiting.promise;
        },
        regenerate: async () => {},
      },
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "user",
              role: "user" as const,
              content: "Original",
              versionIndex: 2,
              versionCount: 3,
              blocks: [],
              createdAt: 1,
            },
          ],
        }),
      },
    });
    try {
      await client.ready;
      const unknown = client.selectVersion("user", 1);
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      if (accepted === "edit") await client.editMessage("user", "Changed");
      else await client.selectVersion("user", 3);
      const joined = client.selectVersion("user", 1);
      await Promise.resolve();
      expect(
        calls.filter(
          (input) => input.clientReplyId === calls[0]!.clientReplyId,
        ),
      ).toHaveLength(1);
      waiting.reject({ code: "unavailable" });
      await Promise.all([unknown, joined]);
      hold = false;
      await client.selectVersion("user", 1);
      expect(calls.at(-1)!.clientReplyId).toBe(calls[0]!.clientReplyId);
    } finally {
      waiting.resolve();
      client.dispose();
    }
  },
);

for (const failRead of [false, true]) {
  it(`retires a failed selection after regenerate acceptance even when its read fails (${failRead})`, async () => {
    const calls: MessageVersionInput[] = [];
    let accepted = false;
    const base = config();
    const client = createWaypointClient({
      ...base,
      versions: {
        edit: async () => {},
        select: async (input) => {
          calls.push(input);
          throw { code: "unavailable" };
        },
        regenerate: async () => {
          accepted = true;
        },
      },
      transport: {
        ...base.transport,
        read: async (id) => {
          if (accepted && failRead) throw { code: "unavailable" };
          return {
            protocol: "1.0",
            id,
            title: "Chat",
            messages: [
              {
                id: "question",
                role: "user",
                content: "Question",
                blocks: [],
                createdAt: 0,
              },
              ...["answer", "other"].map((messageId) => ({
                id: messageId,
                role: "assistant" as const,
                content: "Answer",
                blocks: [],
                createdAt: 1,
                versionIndex: 2,
                versionCount: 3,
              })),
            ],
          };
        },
      },
    });
    try {
      await client.ready;
      await client.selectVersion("answer", 1);
      const original = calls.at(-1)!.clientReplyId;
      await client.selectVersion("other", 1);
      const unrelated = calls.at(-1)!.clientReplyId;
      await client.regenerate("answer");
      expect(accepted).toBe(true);
      await client.selectVersion("answer", 1);
      expect(calls.at(-1)!.clientReplyId).not.toBe(original);
      await client.selectVersion("other", 1);
      expect(calls.at(-1)!.clientReplyId).toBe(unrelated);
    } finally {
      client.dispose();
    }
  });
}

it("keeps an active selection id when a regenerate succeeds", async () => {
  const waiting = deferred<void>();
  const calls: MessageVersionInput[] = [];
  let hold = true;
  const base = config();
  const client = createWaypointClient({
    ...base,
    versions: {
      edit: async () => {},
      regenerate: async () => {},
      select: async (input) => {
        calls.push(input);
        if (hold) await waiting.promise;
      },
    },
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [
          {
            id: "question",
            role: "user",
            content: "Question",
            blocks: [],
            createdAt: 0,
          },
          {
            id: "answer",
            role: "assistant",
            content: "Answer",
            blocks: [],
            createdAt: 1,
            versionIndex: 2,
            versionCount: 3,
          },
        ],
      }),
    },
  });
  try {
    await client.ready;
    const pending = client.selectVersion("answer", 1);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await client.regenerate("answer");
    const joined = client.selectVersion("answer", 1);
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    waiting.reject({ code: "unavailable" });
    await Promise.all([pending, joined]);
    hold = false;
    await client.selectVersion("answer", 1);
    expect(calls.at(-1)!.clientReplyId).toBe(calls[0]!.clientReplyId);
  } finally {
    waiting.resolve();
    client.dispose();
  }
});

it("starts a new accepted edit while its earlier refresh is held", async () => {
  const calls: MessageVersionInput[] = [];
  const entered = deferred<void>();
  const release = deferred<void>();
  let hold = false;
  const base = config();
  const client = createWaypointClient({
    ...base,
    versions: {
      edit: async (input) => {
        calls.push(input);
      },
      select: async () => {},
      regenerate: async () => {},
    },
    transport: {
      ...base.transport,
      read: async (id) => {
        if (hold) {
          entered.resolve();
          await release.promise;
        }
        return {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "user",
              role: "user",
              content: "Original",
              blocks: [],
              createdAt: 0,
            },
          ],
        };
      },
    },
  });
  try {
    await client.ready;
    hold = true;
    const first = client.editMessage("user", "Changed");
    await entered.promise;
    const second = client.editMessage("user", "Changed");
    await flush(20);
    hold = false;
    release.resolve();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(await client.editMessage("user", "Changed")).toBe(true);
    expect(new Set(calls.map((input) => input.clientReplyId)).size).toBe(3);
  } finally {
    release.resolve();
    client.dispose();
  }
});
