import { afterEach, expect, it, vi } from "vitest";
import type {
  ClientConfig,
  TransportEvent,
  WaypointClient,
} from "../../src/core/client";
import type { Conversation, Reply } from "../../src/protocol/generated";
import { REPLY_STALL_MS } from "../../src/core/reply-state";
import { config, createManualClock, flush } from "../support/client";

const chunk: {
  loads: number;
  wait?: Promise<void>;
  finished?: Promise<void>;
  release?: () => void;
  fail: boolean;
  onRecover?: () => void;
} = {
  loads: 0,
  fail: false,
};

const clients = new Set<WaypointClient>();

afterEach(async () => {
  for (const client of clients) client.dispose();
  chunk.release?.();
  await chunk.finished;
  clients.clear();
  chunk.finished = undefined;
  chunk.release = undefined;
  vi.doUnmock("../../src/core/on-demand");
  vi.resetModules();
  chunk.loads = 0;
  chunk.wait = undefined;
  chunk.fail = false;
  chunk.onRecover = undefined;
});

const ordinary = (id = "conversation-a"): Conversation => ({
  protocol: "1.0",
  id,
  title: "Chat",
  messages: [
    { id: "user", role: "user", content: "Question", blocks: [], createdAt: 0 },
  ],
});

async function load(extra: Partial<ClientConfig> = {}) {
  vi.resetModules();
  vi.doMock("../../src/core/on-demand", async (original) => {
    chunk.loads++;
    let finish!: () => void;
    chunk.finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    try {
      await chunk.wait;
      if (chunk.fail) throw new Error("observer unavailable");
      const actual =
        await original<typeof import("../../src/core/on-demand")>();
      return {
        ...actual,
        createOnDemand(context: Parameters<typeof actual.createOnDemand>[0]) {
          const actions = actual.createOnDemand(context);
          return {
            ...actions,
            recover(...args: Parameters<typeof actions.recover>) {
              const result = actions.recover(...args);
              chunk.onRecover?.();
              return result;
            },
          };
        },
      };
    } finally {
      finish();
    }
  });
  const { createWaypointClient } = await import("../../src/core/client");
  const client = createWaypointClient(config(extra));
  clients.add(client);
  return client;
}

async function releaseChunk(): Promise<void> {
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  chunk.release?.();
  await chunk.finished;
  await flush();
}

async function lazyWriter(extra: Partial<ClientConfig> = {}, versioned = true) {
  const base = config(extra);
  const manual = createManualClock(1000);
  const current: Conversation = {
    ...ordinary(),
    messages: [
      ...ordinary().messages,
      {
        id: "assistant",
        role: "assistant",
        content: "Partial",
        blocks: [],
        createdAt: 1,
        status: "writing",
        versionIndex: 2,
      },
    ],
  };
  let listener: (event: TransportEvent) => void = () => {};
  let capabilities = ["reply-stop"];
  let issued = 0;
  let negotiating = 0;
  let negotiationWait: Promise<void> | undefined;
  let readWait: Promise<void> | undefined;
  let rejectReads = false;
  let protocol = "1.0";
  let expired = false;
  let refuse = false;
  let throwing = false;
  let sequence = 0;
  let reads = 0;
  const sent = vi.fn(
    async (_reply: Reply, _id: string, context?: { agreementId: string }) => {
      if (expired || context?.agreementId !== `binding-${issued}`)
        throw { code: "agreement-expired", id: "agreement" };
      return { id: "sent" };
    },
  );
  const regenerate = vi.fn(async () => {});
  const negotiate = async () => {
    await negotiationWait;
    if (refuse) throw new Error("negotiation unavailable");
    expired = false;
    return {
      protocol,
      capabilities,
      agreementId: `binding-${++issued}`,
    };
  };
  const client = await load({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    ...(versioned && {
      versions: {
        regenerate,
        edit: vi.fn(async () => {}),
        select: vi.fn(async () => {}),
      },
    }),
    transport: {
      ...base.transport,
      negotiate: () => {
        negotiating++;
        if (throwing) throw new Error("negotiation unavailable");
        return negotiate();
      },
      read: vi.fn(async (id) => {
        reads++;
        if (expired || (rejectReads && issued > 1)) {
          const { ConversationReadError } =
            await import("../../src/core/client");
          throw new ConversationReadError(id, 409, {
            code: "agreement-expired",
            id: "agreement",
          });
        }
        const snapshot = { ...structuredClone(current), id };
        if (readWait) {
          const wait = readWait;
          readWait = undefined;
          await wait;
        }
        return snapshot;
      }),
      send: sent,
      subscribe: (_id, next) => {
        listener = next;
        return () => {};
      },
    },
  });
  await client.ready;
  return {
    client,
    manual,
    sent,
    reads: () => reads,
    holdRead(wait: Promise<void>) {
      readWait = wait;
    },
    refuseRead(value: boolean) {
      rejectReads = value;
    },
    refuseNegotiation(value: boolean) {
      refuse = value;
    },
    // The transport throws instead of returning a promise that rejects.
    throwNegotiation() {
      throwing = true;
    },
    // The host takes the agreement it last refused again.
    honour() {
      expired = false;
    },
    replacementProtocol(value: string) {
      protocol = value;
    },
    async beginRenew(next = ["reply-stop"], failed = false) {
      expired = true;
      capabilities = next;
      refuse = failed;
      void client.refresh();
      await vi.waitFor(() => expect(negotiating).toBeGreaterThan(1));
    },
    retry(wait?: Promise<void>) {
      refuse = false;
      rejectReads = false;
      negotiationWait = wait;
      return client.refresh();
    },
    delta(text: string) {
      current.messages[1]!.content += text;
      listener({
        type: "frame",
        frame: {
          type: "text.delta",
          protocol: "1.0",
          sequence: ++sequence,
          messageId: "assistant",
          text,
        },
      });
    },
    end(status: "completed" | "failed" | "unavailable" | "stopped") {
      current.messages[1]!.status = status;
      listener({
        type: "frame",
        frame: {
          type: "message.end",
          protocol: "1.0",
          sequence: ++sequence,
          messageId: "assistant",
          status,
        },
      });
    },
    regenerate,
    negotiations: () => negotiating,
    holdNegotiation(wait: Promise<void>) {
      negotiationWait = wait;
    },
    shown: () => client.getSnapshot().conversation!.messages.at(-1)!,
    async renew(next: string[], failed = false) {
      expired = true;
      capabilities = next;
      refuse = failed;
      await client.refresh();
      await vi.waitFor(() =>
        expect(
          issued > 1 || client.getSnapshot().problem?.id === "agreement",
        ).toBe(true),
      );
    },
    mode(value: Conversation["mode"]) {
      current.mode = value;
    },
    set(value: Partial<Conversation["messages"][number]>) {
      current.messages[1] = { ...current.messages[1]!, ...value };
    },
    start(versionIndex?: number) {
      listener({
        type: "frame",
        frame: {
          type: "message.start",
          protocol: "1.0",
          sequence: ++sequence,
          messageId: "assistant",
          role: "assistant",
          ...(versionIndex !== undefined && { versionIndex }),
        },
      });
    },
    holdChunk() {
      chunk.wait = new Promise<void>((resolve) => {
        chunk.release = resolve;
      });
    },
  };
}

it("keeps an in-flight agreement read on an ordinary retry", async () => {
  const h = await lazyWriter();
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    await h.beginRenew();
    await flush();
    h.refuseRead(true);
    await h.client.refresh();
    const retrying = h.retry();
    await flush();
    expect(h.negotiations()).toBe(2);
    release();
    await retrying;
  } finally {
    release();
  }
});

it.each(["before", "during"] as const)(
  "does not send Stop pressed %s an agreement refusal",
  async (position) => {
    const h = await lazyWriter();
    let release!: () => void;
    h.holdNegotiation(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    h.holdChunk();
    let stopping: Promise<void>;
    if (position === "before") {
      stopping = h.client.stopReply();
      await vi.waitFor(() => expect(chunk.loads).toBe(1));
      h.delta(" kept");
    }
    await h.beginRenew();
    if (position === "during") stopping = h.client.stopReply();
    try {
      release();
      chunk.release?.();
      if (position === "before") await chunk.finished;
      await stopping!;
      expect(h.sent).not.toHaveBeenCalled();
      expect(h.shown()).toMatchObject({
        status: "writing",
        content: position === "before" ? "Partial kept" : "Partial",
      });
    } finally {
      release();
    }
  },
);

it("sends the captured Stop version after a lower replica read", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ versionIndex: 1, content: "Replica" });
  await h.client.refresh();
  chunk.release!();
  await stopping;
  expect(h.sent).toHaveBeenCalledOnce();
  expect(h.sent.mock.calls[0]?.[0]).toMatchObject({
    kind: "stop",
    messageId: "assistant",
    versionIndex: 2,
  });
  expect(h.shown()).toMatchObject({ status: "stopped", content: "Partial" });
  const kept = structuredClone(h.shown());
  h.start(1);
  h.start(2);
  expect(h.shown()).toEqual(kept);
});

it.each([
  "completed",
  "failed",
  "unavailable",
  "stopped",
  "writing",
  undefined,
] as const)(
  "shows the last authoritative %s status and text while Stop waits and after it ends",
  async (status) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.set({ status, content: "Host body" });
    await h.client.refresh();
    const views: Array<{ status?: string; content: string }> = [];
    h.client.subscribe(() => {
      if (status === "writing" && h.shown().status === "stopped") return;
      views.push({ status: h.shown().status, content: h.shown().content });
    });
    expect(h.client.isStoppingReply()).toBe(status === "writing");
    chunk.fail = true;
    chunk.release!();
    await stopping;
    expect(h.shown()).toMatchObject({ status, content: "Host body" });
    expect(h.sent).not.toHaveBeenCalled();
    expect(
      views.every(
        (view) => view.status === status && view.content === "Host body",
      ),
    ).toBe(true);
  },
);

it("leaves the reply unchanged and publishes once when dispose withdraws an unsent Stop", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.delta(" kept");
  const views: Array<{ status: string | undefined; content: string }> = [];
  h.client.subscribe(() => {
    views.push({ status: h.shown().status, content: h.shown().content });
    if (views.length === 1) void h.client.stopReply();
  });
  h.client.dispose();
  expect(h.shown()).toMatchObject({
    status: "writing",
    content: "Partial kept",
  });
  expect(views).toEqual([{ status: "writing", content: "Partial kept" }]);
  chunk.release!();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
});

it("shows the latest raw host status while an unsent Stop waits and after it is withdrawn", async () => {
  const h = await lazyWriter();
  h.start(2);
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ status: "failed", content: "Failed body" });
  await h.client.refresh();
  h.set({ status: "writing", content: "Resumed body" });
  await h.client.refresh();
  chunk.fail = true;
  chunk.release!();
  await stopping;
  expect(h.shown()).toMatchObject({
    status: "failed",
    content: "Resumed body",
  });
});

it("keeps a dispatched Stop pending through a newer start", async () => {
  const h = await lazyWriter();
  let release!: () => void;
  const answer = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.sent.mockImplementationOnce(async () => {
    await answer;
    return { id: "sent" };
  });
  let done = false;
  const stopping = h.client.stopReply().then(() => {
    done = true;
  });
  try {
    await vi.waitFor(() => expect(h.sent).toHaveBeenCalledOnce());
    h.start(3);
    await flush();
    expect(done).toBe(false);
  } finally {
    release();
    await stopping;
  }
});

it("stops the successor, not the reply an unsent Stop was pressed on", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const first = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.start(3);
  const second = h.client.stopReply();
  await releaseChunk();
  await Promise.all([first, second]);
  h.delta(" hidden");
  expect(h.sent).toHaveBeenCalledOnce();
  expect(h.shown()).toMatchObject({ status: "stopped", content: "" });
});

it("withdraws an unsent Stop when a read shows another reply being written in its place", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ id: "next", content: "Next" });
  await h.client.refresh();
  expect(h.client.isStoppingReply()).toBe(false);
  await releaseChunk();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.shown()).toMatchObject({
    id: "next",
    status: "writing",
    content: "Next",
  });
});

it("tells a view that reads first that a new attempt is no longer stopping", async () => {
  const h = await lazyWriter();
  const seen: boolean[] = [];
  h.client.subscribe(() => seen.push(h.client.isStoppingReply()));
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  expect(seen.at(-1)).toBe(true);
  seen.length = 0;
  h.start();
  expect(seen.length).toBeGreaterThan(0);
  expect(seen).not.toContain(true);
  await releaseChunk();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
});

it("shows the start captured by Stop, not an older read status, after the Stop ends unsent", async () => {
  const h = await lazyWriter();
  h.set({ status: "failed", content: "Old failure" });
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const reading = h.client.refresh();
  await flush();
  h.set({ status: "writing", versionIndex: 3, content: "" });
  h.start(3);
  h.delta("Live");
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  release();
  await reading;
  chunk.fail = true;
  await releaseChunk();
  await stopping;
  expect(h.shown()).toMatchObject({
    status: "writing",
    content: "Live",
    versionIndex: 3,
  });
});

it("shows a same-version restart, not an older read status, after the Stop ends unsent", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ status: "failed", content: "Old failure" });
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const reading = h.client.refresh();
  await flush();
  h.set({ status: "writing", content: "" });
  h.start(2);
  h.delta("Live");
  release();
  await reading;
  chunk.fail = true;
  await releaseChunk();
  await stopping;
  expect(h.shown()).toMatchObject({
    status: "writing",
    content: "Live",
    versionIndex: 2,
  });
});

it("keeps a streamed ending when dispose withdraws Stop before the ending's read", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    h.end("failed");
    h.client.dispose();
    expect(h.shown()).toMatchObject({ status: "failed", content: "Partial" });
    await releaseChunk();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it("keeps the host ending across a read issued before that ending while Stop waits", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const reading = h.client.refresh();
  await flush();
  h.delta(" kept");
  h.end("failed");
  release();
  await reading;
  const views: Array<{ status?: string; content: string }> = [];
  h.client.subscribe(() =>
    views.push({ status: h.shown().status, content: h.shown().content }),
  );
  expect(h.client.isStoppingReply()).toBe(false);
  chunk.fail = true;
  chunk.release!();
  await stopping;
  expect(h.shown()).toMatchObject({
    status: "failed",
    content: "Partial kept",
  });
  expect(h.sent).not.toHaveBeenCalled();
  expect(
    views.every(
      (view) => view.status === "failed" && view.content === "Partial kept",
    ),
  ).toBe(true);
});

it("never changes a successor when its read cancels Stop", async () => {
  const h = await lazyWriter();
  const seen: string[] = [];
  h.client.subscribe(() => {
    if (h.shown().versionIndex === 3) seen.push(h.shown().content);
  });
  h.set({ versionIndex: 3, content: "New" });
  await h.client.refresh();
  const ordinaryPublications = seen.splice(0);
  expect(ordinaryPublications.length).toBeGreaterThan(0);
  h.set({ versionIndex: 2, content: "Partial" });
  await h.client.refresh();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ versionIndex: 3, content: "New" });
  await h.client.refresh();
  expect(seen.slice(0, ordinaryPublications.length)).toEqual(
    ordinaryPublications,
  );
  expect(new Set(seen)).toEqual(new Set(ordinaryPublications));
  await releaseChunk();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
});

it("withdraws an unsent Stop when the conversation becomes restricted", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.mode("form-fill");
  await h.client.refresh();
  const reads = h.reads();
  chunk.release!();
  await stopping;
  await flush();
  expect(h.reads()).toBe(reads);
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.shown().status).toBe("writing");
  expect(h.client.getSnapshot().problem).toBeNull();
  expect(h.client.canStopReply()).toBe(false);
});

it.each(
  (["dispose", "refusal"] as const).flatMap((cause) =>
    ([2, undefined] as const).map((number) => [cause, number] as const),
  ),
)(
  "keeps the text of a same-version restart when %s withdraws Stop (start %s)",
  async (cause, number) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.set({ content: "" });
    h.start(number);
    h.delta("x");
    await flush();
    let go!: () => void;
    if (cause === "dispose") h.client.dispose();
    else {
      h.holdNegotiation(
        new Promise<void>((resolve) => {
          go = resolve;
        }),
      );
      await h.beginRenew();
      await flush();
    }
    try {
      expect(h.shown()).toMatchObject({
        status: "writing",
        content: "x",
        versionIndex: 2,
      });
    } finally {
      go?.();
      chunk.release!();
      await stopping;
    }
  },
);

it("sends no Stop for a reply that a read no longer shows", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ id: "other", content: "Other", status: "completed" });
  await h.client.refresh();
  await releaseChunk();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
});

it("keeps streamed text when an older read lands while Stop waits", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const reading = h.client.refresh();
  await new Promise<void>((resolve) => setImmediate(resolve));
  h.delta(" middle");
  release();
  await reading;
  expect(h.shown().content).toBe("Partial middle");
  const views: string[] = [];
  h.client.subscribe(() => {
    if (h.shown().status === "writing") views.push(h.shown().content);
  });
  chunk.fail = true;
  chunk.release!();
  await stopping;
  expect(views.length).toBeGreaterThan(0);
  expect(views.every((text) => text === "Partial middle")).toBe(true);
});

it.each(
  (["read", "frame"] as const).flatMap((source) =>
    (["completed", "failed", "unavailable", "stopped"] as const).map(
      (status) => [source, status] as const,
    ),
  ),
)(
  "keeps the latest host %s status %s through a negotiation failure while Stop waits",
  async (source, status) => {
    const h = await lazyWriter();
    h.holdChunk();
    let done = false;
    const stopping = h.client.stopReply().then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    if (source === "read") {
      h.set({ status, content: "Partial finished" });
      await h.client.refresh();
    } else h.end(status);
    await h.renew(["reply-stop"], true);
    try {
      await vi.waitFor(() => expect(done).toBe(true));
      expect(h.shown().status).toBe(status);
      expect(h.shown().content).toBe(
        source === "read" ? "Partial finished" : "Partial",
      );
      expect(h.sent).not.toHaveBeenCalled();
    } finally {
      chunk.release!();
      await stopping;
    }
  },
);

it("keeps the existing stopped behavior after a transport lost answer", async () => {
  const h = await lazyWriter();
  h.sent.mockImplementationOnce(async () => {
    throw new Error("answer lost");
  });
  await h.client.stopReply();
  expect(h.sent).toHaveBeenCalledOnce();
  expect(h.shown()).toMatchObject({ status: "stopped", content: "Partial" });
  expect(h.client.getSnapshot().problem).not.toBeNull();
  h.delta(" tail");
  expect(h.shown().content).toBe("Partial");
  expect(h.client.canStopReply()).toBe(false);
});

it("ends the stopped display at the read after a transport refused answer", async () => {
  const h = await lazyWriter();
  h.sent.mockImplementationOnce(async () => {
    throw { code: "refused", id: "stop" };
  });
  await h.client.stopReply();
  expect(h.sent).toHaveBeenCalledOnce();
  expect(h.shown()).toMatchObject({ status: "writing", content: "Partial" });
  expect(h.client.getSnapshot().problem?.code).toBe("refused");
  h.delta(" tail");
  expect(h.shown().content).toBe("Partial tail");
  expect(h.client.canStopReply()).toBe(true);
});

it("cancels Stop when a subscriber starts a new attempt while it is stopping", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  let replaced = false;
  h.client.subscribe(() => {
    if (!replaced && h.client.isStoppingReply()) {
      replaced = true;
      h.start(3);
    }
  });
  let done = false;
  const stopping = h.client.stopReply().then(() => {
    done = true;
  });
  try {
    await vi.waitFor(() => expect(done).toBe(true));
    expect(h.shown()).toMatchObject({
      status: "writing",
      content: "",
      versionIndex: 3,
    });
    expect(h.sent).not.toHaveBeenCalled();
  } finally {
    chunk.release!();
    await stopping;
  }
});

it("does not cancel a handed Stop when another request stalls the binding", async () => {
  const h = await lazyWriter();
  let release!: () => void;
  const answer = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.sent.mockImplementationOnce(async () => {
    await answer;
    throw { code: "refused", id: "stop" };
  });
  let done = false;
  const stopping = h.client.stopReply().then(() => {
    done = true;
  });
  try {
    await vi.waitFor(() => expect(h.sent).toHaveBeenCalledOnce());
    await h.renew(["reply-stop"], true);
    await flush();
    expect(done).toBe(false);
    release();
    await stopping;
    expect(h.shown().status).toBe("stopped");
  } finally {
    release();
  }
});

it("a handed Stop keeps suppressing frames against a later terminal read", async () => {
  const h = await lazyWriter();
  await h.client.stopReply();
  h.set({ status: "completed" });
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const reading = h.client.refresh();
  try {
    await flush();
    h.delta(" late");
    release();
    await reading;
    expect(h.shown()).toMatchObject({
      status: "completed",
      content: "Partial",
    });
  } finally {
    release();
  }
});

it("withdraws Stop on capability removal without waiting for its action import", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  let done = false;
  const stopping = h.client.stopReply().then(() => {
    done = true;
  });
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.delta(" middle");
  await h.renew([]);
  const reads = h.reads();
  try {
    await vi.waitFor(() => expect(done).toBe(true));
    await flush();
    expect(h.reads()).toBe(reads);
    expect(h.shown()).toMatchObject({
      status: "writing",
      content: "Partial middle",
    });
    expect(h.client.getSnapshot().problem).toBeNull();
    expect(h.sent).not.toHaveBeenCalled();
  } finally {
    chunk.release!();
    await stopping;
  }
});

it("withdraws an unsent Stop when a read supersedes its version, and not again when the old version returns", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  let done = false;
  const stopping = h.client.stopReply().then(() => {
    done = true;
  });
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  try {
    h.set({ versionIndex: 3, content: "New" });
    await h.client.refresh();
    await vi.waitFor(() => expect(done).toBe(true));
    expect(h.shown()).toMatchObject({
      status: "writing",
      content: "New",
      versionIndex: 3,
    });
    expect(h.client.getSnapshot().problem).toBeNull();
    h.set({ versionIndex: 2, content: "Reopened" });
    await h.client.refresh();
    expect(h.shown()).toMatchObject({ status: "writing", content: "Reopened" });
    expect(h.client.canStopReply()).toBe(true);
    expect(h.sent).not.toHaveBeenCalled();
  } finally {
    chunk.release!();
    await stopping;
  }
});

it("accepted regeneration preserves a handed Stop's transport wait", async () => {
  const h = await lazyWriter();
  let release!: () => void;
  const answer = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.sent.mockImplementationOnce(async () => {
    await answer;
    return { id: "sent" };
  });
  let done = false;
  const stopping = h.client.stopReply().then(() => {
    done = true;
  });
  try {
    await vi.waitFor(() => expect(h.sent).toHaveBeenCalledOnce());
    await h.client.regenerate("assistant");
    expect(h.regenerate).toHaveBeenCalledOnce();
    await flush();
    expect(done).toBe(false);
    release();
    await stopping;
  } finally {
    release();
  }
});

it("dispatches Stop without waiting for a replacement read or reconnect", async () => {
  const h = await lazyWriter();
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    await h.beginRenew();
    await vi.waitFor(() => expect(h.negotiations()).toBe(2));
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(h.sent).toHaveBeenCalledOnce());
    expect(h.sent.mock.calls[0]?.[2]).toEqual({ agreementId: "binding-2" });
    release();
    await stopping;
  } finally {
    release();
  }
});

it.each([
  "switch",
  "revisit",
  "same visit",
  "dispose",
  "newer",
  "unnumbered",
] as const)(
  "ends an unsent Stop wait on %s before negotiation answers",
  async (operation) => {
    const h = await lazyWriter();
    let release!: () => void;
    h.holdNegotiation(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    h.holdChunk();
    let done = false;
    const stopping = h.client.stopReply().then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    try {
      if (operation === "newer") h.start(3);
      else if (operation === "unnumbered") h.start();
      await h.beginRenew();
      if (operation === "dispose") h.client.dispose();
      else if (operation !== "newer" && operation !== "unnumbered") {
        await h.client.switchConversation(
          operation === "same visit" ? "conversation-a" : "other",
        );
        if (operation === "revisit")
          await h.client.switchConversation("conversation-a");
      }
      await vi.waitFor(() => expect(done).toBe(true));
      if (operation === "newer" || operation === "unnumbered")
        expect(h.shown().content).toBe("");
      expect(h.sent).not.toHaveBeenCalled();
      release();
      await releaseChunk();
      await stopping;
      expect(h.sent).not.toHaveBeenCalled();
    } finally {
      chunk.release!();
      release();
    }
  },
);

it.each(["completed", "failed", "unavailable", "stopped"] as const)(
  "withdraws an unsent Stop to the host's %s ending",
  async (status) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    await h.renew([], false);
    h.end(status);
    await releaseChunk();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
    expect(h.shown().status).toBe(status);
    expect(h.client.getSnapshot().problem).toBeNull();
  },
);

it("recovers dropped text across withdrawal and a stale read", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  let release!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    await h.beginRenew([]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    h.delta(" middle");
    chunk.release!();
    await stopping;
    h.delta(" tail");
    expect(h.shown()).toMatchObject({
      status: "writing",
      content: "Partial middle tail",
    });
    release();
    await h.client.refresh();
    expect(h.shown().content).toBe("Partial middle tail");
  } finally {
    release();
  }
});

it("withdraws an unsent Stop when optional actions fail to load", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.delta(" middle");
  chunk.fail = true;
  chunk.release!();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.shown()).toMatchObject({
    status: "writing",
    content: "Partial middle",
  });
  expect(h.client.getSnapshot().problem).not.toBeNull();
});

it("withdraws a queued Stop at a negotiation failure while actions still load", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  let done = false;
  const stopping = h.client.stopReply().then(() => {
    done = true;
  });
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  await h.renew(["reply-stop"], true);
  try {
    await vi.waitFor(() => expect(done).toBe(true));
    expect(h.shown().status).toBe("writing");
    expect(h.client.getSnapshot().problem?.id).toBe("agreement");
    expect(h.sent).not.toHaveBeenCalled();
    await h.retry();
    await releaseChunk();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
  } finally {
    chunk.release!();
  }
});

it.each(["switch", "revisit", "same visit", "dispose"] as const)(
  "drops a lazy Stop after %s",
  async (operation) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    if (operation === "dispose") h.client.dispose();
    else if (operation === "same visit")
      await h.client.switchConversation("conversation-a");
    else {
      await h.client.switchConversation("other");
      if (operation === "revisit")
        await h.client.switchConversation("conversation-a");
    }
    await releaseChunk();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
    if (operation !== "dispose") expect(h.shown().status).toBe("writing");
  },
);

it.each([1, 2, 3, undefined])(
  "binds a lazy Stop to its version across start %s",
  async (version) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.start(version);
    await releaseChunk();
    await stopping;
    // A restart of the same version is a new attempt; an older start is
    // ignored, as without Stop.
    if (version === 1) {
      expect(h.sent).toHaveBeenCalledOnce();
      expect(h.sent.mock.calls[0]?.[0]).toMatchObject({
        kind: "stop",
        versionIndex: 2,
      });
      expect(h.shown().status).toBe("stopped");
    } else expect(h.sent).not.toHaveBeenCalled();
  },
);

it("drops a lazy Stop when a read advances the reply version", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ versionIndex: 3, content: "New partial" });
  await h.client.refresh();
  await releaseChunk();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.shown()).toMatchObject({
    status: "writing",
    content: "New partial",
  });
});

function trackAbortListeners() {
  const tracked = new Map<
    AbortSignal,
    Map<EventListenerOrEventListenerObject, EventListener>
  >();
  const add = AbortSignal.prototype.addEventListener;
  const remove = AbortSignal.prototype.removeEventListener;
  const adding = vi
    .spyOn(AbortSignal.prototype, "addEventListener")
    .mockImplementation(function (this: AbortSignal, type, callback, options) {
      if (type !== "abort" || !callback)
        return add.call(this, type, callback, options);
      const callbacks =
        tracked.get(this) ??
        new Map<EventListenerOrEventListenerObject, EventListener>();
      tracked.set(this, callbacks);
      const listener: EventListener = (event) => {
        if (typeof options === "object" && options.once)
          callbacks.delete(callback);
        if (typeof callback === "function") callback.call(this, event);
        else callback.handleEvent(event);
      };
      callbacks.set(callback, listener);
      add.call(this, type, listener, options);
    });
  const removing = vi
    .spyOn(AbortSignal.prototype, "removeEventListener")
    .mockImplementation(function (this: AbortSignal, type, callback, options) {
      const listener = callback && tracked.get(this)?.get(callback);
      if (type === "abort" && callback) tracked.get(this)?.delete(callback);
      remove.call(this, type, listener ?? callback, options);
    });
  return {
    count: () =>
      [...tracked.values()].reduce((sum, callbacks) => sum + callbacks.size, 0),
    restore() {
      adding.mockRestore();
      removing.mockRestore();
    },
  };
}

it.each(
  [false, true].flatMap((fallback) =>
    (["finished", "withdrawn", "cancelled"] as const).map(
      (ending) => [fallback, ending] as const,
    ),
  ),
)(
  "releases Stop resources without native signal composition %s after %s",
  async (fallback, ending) => {
    const h = await lazyWriter();
    const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any")!;
    if (fallback)
      Object.defineProperty(AbortSignal, "any", {
        value: undefined,
        configurable: true,
      });
    const aborts = trackAbortListeners();
    const subscribe = h.client.subscribe.bind(h.client);
    let subscriptions = 0;
    h.client.subscribe = (listener) => {
      subscriptions++;
      const detach = subscribe(listener);
      return () => {
        subscriptions--;
        detach();
      };
    };
    try {
      h.holdChunk();
      const stopping = h.client.stopReply();
      expect(subscriptions).toBe(1);
      expect(aborts.count()).toBeGreaterThan(0);
      if (ending === "withdrawn") chunk.fail = true;
      if (ending === "cancelled") h.start(3);
      await releaseChunk();
      await stopping;
      await flush();
      expect(subscriptions, "Stop subscriptions remaining").toBe(0);
      expect(
        aborts.count(),
        "Stop abort callbacks or parent links remaining",
      ).toBe(0);
    } finally {
      aborts.restore();
      Object.defineProperty(AbortSignal, "any", descriptor);
    }
  },
);

it("withdraws an unsent Stop before dispose publishes its last view", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  h.delta(" continued");
  const seen: Array<{ status?: string; content: string }> = [];
  h.client.subscribe(() =>
    seen.push({ status: h.shown().status, content: h.shown().content }),
  );
  h.client.dispose();
  await stopping;
  expect(h.shown()).toMatchObject({
    status: "writing",
    content: "Partial continued",
  });
  expect(seen).toContainEqual({
    status: "writing",
    content: "Partial continued",
  });
  await releaseChunk();
  expect(h.sent).not.toHaveBeenCalled();
});

const hostView = (h: Awaited<ReturnType<typeof lazyWriter>>) => {
  const { status, content, versionIndex } = h.shown();
  return { status, content, versionIndex };
};

it("leaves the reply as the host writes it until Stop is handed off", async () => {
  const h = await lazyWriter();
  const seen: boolean[] = [];
  h.client.subscribe(() => seen.push(h.client.isStoppingReply()));
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  expect(hostView(h)).toEqual({
    status: "writing",
    content: "Partial",
    versionIndex: 2,
  });
  h.delta(" more");
  expect(h.shown().content).toBe("Partial more");
  expect(h.client.isStoppingReply()).toBe(true);
  expect(seen).toContain(true);
  await releaseChunk();
  await stopping;
  expect(h.sent).toHaveBeenCalledOnce();
  expect(h.shown()).toMatchObject({
    status: "stopped",
    content: "Partial more",
  });
  expect(h.client.isStoppingReply()).toBe(false);
  expect(seen.at(-1)).toBe(false);
});

it.each(["frame", "read"] as const)(
  "drops a Stop whose reply ends by a %s before the hand-off",
  async (source) => {
    const h = await lazyWriter();
    const views: Array<{ stopping: boolean; status?: string }> = [];
    h.client.subscribe(() =>
      views.push({
        stopping: h.client.isStoppingReply(),
        status: h.shown().status,
      }),
    );
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    if (source === "frame") h.end("completed");
    else {
      h.set({ status: "completed" });
      await h.client.refresh();
    }
    expect(h.client.isStoppingReply()).toBe(false);
    await releaseChunk();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
    expect(h.client.getSnapshot().problem).toBeNull();
    expect(hostView(h)).toEqual({
      status: "completed",
      content: "Partial",
      versionIndex: 2,
    });
    expect(
      views.filter((view) => view.stopping && view.status !== "writing"),
      "stopping shown for a reply that is no longer written",
    ).toEqual([]);
    expect(views.map((view) => view.status)).not.toContain("stopped");
  },
);

it.each(["completed", "failed", "unavailable", "stopped"] as const)(
  "shows a same-version restart after a Stop pressed before the %s ending",
  async (status) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.end(status);
    await releaseChunk();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
    h.set({ content: "", status: "writing" });
    h.start(2);
    h.delta("x");
    await flush();
    expect(hostView(h)).toEqual({
      status: "writing",
      content: "x",
      versionIndex: 2,
    });
    expect(h.client.getSnapshot().replyState).toBe("writing");
    expect(h.client.isStoppingReply()).toBe(false);
  },
);

const held = () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
};

const directStop = (h: Awaited<ReturnType<typeof lazyWriter>>) =>
  h.client.reply({
    kind: "stop",
    clientReplyId: "direct",
    messageId: "assistant",
  });

it.each(["replaced", "replaced without reply-stop", "failed"] as const)(
  "offers, accepts and sends no Stop while a replacement agreement is negotiated, and only then (%s)",
  async (outcome) => {
    const h = await lazyWriter();
    const negotiation = held();
    const read = held();
    const offered: boolean[] = [];
    h.client.subscribe(() => offered.push(h.client.canStopReply()));
    h.holdNegotiation(negotiation.wait);
    h.holdRead(read.wait);
    try {
      await h.beginRenew(
        outcome === "replaced without reply-stop" ? [] : ["reply-stop"],
        outcome === "failed",
      );
      await flush();
      expect(h.client.canStopReply()).toBe(false);
      expect(offered.at(-1), "told at the refusal").toBe(false);
      await h.client.stopReply();
      expect(h.client.isStoppingReply()).toBe(false);
      expect(await directStop(h)).toBe(false);
      expect(h.sent).not.toHaveBeenCalled();
      expect(hostView(h)).toEqual({
        status: "writing",
        content: "Partial",
        versionIndex: 2,
      });
      negotiation.release();
      await flush();
      const again = outcome !== "replaced without reply-stop";
      expect(h.client.canStopReply()).toBe(again);
      expect(offered.at(-1), "told at the end").toBe(again);
      const stopping = h.client.stopReply();
      await flush();
      if (again) await vi.waitFor(() => expect(h.sent).toHaveBeenCalledOnce());
      else {
        expect(h.client.isStoppingReply()).toBe(false);
        expect(await directStop(h)).toBe(false);
        expect(h.sent).not.toHaveBeenCalled();
      }
      if (again)
        expect(h.sent.mock.calls[0]?.[2]).toEqual({
          agreementId: outcome === "failed" ? "binding-1" : "binding-2",
        });
      read.release();
      await stopping;
    } finally {
      negotiation.release();
      read.release();
    }
  },
);

it("withdraws a Stop waiting for its action import at the refusal, before the negotiation answers", async () => {
  const h = await lazyWriter();
  const negotiation = held();
  h.holdNegotiation(negotiation.wait);
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  const views: boolean[][] = [];
  h.client.subscribe(() =>
    views.push([h.client.canStopReply(), h.client.isStoppingReply()]),
  );
  try {
    await h.beginRenew();
    await stopping;
    expect(views.at(-1)).toEqual([false, false]);
    expect(h.client.canStopReply()).toBe(false);
    negotiation.release();
    await flush();
    await releaseChunk();
    expect(h.client.canStopReply()).toBe(true);
    expect(h.client.isStoppingReply()).toBe(false);
    expect(h.sent).not.toHaveBeenCalled();
    expect(h.client.getSnapshot().problem).toBeNull();
  } finally {
    negotiation.release();
  }
});

it("offers Stop again when the negotiation of a replacement runs out of its time", async () => {
  const h = await lazyWriter();
  const negotiation = held();
  h.holdNegotiation(negotiation.wait);
  try {
    await h.beginRenew();
    const offered: boolean[] = [];
    h.client.subscribe(() => offered.push(h.client.canStopReply()));
    await h.manual.advance(9999);
    expect(h.client.canStopReply()).toBe(false);
    expect(offered).not.toContain(true);
    await h.manual.advance(1);
    expect(h.client.getSnapshot().problem?.id).toBe("agreement");
    expect(h.client.canStopReply()).toBe(true);
    expect(offered.at(-1)).toBe(true);
    negotiation.release();
    await flush();
    expect(h.client.canStopReply()).toBe(true);
  } finally {
    negotiation.release();
  }
});

it("offers Stop when the host refuses the replacement agreement too and nothing is negotiated", async () => {
  const h = await lazyWriter();
  h.refuseRead(true);
  await h.renew(["reply-stop"]);
  await flush();
  expect(h.client.getSnapshot().problem?.id).toBe("agreement");
  expect(h.negotiations()).toBe(2);
  expect(h.client.canStopReply()).toBe(true);
  await h.client.stopReply();
  expect(
    h.sent.mock.calls.map(([reply, , context]) => [reply.kind, context]),
  ).toEqual([["stop", { agreementId: "binding-2" }]]);
});

const formReply = (h: Awaited<ReturnType<typeof lazyWriter>>, id: string) =>
  h.client.reply({
    kind: "form",
    clientReplyId: id,
    blockId: "details",
    values: {},
  });

// One refusal by a host that otherwise honours the agreement.
const refuseOnce = async (h: Awaited<ReturnType<typeof lazyWriter>>) => {
  h.sent.mockRejectedValueOnce({ code: "agreement-expired", id: "agreement" });
  expect(await formReply(h, "refused-once")).toBe(false);
  await flush();
};

const stopsSent = (h: Awaited<ReturnType<typeof lazyWriter>>) =>
  h.sent.mock.calls.filter(([reply]) => reply.kind === "stop");

const renewedWithReadHeld = async () => {
  const h = await lazyWriter();
  const read = held();
  h.holdRead(read.wait);
  await h.beginRenew();
  await flush();
  expect(h.client.canStopReply()).toBe(true);
  return { h, read };
};

it("keeps Stop offered when the replacement agreement is refused and a refresh waits for its read", async () => {
  const { h, read } = await renewedWithReadHeld();
  try {
    const offered: boolean[] = [];
    h.client.subscribe(() => offered.push(h.client.canStopReply()));
    await refuseOnce(h);
    expect(h.client.getSnapshot().problem?.id).toBe("agreement");
    const retried = h.client.refresh();
    await flush();
    expect(h.client.canStopReply()).toBe(true);
    read.release();
    expect((await retried).kind).toBe("loaded");
    expect(offered).not.toContain(false);
    expect(h.negotiations()).toBe(2);
    await h.client.stopReply();
    expect(stopsSent(h)).toHaveLength(1);
    expect(stopsSent(h)[0]?.[2]).toEqual({ agreementId: "binding-2" });
    expect(h.shown().status).toBe("stopped");
  } finally {
    read.release();
  }
});

it("keeps Stop offered when a refusal only joins the read of a finished renewal", async () => {
  const { h, read } = await renewedWithReadHeld();
  try {
    await h.client.refresh();
    const offered: boolean[] = [];
    h.client.subscribe(() => offered.push(h.client.canStopReply()));
    await refuseOnce(h);
    await refuseOnce(h);
    expect(h.client.canStopReply()).toBe(true);
    read.release();
    await flush();
    expect((await h.client.refresh()).kind).toBe("loaded");
    expect(offered).not.toContain(false);
    expect(h.negotiations()).toBe(2);
    await h.client.stopReply();
    expect(stopsSent(h)).toHaveLength(1);
  } finally {
    read.release();
  }
});

it.each(["writing", "completed"] as const)(
  "tells the view nothing when a reply is accepted after a refusal (%s)",
  async (status) => {
    const { h, read } = await renewedWithReadHeld();
    const after = held();
    try {
      h.set({ status });
      await h.client.refresh();
      await refuseOnce(h);
      const offered: boolean[] = [];
      h.client.subscribe(() => offered.push(h.client.canStopReply()));
      h.holdRead(after.wait);
      void formReply(h, "accepted");
      await flush();
      expect(h.client.canStopReply()).toBe(status === "writing");
      expect(offered).toEqual([]);
    } finally {
      read.release();
      after.release();
    }
  },
);

it.each(["while the replacement is negotiated", "after it failed"] as const)(
  "leaves Stop to the negotiation alone when the refused agreement still answers a request: %s",
  async (moment) => {
    const h = await lazyWriter();
    const negotiation = held();
    const answer = held();
    const refusal = held();
    h.sent.mockImplementationOnce(async () => {
      await answer.wait;
      return { id: "late" };
    });
    h.sent.mockImplementationOnce(async () => {
      await refusal.wait;
      throw { code: "agreement-expired", id: "agreement" };
    });
    const late = formReply(h, "late");
    const alsoRefused = formReply(h, "also-refused");
    await flush();
    h.holdNegotiation(negotiation.wait);
    const failed = moment === "after it failed";
    try {
      await h.beginRenew(["reply-stop"], failed);
      refusal.release();
      await alsoRefused;
      if (failed) {
        negotiation.release();
        await flush();
        expect(h.client.getSnapshot().problem?.id).toBe("agreement");
      }
      h.honour();
      const offered: boolean[] = [];
      h.client.subscribe(() => offered.push(h.client.canStopReply()));
      answer.release();
      await late;
      await flush();
      expect(h.client.canStopReply()).toBe(failed);
      expect(offered).not.toContain(!failed);
      if (!failed) {
        await h.client.stopReply();
        expect(stopsSent(h)).toHaveLength(0);
      }
      negotiation.release();
      await flush();
      expect(h.client.canStopReply()).toBe(true);
    } finally {
      negotiation.release();
      answer.release();
      refusal.release();
    }
  },
);

it.each([
  "nothing else",
  "another refusal before it",
  "another refusal while it waits",
])(
  "keeps Stop offered when a refresh after a refused replacement reports an earlier read: %s",
  async (since) => {
    const { h, read } = await renewedWithReadHeld();
    try {
      await refuseOnce(h);
      expect(await formReply(h, "accepted")).toBe(true);
      if (since.endsWith("before it")) await refuseOnce(h);
      const views: boolean[] = [];
      h.client.subscribe(() => views.push(h.client.canStopReply()));
      const retried = h.client.refresh();
      await flush();
      if (since.endsWith("it waits")) await refuseOnce(h);
      read.release();
      expect((await retried).kind).toBe("loaded");
      expect(h.client.canStopReply()).toBe(true);
      expect(views).not.toContain(false);
    } finally {
      read.release();
    }
  },
);

it("publishes the resolved agreement problem when Retry adopts an ended reply", async () => {
  const { h, read } = await renewedWithReadHeld();
  try {
    await refuseOnce(h);
    h.set({ status: "completed" });
    expect(await formReply(h, "accepted")).toBe(true);
    let published = 0;
    h.client.subscribe(() => published++);
    const retried = h.client.refresh();
    read.release();
    expect((await retried).kind).toBe("loaded");
    expect(h.client.canStopReply()).toBe(false);
    expect(h.client.getSnapshot().problem).toBeNull();
    expect(published).toBe(1);
  } finally {
    read.release();
  }
});

it("keeps Stop offered when the refresh after a refused replacement fails although a request was accepted", async () => {
  const h = await lazyWriter();
  let fail!: () => void;
  const failing = new Promise<void>((_, reject) => {
    fail = () => reject(new Error("read unavailable"));
  });
  failing.catch(() => {});
  h.holdRead(failing);
  await h.beginRenew();
  await flush();
  await refuseOnce(h);
  h.holdRead(failing);
  void formReply(h, "accepted");
  await flush();
  const retried = h.client.refresh();
  fail();
  expect((await retried).kind).toBe("unavailable");
  expect(h.client.canStopReply()).toBe(true);
});

it("keeps Stop offered with an answer that comes while a refresh after a refused replacement waits", async () => {
  const { h, read } = await renewedWithReadHeld();
  const after = held();
  try {
    await refuseOnce(h);
    expect(await formReply(h, "accepted")).toBe(true);
    void h.client.refresh();
    await flush();
    expect(h.client.canStopReply()).toBe(true);
    h.holdRead(after.wait);
    void formReply(h, "accepted-again");
    await flush();
    expect(h.client.canStopReply()).toBe(true);
  } finally {
    read.release();
    after.release();
  }
});

it("brings no Stop back when the refused agreement answers while a failed renewal is tried again", async () => {
  const h = await lazyWriter();
  const negotiation = held();
  const answers = [held(), held(), held()];
  for (const [index, answer] of answers.entries())
    h.sent.mockImplementationOnce(async () => {
      await answer.wait;
      if (index === 0) throw { code: "agreement-expired", id: "agreement" };
      return { id: "late" };
    });
  for (const index of answers.keys()) void formReply(h, `late-${index}`);
  await flush();
  try {
    await h.renew(["reply-stop"], true);
    const failed = h.negotiations();
    h.holdNegotiation(negotiation.wait);
    answers[0]!.release();
    await vi.waitFor(() => expect(h.negotiations()).toBe(failed + 1));
    const offered: boolean[] = [];
    h.client.subscribe(() => offered.push(h.client.canStopReply()));
    answers[1]!.release();
    await flush();
    const retried = h.retry(negotiation.wait);
    await flush();
    answers[2]!.release();
    await flush();
    expect(h.client.canStopReply()).toBe(false);
    expect(offered).not.toContain(true);
    negotiation.release();
    await retried;
    expect(h.client.canStopReply()).toBe(true);
  } finally {
    negotiation.release();
    for (const answer of answers) answer.release();
  }
});

it("keeps Stop offered when the agreement before the refused one still answers a request", async () => {
  const h = await lazyWriter();
  const answer = held();
  const read = held();
  h.sent.mockImplementationOnce(async () => {
    await answer.wait;
    return { id: "late" };
  });
  void formReply(h, "late");
  await flush();
  h.holdRead(read.wait);
  try {
    await h.beginRenew();
    await flush();
    await h.client.refresh();
    await refuseOnce(h);
    const offered: boolean[] = [];
    h.client.subscribe(() => offered.push(h.client.canStopReply()));
    h.holdRead(read.wait);
    answer.release();
    await flush();
    expect(h.client.canStopReply()).toBe(true);
    expect(offered).not.toContain(false);
  } finally {
    answer.release();
    read.release();
  }
});

it("keeps Stop offered for a request accepted after the replacement was refused", async () => {
  const { h, read } = await renewedWithReadHeld();
  try {
    await refuseOnce(h);
    expect(await formReply(h, "accepted")).toBe(true);
    read.release();
    await flush();
    expect(h.client.canStopReply()).toBe(true);
  } finally {
    read.release();
  }
});

it("tells the view once of an unsent Stop that the start of a negotiation withdraws", async () => {
  const h = await lazyWriter();
  const negotiation = held();
  h.holdNegotiation(negotiation.wait);
  try {
    h.sent.mockRejectedValueOnce({
      code: "agreement-expired",
      id: "agreement",
    });
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    const views: unknown[][] = [];
    h.client.subscribe(() =>
      views.push([
        h.client.canStopReply(),
        h.client.isStoppingReply(),
        h.client.getSnapshot().problem?.id,
      ]),
    );
    void formReply(h, "refused-once");
    await stopping;
    await flush();
    expect(views.filter(([offered]) => !offered)).toEqual([
      [false, false, "refused-once"],
    ]);
  } finally {
    negotiation.release();
  }
});

it("keeps and sends an unsent Stop when a refusal starts no negotiation", async () => {
  const { h, read } = await renewedWithReadHeld();
  try {
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    await refuseOnce(h);
    expect(h.client.getSnapshot().problem?.id).toBe("agreement");
    expect(h.client.isStoppingReply()).toBe(true);
    await releaseChunk();
    await stopping;
    expect(stopsSent(h)).toHaveLength(1);
    expect(stopsSent(h)[0]?.[2]).toEqual({ agreementId: "binding-2" });
  } finally {
    read.release();
  }
});

it("offers Stop on the reply to a message sent after the replacement agreement was refused", async () => {
  const { h, read } = await renewedWithReadHeld();
  try {
    await refuseOnce(h);
    read.release();
    await flush();
    h.set({ versionIndex: 3, content: "Newer" });
    await h.client.setDraft("Next");
    await h.client.send();
    await vi.waitFor(() => expect(h.shown().content).toBe("Newer"));
    expect(h.client.getSnapshot().problem).toBeNull();
    expect(h.negotiations()).toBe(2);
    expect(h.client.canStopReply()).toBe(true);
    await h.client.stopReply();
    expect(stopsSent(h)).toHaveLength(1);
    expect(h.shown().status).toBe("stopped");
  } finally {
    read.release();
  }
});

it("offers Stop in a conversation opened after a negotiation failed", async () => {
  const h = await lazyWriter();
  await h.beginRenew(["reply-stop"], true);
  await flush();
  expect(h.client.getSnapshot().problem?.id).toBe("agreement");
  h.honour();
  await h.client.switchConversation("other");
  expect(h.client.getSnapshot().problem).toBeNull();
  expect(h.client.canStopReply()).toBe(true);
  await h.client.stopReply();
  expect(stopsSent(h)[0]?.slice(1)).toEqual([
    "other",
    { agreementId: "binding-1" },
  ]);
  expect(h.shown().status).toBe("stopped");
});

it.each([false, true])(
  "hides Stop while a refresh negotiates an agreement that still stands (fails: %s)",
  async (fails) => {
    const h = await lazyWriter();
    const negotiation = held();
    const refusals = [held(), held()];
    for (const refusal of refusals)
      h.sent.mockImplementationOnce(async () => {
        await refusal.wait;
        throw { code: "agreement-expired", id: "agreement" };
      });
    void formReply(h, "first");
    void formReply(h, "second");
    await flush();
    try {
      await h.beginRenew(["reply-stop"], true);
      await flush();
      h.refuseNegotiation(false);
      refusals[0]!.release();
      await vi.waitFor(() => expect(h.negotiations()).toBe(3));
      await flush();
      await expect(h.client.refresh()).resolves.toMatchObject({
        kind: "loaded",
      });
      expect(h.negotiations(), "refresh reads after successful renewal").toBe(
        3,
      );

      await h.renew(["reply-stop"], true);
      h.honour();
      expect(h.client.canStopReply()).toBe(true);
      const before = h.negotiations();
      h.holdChunk();
      const stopping = h.client.stopReply();
      await vi.waitFor(() => expect(chunk.loads).toBe(1));
      h.refuseNegotiation(fails);
      h.holdNegotiation(negotiation.wait);
      const refreshed = h.client.refresh();
      expect(h.negotiations()).toBe(before + 1);
      expect(h.client.canStopReply()).toBe(false);
      expect(h.client.isStoppingReply()).toBe(false);
      await stopping;
      expect(await directStop(h)).toBe(false);
      negotiation.release();
      await refreshed;
      await releaseChunk();
      expect(h.client.canStopReply()).toBe(true);
      expect(stopsSent(h)).toHaveLength(0);
    } finally {
      negotiation.release();
      for (const refusal of refusals) refusal.release();
    }
  },
);

it("sends no direct Stop when the view told of it starts a negotiation", async () => {
  const negotiation = held();
  const h = await lazyWriter();
  await h.beginRenew(["reply-stop"], true);
  await flush();
  h.honour();
  h.refuseNegotiation(false);
  h.holdNegotiation(negotiation.wait);
  h.client.on((event) => {
    if (event.type === "reply") void h.client.refresh();
  });
  try {
    expect(h.client.canStopReply()).toBe(true);
    const asked = h.negotiations();
    expect(await directStop(h)).toBe(false);
    expect(h.negotiations()).toBe(asked + 1);
    expect(stopsSent(h)).toHaveLength(0);
  } finally {
    negotiation.release();
  }
});

it("starts no negotiation answer's work when the view told of a refusal disposes the client", async () => {
  const h = await lazyWriter();
  const negotiation = held();
  h.holdNegotiation(negotiation.wait);
  const reads = h.reads();
  h.client.subscribe(() => {
    if (!h.client.canStopReply()) h.client.dispose();
  });
  await h.beginRenew();
  negotiation.release();
  await flush();
  expect(h.reads()).toBe(reads + 1);
});

it.each(["read", "numbered start", "inferred start"] as const)(
  "keeps the stopped version's own text when a read shows a lower version before the hand-off (%s)",
  async (source) => {
    const h = await lazyWriter();
    const version = source === "read" ? 2 : 3;
    if (source === "numbered start") h.start(3);
    if (source === "inferred start") {
      h.set({ versionCount: 2 });
      await h.client.refresh();
      h.end("completed");
      h.start();
    }
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.delta("own");
    const own = h.shown().content;
    h.set({ status: "writing", versionIndex: version - 1, content: "Lower" });
    await h.client.refresh();
    expect(h.shown().content).toBe("Lower");
    const stopped: string[] = [];
    h.client.subscribe(() => {
      if (h.shown().status === "stopped") stopped.push(h.shown().content);
    });
    await releaseChunk();
    await stopping;
    expect(new Set(stopped), "from the hand-off on").toEqual(new Set([own]));
    expect(h.sent.mock.calls[0]?.[0]).toMatchObject({ versionIndex: version });
    expect(h.shown()).toMatchObject({ status: "stopped", content: own });
    h.set({ versionIndex: version, content: `${own} and more` });
    await h.client.refresh();
    expect(h.shown()).toMatchObject({ status: "stopped", content: own });
  },
);

it("keeps what a read shows for a reply whose version the client cannot tell", async () => {
  const h = await lazyWriter({}, false);
  h.end("completed");
  h.set({ status: "writing", content: "" });
  h.start();
  h.delta("Second");
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ content: "Second and more" });
  await h.client.refresh();
  await releaseChunk();
  await stopping;
  expect(h.sent.mock.calls[0]?.[0]).not.toHaveProperty("versionIndex");
  expect(h.shown()).toMatchObject({
    status: "stopped",
    content: "Second and more",
  });
});

it("keeps what a read of the pressed version showed before the hand-off", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ versionIndex: 1, content: "Lower" });
  await h.client.refresh();
  h.set({ versionIndex: 2, content: "Partial and more" });
  await h.client.refresh();
  await releaseChunk();
  await stopping;
  expect(h.shown()).toMatchObject({
    status: "stopped",
    content: "Partial and more",
  });
});

it.each([true, false])(
  "does not hand off a press when a direct Stop is sent, so a newer start still withdraws it (numbered %s)",
  async (numbered) => {
    const h = await lazyWriter({}, numbered);
    if (!numbered) {
      h.end("completed");
      h.set({ status: "writing", content: "" });
      h.start();
      h.delta("Second");
    }
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    expect(await directStop(h)).toBe(true);
    expect(h.shown().status).toBe("writing");
    expect(h.client.isStoppingReply()).toBe(true);
    h.start(numbered ? 3 : undefined);
    h.delta("Next");
    expect(h.client.isStoppingReply()).toBe(false);
    await releaseChunk();
    await stopping;
    expect(h.sent.mock.calls.map(([reply]) => reply)).toMatchObject([
      { kind: "stop", clientReplyId: "direct" },
    ]);
    expect(h.shown()).toMatchObject({ status: "writing", content: "Next" });
  },
);

it("drops a press whose reply ends after a direct Stop is sent", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  await directStop(h);
  h.end("completed");
  await releaseChunk();
  await stopping;
  expect(h.sent).toHaveBeenCalledOnce();
  expect(h.shown().status).toBe("completed");
});

it.each([2, undefined])(
  "lets the host restart the reply (start %s) while Stop waits, and sends no Stop",
  async (number) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.set({ content: "" });
    h.start(number);
    h.delta("x");
    await flush();
    expect(hostView(h)).toEqual({
      status: "writing",
      content: "x",
      versionIndex: 2,
    });
    expect(h.client.isStoppingReply()).toBe(false);
    await releaseChunk();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
    expect(h.client.getSnapshot().problem).toBeNull();
  },
);

it("shows a newer read while Stop waits, and sends no Stop", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.set({ versionIndex: 3, content: "New" });
  await h.client.refresh();
  expect(hostView(h)).toEqual({
    status: "writing",
    content: "New",
    versionIndex: 3,
  });
  await releaseChunk();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.client.isStoppingReply()).toBe(false);
});

it.each(["dispose", "renegotiation", "dropped", "restricted"] as const)(
  "leaves the host's reply untouched when %s withdraws an unsent Stop",
  async (cause) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.delta(" more");
    const before = hostView(h);
    const publications: boolean[] = [];
    h.client.subscribe(() => publications.push(h.client.isStoppingReply()));
    if (cause === "dispose") h.client.dispose();
    if (cause === "renegotiation") await h.renew([]);
    if (cause === "dropped") {
      h.set({ id: "other", content: "Other", status: "completed" });
      await h.client.refresh();
    }
    if (cause === "restricted") {
      h.mode("form-fill");
      await h.client.refresh();
    }
    if (cause !== "dropped") expect(hostView(h)).toEqual(before);
    if (cause !== "dispose" && cause !== "restricted")
      expect(h.client.isStoppingReply()).toBe(false);
    await releaseChunk();
    await stopping;
    expect(h.sent).not.toHaveBeenCalled();
    if (cause !== "dropped") expect(hostView(h)).toEqual(before);
    expect(h.client.isStoppingReply()).toBe(false);
    expect(h.client.getSnapshot().problem).toBeNull();
    expect(publications).not.toContain(undefined);
  },
);

it.each(["dispose", "refresh", "switch"] as const)(
  "a listener told that the reply is stopped acts after a Stop that is on its way (%s)",
  async (action) => {
    const h = await lazyWriter();
    const negotiation = held();
    const log: string[] = [];
    h.sent.mockImplementation(async (reply, id, context) => {
      log.push(`${reply.kind} ${id} ${context?.agreementId}`);
      return { id: "sent" };
    });
    if (action === "refresh") {
      await h.beginRenew(["reply-stop"], true);
      await flush();
      h.honour();
      h.refuseNegotiation(false);
      h.holdNegotiation(negotiation.wait);
    }
    const asked = h.negotiations();
    h.client.subscribe(() => {
      if (log.includes(action) || h.shown().status !== "stopped") return;
      log.push(action);
      if (action === "dispose") h.client.dispose();
      else if (action === "refresh") void h.client.refresh();
      else void h.client.switchConversation("another");
    });
    try {
      void h.client.stopReply();
      await vi.waitFor(() => expect(log).toContain(action));
      await flush();
      expect(log).toEqual(["stop conversation-a binding-1", action]);
      expect(h.negotiations()).toBe(asked + (action === "refresh" ? 1 : 0));
    } finally {
      negotiation.release();
    }
  },
);

it.each([
  ["throws", { status: "stopped", content: "Partial", versionIndex: 2 }, false],
  ["ends the reply", { status: "completed", content: "Partial" }, false],
  ["starts a newer version", { status: "writing", versionIndex: 3 }, true],
  ["starts the version again", { status: "writing", versionIndex: 2 }, true],
  ["starts it unnumbered", { status: "writing", versionIndex: 2 }, true],
  ["starts a negotiation", { status: "writing", versionIndex: 2 }, true],
  ["writes on", { status: "stopped", content: "Partial more" }, false],
] as const)(
  "marks a reply stopped only when it is still being written after the transport took the Stop (send %s)",
  async (what, shown, offered) => {
    const h = await lazyWriter();
    const statuses: unknown[] = [];
    if (what === "starts a negotiation") {
      // After a failed renewal the next refresh negotiates at once.
      await h.beginRenew(["reply-stop"], true);
      await flush();
      h.honour();
      h.refuseNegotiation(false);
    }
    const asked = h.negotiations();
    h.sent.mockImplementationOnce(((): Promise<{ id: string }> => {
      if (what === "throws") throw new Error("not sent");
      if (what === "ends the reply") h.end("completed");
      else if (what === "writes on") h.delta(" more");
      else if (what === "starts the version again") h.start(2);
      else if (what === "starts it unnumbered") h.start();
      else if (what === "starts a negotiation") void h.client.refresh();
      else {
        h.set({ versionIndex: 3, content: "" });
        h.start(3);
      }
      return Promise.resolve({ id: "sent" });
    }) as never);
    h.client.subscribe(() => statuses.push(h.shown().status));
    await h.client.stopReply();
    await flush();
    expect(stopsSent(h)).toHaveLength(1);
    expect(h.negotiations() - asked).toBe(
      what === "starts a negotiation" ? 1 : 0,
    );
    expect(h.shown()).toMatchObject(shown);
    expect(statuses.includes("stopped")).toBe(shown.status === "stopped");
    expect(h.client.isStoppingReply()).toBe(false);
    expect(h.client.canStopReply()).toBe(offered);
    expect(h.client.getSnapshot().problem?.code).toBe(
      what === "throws" ? "in-doubt" : undefined,
    );
  },
);

const failSend = (
  h: Awaited<ReturnType<typeof lazyWriter>>,
  failure: "rejects" | "throws at once",
) =>
  h.sent.mockImplementationOnce((() => {
    if (failure === "throws at once") throw new Error("not sent");
    return Promise.reject(new Error("not sent"));
  }) as never);

it.each(["rejects", "throws at once"] as const)(
  "shows a Stop as handed off, not as stopping, while the read after its failure is under way (send %s)",
  async (failure) => {
    const h = await lazyWriter();
    const read = held();
    failSend(h, failure);
    const reads = h.reads();
    h.holdRead(read.wait);
    const stopping = h.client.stopReply();
    try {
      await vi.waitFor(() => expect(h.reads()).toBe(reads + 1));
      const check = () => {
        expect(h.shown()).toMatchObject({
          status: "stopped",
          content: "Partial",
        });
        expect(h.client.isStoppingReply()).toBe(false);
        expect(h.client.canStopReply()).toBe(false);
        expect(h.client.getSnapshot().problem?.code).toBe("in-doubt");
        expect(stopsSent(h)).toHaveLength(1);
      };
      check();
      read.release();
      await stopping;
      check();
    } finally {
      read.release();
    }
  },
);

it.each(["rejects", "throws at once"] as const)(
  "leaves a pressed Stop waiting when a Stop sent directly fails (send %s)",
  async (failure) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    failSend(h, failure);
    await directStop(h);
    expect(h.client.getSnapshot().problem?.code).toBe("in-doubt");
    expect(h.client.isStoppingReply()).toBe(true);
    expect(hostView(h)).toEqual({
      status: "writing",
      content: "Partial",
      versionIndex: 2,
    });
    await releaseChunk();
    await stopping;
    expect(stopsSent(h)).toHaveLength(2);
    expect(h.shown().status).toBe("stopped");
    expect(h.client.isStoppingReply()).toBe(false);
  },
);

it.each(["rejects", "throws at once"] as const)(
  "withdraws an unsent Stop when the negotiation of a replacement %s",
  async (failure) => {
    const h = await lazyWriter();
    h.holdChunk();
    const views: boolean[] = [];
    void h.client.stopReply();
    expect(h.client.isStoppingReply()).toBe(true);
    h.client.subscribe(() => views.push(h.client.isStoppingReply()));
    if (failure === "throws at once") h.throwNegotiation();
    await h.beginRenew(["reply-stop"], true);
    await flush();
    expect(views.at(-1)).toBe(false);
    expect(h.client.isStoppingReply()).toBe(false);
    await releaseChunk();
    expect(stopsSent(h)).toHaveLength(0);
    expect(hostView(h)).toEqual({
      status: "writing",
      content: "Partial",
      versionIndex: 2,
    });
    expect(h.client.canStopReply()).toBe(true);
  },
);

it.each([undefined, 2, 3])(
  "keeps a held wait through the first view of a start that nobody stops (version %s)",
  async (version) => {
    const h = await lazyWriter();
    await h.manual.advance(REPLY_STALL_MS);
    expect(h.client.getSnapshot().replyState).toBe("overdue");
    h.client.keepWaiting();
    const states: string[] = [];
    h.client.subscribe(() => states.push(h.client.getSnapshot().replyState));
    h.start(version);
    expect(states.length).toBeGreaterThan(0);
    expect(new Set(states)).toEqual(new Set(["writing"]));
  },
);

// A host's subscriber that throws once, at the first view `when` picks. It
// subscribes before any press, so it runs before the client's own listeners.
const throwOnce = (
  h: Awaited<ReturnType<typeof lazyWriter>>,
  when: () => boolean,
  error = new Error("subscriber"),
) => {
  let thrown = false;
  h.client.subscribe(() => {
    if (thrown || !when()) return;
    thrown = true;
    throw error;
  });
  return () => thrown;
};
const uncaught: unknown[] = [];
const note = (error: unknown) => uncaught.push(error);
const watchUncaught = () => {
  uncaught.length = 0;
  process.on("unhandledRejection", note);
  process.on("uncaughtException", note);
};
afterEach(() => {
  process.off("unhandledRejection", note);
  process.off("uncaughtException", note);
});

it("reports at once that a reply other than Stop could not be sent when send throws", async () => {
  const h = await lazyWriter();
  let next: unknown;
  h.sent.mockImplementationOnce((() => {
    queueMicrotask(() => (next = h.client.getSnapshot().problem?.code));
    throw new Error("not sent");
  }) as never);
  expect(
    await h.client.reply({
      kind: "action",
      protocol: "1.0",
      clientReplyId: "answer",
      blockId: "block",
      actionId: "action",
    }),
  ).toBe(false);
  expect(next).toBe("in-doubt");
});

it.each([
  ["accepts", undefined],
  ["rejects", "refused"],
  ["throws at once", "refused"],
] as const)(
  "keeps what the transport said of a Stop when a subscriber throws at the stopped mark (send %s)",
  async (what, problem) => {
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      watchUncaught();
      const h = await lazyWriter();
      const callbackError = new Error("subscriber");
      const refusal = { code: "refused", id: "host" };
      h.sent.mockImplementationOnce((() => {
        if (what === "throws at once") throw refusal;
        return what === "rejects"
          ? Promise.reject(refusal)
          : Promise.resolve({ id: "sent" });
      }) as never);
      const thrown = throwOnce(
        h,
        () => h.shown().status === "stopped",
        callbackError,
      );
      await h.client.stopReply();
      await flush();
      expect(thrown()).toBe(true);
      expect(stopsSent(h)).toHaveLength(1);
      expect(h.client.getSnapshot().problem?.code).toBe(problem);
      // A refusal ends the stopped display at the read that follows it.
      expect(h.shown()).toMatchObject({
        status: problem ? "writing" : "stopped",
        content: "Partial",
      });
      expect(h.client.isStoppingReply()).toBe(false);
      expect(uncaught).toEqual([]);
      expect(
        diagnostics.mock.calls.filter(
          ([name]) => name === "Waypoint subscribe failed",
        ),
      ).toEqual([["Waypoint subscribe failed", callbackError]]);
      expect(diagnostics).toHaveBeenCalledTimes(what === "accepts" ? 1 : 2);
      if (what !== "accepts")
        expect(diagnostics).toHaveBeenCalledWith(
          "Waypoint transport.send failed",
          refusal,
        );
    } finally {
      diagnostics.mockRestore();
    }
  },
);

it("sends a Stop whose subscriber throws and returns its pending promise", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  throwOnce(h, () => h.client.isStoppingReply());
  expect(() => h.client.stopReply()).not.toThrow();
  expect(h.client.isStoppingReply()).toBe(true);
  const again = h.client.stopReply();
  await releaseChunk();
  await again;
  expect(stopsSent(h)).toHaveLength(1);
  expect(h.shown().status).toBe("stopped");
  expect(h.client.isStoppingReply()).toBe(false);
});

it.each(["presses again", "disposes", "switches"] as const)(
  "has one Stop under way when a subscriber %s as it hears of the press",
  async (action) => {
    const h = await lazyWriter();
    h.holdChunk();
    let inner: Promise<unknown> | undefined;
    h.client.subscribe(() => {
      if (inner || !h.client.isStoppingReply()) return;
      inner = Promise.resolve();
      if (action === "presses again") inner = h.client.stopReply();
      else if (action === "disposes") h.client.dispose();
      else inner = h.client.switchConversation("another");
    });
    const outer = h.client.stopReply();
    if (action === "presses again") expect(inner).toBe(outer);
    await releaseChunk();
    await outer;
    await inner;
    await flush();
    expect(stopsSent(h)).toHaveLength(action === "presses again" ? 1 : 0);
    expect(h.client.isStoppingReply()).toBe(false);
    expect(h.client.getSnapshot().problem).toBeNull();
    expect(h.shown().status).toBe(
      action === "presses again" ? "stopped" : "writing",
    );
  },
);

it.each([undefined, 2, 3])(
  "keeps a Stop off the next start when a subscriber threw at the start before it (version %s)",
  async (version) => {
    const h = await lazyWriter();
    h.holdChunk();
    let starting = true;
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("subscriber");
    const thrown = throwOnce(h, () => starting, original);
    expect(() => h.start(version)).not.toThrow();
    starting = false;
    expect(thrown()).toBe(true);
    const stopping = h.client.stopReply();
    expect(h.client.isStoppingReply()).toBe(true);
    h.start(version);
    h.delta("Next");
    expect(h.client.isStoppingReply()).toBe(false);
    await releaseChunk();
    await stopping;
    expect(stopsSent(h)).toHaveLength(0);
    expect(h.shown()).toMatchObject({ status: "writing", content: "Next" });
    expect(diagnostic.mock.calls).toEqual([
      ["Waypoint subscribe failed", original],
    ]);
    diagnostic.mockRestore();
  },
);

it.each([
  [undefined, false, 1],
  [undefined, true, 0],
  [2, false, 1],
  [2, true, 0],
] as const)(
  "counts a Stop pressed as a start is first told of as one of that start (version %s, started again %s)",
  async (version, again, sends) => {
    const h = await lazyWriter();
    h.holdChunk();
    let stopping: Promise<void> | undefined;
    h.client.subscribe(() => {
      stopping ??= h.client.stopReply();
    });
    h.start(version);
    h.delta("Next");
    expect(h.client.isStoppingReply()).toBe(true);
    if (again) h.start(version);
    expect(h.client.isStoppingReply()).toBe(!again);
    await releaseChunk();
    await stopping;
    expect(stopsSent(h)).toHaveLength(sends);
    expect(h.shown().status).toBe(sends ? "stopped" : "writing");
  },
);

it("disposes quietly when a subscriber throws as a waiting Stop is withdrawn", async () => {
  watchUncaught();
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  let disposing = false;
  const offers: boolean[] = [];
  h.client.subscribe(() => offers.push(h.client.canStopReply()));
  const thrown = throwOnce(h, () => disposing);
  disposing = true;
  h.client.dispose();
  await stopping;
  await releaseChunk();
  expect(thrown()).toBe(true);
  expect(offers).toEqual([false]);
  expect(uncaught).toEqual([]);
  expect(h.client.isStoppingReply()).toBe(false);
  expect(h.sent).not.toHaveBeenCalled();
});

it("sends no Stop for a completed reply when its subscriber throws during the end publication", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
  const original = new Error("subscriber");
  const thrown = throwOnce(h, () => h.shown().status === "completed", original);
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  expect(() => h.end("completed")).not.toThrow();
  expect(thrown()).toBe(true);
  await releaseChunk();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.client.getSnapshot().problem).toBeNull();
  expect(h.shown()).toMatchObject({ status: "completed", content: "Partial" });
  expect(diagnostic.mock.calls).toEqual([
    ["Waypoint subscribe failed", original],
  ]);
  diagnostic.mockRestore();
});
