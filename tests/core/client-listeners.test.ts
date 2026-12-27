import { afterEach, expect, it, vi } from "vitest";
import {
  createMemoryStorage,
  type WaypointClient,
  type ClientConfig,
  type TransportEvent,
} from "../../src/core/client";
import type { Conversation } from "../../src/protocol/generated";
import { config, createManualClock, flush } from "../support/client";
import { fresh, recordOf } from "../support/host-plans";

const protectedRecord = recordOf(fresh());
const record = () => structuredClone(protectedRecord);
const message = {
  kind: "message",
  clientReplyId: "direct",
  clientMessageId: "direct",
  content: "Question",
} as const;
type Scenario = (client: WaypointClient) => unknown;
const methods = {
  signal: "Lifetime property",
  clock: "Clock property",
  ready:
    "Startup promise; automatic startup coverage lives in client-publications",
  getSnapshot: "Reads the current snapshot",
  subscribe: "Registers a snapshot callback without publishing",
  on: "Registers an event observer without publishing",
  setDraft: (c) => c.setDraft("Updated"),
  editMessage: (c) => c.editMessage("user", "Edited"),
  regenerate: (c) => c.regenerate("assistant"),
  canRegenerate: "Reads version availability",
  selectVersion: (c) => c.selectVersion("assistant", 0),
  canChangeVersions: "Reads configured version support",
  canSendFeedback: "Reads configured feedback support",
  sendFeedback: (c) => c.sendFeedback("missing", "positive"),
  send: (c) => c.send(),
  retry: (c) => c.retry("queued"),
  withdraw: (c) => c.withdraw("queued"),
  editRestored: (c) => c.editRestored("restored"),
  discardRestored: (c) => c.discardRestored("restored"),
  dismiss: (c) => c.dismiss("queued"),
  reply: (c) => c.reply(message),
  replyOutcome: (c) => c.replyOutcome(message),
  loadOlder: (c) => c.loadOlder(),
  loadMessage: (c) => c.loadMessage("missing"),
  refresh: (c) => c.refresh(),
  switchConversation: (c) => c.switchConversation("other"),
  report: (c) => c.report({ code: "refused", id: "manual" }),
  setPlan: (c) => c.setPlan(record()),
  confirmPlan: (c) => c.confirmPlan(),
  runPlan: (c) => c.runPlan(protectedRecord.id, "digest"),
  stopPlan: (c) => c.stopPlan(),
  declinePlan: (c) => c.declinePlan(),
  leavePlan: (c) => c.leavePlan(),
  checkIntentStatus: (c) => c.checkIntentStatus(),
  getIntentRetryAt: (c) => c.getIntentRetryAt?.(protectedRecord.id),
  checkSavedChoice: (c) => c.checkSavedChoice(),
  checkKeepStatus: (c) => c.checkKeepStatus(),
  retryIntent: (c) => c.retryIntent(),
  keepChangesReview: (c) => c.keepChangesReview(),
  canKeepChanges: (c) => c.canKeepChanges(),
  keepChanges: (c) => c.keepChanges({ disabled: "loading" }),
  resumePlan: (c) => c.resumePlan(),
  retryUndo: (c) => c.retryUndo(),
  readPlan: (c) => c.readPlan(),
  loadFlows: (c) => c.loadFlows(),
  selectFlowTab: (c) => c.selectFlowTab("presets"),
  setFavourite: (c) => c.setFavourite("flow", true),
  runFlow: (c) => c.runFlow("flow", {}),
  flowRunId: "Reads an id; does not publish",
  canPrepareFlow: "Reads configured document loader support",
  canStopReply: "Reads Stop availability",
  isStoppingReply: "Reads the pending Stop",
  stopReply: (c) => c.stopReply(),
  keepWaiting: (c) => c.keepWaiting(),
  retryReply: (c) => c.retryReply(),
  canRetryReply: "Reads reply recovery availability",
  prepareFlow: (c) => c.prepareFlow("flow"),
  dispose: (c) => c.dispose(),
} satisfies Record<keyof WaypointClient, Scenario | string>;

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock("../../src/core/on-demand");
  vi.resetModules();
});

async function setup(method: keyof WaypointClient) {
  const manual = createManualClock();
  const base = config();
  let id = 0;
  let invalidClock = false;
  let acceptClock = false;
  let receive: (event: TransportEvent) => void = () => {};
  const storage = createMemoryStorage();
  await storage.set(
    JSON.stringify(["waypoint", base.accountId, "c"]),
    JSON.stringify({
      revision: 1,
      draft: "Draft",
      pending: [
        {
          id: "queued",
          content: "Queued",
          failure: { code: "refused", id: "queued" },
          open: [],
        },
      ],
      restored: [{ id: "restored", content: "Restored" }],
    }),
  );
  const conversation: Conversation = {
    protocol: "1.0",
    id: "c",
    title: "Chat",
    messages: [
      {
        id: "user",
        role: "user",
        content: "Question",
        blocks: [],
        createdAt: 0,
      },
      {
        id: "assistant",
        role: "assistant",
        content: "Partial",
        blocks: [],
        createdAt: 1,
        status:
          method === "stopReply" || method === "dispose"
            ? "writing"
            : "completed",
      },
    ],
  };
  const settings: ClientConfig = {
    ...base,
    conversationId: "c",
    storage,
    platform: {
      ...base.platform,
      ids: () => `id-${++id}`,
      clock: {
        ...manual.clock,
        now: () => {
          if (acceptClock) {
            acceptClock = false;
            return 0;
          }
          return invalidClock ? NaN : manual.clock.now();
        },
      },
    },
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        agreementId: "binding",
        capabilities: [
          "reply-stop",
          "client-message-ids",
          ...(method === "getIntentRetryAt" ? ["plan-recovery"] : []),
        ],
      }),
      read: async (cid) => ({ ...structuredClone(conversation), id: cid }),
      subscribe: (_id, callback) => {
        receive = callback;
        return () => {};
      },
    },
    versions: { edit: () => {}, regenerate: () => {}, select: () => {} },
    feedback: { send: () => {} },
    flowSource: {
      list: () => [],
      setFavourite: () => {},
      run: () => ({ conversationId: "other" }),
    },
    plans: {
      read: async () => {
        if (method === "readPlan") throw { code: "retryable", id: "plan" };
        return record();
      },
      request: async () => {},
      heartbeat: async () => {},
      resume: async () => record(),
      retryUndo: async () => record(),
      intent: async () => {
        invalidClock = method === "getIntentRetryAt";
        acceptClock = true;
        throw { status: 429, retryAfter: 5 };
      },
    },
  };
  if (method === "loadOlder")
    settings.transport.readPage = async (cid, input) => ({
      conversation: { ...structuredClone(conversation), id: cid },
      snapshotId: "snapshot",
      olderCursor: input.cursor ? null : "older",
      outline: [
        { id: "older", role: "assistant", text: "Older", revision: "1" },
        ...conversation.messages.map((m) => ({
          id: m.id,
          role: m.role,
          text: m.content,
          revision: "1",
        })),
      ],
      heldClientMessageIds: [],
    });
  let create = (await import("../../src/core/client")).createWaypointClient;
  if (method === "prepareFlow") {
    vi.resetModules();
    vi.doMock("../../src/core/on-demand", () => {
      throw new Error("actions unavailable");
    });
    create = (await import("../../src/core/client")).createWaypointClient;
  }
  const client = create(settings);
  await client.ready;
  if (method === "loadOlder")
    expect(client.getSnapshot().history).toMatchObject({ hasOlder: true });
  const planMethods: readonly (keyof WaypointClient)[] = [
    "confirmPlan",
    "runPlan",
    "stopPlan",
    "declinePlan",
    "leavePlan",
    "checkIntentStatus",
    "checkSavedChoice",
    "checkKeepStatus",
    "retryIntent",
    "resumePlan",
    "retryUndo",
    "readPlan",
  ];
  if (planMethods.includes(method)) {
    client.setPlan(record());
    await flush();
  }
  if (method === "getIntentRetryAt") {
    client.setPlan(record());
    await client.declinePlan();
    expect(
      client.getSnapshot().intentOverlays[protectedRecord.id],
    ).toMatchObject({ lastProblem: { cause: "rate-limited" }, retryAt: NaN });
  }
  let pending: Promise<void> | undefined;
  if (method === "dispose") pending = client.stopReply();
  return {
    client,
    pending,
    recoverClock: () => {
      invalidClock = false;
    },
    receive,
  };
}

for (const method of Object.keys(methods) as (keyof typeof methods)[]) {
  const invoke = methods[method];
  if (typeof invoke !== "function") continue;
  for (const always of [false, true])
    it(`keeps ${method} result and snapshot with ${always ? "always" : "once"} throwing subscribers`, async () => {
      const diagnostic = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const unhandled: unknown[] = [];
      const note = (error: unknown) => {
        unhandled.push(error);
      };
      process.on("unhandledRejection", note);
      const run = async (throwing: boolean) => {
        const h = await setup(method);
        const original = new Error("snapshot callback");
        let failed = 0;
        let notifications = 0;
        let healthy = 0;
        h.client.subscribe(() => {
          notifications++;
          if (throwing && (always || !failed)) {
            failed++;
            throw original;
          }
        });
        h.client.subscribe(() => {
          healthy++;
        });
        const before = diagnostic.mock.calls.length;
        try {
          h.recoverClock();
          const result = await invoke(h.client);
          await flush();
          await vi.waitFor(() => expect(notifications).toBeGreaterThan(0));
          expect(healthy).toBe(notifications);
          expect(
            diagnostic.mock.calls
              .slice(before)
              .filter(([name]) => name === "Waypoint subscribe failed"),
          ).toEqual(
            Array.from({ length: failed }, () => [
              "Waypoint subscribe failed",
              original,
            ]),
          );
          if (throwing) expect(failed).toBe(always ? notifications : 1);
          return { result, snapshot: h.client.getSnapshot() };
        } finally {
          h.client.dispose();
          await h.pending;
        }
      };
      try {
        expect(await run(true)).toEqual(await run(false));
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", note);
      }
    });
}

for (const always of [false, true])
  it(`continues observer and snapshot fanout when both fail, always=${always}`, async () => {
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = await setup("report");
    const subscriberError = new Error("snapshot callback");
    const observerError = new Error("event callback");
    let snapshots = 0;
    let subscribersFailed = 0;
    let observersFailed = 0;
    const healthySnapshot = vi.fn();
    const healthyObserver = vi.fn();
    client.subscribe(() => {
      snapshots++;
      if (always || !subscribersFailed) {
        subscribersFailed++;
        throw subscriberError;
      }
    });
    client.subscribe(healthySnapshot);
    client.on(() => {
      if (always || !observersFailed) {
        observersFailed++;
        throw observerError;
      }
    });
    client.on(healthyObserver);
    try {
      client.report({ code: "refused", id: "first" });
      client.report({ code: "refused", id: "second" });
      expect(healthySnapshot).toHaveBeenCalledTimes(snapshots);
      expect(healthyObserver).toHaveBeenCalledTimes(2);
      expect(client.getSnapshot().problem?.id).toBe("second");
      expect(client.getSnapshot().observerFailures).toBe(observersFailed);
      for (const [name, error, count] of [
        ["subscribe", subscriberError, subscribersFailed],
        ["on", observerError, observersFailed],
      ] as const)
        expect(
          diagnostic.mock.calls.filter(
            ([label]) => label === `Waypoint ${name} failed`,
          ),
        ).toEqual(
          Array.from({ length: count }, () => [
            `Waypoint ${name} failed`,
            error,
          ]),
        );
    } finally {
      client.dispose();
    }
  });
