import { it, expect, vi } from "vitest";
import {
  createWaypointClient,
  createMemoryStorage,
  type TransportEvent,
  type StoragePort,
} from "../../src/core/client";
import { config, deferred, flush } from "../support/client";
it.each(
  [
    "accepted",
    "accepted-away",
    "unconfirmed",
    "new-input",
    "same-input",
  ].flatMap((stage) => [false, true].map((saved) => ({ stage, saved }))),
)(
  "retains the right form composer text after $stage with storage=$saved",
  async ({ stage, saved }) => {
    const { createFormSession } = await import("../../src/core/form-session");
    const session = createFormSession({
      fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
      ids: () => "form-request",
    });
    const delivery = deferred<{ id: string }>();
    const storage = saved ? createMemoryStorage() : undefined;
    const base = config({ formSession: session, storage });
    const send = vi.fn(() => delivery.promise);
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.1",
          capabilities: ["form-fill"],
        }),
        read: async (id) => ({
          protocol: "1.1",
          id,
          title: "Form",
          messages: [],
          mode: "form-fill",
        }),
        send,
      },
    });
    try {
      await client.ready;
      await client.setDraft("Captured form input");
      const pending = client.send();
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
      if (stage === "accepted-away" || stage === "unconfirmed")
        await client.switchConversation("other");
      if (stage === "new-input" || stage === "same-input")
        await client.setDraft("Newer input");
      if (stage === "same-input") await client.setDraft("Captured form input");
      if (stage === "unconfirmed") delivery.reject({ code: "unavailable" });
      else delivery.resolve({ id: "accepted" });
      await pending;
      if (stage !== "accepted-away" && stage !== "unconfirmed")
        await client.switchConversation("other");
      await client.switchConversation("conversation-a");
      expect(client.getSnapshot().draft).toBe(
        stage === "accepted" || stage === "accepted-away"
          ? ""
          : stage === "new-input"
            ? "Newer input"
            : "Captured form input",
      );
      expect(send).toHaveBeenCalledTimes(1);
      if (saved) {
        const reload = createWaypointClient(base);
        try {
          await reload.ready;
          expect(reload.getSnapshot().draft).toBe(client.getSnapshot().draft);
        } finally {
          reload.dispose();
        }
      }
    } finally {
      delivery.resolve({ id: "accepted" });
      client.dispose();
    }
  },
);
it.each(
  [false, true].flatMap((saved) =>
    [false, true].flatMap((reverse) =>
      [false, true].map((firstAccepted) => ({ saved, reverse, firstAccepted })),
    ),
  ),
)(
  "settles two form sends after returning (storage=$saved, reverse=$reverse, firstAccepted=$firstAccepted)",
  async ({ saved, reverse, firstAccepted }) => {
    const { createFormSession } = await import("../../src/core/form-session");
    let id = 0;
    const storage = saved ? createMemoryStorage() : undefined;
    const first = deferred<{ id: string }>(),
      second = deferred<{ id: string }>();
    const send = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const base = config({
      storage,
      formSession: createFormSession({
        fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
        ids: () => `request-${++id}`,
      }),
    });
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        send,
        negotiate: async () => ({
          protocol: "1.1",
          capabilities: ["form-fill"],
        }),
        read: async (at) => ({
          protocol: "1.1",
          id: at,
          title: "Form",
          mode: "form-fill",
          messages: [],
        }),
      },
    });
    try {
      await client.ready;
      await client.setDraft("First");
      const pending = client.send();
      await flush();
      expect(send).toHaveBeenCalledTimes(1);
      await client.switchConversation("other");
      await client.switchConversation("conversation-a");
      await client.setDraft("First Suggested");
      const later = client.send();
      await flush();
      expect(send).toHaveBeenCalledTimes(2);
      const settleFirst = async () => {
        if (firstAccepted) first.resolve({ id: "accepted-first" });
        else first.reject({ code: "refused" });
        await flush();
      };
      const settleSecond = async () => {
        second.resolve({ id: "accepted-second" });
        await flush();
      };
      if (reverse) {
        await settleSecond();
        expect(client.getSnapshot().draft).toBe("");
        await settleFirst();
      } else {
        await settleFirst();
        expect(client.getSnapshot().draft).toBe("First Suggested");
        await settleSecond();
      }
      await Promise.all([pending, later]);
      expect(client.getSnapshot().draft).toBe("");
      await client.switchConversation("other");
      await client.switchConversation("conversation-a");
      expect(client.getSnapshot().draft).toBe("");
      if (storage) {
        const reload = createWaypointClient(config({ storage }));
        await reload.ready;
        expect(reload.getSnapshot().draft).toBe("");
        reload.dispose();
      }
    } finally {
      first.resolve({ id: "cleanup-first" });
      second.resolve({ id: "cleanup-second" });
      client.dispose();
    }
  },
);

it("reopened form mode refuses reads, plans and flows at core entry points", async () => {
  const cfg = config();
  let deliver: (e: TransportEvent) => void = () => {};
  cfg.transport.read = async () => ({
    protocol: "1.1",
    id: "conversation-a",
    title: "Form",
    messages: [],
    mode: "form-fill",
    subject: {
      key: "draft-a",
      resource: "items",
      label: "Item",
      route: "/items/new",
      state: "pending",
    },
  });
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill", "plans", "flows"],
  });
  cfg.transport.subscribe = (_id, listener) => {
    deliver = listener;
    return () => {};
  };
  const read = vi.fn(),
    run = vi.fn();
  cfg.reads = { manifest: [], request: read };
  cfg.flowSource = { list: async () => [], setFavourite: async () => {}, run };
  const c = createWaypointClient(cfg);
  await c.ready;
  deliver({
    type: "frame",
    frame: {
      protocol: "1.1",
      sequence: 1,
      type: "tool.call",
      call: {
        id: "read",
        operation: "items.list",
        method: "GET",
        path: "/items",
        query: {},
      },
    },
  });
  await c.runFlow("flow", {});
  await c.runPlan("plan", "digest");
  expect(read).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(
    await c.reply({
      kind: "tool-result",
      clientReplyId: "no",
      callId: "read",
      result: {},
    }),
  ).toBe(false);
  c.dispose();
});
it("form chat sends field-projected form requests and refuses ordinary replies", async () => {
  const { createFormSession } = await import("../../src/core/form-session");
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: () => "form-request",
  });
  const cfg = config({ formSession: session });
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  cfg.transport.read = async () => ({
    protocol: "1.1",
    id: "conversation-a",
    title: "Form",
    messages: [],
    mode: "form-fill",
    subject: {
      key: "draft-a",
      resource: "items",
      label: "Item",
      route: "/items/new",
      state: "pending",
    },
  });
  const send = vi.spyOn(cfg.transport, "send");
  const c = createWaypointClient(cfg);
  await c.ready;
  await c.setDraft("Fill this");
  await c.send();
  expect(send.mock.calls[0]?.[0].kind).toBe("form-fill");
  expect(
    await c.reply({
      kind: "message",
      clientReplyId: "general",
      clientMessageId: "general",
      content: "No fields",
    }),
  ).toBe(false);
  c.dispose();
});
it("does not route form regeneration through general message version adapters", async () => {
  const cfg = config();
  cfg.transport.read = async () => ({
    protocol: "1.0",
    id: "conversation-a",
    title: "Form",
    mode: "form-fill",
    subject: {
      key: "draft-a",
      resource: "items",
      label: "Item",
      route: "/items/new",
      state: "pending",
    },
    messages: [
      {
        id: "assistant",
        role: "assistant",
        content: "Draft",
        blocks: [],
        createdAt: 0,
      },
    ],
  });
  const regenerate = vi.fn();
  cfg.versions = { regenerate, edit: vi.fn(), select: vi.fn() };
  const c = createWaypointClient(cfg);
  await c.ready;
  await c.regenerate("assistant");
  expect(regenerate).not.toHaveBeenCalled();
  c.dispose();
});
it("scopes ordinary composer followups to the child field", async () => {
  const { createFormSession } = await import("../../src/core/form-session");
  const s = createFormSession({
    fields: [
      { name: "title", label: "Title", tier: "low", value: "" },
      { name: "summary", label: "Summary", tier: "low", value: "" },
    ],
    ids: () => "child-request",
  });
  const cfg = config({ formSession: s });
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  cfg.transport.read = async () => ({
    protocol: "1.1",
    id: "conversation-a",
    title: "Child",
    messages: [],
    mode: "form-fill",
    subject: {
      key: "draft-a",
      resource: "items",
      label: "Item",
      route: "/items/new",
      state: "pending",
    },
    parentConversationId: "root",
    field: "title",
  });
  const send = vi.spyOn(cfg.transport, "send");
  const c = createWaypointClient(cfg);
  await c.ready;
  await c.setDraft("Refine it");
  await c.send();
  const reply = send.mock.calls[0]![0];
  expect(reply.kind).toBe("form-fill");
  if (reply.kind === "form-fill") {
    expect(reply.request.field).toBe("title");
    expect(reply.request.fields.map((f) => f.name)).toEqual(["title"]);
  }
  c.dispose();
});
it("reuses failed composer form requests until the material changes", async () => {
  const { createFormSession } = await import("../../src/core/form-session");
  let serial = 0;
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: () => `request-${++serial}`,
  });
  const cfg = config({ formSession: session });
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  cfg.transport.read = async (id) => ({
    protocol: "1.1",
    id,
    title: "Form",
    messages: [],
    mode: "form-fill",
  });
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error("Response lost"))
    .mockResolvedValue({ id: "accepted" });
  cfg.transport.send = send;
  const c = createWaypointClient(cfg);
  await c.ready;
  await c.setDraft("Fill this");
  await c.send();
  await c.send();
  expect(send.mock.calls[1]![0]).toEqual(send.mock.calls[0]![0]);
  await c.setDraft("Different material");
  await c.send();
  expect(send.mock.calls[2]![0].clientReplyId).not.toBe(
    send.mock.calls[0]![0].clientReplyId,
  );
  c.dispose();
});

async function formFixture(storage: StoragePort | undefined) {
  const { createFormSession } = await import("../../src/core/form-session");
  let serial = 0;
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: () => `form-${++serial}`,
  });
  const requests: ReturnType<typeof deferred<{ id: string }>>[] = [];
  const base = config({ formSession: session, storage });
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => ({ protocol: "1.1", capabilities: ["form-fill"] }),
      read: async (id) => ({
        protocol: "1.1",
        id,
        title: "Form",
        messages: [],
        mode: "form-fill",
      }),
      send: () => {
        const request = deferred<{ id: string }>();
        requests.push(request);
        return request.promise;
      },
    },
  });
  await client.ready;
  return {
    client,
    requests,
    close() {
      for (const request of requests) request.resolve({ id: "cleanup" });
      client.dispose();
    },
  };
}

for (const saved of [false, true]) {
  it(`accepts the original form after returning without touching newer input (storage=${saved})`, async () => {
    const storage = saved ? createMemoryStorage() : undefined;
    const f = await formFixture(storage);
    try {
      await f.client.setDraft("A captured");
      const sending = f.client.send();
      await flush();
      await f.client.switchConversation("B");
      await f.client.setDraft("B input");
      await f.client.switchConversation("conversation-a");
      await f.client.setDraft("A replacement");
      await f.client.setDraft("A captured");
      f.requests[0]!.resolve({ id: "accepted" });
      await sending;
      expect(f.client.getSnapshot().draft).toBe("A captured");
      await f.client.switchConversation("B");
      expect(f.client.getSnapshot().draft).toBe("B input");
      await f.client.switchConversation("conversation-a");
      expect(f.client.getSnapshot().draft).toBe("A captured");
    } finally {
      f.close();
    }
  });

  it(`clears an unchanged original form after leaving and returning (storage=${saved})`, async () => {
    const storage = saved ? createMemoryStorage() : undefined;
    const f = await formFixture(storage);
    try {
      await f.client.setDraft("A captured");
      const sending = f.client.send();
      await flush();
      await f.client.switchConversation("B");
      await f.client.setDraft("B input");
      await f.client.switchConversation("conversation-a");
      f.requests[0]!.resolve({ id: "accepted" });
      await sending;
      expect(f.client.getSnapshot().draft).toBe("");
      await f.client.switchConversation("B");
      expect(f.client.getSnapshot().draft).toBe("B input");
      await f.client.switchConversation("conversation-a");
      expect(f.client.getSnapshot().draft).toBe("");
    } finally {
      f.close();
    }
  });

  it(`does not release the next form's sending state when the original is accepted (storage=${saved})`, async () => {
    const f = await formFixture(saved ? createMemoryStorage() : undefined);
    try {
      await f.client.setDraft("A captured");
      const a = f.client.send();
      await flush();
      await f.client.switchConversation("B");
      await f.client.setDraft("B captured");
      const b = f.client.send();
      await flush();
      expect(f.requests).toHaveLength(2);
      f.requests[0]!.resolve({ id: "A accepted" });
      await a;
      expect(f.client.getSnapshot().draft).toBe("B captured");
      expect(f.client.getSnapshot().sending).toBe(true);
      expect(f.client.getSnapshot().problem).toBeNull();
      f.requests[1]!.resolve({ id: "B accepted" });
      await b;
      expect(f.client.getSnapshot().sending).toBe(false);
      await f.client.switchConversation("conversation-a");
      expect(f.client.getSnapshot().draft).toBe("");
    } finally {
      f.close();
    }
  });
}

it("ends form sending at acceptance while its draft storage write is paused", async () => {
  const memory = createMemoryStorage();
  const entered = deferred<void>();
  const release = deferred<void>();
  let hold = false;
  const f = await formFixture({
    ...memory,
    compareAndSet: async (key, expected, value) => {
      if (hold) {
        entered.resolve();
        await release.promise;
      }
      return memory.compareAndSet!(key, expected, value);
    },
  });
  let sending: Promise<boolean> | undefined;
  try {
    await f.client.setDraft("Captured");
    sending = f.client.send();
    await flush();
    hold = true;
    f.requests[0]!.resolve({ id: "accepted" });
    await entered.promise;
    expect(f.client.getSnapshot().sending).toBe(false);
    expect(f.client.getSnapshot().draft).toBe("");
    release.resolve();
    await sending;
  } finally {
    release.resolve();
    f.close();
    await sending;
  }
});

it("keeps newer foreign input after an original form is accepted while away", async () => {
  const memory = createMemoryStorage();
  const f = await formFixture(memory);
  const foreign = createWaypointClient(config({ storage: memory }));
  try {
    await foreign.ready;
    await f.client.setDraft("Captured");
    const sending = f.client.send();
    await flush();
    await f.client.switchConversation("B");
    await f.client.setDraft("B input");
    await foreign.setDraft("Newer foreign input");
    f.requests[0]!.resolve({ id: "accepted" });
    await sending;
    expect(f.client.getSnapshot().draft).toBe("B input");
    expect(f.client.getSnapshot().problem).toBeNull();
    await f.client.switchConversation("conversation-a");
    expect(f.client.getSnapshot().draft).toBe("Newer foreign input");
    const raw = await memory.get(
      JSON.stringify(["waypoint", "account-a", "conversation-a"]),
    );
    expect((JSON.parse(raw!) as { draft: string }).draft).toBe(
      "Newer foreign input",
    );
  } finally {
    f.close();
    foreign.dispose();
  }
});

it("keeps an accepted form clear and its failed write in the origin while away", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const memory = createMemoryStorage();
  let broken = false;
  const f = await formFixture({
    ...memory,
    compareAndSet: async (key, expected, value) => {
      if (broken) throw new Error("Synthetic write failure");
      return memory.compareAndSet!(key, expected, value);
    },
  });
  try {
    await f.client.setDraft("Captured");
    const sending = f.client.send();
    await flush();
    await f.client.switchConversation("B");
    await f.client.setDraft("B input");
    broken = true;
    f.requests[0]!.resolve({ id: "accepted" });
    await sending;
    expect(f.client.getSnapshot().draft).toBe("B input");
    expect(f.client.getSnapshot().problem).toBeNull();
    await f.client.switchConversation("conversation-a");
    expect(f.client.getSnapshot().draft).toBe("");
    expect(f.client.getSnapshot().problem?.id).toBe("storage-write");
    broken = false;
    await f.client.switchConversation("B");
    await f.client.switchConversation("conversation-a");
    expect(f.client.getSnapshot().draft).toBe("");
    const raw = await memory.get(
      JSON.stringify(["waypoint", "account-a", "conversation-a"]),
    );
    expect((JSON.parse(raw!) as { draft: string }).draft).toBe("");
  } finally {
    f.close();
    error.mockRestore();
  }
});

it("keeps form input recoverable when creating its request throws", async () => {
  const { createFormSession } = await import("../../src/core/form-session");
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: () => "request",
  });
  vi.spyOn(session, "begin").mockImplementationOnce(() => {
    throw new Error("Synthetic begin failure");
  });
  const base = config({ formSession: session, storage: createMemoryStorage() });
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => ({ protocol: "1.1", capabilities: ["form-fill"] }),
      read: async (id) => ({
        protocol: "1.1",
        id,
        title: "Form",
        messages: [],
        mode: "form-fill",
      }),
    },
  });
  try {
    await client.ready;
    await client.setDraft("Captured form text");
    await expect(client.send()).rejects.toThrow("Synthetic begin failure");
    expect(client.getSnapshot().sending).toBe(false);
    expect(client.getSnapshot().draft).toBe("Captured form text");
    await client.switchConversation("other");
    await client.switchConversation("conversation-a");
    expect(client.getSnapshot().draft).toBe("Captured form text");
    await client.send();
    expect(client.getSnapshot().draft).toBe("");
  } finally {
    client.dispose();
  }
});
