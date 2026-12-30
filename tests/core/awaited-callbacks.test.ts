// One rule for every host callback the core awaits: a failure is reported
// once, and not at all when the work it belongs to was cancelled before the
// failure arrived (here by dispose). The table has a row for every awaited
// site; the scan of the sources fails when a site has no row.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import ts from "typescript";
import {
  ConversationReadError,
  createMemoryStorage,
  createWaypointClient,
  type ClientConfig,
  type StoragePort,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import {
  STORAGE_GET_CALLBACK,
  TRANSPORT_NEGOTIATE_CALLBACK,
  TRANSPORT_SEND_CALLBACK,
} from "../../src/core/host-callback";
import { config, deferred, flush } from "../support/client";
import { protectedHost, until } from "../support/protected";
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
  vi.unstubAllGlobals();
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
  // The callback the diagnostic names, when the row's own name tells two
  // sites of one callback apart.
  callback?: string;
  // Whether the site has work the core can cancel; a storage commit has none.
  cancellable: boolean;
  // The reported failure, when the core raises it instead of the callback.
  failure?: Error;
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

const planRunRow = (
  name: "plans.heartbeat" | "plans.stepUp" | "plans.request",
): Row => ({
  name,
  cancellable: true,
  run: async (h) => {
    const record = planRecord();
    if (name === "plans.stepUp" && record.plan.kind === "immediate")
      record.plan.steps[0]!.stepUp = true;
    const client = create(
      config({
        plans: planPorts(record, {
          ...(name === "plans.heartbeat" && { heartbeat: () => h.pending() }),
          ...(name === "plans.stepUp" && { stepUp: () => h.pending() }),
          ...(name === "plans.request" && { request: () => h.pending() }),
        }),
      }),
    );
    await client.ready;
    client.setPlan(record);
    void tolerate(client.runPlan(record.id, "plan-digest"));
    await h.settle(client);
  },
});
// A write has no work to cancel: its failure is the host's own.
const writeRow = (name: "storage.set" | "storage.compareAndSet"): Row => ({
  name,
  cancellable: false,
  run: async (h) => {
    const memory = createMemoryStorage();
    let armed = false;
    const storage: StoragePort =
      name === "storage.set"
        ? {
            get: memory.get,
            remove: memory.remove,
            set: (key, value) => (armed ? h.pending() : memory.set(key, value)),
          }
        : {
            ...memory,
            compareAndSet: (key, expected, value) =>
              armed ? h.pending() : memory.compareAndSet!(key, expected, value),
          };
    const client = create(config({ storage }));
    await client.ready;
    armed = true;
    void tolerate(client.setDraft("first"));
    await h.settle(client);
  },
});
// Every attempt answers, but another writer wins each revision race: the
// core gives up and reports one conflict, not one failure per attempt.
const conflictRow = (name: "storage.set" | "storage.compareAndSet"): Row => ({
  name,
  cancellable: false,
  failure: new Error("Storage revision conflict"),
  run: async () => {
    // Without a shared lock, a plain write finds the other writer's value.
    vi.stubGlobal("navigator", {});
    const memory = createMemoryStorage();
    let armed = false;
    let attempts = 0;
    const storage: StoragePort =
      name === "storage.set"
        ? {
            get: memory.get,
            remove: memory.remove,
            set: (key, value) => {
              if (armed) attempts++;
              return memory.set(key, armed ? `${value} ` : value);
            },
          }
        : {
            ...memory,
            compareAndSet: async (key, expected, value) => {
              if (!armed) return memory.compareAndSet!(key, expected, value);
              attempts++;
              return false;
            },
          };
    const client = create(config({ storage }));
    await client.ready;
    armed = true;
    await tolerate(client.setDraft("first"));
    await flush();
    expect(attempts).toBe(5);
  },
});

const ROWS: Row[] = [
  {
    name: "client.read",
    cancellable: true,
    run: async (h) => {
      const cfg = config();
      let armed = false;
      let broken = false;
      const now = cfg.platform.clock.now;
      cfg.platform.clock = {
        ...cfg.platform.clock,
        now: () => {
          if (broken) throw h.original;
          return now();
        },
      };
      cfg.transport.read = async () => {
        if (!armed) return structuredClone(versioned);
        try {
          return await h.pending();
        } catch (error) {
          broken = true;
          throw error;
        }
      };
      const frame = streamed(cfg);
      const client = create(cfg);
      await client.ready;
      armed = true;
      frame({ type: "stale", sequence: 1, reads: ["conversation"] });
      try {
        await h.settle(client);
      } finally {
        broken = false;
      }
    },
  },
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
  {
    name: "flowSource.load (prepare)",
    callback: "flowSource.load",
    cancellable: true,
    run: async (h) => {
      const client = create(
        config({
          flowSource: {
            load: () => h.pending(),
            list: () => [],
            run: () => ({ conversationId: "conversation-a" }),
            setFavourite: () => {},
          },
        }),
      );
      await client.ready;
      void tolerate(client.prepareFlow("flow-a"));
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
  planRunRow("plans.heartbeat"),
  planRunRow("plans.stepUp"),
  planRunRow("plans.request"),
  writeRow("storage.set"),
  writeRow("storage.compareAndSet"),
  conflictRow("storage.set"),
  conflictRow("storage.compareAndSet"),
  {
    name: "attachments.upload",
    cancellable: true,
    run: async (h) => {
      const client = create(
        config({ attachments: { upload: () => h.pending() } }),
      );
      await client.ready;
      await client.setDraft("message");
      void tolerate(
        client.send([
          {
            name: "note.txt",
            mediaType: "text/plain",
            data: new TextEncoder().encode("note"),
          },
        ]),
      );
      await h.settle(client);
    },
  },
  {
    name: "plans.intent",
    cancellable: true,
    run: async (h) => {
      const host = await protectedHost();
      try {
        const client = await host.open({ intent: () => h.pending() });
        clients.push(client);
        void tolerate(client.declinePlan());
        await h.settle(client);
      } finally {
        await host.close();
      }
    },
  },
  {
    // The port throws instead of rejecting, on the person's own press.
    name: "plans.intent (call throws)",
    callback: "plans.intent",
    cancellable: false,
    run: async (h) => {
      const host = await protectedHost();
      try {
        const client = await host.open({
          intent: () => {
            throw h.original;
          },
        });
        clients.push(client);
        // Once the intent code has loaded, a press reaches the port at once.
        await until(() => {
          const review = client.keepChangesReview();
          return !("disabled" in review) || review.disabled !== "loading";
        });
        await tolerate(client.declinePlan());
        await flush();
      } finally {
        await host.close();
      }
    },
  },
];

// Every site that reports a host callback failure, found in the sources: the
// helpers that wrap a callback, and the calls that report one by hand with
// their own cancellation answer. The first argument names the callback; a
// call whose first argument names nothing is listed as unnamed, and any other
// use of a helper (an alias, a reference that is not a call) as unaccounted,
// so none can pass unnoticed.
const NAMED_CALLBACKS: Record<string, string> = {
  STORAGE_GET_CALLBACK,
  TRANSPORT_NEGOTIATE_CALLBACK,
  TRANSPORT_SEND_CALLBACK,
};
// Sites that share a callback's name are told apart by the cancellation
// answer they give, so a row is bound to the site it tests.
const SITE_NAMES: Record<string, string> = {
  "plans.intent|NOT_CANCELLED": "plans.intent (call throws)",
  "flowSource.load|() => scope.aborted || ticket !== preparation":
    "flowSource.load (prepare)",
};
// The functions that pass their own `callback` or `name` on to a helper; their
// callers are the sites.
const FORWARDERS = new Set(["observed", "ask", "watch"]);
const HELPERS = new Set(["awaitedCallback", "reportHostError"]);
const CORE_DIRECTORY = join(__dirname, "../../src/core");
const awaitedSites = (sources: readonly ts.SourceFile[]): string[] => {
  const names: string[] = [];
  for (const source of sources) {
    const file = source.fileName.slice(CORE_DIRECTORY.length + 1);
    const text = source.text;
    const site = (call: ts.CallExpression) => {
      const argument = call.arguments[0]?.getText(source) ?? "";
      const named: string[] = [];
      for (const literal of argument.matchAll(/"([^"]+)"/g))
        named.push(literal[1]!);
      for (const constant of argument.matchAll(/\b([A-Z][A-Z_]*_CALLBACK)\b/g))
        named.push(NAMED_CALLBACKS[constant[1]!]!);
      // A local name bound to the callback's name in the same file, once.
      if (/^[a-z]\w*$/.test(argument)) {
        const bindings = [
          ...text.matchAll(new RegExp(`const ${argument} = "([^"]+)"`, "g")),
        ];
        if (bindings.length === 1) named.push(bindings[0]![1]!);
      }
      if (!named.length) {
        let up: ts.Node | undefined = call.parent;
        for (; up; up = up.parent)
          if (
            (ts.isVariableDeclaration(up) || ts.isFunctionDeclaration(up)) &&
            up.name &&
            FORWARDERS.has(up.name.getText(source))
          )
            return;
        names.push(`unnamed in ${file}: ${argument}`);
        return;
      }
      const answer = call.arguments[2]?.getText(source) ?? "";
      for (const name of named)
        names.push(SITE_NAMES[`${name}|${answer}`] ?? name);
    };
    const visit = (node: ts.Node) => {
      const parent = node.parent;
      if (ts.isIdentifier(node) && HELPERS.has(node.text)) {
        if (ts.isImportSpecifier(parent)) {
          if (parent.propertyName === node && parent.name !== node)
            names.push(`aliased import in ${file}: ${parent.getText(source)}`);
        } else if (
          ts.isFunctionDeclaration(parent) ||
          ts.isTypeQueryNode(parent)
        ) {
          // The definition, or a type taken from it.
        } else if (ts.isCallExpression(parent) && parent.expression === node)
          site(parent);
        else if (
          ts.isPropertyAssignment(parent) &&
          parent.name.getText(source) === "awaited"
        ) {
          // Handed to the lazy code, whose `context.awaited(` calls are sites.
        } else
          names.push(
            `unaccounted in ${file}: ${parent.getText(source).slice(0, 60)}`,
          );
      } else if (
        ts.isCallExpression(node) &&
        ["context.awaited", "ask", "watch"].includes(
          node.expression.getText(source),
        )
      )
        site(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return names.sort();
};

it("has a row for every awaited host callback in the sources", () => {
  expect(awaitedSourceSites).toEqual(ROWS.map((row) => row.name).sort());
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
          error.mock.calls.filter(
            ([text]) => text === message(row.callback ?? row.name),
          ),
        ).toEqual(
          mode === "live"
            ? [[message(row.callback ?? row.name), row.failure ?? h.original]]
            : [],
        );
      });

// Start from the public callback types, not from reporting helper names: aliases,
// destructuring and forwarding to a differently typed parameter retain provenance.
const hostInvocations = (
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): string[] => {
  const directory = CORE_DIRECTORY;
  const files = sources.map((source) => source.fileName);
  const origins = new Map<ts.Node, Set<string>>();
  let revision = 0;
  const signatures = (type: ts.Type): readonly ts.Signature[] => {
    type = checker.getNonNullableType(type);
    return type.isUnion()
      ? type.types.flatMap(signatures)
      : type.getCallSignatures();
  };
  const paths = (type: ts.Type): string[] => [
    ...new Set(
      signatures(type).flatMap((signature) => [
        ...((signature.declaration && origins.get(signature.declaration)) ||
          []),
      ]),
    ),
  ];
  const remember = (type: ts.Type, names: readonly string[]): void => {
    for (const signature of signatures(type)) {
      const declaration = signature.declaration;
      if (!declaration || !files.includes(declaration.getSourceFile().fileName))
        continue;
      const kept = origins.get(declaration) ?? new Set<string>();
      for (const name of names)
        if (!kept.has(name)) {
          kept.add(name);
          revision++;
        }
      origins.set(declaration, kept);
    }
  };
  const object = (type: ts.Type): boolean =>
    !!(type.flags & ts.TypeFlags.Object) || type.isIntersection();
  const collect = (
    type: ts.Type,
    path: string,
    ancestors = new Set<ts.Type>(),
  ): void => {
    type = checker.getNonNullableType(type);
    if (ancestors.has(type)) return;
    ancestors = new Set([...ancestors, type]);
    const calls = signatures(type);
    if (calls.length) {
      remember(type, [path]);
      for (const signature of calls)
        remember(signature.getReturnType(), [`${path} return`]);
      return;
    }
    const item = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    if (item) return collect(item, `${path}[]`, ancestors);
    if (!object(type)) return;
    for (const property of type.getProperties()) {
      const declaration =
        property.valueDeclaration ?? property.declarations?.[0];
      if (declaration && files.includes(declaration.getSourceFile().fileName))
        collect(
          checker.getTypeOfSymbolAtLocation(property, declaration),
          `${path}.${property.name}`,
          ancestors,
        );
    }
  };
  const client = sources.find(
    (source) => source.fileName === join(directory, "client.ts"),
  )!;
  for (const node of client.statements) {
    if (!ts.isInterfaceDeclaration(node)) continue;
    if (node.name.text === "ClientConfig")
      collect(checker.getTypeAtLocation(node), "config");
    if (node.name.text === "WaypointClient")
      for (const member of node.members)
        if (ts.isMethodSignature(member))
          for (const parameter of member.parameters)
            remember(checker.getTypeAtLocation(parameter), [
              `client.${member.name.getText()}.${parameter.name.getText()}`,
            ]);
  }
  expect(origins.size).toBeGreaterThan(0);
  const transfer = (
    from: ts.Type,
    to: ts.Type,
    seen = new Map<ts.Type, Set<ts.Type>>(),
  ): void => {
    from = checker.getNonNullableType(from);
    to = checker.getNonNullableType(to);
    if (from === to || seen.get(from)?.has(to)) return;
    const destinations = seen.get(from) ?? new Set<ts.Type>();
    destinations.add(to);
    seen.set(from, destinations);
    remember(to, paths(from));
    if (!object(from) || !object(to)) return;
    const item = checker.getIndexTypeOfType(from, ts.IndexKind.Number);
    const destination = checker.getIndexTypeOfType(to, ts.IndexKind.Number);
    if (item && destination) return transfer(item, destination, seen);
    for (const property of from.getProperties()) {
      const target = to.getProperty(property.name);
      const left = property.valueDeclaration ?? property.declarations?.[0];
      const right = target?.valueDeclaration ?? target?.declarations?.[0];
      if (
        left &&
        right &&
        files.includes(left.getSourceFile().fileName) &&
        files.includes(right.getSourceFile().fileName)
      )
        transfer(
          checker.getTypeOfSymbolAtLocation(property, left),
          checker.getTypeOfSymbolAtLocation(target!, right),
          seen,
        );
    }
  };
  const edges: [ts.Type, ts.Type][] = [];
  const edge = (from: ts.Type, to: ts.Type): void => {
    if (from !== to) edges.push([from, to]);
  };
  for (const source of sources) {
    const visit = (node: ts.Node): void => {
      if (ts.isExpression(node)) {
        const contextual = checker.getContextualType(node);
        if (contextual) edge(checker.getTypeAtLocation(node), contextual);
      }
      if (ts.isVariableDeclaration(node) && node.initializer)
        edge(
          checker.getTypeAtLocation(node.initializer),
          checker.getTypeAtLocation(node.name),
        );
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      )
        edge(
          checker.getTypeAtLocation(node.right),
          checker.getTypeAtLocation(node.left),
        );
      if (ts.isCallExpression(node)) {
        const signature = checker.getResolvedSignature(node);
        node.arguments.forEach((argument, index) => {
          const parameter = signature?.parameters[index];
          if (parameter)
            edge(
              checker.getTypeAtLocation(argument),
              checker.getTypeOfSymbolAtLocation(parameter, argument),
            );
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  // Resolve types once; revisit only distinct edges until callback provenance
  // stops changing, including a callback handed through internal interfaces.
  for (let round = 0; ; round++) {
    expect(round, "callback type propagation must converge").toBeLessThan(20);
    const before = revision;
    const seen = new Map<ts.Type, Set<ts.Type>>();
    for (const [from, to] of edges) transfer(from, to, seen);
    if (before === revision) break;
  }
  const owner = (node: ts.Node): string => {
    for (let up: ts.Node | undefined = node; up; up = up.parent) {
      if (
        (ts.isFunctionDeclaration(up) ||
          ts.isMethodDeclaration(up) ||
          ts.isGetAccessor(up)) &&
        up.name
      )
        return up.name.getText();
      if (
        (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up)) &&
        up.initializer &&
        (ts.isArrowFunction(up.initializer) ||
          ts.isFunctionExpression(up.initializer))
      )
        return up.name.getText();
    }
    return "module";
  };
  const wraps = (call: ts.CallExpression): boolean => {
    for (let up: ts.Node = call; up.parent; up = up.parent) {
      if (ts.isFunctionLike(up)) {
        const parent = up.parent;
        return (
          ts.isCallExpression(parent) &&
          parent.arguments[1] === up &&
          [
            "hostCallback",
            "awaitedCallback",
            "context.awaited",
            "ask",
            "watch",
          ].includes(parent.expression.getText())
        );
      }
    }
    return false;
  };
  const unwrapped: string[] = [];
  for (const source of sources) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        let callee = node.expression;
        if (
          ts.isPropertyAccessExpression(callee) &&
          ["call", "apply"].includes(callee.name.text)
        )
          callee = callee.expression;
        if (paths(checker.getTypeAtLocation(callee)).length && !wraps(node))
          unwrapped.push(
            `${source.fileName.slice(directory.length + 1)}:${owner(node)}:${node.expression.getText().replace(/\s+/g, "")}`,
          );
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return unwrapped.sort();
};

// Each unwrapped sink needs one explicit entry. Counts pin repeated sinks so a
// new invocation cannot inherit permission merely by sharing a function name.
const UNWRAPPED_HOST_CALLS: ReadonlyArray<readonly [string, number]> = [
  // The shared observer owns the try/catch around the callback it invokes.
  ["host-callback.ts:observed:invoke", 1],
  // These sinks report in their own catches; the behavior rows pin each report
  // and its cancellation answer instead of inferring safety from any catch.
  ["attachment-upload.ts:place:port.upload", 1],
  ["intent.ts:attempt:context.config.plans!.intent!", 1],
  ["runner-internal.ts:execute:ports.request", 1],
  ["runner-internal.ts:execute:ports.stepUp", 1],
  ["runner-internal.ts:tick:ports.heartbeat", 1],
  ["storage-commit.ts:attempt:port.compareAndSet", 1],
  ["storage-commit.ts:attempt:port.set", 1],
  // These validation and lifecycle failures propagate directly to the caller.
  ["client.ts:send:config.formSession.begin", 1],
  ["client.ts:send:config.formSession.getSnapshot", 1],
  ["client.ts:dispose:config.formSession?.dispose", 1],
  ["client.ts:switchTo:config.formSession?.cancel", 1],
  ["on-demand.ts:checkIdentity:config.flowSource?.isAlias", 1],
  // Cleanup failures leave the core directly; no core catch consumes them.
  ["client.ts:connect:unsubscribe", 2],
  ["client.ts:createWaypointClient:unsubscribe", 1],
  // Readers report at the Promise reaction that adopts the raw host result.
  ["client.ts:getPages:config.transport.readPage!", 1],
  // The deadline consumer reports invocation throws and transport rejections.
  ["client.ts:attemptStartup:config.transport.negotiate", 1],
  ["client.ts:rebindIn:config.transport.negotiate", 1],
  // The client supplies reporting onRecord and intent delivery here.
  ["retry-wait.ts:deadline:clock.now", 1],
  ["runner-internal.ts:halt:ports.interrupted", 1],
  ["runner-internal.ts:read:ports.onRecord", 1],
  ["runner-internal.ts:read:ports.read", 1],
  ["runner-internal.ts:observe:ports.read", 1],
  ["runner-internal.ts:execute:ports.onRecord", 1],
  // Internal timer users receive timerClock, whose methods already report.
  ["client.ts:connect:timerClock.clearTimeout", 1],
  ["client.ts:connect:timerClock.setTimeout", 1],
  ["client.ts:createWaypointClient:timerClock.clearTimeout", 1],
  ["client.ts:dispose:timerClock.clearTimeout", 1],
  ["client.ts:finish:timerClock.clearTimeout", 1],
  ["client.ts:scheduleRetry:timerClock.setTimeout", 1],
  ["client.ts:startup:timerClock.clearTimeout", 1],
  ["client.ts:update:timerClock.clearTimeout", 1],
  ["client.ts:update:timerClock.setTimeout", 1],
  ["client.ts:wait:timerClock.clearTimeout", 1],
  ["client.ts:wait:timerClock.setTimeout", 1],
  ["client.ts:within:timerClock.clearTimeout", 1],
  ["client.ts:within:timerClock.setTimeout", 1],
  ["intent.ts:attempt:clock.clearTimeout", 3],
  ["intent.ts:attempt:clock.setTimeout", 3],
  ["intent.ts:end:clock.clearTimeout", 2],
  ["intent.ts:factualRead:clock.setTimeout", 1],
  ["intent.ts:notify:clock.setTimeout", 1],
  ["intent.ts:recheck:clock.setTimeout", 1],
  ["intent.ts:retire:clock.clearTimeout", 2],
  ["runner-internal.ts:endHeartbeat:ports.clock?.clearTimeout", 1],
  ["runner-internal.ts:tick:ports.clock.setTimeout", 1],
  ["runner-internal.ts:waitForProof:clock.clearTimeout", 2],
  ["runner-internal.ts:waitForProof:clock.setTimeout", 2],
  // ScopeSignal is a standard cancellation primitive, not an application hook.
  ["intent.ts:onScopeEnd:live.scope.addEventListener", 1],
  ["scope.ts:createScope:parent.addEventListener", 1],
  ["scope.ts:end:parent.removeEventListener", 1],
  ["scope.ts:onAbort:signal.addEventListener", 1],
  ["scope.ts:onAbort:signal.removeEventListener", 1],
];
it("wraps configured host callbacks or explicitly accounts for their propagation", () => {
  expect(unwrappedHostInvocations).toEqual(
    UNWRAPPED_HOST_CALLS.flatMap(([site, count]) =>
      Array<string>(count).fill(site),
    ).sort(),
  );
});

let awaitedSourceSites: string[];
let unwrappedHostInvocations: string[];
// Compiler loading and callback provenance are suite setup, not per-test work.
beforeAll(() => {
  const files = readdirSync(CORE_DIRECTORY)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => join(CORE_DIRECTORY, file));
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    strict: true,
    types: [],
    skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const sources = files.map((file) => program.getSourceFile(file)!);
  awaitedSourceSites = awaitedSites(sources);
  unwrappedHostInvocations = hostInvocations(checker, sources);
}, 30_000);
