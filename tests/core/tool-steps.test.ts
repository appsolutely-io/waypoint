// The reads the host asks for while it writes a reply are shown as steps,
// named in the host's words, until the user's next message.
import { it, expect, vi } from "vitest";
import {
  createMemoryStorage,
  createWaypointClient,
  type ClientConfig,
  type TransportEvent,
} from "../../src/core/client";
import type {
  Conversation,
  Frame,
  ManifestEntry,
  ToolCall,
} from "../../src/protocol/generated";
import { config, deferred, flush } from "../support/client";
import samples from "../protocol/samples.json";

async function setup(request: (call: ToolCall) => Promise<unknown>) {
  const base = config();
  let listener!: (event: TransportEvent) => void;
  const client = createWaypointClient({
    ...base,
    reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
    transport: {
      ...base.transport,
      subscribe: (_id, fn) => {
        listener = fn;
        return () => {};
      },
    },
  } as ClientConfig);
  await client.ready;
  let sequence = 0;
  const call = (value: Partial<ToolCall>) =>
    listener({
      type: "frame",
      frame: {
        type: "tool.call",
        protocol: "1.0",
        sequence: ++sequence,
        call: { ...(samples.ToolCall as ToolCall), ...value },
      },
    });
  return { client, call };
}

async function hostChat(
  messages?: Conversation["messages"],
  extra: Partial<ClientConfig> = {},
  protocol = "1.2",
) {
  const cfg = config();
  let listener!: (event: TransportEvent) => void;
  let conversation: Conversation = {
    protocol,
    id: "conversation-a",
    title: "Chat",
    messages: messages ?? [
      { id: "u", role: "user", content: "Hi", blocks: [], createdAt: 0 },
      {
        id: "a",
        role: "assistant",
        content: "",
        blocks: [],
        createdAt: 1,
        status: "writing",
      },
    ],
  };
  const send = vi.fn(async () => ({ id: "sent" }));
  const read = vi.fn(async () => conversation);
  const client = createWaypointClient({
    ...cfg,
    ...extra,
    transport: {
      ...cfg.transport,
      negotiate: async () => ({ protocol, capabilities: [] }),
      read,
      send,
      subscribe: (_id, fn) => {
        listener = fn;
        return () => {};
      },
    },
  });
  await client.ready;
  let sequence = 0;
  const receive = listener;
  const frame = (value: Record<string, unknown>) =>
    receive({
      type: "frame",
      frame: {
        protocol,
        sequence: ++sequence,
        ...value,
      } as Frame,
    });
  return {
    client,
    frame,
    send,
    read,
    status: (status: "reconnecting" | "open") =>
      receive({ type: "status", status }),
    replace: (value: Conversation) => {
      conversation = value;
    },
    step: (step: unknown, messageId = "a") =>
      frame({ type: "step", messageId, step }),
  };
}

for (const method of ["reply", "replyOutcome"] as const)
  for (const adoptUser of [false, true])
    it(`preserves reentrant tool ownership when ${method} publishes ${adoptUser ? "after adopting a streamed user" : "during a concurrent tool call"}`, async () => {
      const run = async (throwing: boolean) => {
        const pending = new Map<string, (value: unknown) => void>();
        const request = vi.fn((call: ToolCall) =>
          call.id === "warmup"
            ? Promise.resolve({ title: "Warm" })
            : new Promise<unknown>((resolve) => {
                pending.set(call.id, resolve);
              }),
        );
        const { client, frame, send, replace } = await hostChat(undefined, {
          reads: {
            manifest: [samples.ManifestEntry as ManifestEntry],
            request,
          },
        });
        let off = () => {};
        try {
          const tool = (id: string) =>
            frame({ type: "tool.call", call: { ...samples.ToolCall, id } });
          tool("warmup");
          await vi.waitFor(() =>
            expect(client.getSnapshot().toolSteps).toEqual([
              { id: "warmup", status: "done" },
            ]),
          );
          tool("prior");
          await vi.waitFor(() => expect(pending.has("prior")).toBe(true));
          const original = new Error("concurrent-preparation");
          let armed = true;
          off = client.subscribe(() => {
            if (!armed) return;
            armed = false;
            if (adoptUser)
              frame({
                type: "message.start",
                messageId: "another-user",
                role: "user",
              });
            tool("concurrent");
            replace(client.getSnapshot().conversation!);
            expect(client.getSnapshot().toolSteps).toEqual([
              { id: "concurrent", status: "running" },
            ]);
            if (throwing) throw original;
          });
          await expect(
            client[method]({
              kind: "message",
              clientReplyId: "unsent",
              clientMessageId: "unsent",
              content: "New question",
            }),
          ).resolves.toEqual(method === "reply" ? true : { accepted: true });
          off();
          const expected = [{ id: "concurrent", status: "running" }];
          expect(client.getSnapshot().toolSteps).toEqual(expected);
          await vi.waitFor(() => expect(pending.has("concurrent")).toBe(true));
          pending.get("prior")!({ title: "Prior done" });
          pending.get("concurrent")!({ title: "Concurrent done" });
          await vi.waitFor(() =>
            expect(client.getSnapshot().toolSteps).toEqual(
              expected.map((step) => ({ ...step, status: "done" })),
            ),
          );
          expect(send).toHaveBeenCalledTimes(4);
          expect(send).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ kind: "message" }),
            expect.any(String),
            undefined,
          );
          for (const call of [1, 3, 4])
            expect(send).toHaveBeenNthCalledWith(
              call,
              expect.objectContaining({ kind: "tool-result" }),
              expect.any(String),
              undefined,
            );
          expect(client.getSnapshot().problem).toBeNull();
          return client.getSnapshot();
        } finally {
          off();
          for (const release of pending.values()) release({});
          client.dispose();
        }
      };
      expect(await run(true)).toEqual(await run(false));
    });

for (const method of ["reply", "replyOutcome"] as const)
  it(`starts new reply steps when a ${method} subscriber throws`, async () => {
    const { client, step, send, replace } = await hostChat();
    try {
      step({ id: "existing", label: "Existing work", status: "running" });
      const before = client.getSnapshot();
      replace(before.conversation!);
      expect(before.toolSteps).toEqual([
        { id: "existing", label: "Existing work", status: "running" },
      ]);
      const original = new Error("step-preparation");
      let thrown = false;
      const off = client.subscribe(() => {
        if (thrown) return;
        thrown = true;
        throw original;
      });
      const message = {
        kind: "message",
        clientReplyId: "next",
        clientMessageId: "next",
        content: "Next question",
      } as const;
      send.mockImplementationOnce(async () => {
        expect(client.getSnapshot().toolSteps).toEqual([]);
        return { id: "sent" };
      });
      await expect(client[method](message)).resolves.toEqual(
        method === "reply" ? true : { accepted: true },
      );
      off();
      expect(client.getSnapshot().sending).toBe(false);
      expect(send).toHaveBeenCalledOnce();
    } finally {
      client.dispose();
    }
  });

it("displays host work without a reads adapter, answer or problem", async () => {
  const { client, step, send, read } = await hostChat();
  step({
    id: "one",
    label: "Reading orders",
    status: "running",
    ignored: true,
  });
  step({ id: "two", status: "failed" });
  step({ id: "one", label: "Orders read", status: "done" });
  expect(client.getSnapshot().toolSteps).toEqual([
    { id: "one", label: "Orders read", status: "done" },
    { id: "two", status: "failed" },
  ]);
  expect(client.getSnapshot().problem).toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledOnce();
  client.dispose();
});

it("drops malformed display input and ineligible targets without changing the reply", async () => {
  const { client, frame, step, send } = await hostChat();
  for (const value of [
    null,
    {},
    { id: "", status: "done" },
    { id: "s", status: "future" },
  ])
    step(value);
  for (const id of ["missing", "u"]) step({ id: "s", status: "done" }, id);
  step({ id: "s", label: "x".repeat(201), status: "running" });
  expect(client.getSnapshot().toolSteps).toEqual([
    { id: "s", status: "running" },
  ]);
  frame({ type: "message.end", messageId: "a", status: "completed" });
  step({ id: "late", status: "done" });
  expect(client.getSnapshot().toolSteps).toHaveLength(1);
  expect(client.getSnapshot().problem).toBeNull();
  expect(send).not.toHaveBeenCalled();
  client.dispose();
});

it.each(["running", "failed"] as const)(
  "keeps the exact step when a reply completes (%s)",
  async (status) => {
    const { client, frame, step } = await hostChat();
    try {
      const recorded = [{ id: "checking", label: "Checking stock", status }];
      step(recorded[0]);
      expect(client.getSnapshot().toolSteps).toEqual(recorded);
      frame({ type: "message.end", messageId: "a", status: "completed" });
      expect(client.getSnapshot().conversation?.messages.at(-1)?.status).toBe(
        "completed",
      );
      expect(client.getSnapshot().toolSteps).toEqual(recorded);
      expect(client.getSnapshot().conversation?.messages.at(-1)?.steps).toEqual(
        recorded,
      );
    } finally {
      client.dispose();
    }
  },
);

it.each([false, true])(
  "distinguishes invalid step envelopes from invalid payload ordering (%s)",
  async (badEnvelope) => {
    const { client, frame } = await hostChat();
    frame({
      type: "step",
      sequence: 100,
      messageId: badEnvelope ? "" : "a",
      step: { id: "s", status: "bad" },
    });
    frame({ type: "text.delta", sequence: 11, messageId: "a", text: "new" });
    expect(client.getSnapshot().conversation?.messages.at(-1)?.content).toBe(
      badEnvelope ? "new" : "",
    );
    expect(client.getSnapshot().problem).toBeNull();
    client.dispose();
  },
);

it.each([Number.MAX_SAFE_INTEGER + 1, 1e300])(
  "ignores unsafe step sequence %s without blocking later ordinary frames",
  async (sequence) => {
    const { client, frame } = await hostChat();
    try {
      frame({
        type: "text.delta",
        sequence: 1,
        messageId: "a",
        text: "before",
      });
      frame({
        type: "step",
        sequence,
        messageId: "a",
        step: { id: "unsafe", status: "running" },
      });
      frame({ type: "text.delta", sequence: 2, messageId: "a", text: "after" });
      expect(client.getSnapshot().conversation?.messages.at(-1)?.content).toBe(
        "beforeafter",
      );
      expect(client.getSnapshot().toolSteps).toEqual([]);
      expect(client.getSnapshot().problem).toBeNull();
    } finally {
      client.dispose();
    }
  },
);

it("normalizes read steps, deduplicates in place and limits display to the latest user turn", async () => {
  const msg = (
    id: string,
    role: "assistant" | "user" | "notice",
    steps: unknown,
  ) => ({ id, role, content: "", blocks: [], createdAt: 0, steps });
  const messages = [
    msg("old", "assistant", [{ id: "old", status: "done" }]),
    msg("u", "user", [{ id: "user", status: "done" }]),
    msg("a", "assistant", [
      null,
      { id: "s", status: "running" },
      { id: "t", status: "failed", label: "" },
      { id: "s", status: "done", extra: true },
    ]),
    msg("notice", "notice", [{ id: "notice", status: "done" }]),
  ] as Conversation["messages"];
  const { client, replace } = await hostChat(messages);
  expect(client.getSnapshot().toolSteps).toEqual([
    { id: "s", status: "done" },
    { id: "t", status: "failed" },
  ]);
  const original = client.getSnapshot().conversation!;
  replace({
    ...original,
    messages: original.messages.map((m) => ({ ...m, steps: [] })),
  } as Conversation);
  await client.refresh();
  expect(client.getSnapshot().toolSteps).toEqual([]);
  expect(client.getSnapshot().problem).toBeNull();
  client.dispose();
});

it("keeps a host value ahead of a colliding local tool completion", async () => {
  let release!: (value: unknown) => void;
  const request = vi.fn(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const { client, frame, step } = await hostChat(undefined, {
    reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
  });
  frame({
    type: "tool.call",
    call: { ...samples.ToolCall, id: "s", label: "Local" },
  });
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  step({ id: "s", label: "Host", status: "failed" });
  release({ title: "A" });
  await vi.waitFor(() =>
    expect(client.getSnapshot().toolSteps).toEqual([
      { id: "s", label: "Host", status: "failed" },
    ]),
  );
  client.dispose();
});

it("does not repopulate old steps after a new user send and late tool completion", async () => {
  let release!: (value: unknown) => void;
  const request = vi.fn(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const { client, frame, step } = await hostChat(undefined, {
    reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
  });
  frame({ type: "tool.call", call: { ...samples.ToolCall, id: "local" } });
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  step({ id: "host", status: "done" });
  await client.setDraft("Next");
  await client.send();
  release({ title: "A" });
  await client.refresh();
  expect(client.getSnapshot().toolSteps).toEqual([]);
  client.dispose();
});

it("keeps a new send's running tool when its user message is confirmed by a read", async () => {
  let release!: (value: unknown) => void;
  const request = vi.fn(() => new Promise((resolve) => (release = resolve)));
  const { client, frame, send, replace } = await hostChat(undefined, {
    reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
  });
  send.mockImplementationOnce(async () => {
    const clientMessageId = client.getSnapshot().pending[0]!.id;
    frame({ type: "message.start", messageId: "next-a", role: "assistant" });
    frame({ type: "tool.call", call: { ...samples.ToolCall, id: "new-tool" } });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    const before = client.getSnapshot().conversation!;
    replace({
      ...before,
      messages: [
        ...before.messages.filter((message) => message.id !== "next-a"),
        {
          id: "next-u",
          clientMessageId,
          role: "user",
          content: "Next",
          blocks: [],
          createdAt: 2,
        },
        before.messages.find((message) => message.id === "next-a")!,
      ],
    });
    return { id: "sent" };
  });
  await client.setDraft("Next");
  await client.send();
  // The queued row leaves with its delivery; its frames settle after.
  await flush();
  expect(client.getSnapshot().toolSteps).toEqual([
    { id: "new-tool", status: "running" },
  ]);
  release({ title: "A" });
  await vi.waitFor(() =>
    expect(client.getSnapshot().toolSteps).toEqual([
      { id: "new-tool", status: "done" },
    ]),
  );
  client.dispose();
});

it.each([
  ["outbox", false, false],
  ["outbox", true, false],
  ["reply", false, false],
  ["reply", true, false],
  ["reply", false, true],
  ["replyOutcome", false, true],
] as const)(
  "keeps a restored message's tool through %s retry confirmation and completion (%s, replay %s)",
  async (path, repeatRetry, replayConfirmed) => {
    const storage = createMemoryStorage();
    const original = await hostChat(undefined, { storage });
    original.send.mockRejectedValueOnce({ code: "refused" });
    await original.client.setDraft("Restored question");
    await original.client.send();
    // The refusal settles after the send resolves; the reload below reads it.
    await flush();
    const id = original.client.getSnapshot().pending[0]!.id;
    original.client.dispose();

    let release!: (value: unknown) => void;
    const request = vi.fn(() => new Promise((resolve) => (release = resolve)));
    const { client, frame, send, replace } = await hostChat(undefined, {
      storage,
      reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
    });
    expect(client.getSnapshot().pending[0]).toMatchObject({
      id,
      failure: { code: "refused" },
    });
    const running = [{ id: "retried-tool", status: "running" }];
    send.mockImplementationOnce(async () => {
      frame({
        type: "tool.call",
        call: { ...samples.ToolCall, id: "retried-tool" },
      });
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      if (repeatRetry) throw { code: "retryable" };
      return { id: "sent" };
    });
    const before = client.getSnapshot().conversation!;
    const confirmed: Conversation = {
      ...before,
      messages: [
        ...before.messages,
        {
          id: "retried-user",
          clientMessageId: id,
          role: "user",
          content: "Restored question",
          blocks: [],
          createdAt: 2,
        },
        {
          id: "retried-reply",
          role: "assistant",
          content: "",
          status: "writing",
          blocks: [],
          createdAt: 3,
        },
      ],
    };
    const retry = () => {
      if (path === "outbox") return client.retry(id);
      const message = {
        kind: "message",
        clientReplyId: id,
        clientMessageId: id,
        content: "Restored question",
      } as const;
      return path === "reply"
        ? client.reply(message)
        : client.replyOutcome(message);
    };
    if (!repeatRetry) replace(confirmed);
    await retry();
    // The retried row is queued; its frames and the read that follows
    // settle after.
    await vi.waitFor(() => expect(client.getSnapshot().sending).toBe(false));
    if (repeatRetry) {
      expect(client.getSnapshot().toolSteps).toEqual(running);
      send.mockImplementationOnce(async () => {
        expect(client.getSnapshot().toolSteps).toEqual(running);
        return { id: "sent" };
      });
      replace(confirmed);
      await retry();
      await vi.waitFor(() => expect(client.getSnapshot().sending).toBe(false));
    }
    await vi.waitFor(() =>
      expect(client.getSnapshot().conversation?.messages.at(-2)?.id).toBe(
        "retried-user",
      ),
    );
    expect(client.getSnapshot().toolSteps).toEqual(running);
    if (replayConfirmed) {
      await retry();
      await flush();
      expect(client.getSnapshot().toolSteps).toEqual(running);
      expect(request).toHaveBeenCalledOnce();
    }
    release({ title: "A" });
    await vi.waitFor(() =>
      expect(client.getSnapshot().toolSteps).toEqual([
        { id: "retried-tool", status: "done" },
      ]),
    );
    client.dispose();
  },
);

it.each(["1.3", "1.10"])(
  "keeps steps read under a newer compatible protocol (%s)",
  async (protocol) => {
    const { client, replace } = await hostChat();
    const before = client.getSnapshot().conversation!;
    replace({
      ...before,
      protocol,
      messages: before.messages.map((message) =>
        message.id === "a"
          ? { ...message, steps: [{ id: "compatible", status: "done" }] }
          : message,
      ),
    });
    await client.refresh();
    expect(client.getSnapshot().toolSteps).toEqual([
      { id: "compatible", status: "done" },
    ]);
    client.dispose();
  },
);

it("preserves frame steps across an older read and lets a later read replace them", async () => {
  const { client, frame, step, read, replace } = await hostChat();
  const original = client.getSnapshot().conversation!;
  let finish!: (value: Conversation) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const refresh = client.refresh();
  step({ id: "s", status: "done" });
  finish(original);
  await refresh;
  expect(client.getSnapshot().toolSteps).toEqual([{ id: "s", status: "done" }]);
  replace(original);
  await client.refresh();
  expect(client.getSnapshot().toolSteps).toEqual([]);
  step({ id: "old", status: "running" });
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const nextRead = client.refresh();
  frame({
    type: "message.start",
    messageId: "a",
    role: "assistant",
    versionIndex: 2,
  });
  finish({
    ...original,
    messages: original.messages.map((m) =>
      m.id === "a" ? { ...m, steps: [{ id: "old", status: "running" }] } : m,
    ),
  });
  await nextRead;
  expect(client.getSnapshot().toolSteps).toEqual([]);
  client.dispose();
});

it("keeps steps display-only in a form-bound conversation", async () => {
  const { client, replace, step, send } = await hostChat();
  replace({ ...client.getSnapshot().conversation!, mode: "form-fill" });
  await client.refresh();
  step({ id: "form", status: "done" });
  expect(client.getSnapshot().toolSteps).toEqual([
    { id: "form", status: "done" },
  ]);
  expect(client.getSnapshot().problem).toBeNull();
  expect(send).not.toHaveBeenCalled();
  client.dispose();
});

it("drops a previous subscription's steps after switching conversation", async () => {
  const { client, step } = await hostChat();
  step({ id: "s", status: "done" });
  await client.switchConversation("other");
  step({ id: "late", status: "done" });
  expect(client.getSnapshot().toolSteps).toEqual([]);
  client.dispose();
});

it("clears local steps on navigation even when neither conversation has a user message", async () => {
  const request = vi.fn(async () => ({ title: "A" }));
  const { client, frame } = await hostChat([], {
    reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
  });
  frame({ type: "tool.call", call: { ...samples.ToolCall, id: "local" } });
  await vi.waitFor(() =>
    expect(client.getSnapshot().toolSteps).toHaveLength(1),
  );
  await client.switchConversation("other");
  expect(client.getSnapshot().toolSteps).toEqual([]);
  client.dispose();
});

it("names each read as a step that runs, then is done", async () => {
  let release = () => {};
  const { client, call } = await setup(
    () => new Promise((resolve) => (release = () => resolve({ title: "A" }))),
  );
  expect(client.getSnapshot().toolSteps).toEqual([]);
  call({ id: "one", label: "Reading 3 orders…" });
  await vi.waitFor(() =>
    expect(client.getSnapshot().toolSteps).toEqual([
      { id: "one", label: "Reading 3 orders…", status: "running" },
    ]),
  );
  release();
  await vi.waitFor(() =>
    expect(client.getSnapshot().toolSteps[0]?.status).toBe("done"),
  );
  client.dispose();
});

it("marks a read that failed, and keeps a step without a label", async () => {
  const { client, call } = await setup(async () => {
    throw new Error("down");
  });
  call({ id: "two" });
  await vi.waitFor(() =>
    expect(client.getSnapshot().toolSteps).toEqual([
      { id: "two", status: "failed" },
    ]),
  );
  client.dispose();
});

it("forgets the steps when the user sends the next message", async () => {
  const { client, call } = await setup(async () => ({ title: "A" }));
  call({ id: "three", label: "Reading" });
  await vi.waitFor(() =>
    expect(client.getSnapshot().toolSteps[0]?.status).toBe("done"),
  );
  await client.setDraft("Next");
  await client.send();
  expect(client.getSnapshot().toolSteps).toEqual([]);
  client.dispose();
});

it.each([0, 200, 201])(
  "normalizes Unicode step labels through frames and reads (%i characters)",
  async (length) => {
    const h = await hostChat();
    const label = "😀".repeat(length);
    const expected = {
      id: "unicode-step",
      status: "running",
      ...(length === 200 ? { label } : {}),
    };
    try {
      h.step({ id: "unicode-step", status: "running", label });
      expect(h.client.getSnapshot().toolSteps).toEqual([expected]);
      h.replace({
        ...h.client.getSnapshot().conversation!,
        messages: h.client
          .getSnapshot()
          .conversation!.messages.map((message) =>
            message.id === "a"
              ? {
                  ...message,
                  steps: [{ id: "read-step", status: "failed", label }],
                }
              : message,
          ),
      });
      await h.client.refresh();
      expect(h.client.getSnapshot().toolSteps).toEqual([
        { ...expected, id: "read-step", status: "failed" },
      ]);
    } finally {
      h.client.dispose();
    }
  },
);

it.each(["1.0", "1.1"])(
  "ignores streamed and read steps under negotiated protocol %s",
  async (protocol) => {
    const h = await hostChat(undefined, {}, protocol);
    try {
      expect(h.client.getSnapshot().protocol).toBe(protocol);
      h.step({ id: "streamed", status: "running" });
      expect(h.client.getSnapshot().toolSteps).toEqual([]);
      h.replace({
        ...h.client.getSnapshot().conversation!,
        messages: h.client
          .getSnapshot()
          .conversation!.messages.map((message) =>
            message.id === "a"
              ? { ...message, steps: [{ id: "stored", status: "done" }] }
              : message,
          ),
      });
      await h.client.refresh();
      expect(h.client.getSnapshot().toolSteps).toEqual([]);
      expect(h.client.getSnapshot().problem).toBeNull();
    } finally {
      h.client.dispose();
    }
  },
);

it("accepts steps only for the latest assistant writer", async () => {
  const message = {
    role: "assistant",
    content: "",
    blocks: [],
    status: "writing",
  } as const;
  const h = await hostChat([
    { ...message, blocks: [], id: "older", createdAt: 1 },
    { ...message, blocks: [], id: "a", createdAt: 2 },
  ]);
  try {
    h.step({ id: "old-work", status: "failed" }, "older");
    expect(h.client.getSnapshot().toolSteps).toEqual([]);
    expect(
      h.client.getSnapshot().conversation?.messages[0]?.steps,
    ).toBeUndefined();
    h.step({ id: "current-work", status: "running" });
    expect(h.client.getSnapshot().toolSteps).toEqual([
      { id: "current-work", status: "running" },
    ]);
  } finally {
    h.client.dispose();
  }
});

it.each(["switch", "dispose", "reconnect"] as const)(
  "does not publish a retired tool completion after %s",
  async (transition) => {
    const held = deferred<unknown>();
    const request = vi.fn(() => held.promise);
    const h = await hostChat([], {
      reads: { manifest: [samples.ManifestEntry as ManifestEntry], request },
    });
    try {
      h.frame({
        type: "tool.call",
        call: { ...samples.ToolCall, id: "old-work" },
      });
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      expect(h.client.getSnapshot().toolSteps).toEqual([
        { id: "old-work", status: "running" },
      ]);
      if (transition === "switch") await h.client.switchConversation("other");
      else if (transition === "dispose") h.client.dispose();
      else {
        h.replace({
          ...h.client.getSnapshot().conversation!,
          messages: [
            {
              id: "next-turn",
              role: "user",
              content: "New question",
              blocks: [],
              createdAt: 2,
            },
          ],
        });
        const reads = h.read.mock.calls.length;
        h.status("reconnecting");
        await vi.waitFor(() =>
          expect(h.read.mock.calls.length).toBeGreaterThan(reads),
        );
        await vi.waitFor(() =>
          expect(h.client.getSnapshot().toolSteps).toEqual([]),
        );
        h.status("open");
      }
      const before = structuredClone(h.client.getSnapshot().toolSteps);
      held.resolve({ title: "Old answer" });
      await flush(30);
      expect(h.client.getSnapshot().toolSteps).toEqual(before);
      if (transition !== "dispose") expect(before).toEqual([]);
    } finally {
      held.resolve({});
      h.client.dispose();
    }
  },
);
