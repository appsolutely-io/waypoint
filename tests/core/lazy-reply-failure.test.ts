import { afterEach, expect, it, vi } from "vitest";
import type {
  ClientConfig,
  TransportEvent,
  WaypointClient,
} from "../../src/core/client";
import type {
  Conversation,
  PlanRecord,
  Reply,
} from "../../src/protocol/generated";
import { config, createManualClock, flush } from "../support/client";
import samples from "../protocol/samples.json";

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
const refused = (): Conversation => ({
  ...ordinary(),
  replyStatus: "failed",
  replyFailure: {
    id: "episode",
    recovery: { kind: "resend", messageId: "user" },
  },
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

async function lazyWriter(extra: Partial<ClientConfig> = {}) {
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
  let sequence = 0;
  const sent = vi.fn(
    async (_reply: Reply, _id: string, context?: { agreementId: string }) => {
      if (expired || context?.agreementId !== `binding-${issued}`)
        throw { code: "agreement-expired", id: "agreement" };
      return { id: "sent" };
    },
  );
  const regenerate = vi.fn(async () => {});
  const client = await load({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    versions: {
      regenerate,
      edit: vi.fn(async () => {}),
      select: vi.fn(async () => {}),
    },
    transport: {
      ...base.transport,
      negotiate: async () => {
        negotiating++;
        await negotiationWait;
        if (refuse) throw new Error("negotiation unavailable");
        expired = false;
        return {
          protocol,
          capabilities,
          agreementId: `binding-${++issued}`,
        };
      },
      read: vi.fn(async (id) => {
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
    holdRead(wait: Promise<void>) {
      readWait = wait;
    },
    refuseRead(value: boolean) {
      rejectReads = value;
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

it.each(
  (["before", "during"] as const).flatMap((position) =>
    (["success", "failure", "timeout", "withdrawn", "protocol"] as const).map(
      (outcome) => [position, outcome] as const,
    ),
  ),
)("a Stop pressed %s renewal handles %s", async (position, outcome) => {
  const h = await lazyWriter();
  let release!: () => void;
  h.holdNegotiation(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  let stopping: Promise<void> | undefined;
  if (position === "before") {
    h.holdChunk();
    stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    h.delta(" middle");
  }
  if (outcome === "protocol") h.replacementProtocol("1.1");
  try {
    await h.beginRenew(
      outcome === "withdrawn" ? [] : ["reply-stop"],
      outcome === "failure",
    );
    if (position === "during") {
      expect(h.client.canStopReply()).toBe(true);
      stopping = h.client.stopReply();
    }
    await releaseChunk();
    expect(h.sent).not.toHaveBeenCalled();
    expect(h.shown().status).toBe("stopped");
    if (outcome === "timeout") await h.manual.advance(10000);
    else release();
    await stopping;
    if (outcome === "success") {
      expect(h.sent).toHaveBeenCalledOnce();
      expect(h.sent.mock.calls[0]?.[2]).toEqual({ agreementId: "binding-2" });
    } else {
      expect(h.sent).not.toHaveBeenCalled();
      expect(h.shown()).toMatchObject({
        status: "writing",
        content: position === "before" ? "Partial middle" : "Partial",
      });
      expect(h.client.getSnapshot().problem?.id).toEqual(
        outcome === "withdrawn" ? expect.any(String) : "agreement",
      );
      expect(h.client.getSnapshot().problem).not.toBeNull();
    }
  } finally {
    release();
  }
});

it("withdraws an unsent Stop when the conversation becomes restricted", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.mode("form-fill");
  await h.client.refresh();
  chunk.release!();
  await stopping;
  expect(h.sent).not.toHaveBeenCalled();
  expect(h.shown().status).toBe("writing");
  expect(h.client.getSnapshot().problem?.code).toBe("refused");
  expect(h.client.canStopReply()).toBe(false);
});

it("keeps suppressed text when an older read lands before withdrawal", async () => {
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
  expect(h.shown().content).toBe("Partial");
  const restored: string[] = [];
  h.client.subscribe(() => {
    if (h.shown().status === "writing") restored.push(h.shown().content);
  });
  chunk.fail = true;
  chunk.release!();
  await stopping;
  expect(restored.length).toBeGreaterThan(0);
  expect(restored.every((text) => text === "Partial middle")).toBe(true);
});

it.each(
  (["read", "frame"] as const).flatMap((source) =>
    (["completed", "failed", "unavailable", "stopped"] as const).map(
      (status) => [source, status] as const,
    ),
  ),
)(
  "restores the latest host %s status %s after a negotiation failure",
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

it("publishes Stop eligibility while a manual retry is still negotiating", async () => {
  const h = await lazyWriter();
  await h.renew(["reply-stop"], true);
  const notices: boolean[] = [];
  h.client.subscribe(() => notices.push(h.client.canStopReply()));
  let release!: () => void;
  const retrying = h.retry(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    await vi.waitFor(() => expect(notices.at(-1)).toBe(true));
    expect(h.negotiations()).toBe(3);
  } finally {
    release();
    await retrying;
  }
});

it("keeps a synchronously retried negotiation owned until it finishes", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let retried = false;
  h.client.subscribe(() => {
    if (!retried && h.client.getSnapshot().problem?.id === "agreement") {
      retried = true;
      void h.retry(wait);
    }
  });
  let oldDone = false;
  const oldStop = h.client.stopReply().then(() => {
    oldDone = true;
  });
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  try {
    await h.renew(["reply-stop"], true);
    await vi.waitFor(() => expect(oldDone).toBe(true));
    await oldStop;
    chunk.release!();
    await chunk.finished;
    const stopping = h.client.stopReply();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.sent).not.toHaveBeenCalled();
    release();
    await stopping;
    expect(h.sent).toHaveBeenCalledOnce();
    expect(h.sent.mock.calls[0]?.[2]).toEqual({ agreementId: "binding-2" });
  } finally {
    chunk.release!();
    release();
  }
});

it.each(["refused", "lost"] as const)(
  "keeps the existing stopped behavior after a transport %s answer",
  async (outcome) => {
    const h = await lazyWriter();
    h.sent.mockImplementationOnce(async () => {
      throw outcome === "refused"
        ? { code: "refused", id: "stop" }
        : new Error("answer lost");
    });
    await h.client.stopReply();
    expect(h.sent).toHaveBeenCalledOnce();
    expect(h.shown()).toMatchObject({ status: "stopped", content: "Partial" });
    expect(h.client.getSnapshot().problem).not.toBeNull();
    h.delta(" tail");
    expect(h.shown().content).toBe("Partial");
    expect(h.client.canStopReply()).toBe(false);
  },
);

it("cancels Stop when a subscriber starts a new attempt on its optimistic mark", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  let replaced = false;
  h.client.subscribe(() => {
    if (!replaced && h.shown().status === "stopped") {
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

it("a retired rebind does not read the current plan after its old read returns", async () => {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  const read = vi.fn(async () => structuredClone(record));
  const h = await lazyWriter({
    plans: {
      read,
      request: async () => {},
      heartbeat: async () => {},
      stop: async () => structuredClone(record),
    },
  });
  h.client.setPlan(record);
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
    await vi.waitFor(() => expect(h.negotiations()).toBe(3));
    await retrying;
    expect(read).toHaveBeenCalledOnce();
    release();
    await flush();
    expect(read).toHaveBeenCalledOnce();
  } finally {
    release();
  }
});

it("a handed Stop keeps its transport wait when a newer attempt starts", async () => {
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
    release();
    await stopping;
    expect(h.shown()).toMatchObject({
      status: "writing",
      content: "",
      versionIndex: 3,
    });
  } finally {
    release();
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

it("a retired replacement read cannot clear the problem while retry still negotiates", async () => {
  const h = await lazyWriter();
  let releaseRead!: () => void;
  h.holdRead(
    new Promise<void>((resolve) => {
      releaseRead = resolve;
    }),
  );
  let releaseNegotiation!: () => void;
  const negotiating = new Promise<void>((resolve) => {
    releaseNegotiation = resolve;
  });
  let retrying: Promise<unknown> | undefined;
  try {
    await h.beginRenew();
    await flush();
    h.sent.mockImplementationOnce(async () => {
      throw { code: "agreement-expired", id: "agreement" };
    });
    await h.client.reply({
      kind: "stop",
      clientReplyId: "other-stop",
      messageId: "assistant",
      versionIndex: 2,
    });
    const problem = h.client.getSnapshot().problem;
    expect(problem?.id).toBe("agreement");
    retrying = h.retry(negotiating);
    releaseRead();
    await flush();
    expect(h.client.getSnapshot().problem).toBe(problem);
  } finally {
    releaseRead();
    releaseNegotiation();
    await retrying;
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
  try {
    await vi.waitFor(() => expect(done).toBe(true));
    expect(h.shown()).toMatchObject({
      status: "writing",
      content: "Partial middle",
    });
    expect(h.client.getSnapshot().problem?.code).toBe("refused");
    expect(h.sent).not.toHaveBeenCalled();
  } finally {
    chunk.release!();
    await stopping;
  }
});

it("retires an unsent mark when a read supersedes it and the old version returns", async () => {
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

it("accepted regeneration retires a Stop still waiting for negotiation", async () => {
  const h = await lazyWriter();
  let release!: () => void;
  h.holdNegotiation(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  await h.beginRenew();
  expect(h.client.canStopReply()).toBe(true);
  let done = false;
  const stopping = h.client.stopReply().then(() => {
    done = true;
  });
  try {
    await releaseChunk();
    expect(h.sent).not.toHaveBeenCalled();
    expect(done).toBe(false);
    expect(h.client.canRegenerate?.("assistant")).toBe(true);
    await h.client.regenerate("assistant");
    expect(h.regenerate).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(done).toBe(true));
    release();
    await stopping;
    await flush();
    expect(h.sent).not.toHaveBeenCalled();
  } finally {
    release();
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
    expect(h.client.getSnapshot().problem).not.toBeNull();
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

it("withdraws an optimistic Stop when optional actions fail to load", async () => {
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

it.each([false, true])(
  "manual retry retires a stalled rebind's hung read with unsent Stop %s",
  async (pressed) => {
    const h = await lazyWriter();
    let release!: () => void;
    h.holdRead(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    try {
      await h.beginRenew();
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (pressed) {
        h.holdChunk();
        void h.client.stopReply();
        await vi.waitFor(() => expect(chunk.loads).toBe(1));
      }
      h.refuseRead(true);
      await h.client.refresh();
      if (pressed) chunk.release!();
      await vi.waitFor(() =>
        expect(h.client.getSnapshot().problem?.id).toBe("agreement"),
      );
      const notices: boolean[] = [];
      h.client.subscribe(() => notices.push(h.client.canStopReply()));
      void h.retry();
      await vi.waitFor(() => expect(h.negotiations()).toBe(3));
      await vi.waitFor(() => expect(notices.at(-1)).toBe(true));
      await h.client.stopReply();
      expect(h.sent).toHaveBeenCalledOnce();
      expect(h.sent.mock.calls[0]?.[2]).toEqual({ agreementId: "binding-3" });
    } finally {
      release();
    }
  },
);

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
    if (version === 1 || version === 2) {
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

it("keeps a queued Stop until negotiation succeeds and sends under the replacement", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const stopping = h.client.stopReply();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  let release!: () => void;
  h.holdNegotiation(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    await h.beginRenew();
    await releaseChunk();
    expect(h.sent).not.toHaveBeenCalled();
    release();
    await stopping;
    expect(h.sent).toHaveBeenCalledOnce();
    expect(h.sent.mock.calls[0]?.[2]).toEqual({ agreementId: "binding-2" });
  } finally {
    release();
  }
});

it.each(["retained", "withdrawn", "refused"] as const)(
  "rechecks a lazy Stop under a %s agreement",
  async (binding) => {
    const h = await lazyWriter();
    h.holdChunk();
    const stopping = h.client.stopReply();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    await h.renew(
      binding === "withdrawn" ? [] : ["reply-stop"],
      binding === "refused",
    );
    await releaseChunk();
    await stopping;
    if (binding === "retained") {
      expect(h.sent).toHaveBeenCalledOnce();
      expect(h.sent.mock.calls[0]?.[2]).toEqual({ agreementId: "binding-2" });
    } else {
      expect(h.sent).not.toHaveBeenCalled();
      expect(h.shown().status).toBe("writing");
      expect(h.client.getSnapshot().problem?.id).toEqual(
        binding === "refused" ? "agreement" : expect.any(String),
      );
      expect(h.client.getSnapshot().problem).not.toBeNull();
    }
  },
);

it.each(["ready", "reply observer", "disposing observer"] as const)(
  "rechecks a recovery version after its %s yield",
  async (boundary) => {
    const h = await lazyWriter();
    const replies: string[] = [];
    h.client.on((event) => {
      if (event.type === "reply") replies.push(event.replyId);
    });
    if (boundary === "ready") chunk.onRecover = () => h.start(3);
    else
      h.client.on((event) => {
        if (event.type !== "reply") return;
        if (boundary === "disposing observer") h.client.dispose();
        else h.start(3);
      });
    await h.client.regenerate("assistant");
    expect(h.regenerate).not.toHaveBeenCalled();
    if (boundary === "ready") expect(replies).toEqual([]);
  },
);

it("does not regenerate a version superseded while its action chunk loads", async () => {
  const h = await lazyWriter();
  h.holdChunk();
  const recovering = h.client.regenerate("assistant");
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  h.start(3);
  chunk.release!();
  await recovering;
  expect(h.regenerate).not.toHaveBeenCalled();
});

it("a legacy conversation does not load optional reply failure observation", async () => {
  const client = await load();
  await client.ready;
  expect(chunk.loads).toBe(0);
});
it("the first host failure loads its observer before publishing synchronous recovery", async () => {
  const base = config();
  const client = await load({
    transport: { ...base.transport, read: async () => refused() },
    replies: { recover: async () => {} },
  });
  await client.ready;
  expect(chunk.loads).toBe(1);
  expect(client.getSnapshot().replyFailures).toMatchObject([
    { active: true, failure: { id: "episode" } },
  ]);
  expect(client.canRetryReply()).toBe(true);
});
it("pending observer preparation leaves the previous conversation atomic", async () => {
  const base = config();
  let next = ordinary();
  const client = await load({
    transport: { ...base.transport, read: async () => next },
  });
  await client.ready;
  let release!: () => void;
  chunk.wait = new Promise<void>((resolve) => {
    release = resolve;
    chunk.release = resolve;
  });
  next = refused();
  const read = client.refresh();
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  expect(client.getSnapshot().conversation?.replyStatus).toBeUndefined();
  expect(client.getSnapshot().replyFailures).toEqual([]);
  release();
  await read;
  expect(client.getSnapshot().conversation?.replyStatus).toBe("failed");
});
it("Regenerate sends nothing when its target disappears during the action import", async () => {
  const base = config();
  const original: Conversation = {
    ...ordinary(),
    messages: [
      ...ordinary().messages,
      {
        id: "assistant",
        role: "assistant",
        content: "Partial",
        blocks: [],
        createdAt: 1,
        status: "failed",
      },
    ],
  };
  let current = original;
  const regenerate = vi.fn(async () => {});
  const ids = vi.fn(base.platform.ids);
  const client = await load({
    platform: { ...base.platform, ids },
    transport: { ...base.transport, read: async () => current },
    versions: { regenerate, edit: async () => {}, select: async () => {} },
  });
  await client.ready;
  expect(chunk.loads).toBe(0);
  expect(client.canRegenerate?.("assistant")).toBe(true);
  chunk.wait = new Promise<void>((resolve) => {
    chunk.release = resolve;
  });
  const events: string[] = [];
  client.on((event) => events.push(event.type));
  ids.mockClear();
  const press = client.regenerate("assistant");
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  expect(regenerate).not.toHaveBeenCalled();
  current = ordinary();
  await client.refresh();
  expect(client.canRegenerate?.("assistant")).toBe(false);
  chunk.release!();
  await press;
  expect(regenerate).not.toHaveBeenCalled();
  expect(ids).not.toHaveBeenCalled();
  expect(events).not.toContain("reply");
  expect(events).not.toContain("problem");
  expect(client.getSnapshot().problem).toBeNull();
  current = original;
  await client.refresh();
  await client.regenerate("assistant");
  expect(regenerate).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "Retry rechecks an explicit offer after readiness settles (message ids: %s)",
  async (capability) => {
    const base = config();
    const manual = createManualClock();
    let release!: (value: null) => void;
    const stored = new Promise<null>((resolve) => {
      release = resolve;
    });
    const recover = vi.fn(async () => {});
    const ids = vi.fn(base.platform.ids);
    let current = refused();
    const client = await load({
      platform: { ...base.platform, clock: manual.clock, ids },
      storage: { get: () => stored, set: () => {}, remove: () => {} },
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          agreementId: "agreement",
          capabilities: capability ? ["client-message-ids"] : [],
        }),
        read: async () => current,
      },
      replies: { recover },
    });
    let ready = false;
    void client.ready.then(() => {
      ready = true;
    });
    await vi.waitFor(() => expect(client.getSnapshot().protocol).toBe("1.0"));
    const initialRead = client.refresh();
    await vi.waitFor(() =>
      expect(client.getSnapshot().replyFailures).toMatchObject([
        { active: true, failure: { id: "episode" } },
      ]),
    );
    expect(client.canRetryReply()).toBe(true);
    expect(ready).toBe(false);
    const events: string[] = [];
    client.on((event) => events.push(event.type));
    ids.mockClear();
    const press = client.retryReply();
    await flush();
    expect(recover).not.toHaveBeenCalled();
    current = {
      ...current,
      replyFailure: { ...current.replyFailure!, recovery: { kind: "none" } },
    };
    const withdrawnRead = client.refresh();
    await vi.waitFor(() => expect(client.canRetryReply()).toBe(false));
    expect(ready).toBe(false);
    release(null);
    await client.ready;
    await Promise.all([initialRead, withdrawnRead, press]);
    expect(recover).not.toHaveBeenCalled();
    expect(ids).not.toHaveBeenCalled();
    expect(events).not.toContain("reply");
    expect(events).not.toContain("problem");
    expect(client.getSnapshot().problem).toBeNull();
    current = refused();
    await client.refresh();
    await client.retryReply();
    expect(recover).toHaveBeenCalledOnce();
  },
);

it("an observer import rejection keeps the previous conversation and reports its read failure", async () => {
  const base = config();
  let next = ordinary();
  const client = await load({
    transport: { ...base.transport, read: async () => next },
  });
  await client.ready;
  chunk.fail = true;
  next = refused();
  await client.refresh();
  expect(client.getSnapshot().conversation?.replyStatus).toBeUndefined();
  expect(client.getSnapshot().problem?.id).toBe("conversation-read");
});
async function recoverChunk(): Promise<void> {
  vi.doMock("../../src/core/on-demand", async () =>
    vi.importActual<typeof import("../../src/core/on-demand")>(
      "../../src/core/on-demand",
    ),
  );
  const recovered = await import("../../src/core/on-demand");
  expect(typeof recovered.observeReplyFailure).toBe("function");
}
it("a later refresh retries an observer import after the module recovers", async () => {
  const base = config();
  chunk.fail = true;
  const client = await load({
    transport: { ...base.transport, read: async () => refused() },
    replies: { recover: async () => {} },
  });
  await client.ready;
  expect(client.getSnapshot().conversation).toBeNull();
  expect(client.getSnapshot().problem?.id).toBe("conversation-read");
  await recoverChunk();
  expect(await client.refresh()).toMatchObject({ kind: "loaded" });
  expect(client.getSnapshot().replyFailures).toMatchObject([
    { active: true, failure: { id: "episode" } },
  ]);
  expect(client.canRetryReply()).toBe(true);
});
it("a later action retries a rejected shared module after it recovers", async () => {
  const list = vi.fn(() => []);
  const client = await load({
    tabs: ["recent"],
    flowSource: {
      list,
      setFavourite: () => {},
      run: async () => ({ conversationId: "conversation-a" }),
    },
  });
  await client.ready;
  chunk.fail = true;
  await client.loadFlows();
  expect(client.getSnapshot().problem?.id).toBe("on-demand-load");
  expect(list).not.toHaveBeenCalled();
  await recoverChunk();
  await client.loadFlows();
  expect(list).toHaveBeenCalledExactlyOnceWith("recent");
  expect(client.getSnapshot().flows).toEqual({ recent: [] });
});
it.each(["switch", "dispose"] as const)(
  "%s cancels a read waiting for the observer",
  async (operation) => {
    const base = config();
    let next = ordinary();
    const client = await load({
      transport: {
        ...base.transport,
        read: async (id) => (id === "other" ? ordinary(id) : next),
      },
    });
    await client.ready;
    let release!: () => void;
    chunk.wait = new Promise<void>((resolve) => {
      release = resolve;
      chunk.release = resolve;
    });
    next = refused();
    const read = client.refresh();
    await vi.waitFor(() => expect(chunk.loads).toBe(1));
    if (operation === "switch") await client.switchConversation("other");
    else client.dispose();
    expect(await read).toMatchObject({ kind: "superseded" });
    release();
    expect(client.getSnapshot().replyFailures).toEqual([]);
  },
);
it("an aborted connection suppresses a later observer import rejection", async () => {
  const base = config();
  const manual = createManualClock();
  let next = ordinary();
  let listener!: (event: TransportEvent) => void;
  const client = await load({
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        agreementId: "binding",
        capabilities: [],
      }),
      read: async () => next,
      subscribe: (_id, fn) => {
        listener = fn;
        return () => {};
      },
    },
  });
  await client.ready;
  let release!: () => void;
  chunk.wait = new Promise<void>((resolve) => {
    release = resolve;
    chunk.release = resolve;
  });
  next = refused();
  listener({ type: "status", status: "open" });
  await vi.waitFor(() => expect(chunk.loads).toBe(1));
  listener({ type: "status", status: "reconnecting" });
  chunk.fail = true;
  release();
  await vi.waitFor(() =>
    expect(client.getSnapshot().status).toBe("reconnecting"),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(client.getSnapshot().problem?.id).not.toBe("conversation-read");
  expect(client.getSnapshot().conversation?.replyStatus).toBeUndefined();
});
