// One rule for every host callback the core awaits: a failure is reported
// once, and not at all when the work it belongs to was cancelled before the
// failure arrived (here by dispose). The table has a row for every awaited
// site; the scan of the sources fails when a site has no row.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createMemoryStorage,
  createWaypointClient,
  type ClientConfig,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import {
  STORAGE_GET_CALLBACK,
  TRANSPORT_NEGOTIATE_CALLBACK,
  TRANSPORT_SEND_CALLBACK,
} from "../../src/core/host-callback";
import { config, deferred, flush } from "../support/client";
import type {
  Conversation,
  Flow,
  ManifestEntry,
  PlanRecord,
  ReadTemplate,
  ReplyFailure,
  ToolCall,
} from "../../src/protocol/generated";
import samples from "../protocol/samples.json";

const clients: WaypointClient[] = [];
afterEach(() => {
  clients.splice(0).forEach((client) => client.dispose());
  vi.restoreAllMocks();
});
const create = (settings: ClientConfig): WaypointClient => {
  const client = createWaypointClient(settings);
  clients.push(client);
  return client;
};
const message = (name: string): string => `Waypoint ${name} failed`;

type Mode = "live" | "cancelled";
// The callback under test is called, stays pending, and then rejects: while
// the client is live, or after it was disposed.
interface Harness {
  original: Error;
  pending(): Promise<never>;
  settle(client: WaypointClient): Promise<void>;
}
const harness = (mode: Mode): Harness => {
  const original = new Error("host callback failed");
  const gate = deferred<never>();
  const started = deferred<void>();
  return {
    original,
    pending: () => {
      started.resolve();
      return gate.promise;
    },
    settle: async (client) => {
      await started.promise;
      await flush();
      if (mode === "cancelled") client.dispose();
      gate.reject(original);
      await flush();
    },
  };
};

interface Row {
  name: string;
  // Whether the site has work the core can cancel; a storage commit has none.
  cancellable: boolean;
  run(h: Harness): Promise<void>;
}

const entry = (id: string, role: "user" | "assistant", extra = {}) => ({
  id,
  role,
  content: id,
  blocks: [],
  createdAt: 1,
  ...extra,
});
const versioned: Conversation = {
  protocol: "1.0",
  id: "conversation-a",
  title: "Chat",
  messages: [
    entry("user-a", "user", { versionIndex: 1, versionCount: 2 }),
    entry("assistant-a", "assistant", {
      status: "completed",
      versionIndex: 1,
      versionCount: 2,
    }),
  ],
};
const withConversation = (cfg: ClientConfig, shown: Conversation) => {
  cfg.transport.read = async () => structuredClone(shown);
  return cfg;
};
const planRecord = () => structuredClone(samples.PlanRecord) as PlanRecord;
const planPorts = (
  record: PlanRecord,
  extra: Partial<NonNullable<ClientConfig["plans"]>> = {},
) => ({
  read: async () => record,
  request: async () => {},
  heartbeat: async () => {},
  ...extra,
});
const tolerate = (work: Promise<unknown> | undefined) =>
  work?.catch(() => undefined);

// A client whose stream the test can feed frames to.
const streamed = (cfg: ClientConfig) => {
  let receive!: (event: TransportEvent) => void;
  cfg.transport.subscribe = (_id, listener) => {
    receive = listener;
    return () => {};
  };
  return (frame: object) =>
    receive({ type: "frame", frame: { protocol: "1.0", ...frame } as never });
};
const readRow = (
  name: "reads.request" | "reads.planning.template" | "reads.planning.request",
): Row => ({
  name,
  cancellable: true,
  run: async (h) => {
    const cfg = config();
    cfg.reads = {
      manifest: [samples.ManifestEntry as ManifestEntry],
      request: () =>
        name === "reads.request" ? h.pending() : Promise.resolve({}),
      planning: {
        template: () =>
          name === "reads.planning.template"
            ? h.pending()
            : (samples.ReadTemplate as ReadTemplate),
        request: () => h.pending(),
      },
    };
    const deliver = streamed(cfg);
    const client = create(cfg);
    await client.ready;
    deliver(
      name === "reads.request"
        ? { type: "tool.call", sequence: 1, call: samples.ToolCall as ToolCall }
        : {
            type: "planning-read",
            sequence: 1,
            planId: "plan-a",
            stepId: "step-a",
            template: samples.ReadTemplate as ReadTemplate,
          },
    );
    await h.settle(client);
  },
});
const sendRow = (path: "outbox" | "reply"): Row => ({
  name: TRANSPORT_SEND_CALLBACK,
  cancellable: true,
  run: async (h) => {
    const cfg = config();
    cfg.transport.send = () => h.pending();
    const client = create(cfg);
    await client.ready;
    if (path === "outbox") {
      await client.setDraft("message");
      void tolerate(client.send());
    } else
      void tolerate(
        client.reply({
          kind: "message",
          clientReplyId: "own",
          clientMessageId: "own",
          content: "Question",
        }),
      );
    await h.settle(client);
  },
});
const negotiateRow = (when: "startup" | "rebind"): Row => ({
  name: TRANSPORT_NEGOTIATE_CALLBACK,
  cancellable: true,
  run: async (h) => {
    const cfg = config();
    if (when === "startup") {
      cfg.transport.negotiate = () => h.pending();
      await h.settle(create(cfg));
      return;
    }
    let negotiations = 0;
    let refuse = false;
    cfg.transport.negotiate = async () => {
      if (++negotiations > 1) return h.pending();
      return { protocol: "1.0", capabilities: ["plans"], agreementId: "a-1" };
    };
    cfg.transport.read = async (id, context) => {
      if (refuse && context?.agreementId === "a-1")
        throw new ConversationReadError(id, 409, {
          code: "agreement-expired",
          id: "agreement",
        });
      return { protocol: "1.0", id, title: "Chat", messages: [] };
    };
    const client = create(cfg);
    await client.ready;
    refuse = true;
    void tolerate(client.refresh());
    await h.settle(client);
  },
});
const failedConversation = (failure: ReplyFailure): Conversation => ({
  protocol: "1.0",
  id: "conversation-a",
  title: "Chat",
  messages: [
    { ...entry("own", "user"), clientMessageId: "own", content: "Question" },
  ],
  replyStatus: "failed",
  replyFailure: failure,
});

const ROWS: Row[] = [
  {
    name: STORAGE_GET_CALLBACK,
    cancellable: true,
    run: async (h) => {
      const memory = createMemoryStorage();
      // Only the first read is the hydration; later ones belong to writes.
      let hydrating = true;
      const client = create(
        config({
          storage: {
            ...memory,
            get: (key: string) => {
              if (!hydrating) return memory.get(key);
              hydrating = false;
              return h.pending();
            },
          },
        }),
      );
      await h.settle(client);
    },
  },
  {
    name: STORAGE_GET_CALLBACK,
    cancellable: false,
    run: async (h) => {
      const memory = createMemoryStorage();
      let armed = false;
      const client = create(
        config({
          storage: {
            ...memory,
            get: (key: string) => (armed ? h.pending() : memory.get(key)),
          },
        }),
      );
      await client.ready;
      armed = true;
      void tolerate(client.setDraft("first"));
      await h.settle(client);
    },
  },
  {
    name: "transport.readPage",
    cancellable: true,
    run: async (h) => {
      const cfg = config();
      cfg.transport.readPage = (async (
        _id: string,
        input: { cursor?: string },
      ) => {
        if (input.cursor) return h.pending();
        return {
          conversation: {
            protocol: "1.0",
            id: "conversation-a",
            title: "Chat",
            messages: [entry("latest", "assistant")],
          },
          snapshotId: "snapshot-a",
          olderCursor: "older-cursor",
          outline: ["old", "latest"].map((id) => ({
            id,
            role: "assistant",
            text: id,
            revision: "1",
          })),
          heldClientMessageIds: [],
        };
      }) as never;
      const client = create(cfg);
      await client.ready;
      void tolerate(client.loadOlder());
      await h.settle(client);
    },
  },
  {
    name: "transport.read",
    cancellable: true,
    run: async (h) => {
      const cfg = config();
      cfg.transport.read = () => h.pending();
      await h.settle(create(cfg));
    },
  },
  sendRow("outbox"),
  sendRow("reply"),
  {
    name: "contributions.evaluate",
    cancellable: true,
    run: async (h) => {
      const client = create(
        config({
          contributions: [{ id: "contribution", evaluate: () => h.pending() }],
        }),
      );
      await client.ready;
      await client.setDraft("message");
      void tolerate(client.send());
      await h.settle(client);
    },
  },
  {
    name: "beforeSend",
    cancellable: true,
    run: async (h) => {
      const client = create(config({ beforeSend: () => h.pending() }));
      await client.ready;
      await client.setDraft("message");
      void tolerate(client.send());
      await h.settle(client);
    },
  },
  {
    name: "plans.read",
    cancellable: true,
    run: async (h) => {
      const record = planRecord();
      const client = create(
        config({ plans: planPorts(record, { read: () => h.pending() }) }),
      );
      await client.ready;
      client.setPlan(record);
      void tolerate(client.runPlan(record.id, "plan-digest"));
      await h.settle(client);
    },
  },
  negotiateRow("startup"),
  negotiateRow("rebind"),
  readRow("reads.request"),
  readRow("reads.planning.template"),
  readRow("reads.planning.request"),
  {
    name: "versions.regenerate",
    cancellable: true,
    run: async (h) => {
      const client = create(
        withConversation(
          config({
            versions: {
              edit: () => {},
              select: () => {},
              regenerate: () => h.pending(),
            },
          }),
          versioned,
        ),
      );
      await client.ready;
      void tolerate(client.regenerate("assistant-a"));
      await h.settle(client);
    },
  },
  {
    name: "versions.edit",
    cancellable: true,
    run: async (h) => {
      const client = create(
        withConversation(
          config({
            versions: {
              regenerate: () => {},
              select: () => {},
              edit: () => h.pending(),
            },
          }),
          versioned,
        ),
      );
      await client.ready;
      void tolerate(client.editMessage("user-a", "Edited"));
      await h.settle(client);
    },
  },
  {
    name: "versions.select",
    cancellable: true,
    run: async (h) => {
      const client = create(
        withConversation(
          config({
            versions: {
              regenerate: () => {},
              edit: () => {},
              select: () => h.pending(),
            },
          }),
          versioned,
        ),
      );
      await client.ready;
      void tolerate(client.selectVersion("assistant-a", 2));
      await h.settle(client);
    },
  },
  {
    name: "replies.recover",
    cancellable: true,
    run: async (h) => {
      let accepted = false;
      const cfg = config({ replies: { recover: () => h.pending() } });
      cfg.transport.negotiate = async () => ({
        protocol: "1.0",
        capabilities: ["client-message-ids"],
      });
      cfg.transport.send = async (reply) => {
        accepted = true;
        return { id: reply.clientReplyId };
      };
      cfg.transport.read = async (id) =>
        accepted
          ? {
              ...failedConversation({
                id: "failure-episode",
                reason: { code: "availability", qualifier: "temporary" },
                recovery: { kind: "resend", messageId: "own" },
              }),
              id,
            }
          : { protocol: "1.0", id, title: "Chat", messages: [] };
      const client = create(cfg);
      await client.ready;
      await client.reply({
        kind: "message",
        clientReplyId: "own",
        clientMessageId: "own",
        content: "Question",
      });
      void tolerate(client.retryReply());
      await h.settle(client);
    },
  },
  {
    name: "feedback.send",
    cancellable: true,
    run: async (h) => {
      const client = create(
        withConversation(
          config({ feedback: { send: () => h.pending() } }),
          versioned,
        ),
      );
      await client.ready;
      void tolerate(client.sendFeedback("assistant-a", "positive"));
      await h.settle(client);
    },
  },
  {
    name: "plans.resume",
    cancellable: true,
    run: async (h) => {
      const record = planRecord();
      const client = create(
        config({ plans: planPorts(record, { resume: () => h.pending() }) }),
      );
      await client.ready;
      client.setPlan(record);
      void tolerate(client.resumePlan());
      await h.settle(client);
    },
  },
  {
    name: "plans.retryUndo",
    cancellable: true,
    run: async (h) => {
      const record = planRecord();
      const client = create(
        config({ plans: planPorts(record, { retryUndo: () => h.pending() }) }),
      );
      await client.ready;
      client.setPlan(record);
      void tolerate(client.retryUndo());
      await h.settle(client);
    },
  },
  ...(["load", "run", "list"] as const).map((callback): Row => ({
    name: `flowSource.${callback}`,
    cancellable: true,
    run: async (h) => {
      const client = create(
        config({
          flowSource: {
            list: () => (callback === "list" ? h.pending() : []),
            setFavourite: () => {},
            ...(callback === "load" && {
              load: () => h.pending() as Promise<Flow>,
            }),
            run: () =>
              callback === "run"
                ? h.pending()
                : { conversationId: "conversation-a" },
          },
        }),
      );
      await client.ready;
      void tolerate(
        callback === "list" ? client.loadFlows() : client.runFlow("flow-a", {}),
      );
      await h.settle(client);
    },
  })),
  {
    name: "flowSource.setFavourite",
    cancellable: true,
    run: async (h) => {
      const client = create(
        config({
          flowSource: {
            list: () => [],
            run: () => ({ conversationId: "conversation-a" }),
            setFavourite: () => h.pending(),
          },
        }),
      );
      await client.ready;
      void tolerate(client.setFavourite("flow-a", true));
      await h.settle(client);
    },
  },
];

// Every site that hands a host callback to the awaited-failure helper, found
// in the sources: its first argument names the callback.
const NAMED_CALLBACKS: Record<string, string> = {
  STORAGE_GET_CALLBACK,
  TRANSPORT_NEGOTIATE_CALLBACK,
  TRANSPORT_SEND_CALLBACK,
};
const awaitedSites = (): string[] => {
  const directory = join(__dirname, "../../src/core");
  const names: string[] = [];
  for (const file of readdirSync(directory).filter((name) =>
    name.endsWith(".ts"),
  )) {
    const text = readFileSync(join(directory, file), "utf8");
    for (const call of text.matchAll(
      /\b(?:awaitedCallback|context\.awaited|watch)\(\s*/g,
    )) {
      let depth = 0;
      let at = call.index + call[0].length;
      const start = at;
      for (; at < text.length; at++) {
        const char = text[at]!;
        if ("([{".includes(char)) depth++;
        else if (")]}".includes(char)) depth--;
        else if (char === "," && depth === 0) break;
      }
      const argument = text.slice(start, at);
      for (const literal of argument.matchAll(/"([^"]+)"/g))
        names.push(literal[1]!);
      for (const constant of argument.matchAll(/\b([A-Z][A-Z_]*_CALLBACK)\b/g))
        names.push(NAMED_CALLBACKS[constant[1]!]!);
    }
  }
  return names.sort();
};

it("has a row for every awaited host callback in the sources", () => {
  expect(awaitedSites()).toEqual(ROWS.map((row) => row.name).sort());
});

for (const row of ROWS)
  for (const mode of ["live", "cancelled"] as const)
    if (mode === "live" || row.cancellable)
      it(`${row.name}: ${mode === "live" ? "reports one failure" : "reports nothing after cancellation"} (${ROWS.filter((other) => other.name === row.name).indexOf(row) + 1}/${ROWS.filter((other) => other.name === row.name).length})`, async () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        const h = harness(mode);
        await row.run(h);
        // Only this callback's diagnostics: the work around it may fail too.
        expect(
          error.mock.calls.filter(([text]) => text === message(row.name)),
        ).toEqual(mode === "live" ? [[message(row.name), h.original]] : []);
      });
