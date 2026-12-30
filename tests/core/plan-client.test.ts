import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  createMemoryStorage,
  createWaypointClient,
  type WaypointClient,
  type ClientConfig,
  type ReplyDelivery,
  type TransportEvent,
} from "../../src/core/client";
import { config, createManualClock, deferred, flush } from "../support/client";
import { protectedHost, until } from "../support/protected";
import { problemAction } from "../../src/react/problem-view";
import samples from "../protocol/samples.json";
import type {
  IntentRequest,
  PlanIntentReply,
  PlanRecord,
  Problem,
} from "../../src/protocol/generated";

const planBusy: Problem = { code: "refused", id: "active-plan" };
const planStoppedHere: Problem = { code: "stopped", id: "plan-stopped-here" };
async function confirmationClient(protectedPlans = false) {
  const base = config();
  const manual = createManualClock(100);
  const records = new Map<string, PlanRecord>();
  const answers: {
    planId: string;
    replyId: string;
    result: ReturnType<typeof deferred<ReplyDelivery>>;
  }[] = [];
  const writes: string[] = [];
  const problemIds: string[] = [];
  const firstRead = deferred<PlanRecord>();
  const step = deferred<void>();
  const stop = deferred<void>();
  const stopStarted = deferred<void>();
  const intents: IntentRequest[] = [];
  let holdFirstRead = false;
  const readPlan = vi.fn(async (id: string) => {
    if (holdFirstRead) {
      holdFirstRead = false;
      return firstRead.promise;
    }
    return records.get(id)!;
  });
  const read = vi.fn(base.transport.read);
  const send = vi.fn<typeof base.transport.send>(async (reply) => {
    if (reply.kind !== "confirm") return { id: reply.clientReplyId };
    const result = deferred<ReplyDelivery>();
    answers.push({
      planId: reply.planId,
      replyId: reply.clientReplyId,
      result,
    });
    return result.promise;
  });
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities: ["plans", "plan-recovery"],
      }),
      read,
      send,
    },
    plans: {
      read: readPlan,
      resume: async (id) => records.get(id)!,
      heartbeat: async () => {},
      request: async (_request, { planId }) => {
        writes.push(planId);
        if (planId === "plan-a") await step.promise;
        const record = records.get(planId)!;
        records.set(planId, {
          ...record,
          state: "completed",
          outcomes: [{ stepId: "step-a", status: 200, attributed: true }],
          ...(record.recovery && {
            recovery: {
              ...record.recovery,
              phase: "completed",
              revision: record.recovery.revision + 1,
            },
          }),
        });
      },
      intent: async (request) => {
        intents.push(request);
        stopStarted.resolve();
        await stop.promise;
        return {
          ...(samples.PlanIntentReply as PlanIntentReply),
          planId: request.planId,
          correlation: request.correlation,
          capturedRound: request.capturedRound,
          effectiveRound: request.capturedRound,
          slotVersion: request.expectedSlotVersion + 1,
          ...(request.target.type === "execution" && {
            resolvedTarget: request.target.id,
          }),
        };
      },
    },
  });
  client.on((event) => {
    if (event.type === "problem") problemIds.push(event.problemId);
  });
  await client.ready;
  await client.resumePlan();
  const offer = (id: string, revision = 2): PlanRecord => {
    const record: PlanRecord = structuredClone(
      samples.PlanRecord,
    ) as PlanRecord;
    record.id = record.plan.id = id;
    record.state = "awaiting-confirmation";
    record.confirmation = {
      ...record.confirmation!,
      token: `offer-${id}-${revision}`,
      planId: id,
      revision,
    };
    if (protectedPlans) {
      record.recovery = {
        ...samples.RecoveryView,
        phase: "initial-review",
        revision,
      };
      delete record.recovery.executionId;
    }
    records.set(id, record);
    client.setPlan(record);
    return record;
  };
  const accept = (index: number, start = true) => {
    const { planId, replyId, result } = answers[index]!;
    const record = records.get(planId)!;
    const acceptance = protectedPlans
      ? { ...samples.ExecutionAcceptance, planId, executionId: `${planId}.e1` }
      : undefined;
    if (start && record.state === "awaiting-confirmation") {
      const running: PlanRecord = {
        ...record,
        state: "running",
        ...(record.recovery && {
          recovery: {
            ...record.recovery,
            phase: "forward-active",
            revision: record.recovery.revision + 1,
            executionId: acceptance?.executionId,
            decisionKey: `${planId}.e1`,
          },
        }),
      };
      delete running.confirmation;
      records.set(planId, running);
    }
    result.resolve({ id: replyId, ...(acceptance && { acceptance }) });
  };
  return {
    client,
    offer,
    accept,
    answers,
    send,
    writes,
    problemIds,
    clock: manual.clock,
    read,
    readPlan,
    step,
    stop,
    stopStarted: stopStarted.promise,
    intents,
    firstRead,
    holdPlanRead: () => {
      holdFirstRead = true;
    },
    running: (id: string) => records.get(id)!,
  };
}

it.each([false, true])(
  "reports only busy when another Confirm is accepted during a run (protected: %s)",
  async (protectedPlans) => {
    const h = await confirmationClient(protectedPlans);
    try {
      h.offer("plan-b");
      const second = h.client.confirmPlan();
      await flush();
      h.offer("plan-a");
      const first = h.client.confirmPlan();
      await flush();
      h.accept(1);
      await flush();
      expect(h.writes).toEqual(["plan-a"]);
      h.client.report({ code: "retryable", id: "unrelated" });
      h.problemIds.length = 0;
      h.accept(0);
      await second;
      expect(h.client.getSnapshot().problem).toEqual(planBusy);
      expect(h.problemIds).toEqual([planBusy.id]);
      expect(h.client.getSnapshot().plan?.id).toBe("plan-a");
      expect(h.writes).toEqual(["plan-a"]);
      h.step.resolve();
      await first;
    } finally {
      h.client.dispose();
    }
  },
);

it.each([false, true])(
  "keeps busy and handles the run rejection if notice publication fails (protected: %s)",
  async (protectedPlans) => {
    const h = await confirmationClient(protectedPlans);
    const error = new Error("clock failed while publishing busy");
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      h.offer("plan-b");
      const second = h.client.confirmPlan();
      await flush();
      h.offer("plan-a");
      const first = h.client.confirmPlan();
      await flush();
      h.accept(1);
      await flush();
      expect(h.writes).toEqual(["plan-a"]);
      const now = h.clock.now;
      let threw = false;
      h.clock.now = () => {
        if (!threw && h.client.getSnapshot().problem?.id === planBusy.id) {
          threw = true;
          throw error;
        }
        return now();
      };
      h.accept(0);
      await expect(second).rejects.toBe(error);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(diagnostic).toHaveBeenCalledWith(
        "Waypoint platform.clock.now failed",
        error,
      );
      expect(h.client.getSnapshot().problem).toEqual(planBusy);
      expect(unhandled).toEqual([]);
      expect(h.problemIds).toEqual([]);
      h.step.resolve();
      await first;
      expect(h.writes).toEqual(["plan-a"]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      diagnostic.mockRestore();
      h.client.dispose();
    }
  },
);

it.each([false, true])(
  "settles an accepted Confirm silently when disposed at a collision (protected: %s)",
  async (protectedPlans) => {
    const h = await confirmationClient(protectedPlans);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const planB = h.offer("plan-b");
      const second = h.client.confirmPlan();
      await flush();
      h.offer("plan-a");
      const first = h.client.confirmPlan();
      await flush();
      h.accept(1);
      await flush();
      expect(h.writes).toEqual(["plan-a"]);
      h.client.report({ code: "plan-changed", id: planB.id });
      h.problemIds.length = 0;
      const planReads = h.readPlan.mock.calls.length;
      let disposed = false;
      h.client.subscribe(() => {
        if (h.client.getSnapshot().problem === null) {
          disposed = true;
          h.client.dispose();
        }
      });
      h.accept(0);
      await expect(second).resolves.toBeUndefined();
      expect(disposed).toBe(true);
      h.step.resolve();
      await first;
      await flush(1);
      expect(h.readPlan).toHaveBeenCalledTimes(planReads);
      expect(h.writes).toEqual(["plan-a"]);
      expect(h.client.getSnapshot().problem).toBeNull();
      expect(h.problemIds).toEqual([]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      h.client.dispose();
    }
  },
);

it("reports busy when a second acceptance for a stopped plan arrives during another run", async () => {
  const h = await confirmationClient(true);
  const planA = "plan-a";
  const planB = "plan-b";
  try {
    h.offer(planA);
    const first = h.client.confirmPlan();
    await flush();
    h.offer(planA, 3);
    const second = h.client.confirmPlan();
    await flush();
    h.accept(0);
    await flush();
    expect(h.writes).toEqual([planA]);
    h.step.reject(new Error("step failed"));
    await h.stopStarted;
    h.stop.resolve();
    await first;

    h.offer(planB);
    const other = h.client.confirmPlan();
    await flush();
    h.holdPlanRead();
    h.accept(2);
    await flush();
    expect(h.readPlan.mock.lastCall?.[0]).toBe(planB);
    h.problemIds.length = 0;
    h.accept(1, false);
    await second;
    expect(h.client.getSnapshot().problem).toEqual(planBusy);
    expect(h.problemIds).toEqual([planBusy.id]);
    expect(h.writes).toEqual([planA]);
    h.firstRead.resolve(h.running(planB));
    await other;
    expect(h.writes).toEqual([planA, planB]);
  } finally {
    h.client.dispose();
  }
});

it.each(["success", "failure", "user Stop"] as const)(
  "classifies another accepted Confirm when the current step is open (%s)",
  async (order) => {
    const h = await confirmationClient(true);
    try {
      h.offer("plan-a");
      const first = h.client.confirmPlan();
      await flush();
      h.accept(0);
      await flush();
      expect(h.writes).toEqual(["plan-a"]);
      if (order === "user Stop") h.client.stopPlan("plan-a");
      h.offer("plan-b");
      const second = h.client.confirmPlan();
      await flush();
      const before = h.read.mock.calls.length;
      if (order === "failure")
        h.read.mockRejectedValueOnce(new Error("offline"));
      h.accept(1);
      await second;
      expect(h.client.getSnapshot().problem).toEqual(planBusy);
      expect(h.problemIds).toEqual(
        order === "failure"
          ? ["conversation-read", planBusy.id]
          : [planBusy.id],
      );
      expect(h.read).toHaveBeenCalledTimes(before + 1);
      expect(h.writes).toEqual(["plan-a"]);
      h.read.mockResolvedValueOnce({
        ...samples.Conversation,
        id: "conversation-a",
        title: "Updated",
      } as Awaited<ReturnType<typeof h.read>>);
      await h.client.refresh();
      expect(h.client.getSnapshot().conversation?.title).toBe("Updated");
      expect(h.client.getSnapshot().problem).toEqual(planBusy);
      expect(h.read).toHaveBeenCalledTimes(before + 2);
      expect(h.send).toHaveBeenCalledTimes(2);
      expect(h.writes).toEqual(["plan-a"]);
      h.stop.resolve();
      h.step.resolve();
      await first;
    } finally {
      h.client.dispose();
    }
  },
);

it.each([
  planBusy,
  planStoppedHere,
  { code: "in-doubt", id: "lost-answer" },
  { code: "stopped", id: "plan-a" },
] satisfies Problem[])(
  "keeps a Problem that arrives during refresh through start or join ($id)",
  async (problem) => {
    for (const join of [false, true]) {
      const h = await confirmationClient();
      try {
        const offered = h.offer("plan-a");
        const confirm = h.client.confirmPlan();
        await flush();
        const conversation = h.client.getSnapshot().conversation!;
        const refresh = deferred<typeof conversation>();
        h.read.mockReturnValueOnce(refresh.promise);
        h.accept(0);
        await flush();
        if (join) {
          void h.client.runPlan(offered.id, "plan-digest");
          await flush();
          expect(h.writes).toEqual([offered.id]);
        }
        h.client.report(problem);
        refresh.resolve(conversation);
        await flush();
        expect(h.client.getSnapshot().problem).toEqual(problem);
        expect(h.writes).toEqual([offered.id]);
        h.step.resolve();
        await confirm;
        expect(h.client.getSnapshot().problem).toEqual(problem);
      } finally {
        h.client.dispose();
      }
    }
  },
);

it.each(
  (
    [
      planBusy,
      planStoppedHere,
      { code: "unavailable", id: "unrelated" },
    ] satisfies Problem[]
  ).flatMap((problem) =>
    (
      [
        "confirmPlan",
        "timed",
        "reply",
        "replyOutcome",
        "non-confirm",
        "retired",
      ] as const
    ).map((entry) => ({ problem, entry })),
  ),
)(
  "$entry clears only a local notice at Confirm acceptance ($problem.id)",
  async ({ problem, entry }) => {
    const h = await confirmationClient();
    try {
      const plan = h.offer("plan-b");
      if (entry === "timed")
        h.client.setPlan({
          ...plan,
          plan: { ...samples.TimedPlan, kind: "timed", id: plan.id },
        });
      const confirm = {
        kind: "confirm" as const,
        clientReplyId: "direct-confirm",
        planId: plan.id,
        confirmationToken: plan.confirmation!.token,
      };
      const sent =
        entry === "confirmPlan" || entry === "timed"
          ? h.client.confirmPlan()
          : entry === "reply"
            ? h.client.reply(confirm)
            : entry === "non-confirm"
              ? undefined
              : h.client.replyOutcome(confirm);
      await flush();
      if (entry === "retired")
        await h.client.switchConversation("conversation-b");
      h.client.report(problem);
      const expected =
        entry === "non-confirm" ||
        entry === "retired" ||
        problem.id === "unrelated"
          ? problem
          : null;
      const conversation = h.client.getSnapshot().conversation!;
      const seen: (Problem | null)[] = [];
      if (entry !== "retired")
        h.read.mockImplementationOnce(async () => {
          seen.push(h.client.getSnapshot().problem);
          return conversation;
        });
      if (entry === "non-confirm") {
        await h.client.reply({
          kind: "action",
          clientReplyId: "card-answer",
          blockId: "question",
          actionId: "answer",
        });
      } else {
        h.accept(0);
        await sent;
      }
      expect(seen).toEqual(entry === "retired" ? [] : [expected]);
      expect(h.client.getSnapshot().problem).toEqual(expected);
    } finally {
      h.client.dispose();
    }
  },
);

it.each([
  { order: "during Stop after a step", stage: "step", duringStop: true },
  { order: "during Stop after a read fails", stage: "read", duringStop: true },
  { order: "during read-back after Stop", stage: "step", holdReadBack: true },
  { order: "after Stop", stage: "step", notice: planStoppedHere },
  {
    order: "after Stop with busy arriving during refresh",
    stage: "step",
    duringRefresh: planBusy,
    notice: planStoppedHere,
  },
  {
    order: "after Stop with stopped-here arriving during refresh",
    stage: "step",
    duringRefresh: planStoppedHere,
    notice: planStoppedHere,
  },
  {
    order: "after Stop with a lost answer",
    stage: "step",
    duringRefresh: { code: "in-doubt", id: "lost-answer" },
  },
  {
    order: "after Stop with an ordinary Stop problem",
    stage: "step",
    duringRefresh: { code: "stopped", id: "plan-a" },
  },
  {
    order: "after Stop with a failed refresh",
    stage: "step",
    failRefresh: true,
  },
  { order: "after Stop with a failed plan read", stage: "read" },
  {
    order: "after Stop with an extra press while stopping",
    stage: "step",
    extraPress: true,
  },
] satisfies {
  order: string;
  stage: string;
  duringStop?: boolean;
  holdReadBack?: boolean;
  duringRefresh?: Problem;
  notice?: Problem;
  failRefresh?: boolean;
  extraPress?: boolean;
}[])("classifies a second answer $order", async (row) => {
  const { duringRefresh, notice } = row;
  const h = await confirmationClient(true);
  try {
    h.offer("plan-a");
    const first = h.client.confirmPlan();
    await flush();
    h.offer("plan-a", 3);
    const second = h.client.confirmPlan();
    await flush();
    expect(h.answers).toHaveLength(2);
    if (row.stage === "read") h.holdPlanRead();
    h.accept(0);
    await flush();
    if (row.stage === "read") h.firstRead.reject(new Error("read failed"));
    else h.step.reject(new Error("step failed"));
    await h.stopStarted;
    expect(h.intents).toHaveLength(1);
    expect(h.writes).toEqual(row.stage === "step" ? ["plan-a"] : []);
    if ("extraPress" in row) {
      await h.client.confirmPlan();
      expect(h.client.getSnapshot().problem).toEqual({
        code: "refused",
        id: "intentPending",
      });
      expect(h.answers).toHaveLength(2);
    }
    if (row.holdReadBack) {
      const running = h.running("plan-a");
      const reads = h.readPlan.mock.calls.length;
      h.readPlan
        .mockResolvedValueOnce(running)
        .mockReturnValueOnce(h.firstRead.promise);
      h.stop.resolve();
      await flush();
      expect(h.readPlan).toHaveBeenCalledTimes(reads + 2);
    } else if (!row.duringStop) {
      h.stop.resolve();
      await first;
    }
    const current = h.client.getSnapshot().problem;
    const reads = h.readPlan.mock.calls.length;
    const writes = [...h.writes];
    h.problemIds.length = 0;
    const conversation = h.client.getSnapshot().conversation!;
    if (duringRefresh) {
      h.read.mockImplementationOnce(async () => {
        h.client.report(duringRefresh);
        return conversation;
      });
    }
    if ("failRefresh" in row)
      h.read.mockRejectedValueOnce(new Error("offline"));
    h.accept(1, false);
    await flush();
    const failedRead: Problem = {
      code: "unavailable",
      id: "conversation-read",
    };
    const expected =
      notice ?? duringRefresh ?? (row.failRefresh ? failedRead : current);
    expect(h.client.getSnapshot().problem).toEqual(expected);
    expect(h.problemIds).toEqual([
      ...(duringRefresh
        ? [duringRefresh.id]
        : row.failRefresh
          ? [failedRead.id]
          : []),
      ...(notice ? [notice.id] : []),
    ]);
    expect(h.readPlan).toHaveBeenCalledTimes(reads);
    expect(h.writes).toEqual(writes);
    if (row.duringStop) h.stop.resolve();
    if (row.holdReadBack) h.firstRead.resolve(h.running("plan-a"));
    await Promise.all([first, second]);
    if (row.stage === "read")
      expect(h.client.getSnapshot().problem).toEqual({
        code: "unavailable",
        id: "plan-a",
      });
  } finally {
    h.client.dispose();
  }
});

it.each([false, true])(
  "joins the same plan with a new token while its first read is held (protected: %s)",
  async (protectedPlans) => {
    const h = await confirmationClient(protectedPlans);
    try {
      h.offer("plan-a");
      const first = h.client.confirmPlan();
      await flush();
      h.offer("plan-a", 3);
      const second = h.client.confirmPlan();
      await flush();
      h.holdPlanRead();
      h.accept(0);
      await flush();
      const doubt: Problem = { code: "in-doubt", id: "lost-answer" };
      h.client.report(doubt);
      h.problemIds.length = 0;
      h.accept(1);
      await flush();
      expect(h.answers.map(({ planId }) => planId)).toEqual([
        "plan-a",
        "plan-a",
      ]);
      expect(h.client.getSnapshot().problem).toEqual(doubt);
      expect(h.problemIds).toEqual([]);
      expect(h.readPlan).toHaveBeenCalledTimes(1);
      h.firstRead.resolve(h.running("plan-a"));
      h.step.resolve();
      await Promise.all([first, second]);
      expect(h.writes).toEqual(["plan-a"]);
    } finally {
      h.client.dispose();
    }
  },
);

it.each([planBusy, planStoppedHere])(
  "keeps $id when an unstarted plan is later run or resumed",
  async (notice) => {
    for (const action of ["run", "resume"] as const) {
      const h = await confirmationClient();
      try {
        h.offer("plan-a");
        const first = h.client.confirmPlan();
        await flush();
        h.accept(0);
        await flush();
        h.offer("plan-b");
        const second = h.client.confirmPlan();
        await flush();
        h.accept(1);
        await second;
        expect(h.client.getSnapshot().problem).toEqual(planBusy);
        expect(h.writes).toEqual(["plan-a"]);
        h.step.resolve();
        await first;
        if (notice === planStoppedHere) h.client.report(notice);
        h.client.setPlan(h.running("plan-b"));
        if (action === "resume") await h.client.resumePlan();
        else await h.client.runPlan("plan-b", "plan-digest");
        expect(h.writes).toEqual(["plan-a", "plan-b"]);
        expect(h.client.getSnapshot().problem).toEqual(notice);
        expect(h.answers).toHaveLength(2);
      } finally {
        h.client.dispose();
      }
    }
  },
);

it.each([
  "before next send",
  "during next send",
  "during next refresh",
] as const)(
  "a real collision is cleared only at the next acceptance (%s)",
  async (collision) => {
    const h = await confirmationClient();
    try {
      h.offer("plan-a");
      const first = h.client.confirmPlan();
      await flush();
      h.accept(0);
      await flush();
      h.offer("plan-b");
      const second = h.client.confirmPlan();
      await flush();
      const collide = async () => {
        h.accept(1);
        await second;
        expect(h.client.getSnapshot().problem).toEqual(planBusy);
      };
      if (collision === "before next send") await collide();
      h.offer("plan-c");
      const third = h.client.confirmPlan();
      await flush();
      if (collision === "during next send") await collide();
      if (collision === "during next refresh") {
        const conversation = h.client.getSnapshot().conversation!;
        const held = deferred<typeof conversation>();
        h.read.mockReturnValueOnce(held.promise);
        h.accept(2);
        await flush();
        await collide();
        h.step.resolve();
        await first;
        held.resolve(conversation);
      }
      h.step.resolve();
      await first;
      if (collision !== "during next refresh") h.accept(2);
      await Promise.all([second, third]);
      expect(h.writes).toEqual(["plan-a", "plan-c"]);
      expect(h.client.getSnapshot().problem).toEqual(
        collision === "during next refresh" ? planBusy : null,
      );
    } finally {
      h.client.dispose();
    }
  },
);

it.each([
  "released during send",
  "released during refresh",
  "completed on same id",
  "joined read fails",
] as const)("preserves runner and attempt guards (%s)", async (order) => {
  const h = await confirmationClient();
  try {
    h.offer("plan-a");
    const first = h.client.confirmPlan();
    await flush();
    if (order === "joined read fails") h.holdPlanRead();
    h.accept(0);
    await flush();
    const same =
      order === "completed on same id" || order === "joined read fails";
    h.offer(same ? "plan-a" : "plan-b", 3);
    const second = h.client.confirmPlan();
    await flush();
    const conversation = h.client.getSnapshot().conversation!;
    const held = deferred<typeof conversation>();
    if (order === "released during refresh") {
      h.read.mockReturnValueOnce(held.promise);
      h.accept(1);
      await flush();
    } else if (order === "joined read fails") {
      h.accept(1);
      await flush();
      expect(h.client.getSnapshot().problem).toBeNull();
      h.firstRead.reject(new Error("failed first read"));
    }
    h.step.resolve();
    await first;
    if (order === "released during refresh") held.resolve(conversation);
    else if (order !== "joined read fails") h.accept(1);
    await second;
    expect(h.answers).toHaveLength(2);
    expect(h.writes).toEqual(
      order === "joined read fails"
        ? []
        : same
          ? ["plan-a"]
          : ["plan-a", "plan-b"],
    );
    expect(h.client.getSnapshot().problem).toEqual(
      order === "joined read fails"
        ? { code: "invalid-plan", id: "plan-a" }
        : null,
    );
  } finally {
    h.client.dispose();
  }
});

it("the public plan API confirms then runs through server-recorded outcomes", async () => {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  let writes = 0;
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        record.state = "running";
        return { id: "confirm-a" };
      },
    },
    plans: {
      read: async () => record,
      heartbeat: async () => {},
      stop: async () => record,
      request: async () => {
        writes++;
        record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
        record.state = "completed";
      },
    },
  });
  await client.ready;
  client.setPlan(record);
  await client.confirmPlan();
  expect(writes).toBe(1);
  expect(client.getSnapshot().plan?.state).toBe("completed");
  client.dispose();
});
it("joins a legacy proof wait on Resume without another step request", async () => {
  const time = createManualClock();
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  let writes = 0;
  const resume = vi.fn(async () => record);
  let afterWrite = 0;
  const firstRead = deferred<void>();
  const base = config();
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: time.clock },
    transport: {
      ...base.transport,
      send: async () => {
        record.state = "running";
        return { id: "confirm-a" };
      },
    },
    plans: {
      read: async () => {
        if (writes > 0) {
          afterWrite++;
          if (afterWrite === 1) firstRead.resolve();
          if (afterWrite === 2) {
            record.outcomes = [
              { stepId: "step-a", status: 200, attributed: true },
            ];
            record.state = "completed";
          }
        }
        return record;
      },
      heartbeat: async () => {},
      request: async () => {
        writes++;
      },
      resume,
    },
  });
  try {
    await client.ready;
    client.setPlan(record);
    const confirming = client.confirmPlan();
    await firstRead.promise;
    const resumeSettled = vi.fn();
    const resumed = client.resumePlan().then(resumeSettled);
    await time.advance(499);
    expect(resume).toHaveBeenCalledExactlyOnceWith(record.id);
    expect(resumeSettled).not.toHaveBeenCalled();
    expect(writes).toBe(1);
    expect(afterWrite).toBe(1);
    expect(client.getSnapshot().plan?.state).toBe("running");
    await time.advance(1);
    await confirming;
    await resumed;
    expect(resumeSettled).toHaveBeenCalledTimes(1);
    expect(writes).toBe(1);
    expect(afterWrite).toBe(2);
    expect(client.getSnapshot().plan?.state).toBe("completed");
  } finally {
    client.dispose();
  }
});
it.each([
  "open",
  "open across a silent read",
  "return",
  "higher revision",
  "supersede proof",
  "confirm another",
  "stop",
  "leave conversation",
  "replace agreement",
  "dispose",
] as const)(
  "keeps public plan reads and runner proof reads independent (%s)",
  async (action) => {
    const time = createManualClock();
    const first = structuredClone(samples.PlanRecord) as PlanRecord;
    first.state = "awaiting-confirmation";
    const retires =
      action === "dispose" ||
      action === "leave conversation" ||
      action === "replace agreement";
    if (action === "higher revision" || action === "stop" || retires)
      first.recovery = {
        ...samples.RecoveryView,
        revision: first.confirmation!.revision,
        phase: "initial-review",
      };
    const second: PlanRecord = {
      ...structuredClone(first),
      plan: { ...structuredClone(first.plan), id: "plan-b" },
      id: "plan-b",
      recovery: undefined,
    };
    second.confirmation = { ...second.confirmation!, planId: second.id };
    const firstRead = deferred<void>();
    const pendingRead = deferred<PlanRecord>();
    const secondReadStarted = deferred<void>();
    const completed: PlanRecord = {
      ...first,
      state: "completed",
      outcomes: [{ stepId: "step-a", status: 200, attributed: true }],
    };
    const published = vi.fn<(record: PlanRecord) => void>();
    const intent = vi.fn(
      async (request: IntentRequest): Promise<PlanIntentReply> => ({
        ...(samples.PlanIntentReply as PlanIntentReply),
        correlation: request.correlation,
      }),
    );
    const writes: string[] = [];
    const accepted: string[] = [];
    let afterWrite = 0;
    let agreements = 0;
    const base = config();
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: time.clock },
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: ["plans", "plan-recovery"],
          agreementId: `agreement-${++agreements}`,
        }),
        send: async (reply) => {
          if (reply.kind !== "confirm") return { id: reply.clientReplyId };
          const id = reply.planId;
          accepted.push(id);
          const plan = id === first.id ? first : second;
          plan.state = "running";
          if (plan.recovery) {
            plan.recovery.phase = "forward-active";
            plan.recovery.revision++;
            return {
              id: reply.clientReplyId,
              acceptance: samples.ExecutionAcceptance,
            };
          }
          return { id: reply.clientReplyId };
        },
      },
      plans: {
        read: async (id, context) => {
          if (id === second.id) {
            if (action === "open across a silent read") {
              secondReadStarted.resolve();
              return pendingRead.promise;
            }
            if (
              action === "replace agreement" &&
              context?.agreementId === "agreement-1"
            )
              throw { code: "agreement-expired", id: "agreement" };
            return second;
          }
          if (
            action === "replace agreement" &&
            context?.agreementId === "agreement-2"
          )
            return first;
          if (writes.length === 0) return first;
          afterWrite++;
          if (afterWrite === 1) firstRead.resolve();
          if (afterWrite === 2 && (retires || action === "supersede proof"))
            return pendingRead.promise;
          if (afterWrite === 2 && action === "stop") return first;
          if (afterWrite === 2 && first.recovery)
            return {
              ...first,
              recovery: {
                ...first.recovery,
                revision: first.recovery.revision + 1,
              },
            };
          if (afterWrite === 3 && first.recovery)
            return {
              ...first,
              reason: "visible",
              recovery: {
                ...first.recovery,
                revision: first.recovery.revision + 1,
              },
            };
          if (
            afterWrite >=
            (action === "return" ? 5 : action === "higher revision" ? 4 : 3)
          )
            return first.recovery
              ? {
                  ...completed,
                  recovery: {
                    ...first.recovery,
                    revision: first.recovery.revision + 2,
                    phase: "completed",
                  },
                }
              : completed;
          return first;
        },
        heartbeat: async () => {},
        request: async (_request, context) => {
          writes.push(context.planId);
        },
        intent,
        onRecord: published,
      },
    });
    try {
      await client.ready;
      client.setPlan(first);
      const confirming = client.confirmPlan();
      await firstRead.promise;
      await time.advance(0);
      published.mockClear();
      if (action === "stop") {
        client.stopPlan(first.id);
        await client.checkIntentStatus(first.id);
        await time.advance(500);
        await confirming;
        expect(afterWrite).toBe(3);
        expect(writes).toEqual([first.id]);
        expect(published.mock.calls.map(([record]) => record.state)).toEqual([
          "running",
        ]);
        expect(intent.mock.calls).toEqual([
          [expect.objectContaining({ kind: "stop", cause: "user" })],
        ]);
        return;
      }
      if (retires || action === "supersede proof") {
        await time.advance(500);
        expect(afterWrite).toBe(2);
        if (action === "dispose") client.dispose();
        else if (action === "leave conversation")
          await client.switchConversation("conversation-b");
        else await client.readPlan(second.id);
        if (retires) {
          await confirming;
          if (action === "replace agreement") expect(agreements).toBe(2);
          if (action === "dispose") expect(time.pending()).toBe(0);
        }
        pendingRead.resolve(completed);
        await confirming;
        await flush();
        expect(afterWrite).toBe(2);
        expect(published).not.toHaveBeenCalled();
        expect(intent).not.toHaveBeenCalled();
        if (action === "supersede proof")
          expect(client.getSnapshot().plan?.id).toBe(second.id);
        return;
      }
      if (action === "open across a silent read") {
        const opening = client.readPlan(second.id);
        await secondReadStarted.promise;
        await time.advance(500);
        expect(afterWrite).toBe(2);
        pendingRead.resolve(second);
        await opening;
      } else await client.readPlan(second.id);
      if (action === "confirm another") {
        await client.confirmPlan();
        expect(accepted).toEqual([first.id, second.id]);
        expect(client.getSnapshot().problem).toEqual(planBusy);
      }
      if (action !== "open across a silent read") await time.advance(500);
      expect(client.getSnapshot().plan?.id).toBe(second.id);
      expect(published).not.toHaveBeenCalled();
      if (action === "higher revision") {
        await client.readPlan(first.id);
        // A competing record at the silent read's revision must still be adoptable.
        expect(client.getSnapshot().plan).toMatchObject({
          id: first.id,
          reason: "visible",
        });
      }
      if (action === "return") {
        await client.readPlan(first.id);
        const displayed = client.getSnapshot().plan;
        expect(displayed).toMatchObject({ id: first.id, state: "running" });
        await time.advance(500);
        expect(client.getSnapshot().plan).toBe(displayed);
        expect(published).not.toHaveBeenCalled();
      }
      await time.advance(500);
      await confirming;
      expect(writes).toEqual([first.id]);
      expect(client.getSnapshot().plan).toMatchObject({
        id: first.id,
        state: "completed",
      });
      expect(published.mock.calls.map(([record]) => record.state)).toEqual([
        "completed",
      ]);
      expect(intent).not.toHaveBeenCalled();
    } finally {
      client.dispose();
    }
  },
);
it("confirmation echoes the digest stored in the displayed snapshot", async () => {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  let digest = "";
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        if (reply.kind === "confirm") digest = reply.digest ?? "";
        return { id: "a" };
      },
    },
  });
  await client.ready;
  client.setPlan(record);
  if (record.plan.kind === "immediate" && record.plan.stage === "final")
    record.plan.digest = "new-digest";
  await client.confirmPlan();
  expect(digest).toBe("plan-digest");
  client.dispose();
});
it("double confirmation shares its promise and stable plan reply key", async () => {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  const base = config();
  const keys: string[] = [];
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        keys.push(reply.clientReplyId);
        entered();
        await gate;
        return { id: "confirm-a" };
      },
    },
  });
  await client.ready;
  client.setPlan(record);
  const first = client.confirmPlan();
  const second = client.confirmPlan();
  try {
    expect(second).toBe(first);
  } finally {
    await started;
    release();
    await Promise.all([first, second]);
    client.dispose();
  }
  expect(keys).toHaveLength(1);
});
it("confirmation refuses unknown plans and uses the negotiated protocol after loading", async () => {
  const base = config();
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const protocols: string[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => {
        await gate;
        return { protocol: "1.0", capabilities: ["plans"] };
      },
      send: async (reply) => {
        protocols.push(reply.protocol);
        return { id: reply.clientReplyId };
      },
    },
  });
  client.setPlan(record);
  const confirmation = client.confirmPlan();
  expect(protocols).toEqual([]);
  release();
  await confirmation;
  await client.ready;
  expect(protocols).toEqual([]);
  expect(client.getSnapshot().plan).toBeNull();
  client.setPlan(record);
  await client.confirmPlan();
  expect(protocols).toEqual(["1.0"]);
  client.dispose();
});
it("confirmation identities follow the issued confirmation and survive failed retries", async () => {
  const base = config();
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  const keys: string[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        keys.push(reply.clientReplyId);
        throw { code: "refused" };
      },
    },
  });
  await client.ready;
  client.setPlan(record);
  await client.confirmPlan();
  await client.confirmPlan();
  // A revised plan comes with a new confirmation record and token.
  if (record.plan.kind === "immediate" && record.plan.stage === "final")
    record.plan.digest = "revised-digest";
  record.confirmation = { ...record.confirmation!, token: "revised-token" };
  client.setPlan(record);
  await client.confirmPlan();
  await client.confirmPlan();
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(keys[3]).toBe(keys[2]);
  client.dispose();
});
it.each([
  "switch",
  "report and switch",
  "dispose",
  "replace",
  "stop",
  "unchanged",
] as const)(
  "confirmation rechecks its press after a reply observer acts (%s)",
  async (action) => {
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send },
    });
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    let switching: Promise<unknown> | undefined;
    let replies = 0;
    try {
      await client.ready;
      client.setPlan(record);
      client.on((event) => {
        if (event.type !== "reply") return;
        replies++;
        if (action === "report and switch")
          client.report({ code: "refused", id: event.replyId });
        if (action === "switch" || action === "report and switch")
          switching = client.switchConversation("conversation-b");
        if (action === "dispose") client.dispose();
        if (action === "stop") client.stopPlan(record.id);
        if (action === "replace")
          client.setPlan({
            ...record,
            confirmation: { ...record.confirmation!, token: "replacement" },
          });
      });
      expect(await client.confirmPlan()).toBeUndefined();
      await switching;
      expect(replies).toBe(1);
      expect(send).toHaveBeenCalledTimes(action === "unchanged" ? 1 : 0);
      if (
        action === "switch" ||
        action === "report and switch" ||
        action === "dispose" ||
        action === "stop"
      )
        expect(client.getSnapshot().confirmationRefusal).toBeUndefined();
      if (action === "unchanged") {
        expect(send.mock.calls[0]![0]).toMatchObject({
          kind: "confirm",
          confirmationToken: record.confirmation!.token,
        });
        expect(send.mock.calls[0]![1]).toBe("conversation-a");
      }
    } finally {
      client.dispose();
    }
  },
);

it("confirmation keeps the token reviewed before asynchronous preparation", async () => {
  const base = config();
  const send = vi.fn(base.transport.send);
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, send },
  });
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  try {
    await client.ready;
    client.setPlan(record);
    const replies = vi.fn();
    client.on((event) => {
      if (event.type === "reply") replies();
    });
    const confirming = client.confirmPlan();
    client.setPlan({
      ...record,
      confirmation: { ...record.confirmation!, token: "replacement" },
    });
    expect(await confirming).toBeUndefined();
    expect(replies).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    client.dispose();
  }
});

it("a permanently stopped plan reports through the normal problem channel", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const events: string[] = [];
  client.on((event) => events.push(event.type));
  client.stopPlan("plan-a");
  await client.runPlan("plan-a", "plan-digest");
  expect(client.getSnapshot().problem).toEqual({
    code: "stopped",
    id: "plan-a",
  });
  expect(events).toEqual(["problem"]);
  client.dispose();
});

it.each(["run", "confirm", "resume"] as const)(
  "keeps stopped plans within their conversation for %s and remembers returning visits",
  async (action) => {
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    if (action === "resume")
      record.plan = {
        ...structuredClone(samples.TimedPlan),
        kind: "timed",
        id: record.id,
      };
    const base = config();
    const request = vi.fn(async () => {
      record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
      record.state = "completed";
    });
    const resume = vi.fn(async () => record);
    const send = vi.fn(
      async (reply: Parameters<typeof base.transport.send>[0]) => {
        record.state = "running";
        return { id: reply.clientReplyId };
      },
    );
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send },
      plans: {
        read: async () => record,
        heartbeat: async () => {},
        request,
        resume,
      },
    });
    const invoke = () =>
      action === "run"
        ? client.runPlan(record.id, "plan-digest")
        : action === "confirm"
          ? client.confirmPlan()
          : client.resumePlan();
    try {
      await client.ready;
      client.setPlan(record);
      client.stopPlan(record.id);
      await client.switchConversation("conversation-b");
      if (action === "run") record.state = "running";
      if (record.confirmation)
        record.confirmation.conversationId = "conversation-b";
      client.setPlan(record);
      await invoke();
      expect(client.getSnapshot().problem?.code).not.toBe("stopped");
      expect(action === "resume" ? resume : request).toHaveBeenCalledOnce();
      for (const returning of ["conversation-a", "conversation-a"]) {
        await client.switchConversation(returning);
        client.setPlan(record);
        await invoke();
        expect(client.getSnapshot().problem).toEqual({
          code: "stopped",
          id: record.id,
        });
      }
      expect(action === "resume" ? resume : request).toHaveBeenCalledOnce();
      if (action === "confirm") expect(send).toHaveBeenCalledOnce();
    } finally {
      client.dispose();
    }
  },
);

it("an interrupted accepted run never stops a different adopted execution", async () => {
  const h = await protectedHost();
  let client: Awaited<ReturnType<typeof h.open>> | undefined;
  const replacementId = "execution-elsewhere";
  const entered =
    vi.fn<
      (dispatched: string | undefined, accepted: string | undefined) => void
    >();
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    client = await h.open({
      request: async (_request, context) => {
        const record = await h.read();
        if (!record.recovery) throw new Error("missing recovery view");
        entered(
          context.headers["Waypoint-Execution"],
          record.recovery.executionId,
        );
        client!.setPlan({
          ...record,
          recovery: {
            ...record.recovery,
            revision: record.recovery.revision + 1,
            executionId: replacementId,
          },
        });
        throw new Error("canonical write failed");
      },
    });
    await client.confirmPlan();
    expect(entered).toHaveBeenCalledTimes(1);
    const [dispatchedExecution, acceptedExecution] = entered.mock.calls[0]!;
    expect(acceptedExecution).toBeTruthy();
    expect(dispatchedExecution).toBe(acceptedExecution);
    expect(dispatchedExecution).not.toBe(replacementId);
    expect(client.getSnapshot().plan?.recovery?.executionId).toBe(
      replacementId,
    );
    const stops = h.calls
      .filter(({ path }) => path.endsWith("/safety-control"))
      .map(({ body }) => JSON.parse(body!));
    expect(stops).toEqual([]);
  } finally {
    client?.dispose();
    diagnostics.mockRestore();
    await h.close();
  }
});

function interruptionClient(
  options: {
    create?: typeof createWaypointClient;
    agreement?: boolean;
    legacy?: boolean;
    firstRead?: () => Promise<PlanRecord>;
    stepUp?: NonNullable<ClientConfig["plans"]>["stepUp"];
    heartbeat?: NonNullable<ClientConfig["plans"]>["heartbeat"];
    request?: NonNullable<ClientConfig["plans"]>["request"];
    deliver?: (request: IntentRequest) => Promise<void>;
    read?: () => Promise<PlanRecord>;
  } = {},
) {
  const acceptance = structuredClone(samples.ExecutionAcceptance);
  const initial = structuredClone(samples.PlanRecord) as PlanRecord;
  const view = structuredClone(samples.RecoveryView) as NonNullable<
    PlanRecord["recovery"]
  >;
  initial.state = "awaiting-confirmation";
  initial.confirmation = { ...initial.confirmation!, revision: 2 };
  initial.recovery = { ...view, revision: 2, phase: "initial-review" };
  delete initial.recovery.executionId;
  const running: PlanRecord = { ...initial, state: "running", recovery: view };
  delete running.confirmation;
  const plan = running.plan;
  if (plan.kind !== "immediate" || plan.stage !== "final")
    throw new Error("expected an immediate final plan");
  if (options.stepUp) {
    plan.steps[0]!.stepUp = true;
    plan.stepUpCount = 1;
  }
  const replacement = (executionId: string | null = "execution-elsewhere") => {
    const recovery = {
      ...view,
      revision: view.revision + 1,
      round: view.round + 1,
      slots: { ...view.slots, stop: view.slots.stop + 1 },
    };
    if (executionId === null) delete recovery.executionId;
    else recovery.executionId = executionId;
    return { ...running, recovery };
  };
  let hostRecord = running;
  const publish = (record: PlanRecord) => {
    hostRecord = record;
  };
  let receive: ((event: TransportEvent) => void) | undefined;
  const intents: IntentRequest[] = [];
  const entered = deferred<Record<string, string>>();
  const step = deferred<void>();
  const manual = createManualClock(100);
  let reads = 0;
  let agreements = 0;
  const observations: string[] = [];
  const base = config();
  const client = (options.create ?? createWaypointClient)({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities: ["plans", "plan-recovery"],
        ...(options.agreement
          ? { agreementId: `agreement-${++agreements}` }
          : {}),
      }),
      send: async () => ({ id: "confirmed", acceptance }),
      subscribe: (_id, listener) => {
        receive = listener;
        return () => {};
      },
    },
    plans: {
      read: async () => {
        observations.push("read");
        if (++reads === 1 && options.firstRead) return options.firstRead();
        return options.read ? options.read() : hostRecord;
      },
      heartbeat: options.heartbeat ?? (async () => {}),
      stepUp: options.stepUp,
      request:
        options.request ??
        (async (_request, context) => {
          entered.resolve(context.headers);
          return step.promise;
        }),
      intent: async (request) => {
        observations.push("intent");
        intents.push(request);
        await options.deliver?.(request);
        return {
          ...samples.PlanIntentReply,
          kind: request.kind,
          planId: request.planId,
          capturedRound: request.capturedRound,
          correlation: request.correlation,
          effectiveRound: request.capturedRound,
          slotVersion: request.expectedSlotVersion + 1,
          ...(request.target.type === "execution"
            ? { resolvedTarget: request.target.id }
            : {}),
        } as Awaited<
          ReturnType<NonNullable<NonNullable<ClientConfig["plans"]>["intent"]>>
        >;
      },
    },
  });
  const ready = client.ready.then(() => {
    if (!options.legacy) client.setPlan(initial);
  });
  return {
    client,
    ready,
    running,
    acceptance,
    replacement,
    publish,
    entered,
    step,
    intents,
    manual,
    observations,
    frame: () =>
      receive?.({
        type: "frame",
        frame: {
          type: "plan.final",
          protocol: "1.0",
          sequence: 1,
          messageId: "message-a",
          plan,
        },
      }),
  };
}

it.each([
  "public read fails",
  "runner read refuses",
  "runner read lacks attribution",
] as const)(
  "an interrupted accepted run leaves the different execution from a %s alone",
  async (source) => {
    let current: PlanRecord | Error | undefined;
    const h = interruptionClient({
      read: async () => {
        if (current instanceof Error) throw current;
        return current ?? h.running;
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await h.entered.promise;
      const newer = h.replacement();
      current = newer;
      if (source !== "runner read lacks attribution") {
        await h.client.readPlan();
        expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
          newer.recovery.executionId,
        );
        current =
          source === "public read fails"
            ? new Error("plan read failed")
            : {
                ...newer,
                outcomes: [{ stepId: "step-a", status: 409, attributed: true }],
              };
      }
      const start = h.observations.length;
      h.step.resolve();
      await run;
      expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
        newer.recovery.executionId,
      );
      expect(
        h.observations.slice(start).filter((entry) => entry === "read").length,
      ).toBeGreaterThanOrEqual(2);
      expect(h.intents).toEqual([]);
    } finally {
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["without proof", "with proof"] as const)(
  "leaves a replacement execution found during the silent wait alone (%s)",
  async (proof) => {
    const h = interruptionClient();
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await h.entered.promise;
      const start = h.observations.length;
      h.step.resolve();
      await h.manual.advance(0);
      expect(h.observations.slice(start)).toEqual(["read"]);
      expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
        h.acceptance.executionId,
      );

      const replacement = h.replacement();
      if (proof === "with proof")
        replacement.outcomes = [
          { stepId: "step-a", attributed: true, status: 200 },
        ];
      h.publish(replacement);
      await h.manual.advance(500);
      expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
        replacement.recovery.executionId,
      );
      expect(h.observations.slice(start)).toEqual(["read", "read", "read"]);
      await run;
      await h.manual.advance(5000);
      expect(h.intents).toEqual([]);
    } finally {
      h.client.dispose();
    }
  },
);

it.each(["throws", "returns no code"] as const)(
  "an accepted run leaves the execution read after a stream frame alone when step-up %s",
  async (failure) => {
    const prompted = deferred<void>();
    const code = deferred<string | null>();
    const h = interruptionClient({
      stepUp: async () => {
        prompted.resolve();
        return code.promise;
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await prompted.promise;
      const newer = h.replacement();
      h.publish(newer);
      h.frame();
      await until(
        () =>
          h.client.getSnapshot().plan?.recovery?.executionId ===
          newer.recovery.executionId,
      );
      const start = h.observations.length;
      if (failure === "throws") code.reject(new Error("step-up failed"));
      else code.resolve(null);
      await run;
      expect(h.observations.slice(start)).toContain("read");
      expect(h.intents).toEqual([]);
    } finally {
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["same execution", "another execution"] as const)(
  "renewal refusal does not redirect Stop when the adopted record names %s",
  async (latest) => {
    const renewing = deferred<number | undefined>();
    const renewal = deferred<void>();
    const request = vi.fn(async () => {});
    const h = interruptionClient({
      request,
      heartbeat: async (_id, acceptance) => {
        renewing.resolve(acceptance?.fence);
        return renewal.promise;
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      expect(await renewing.promise).toBe(h.acceptance.fence);
      const isSame = latest === "same execution";
      const newer = h.replacement(
        isSame ? h.acceptance.executionId : undefined,
      );
      h.publish(newer);
      h.client.setPlan(newer);
      renewal.reject(new Error("renewal refused"));
      await run;
      expect(request).not.toHaveBeenCalled();
      expect(h.observations.at(-1)).toBe("read");
      expect(h.intents).toEqual(
        isSame
          ? [
              expect.objectContaining({
                cause: "renewal-refused",
                target: { type: "execution", id: h.acceptance.executionId },
              }),
            ]
          : [],
      );
    } finally {
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["read returns replacement", "read rejects"] as const)(
  "an accepted run leaves a replacement alone when its first %s",
  async (outcome) => {
    const reading = deferred<void>();
    const first = deferred<PlanRecord>();
    const request = vi.fn(async () => {});
    const h = interruptionClient({
      request,
      firstRead: async () => {
        reading.resolve();
        return first.promise;
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await reading.promise;
      const newer = h.replacement();
      h.publish(newer);
      h.client.setPlan(newer);
      if (outcome === "read rejects")
        first.reject(new Error("first read failed"));
      else first.resolve(newer);
      await run;
      expect(request).not.toHaveBeenCalled();
      expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
        newer.recovery.executionId,
      );
      if (outcome === "read rejects")
        expect(
          h.observations.filter((event) => event === "read").length,
        ).toBeGreaterThanOrEqual(2);
      expect(h.intents).toEqual([]);
    } finally {
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each([
  "current execution",
  "missing execution ID",
  "same execution with a renewed fence",
  "user Stop",
] as const)("Stop preserves its target for %s", async (scenario) => {
  const h = interruptionClient();
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await h.ready;
    const run = h.client.confirmPlan();
    const headers = await h.entered.promise;
    expect(headers["Waypoint-Execution"]).toBe(h.acceptance.executionId);
    const manual = scenario === "user Stop";
    const missing = scenario === "missing execution ID";
    const newer = h.replacement(
      manual ? undefined : missing ? null : h.acceptance.executionId,
    );
    const hostFence =
      h.acceptance.fence +
      (scenario === "same execution with a renewed fence" ? 1 : 0);
    if (scenario === "same execution with a renewed fence") {
      expect(Number(headers["Waypoint-Fence"])).toBe(h.acceptance.fence);
      expect(hostFence).not.toBe(Number(headers["Waypoint-Fence"]));
    }
    h.publish(newer);
    h.client.setPlan(newer);
    if (manual) {
      h.client.stopPlan();
      await h.client.checkIntentStatus();
    }
    h.step.reject(new Error("step failed"));
    await run;
    expect(
      h.intents.filter(
        (intent) => intent.cause === (manual ? "user" : "step-failed"),
      ),
    ).toEqual([
      expect.objectContaining({
        kind: "stop",
        capturedRound: newer.recovery.round,
        expectedSlotVersion: newer.recovery.slots.stop,
        target: missing
          ? { type: "generation", id: newer.recovery.generation }
          : { type: "execution", id: newer.recovery.executionId },
      }),
    ]);
  } finally {
    h.client.dispose();
    diagnostics.mockRestore();
  }
});

it.each(["in flight", "rate limited", "unknown outcome"] as const)(
  "a captured automatic Stop keeps its original target after delivery is %s",
  async (delivery) => {
    let calls = 0;
    const first = deferred<void>();
    const release = deferred<void>();
    const h = interruptionClient({
      deliver: async () => {
        if (++calls !== 1) return;
        first.resolve();
        if (delivery === "in flight") await release.promise;
        if (delivery === "rate limited") throw { status: 429, retryAfter: 1 };
        if (delivery === "unknown outcome") throw new Error("lost response");
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await h.entered.promise;
      h.step.reject(new Error("step failed"));
      await first.promise;
      const captured = structuredClone(h.intents[0]);
      expect(captured).toMatchObject({
        target: { type: "execution", id: h.acceptance.executionId },
        capturedRound: h.running.recovery?.round,
        expectedSlotVersion: h.running.recovery?.slots.stop,
        cause: "step-failed",
      });
      if (delivery !== "in flight") await run;
      const newer = h.replacement();
      h.publish(newer);
      h.client.setPlan(newer);
      if (delivery === "in flight") {
        release.resolve();
        await run;
        expect(h.intents).toEqual([captured]);
      } else {
        if (delivery === "rate limited") {
          await h.client.retryIntent();
          expect(h.intents).toEqual([captured]);
          await h.manual.advance(1000);
        }
        await h.client.retryIntent();
        expect(h.intents).toEqual([captured, captured]);
      }
    } finally {
      release.resolve();
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["in flight", "retired before capture"] as const)(
  "isolates an automatic Stop across a conversation round trip when %s",
  async (delivery) => {
    const origin = config().conversationId;
    const other = "conversation-b";
    const acceptance = structuredClone(samples.ExecutionAcceptance);
    const otherAcceptance = { ...acceptance, executionId: "execution-other" };
    const firstWrite = deferred<void>();
    const firstStep = deferred<void>();
    const firstIntent = deferred<void>();
    const releaseIntent = deferred<void>();
    let nextAcceptance = acceptance;
    let current: PlanRecord;
    const dispatched = vi.fn<(executionId: string | undefined) => void>();
    const h = interruptionClient({
      create: (options) =>
        createWaypointClient({
          ...options,
          transport: {
            ...options.transport,
            send: async () => ({ id: "confirmed", acceptance: nextAcceptance }),
          },
        }),
      read: async () => current,
      request: async (_request, context) => {
        const executionId = context.headers["Waypoint-Execution"];
        dispatched(executionId);
        if (executionId === acceptance.executionId) {
          firstWrite.resolve();
          return firstStep.promise;
        }
        current = {
          ...current,
          state: "completed",
          recovery: {
            ...current.recovery!,
            revision: current.recovery!.revision + 1,
          },
          outcomes: [{ stepId: "step-a", status: 200, attributed: true }],
        };
      },
      deliver: async ({ target }) => {
        if (target.type !== "execution" || target.id !== acceptance.executionId)
          return;
        firstIntent.resolve();
        await releaseIntent.promise;
      },
    });
    current = h.running;
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await firstWrite.promise;
      if (delivery === "in flight") {
        firstStep.reject(new Error("step failed"));
        await firstIntent.promise;
      }
      const expectedIntents =
        delivery === "in flight"
          ? [
              expect.objectContaining({
                kind: "stop",
                planId: h.running.id,
                cause: "step-failed",
                target: { type: "execution", id: acceptance.executionId },
              }),
            ]
          : [];
      expect(h.intents).toEqual(expectedIntents);

      await h.client.switchConversation(other);
      nextAcceptance = otherAcceptance;
      const initial = structuredClone(samples.PlanRecord) as PlanRecord;
      initial.state = "awaiting-confirmation";
      initial.confirmation = {
        ...initial.confirmation!,
        conversationId: other,
      };
      const recovery = h.running.recovery!;
      initial.recovery = {
        ...recovery,
        revision: initial.confirmation.revision,
        phase: "initial-review",
        conversationId: other,
      };
      delete initial.recovery.executionId;
      current = {
        ...h.running,
        recovery: {
          ...recovery,
          conversationId: other,
          executionId: otherAcceptance.executionId,
          decisionKey: otherAcceptance.executionId,
        },
      };
      h.client.setPlan(initial);
      await h.client.confirmPlan();
      expect(dispatched.mock.calls).toEqual([
        [acceptance.executionId],
        [otherAcceptance.executionId],
      ]);
      expect(h.client.getSnapshot().plan).toMatchObject({
        id: h.running.id,
        state: "completed",
        recovery: { executionId: otherAcceptance.executionId },
      });

      await h.client.switchConversation(origin);
      current = h.running;
      h.client.setPlan(h.running);
      const observations = h.observations.length;
      if (delivery === "retired before capture")
        firstStep.reject(new Error("retired step failed"));
      releaseIntent.resolve();
      await run;
      expect(h.intents).toEqual(expectedIntents);
      expect(h.observations.slice(observations)).toEqual([]);
      await h.client.runPlan(h.running.id, samples.PlanRecord.plan.digest);
      expect(h.client.getSnapshot().problem).toEqual({
        code: "refused",
        id: h.running.id,
      });
    } finally {
      firstStep.resolve();
      releaseIntent.resolve();
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each([
  "before capture",
  "after execution capture",
  "after generation capture",
] as const)(
  "a cold intent module preserves Stop capture when a replacement appears %s",
  async (ordering) => {
    const loading = deferred<void>();
    const release = deferred<void>();
    vi.resetModules();
    vi.doMock("../../src/core/intent", async () => {
      loading.resolve();
      await release.promise;
      return vi.importActual("../../src/core/intent");
    });
    const { createWaypointClient: create } =
      await import("../../src/core/client");
    const h = interruptionClient({ create });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      await loading.promise;
      const run = h.client.confirmPlan();
      await h.entered.promise;
      const before = ordering === "before capture";
      const generation = ordering === "after generation capture";
      const newer = h.replacement();
      const captured = generation ? h.replacement(null) : h.running;
      if (before) h.client.setPlan(newer);
      else if (generation) h.client.setPlan(captured);
      const start = h.observations.length;
      h.step.reject(new Error("step failed"));
      await flush();
      const readBackBeforeLoad = h.observations.slice(start).includes("read");
      if (!before) {
        const latest = generation
          ? {
              ...newer,
              recovery: {
                ...newer.recovery,
                revision: newer.recovery.revision + 1,
              },
            }
          : newer;
        h.client.setPlan(latest);
        expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
          latest.recovery.executionId,
        );
      }
      release.resolve();
      await run;
      expect(h.intents).toEqual(
        before
          ? []
          : [
              expect.objectContaining({
                kind: "stop",
                cause: "step-failed",
                capturedRound: captured.recovery?.round,
                expectedSlotVersion: captured.recovery?.slots.stop,
                target: generation
                  ? { type: "generation", id: captured.recovery?.generation }
                  : { type: "execution", id: h.acceptance.executionId },
              }),
            ],
      );
      expect(readBackBeforeLoad).toBe(before);
    } finally {
      release.resolve();
      h.client.dispose();
      diagnostics.mockRestore();
      vi.doUnmock("../../src/core/intent");
      vi.resetModules();
    }
  },
);

it.each([false, true])(
  "another tab's replacement changes this tab's Stop only after local adoption (%s)",
  async (adopted) => {
    const h = interruptionClient();
    let remote = h.running;
    const observer = interruptionClient({ read: async () => remote });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await Promise.all([h.ready, observer.ready]);
      const run = h.client.confirmPlan();
      await h.entered.promise;
      remote = h.replacement();
      h.publish(remote);
      await observer.client.readPlan();
      expect(observer.client.getSnapshot().plan?.recovery?.executionId).toBe(
        remote.recovery?.executionId,
      );
      if (adopted) await h.client.readPlan();
      expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
        adopted ? remote.recovery?.executionId : h.acceptance.executionId,
      );
      h.step.reject(new Error("step failed"));
      await run;
      expect(h.intents).toEqual(
        adopted
          ? []
          : [
              expect.objectContaining({
                target: { type: "execution", id: h.acceptance.executionId },
              }),
            ],
      );
    } finally {
      h.client.dispose();
      observer.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it("an automatic Stop still targets the interrupted plan when another plan is displayed", async () => {
  const h = interruptionClient();
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await h.ready;
    const run = h.client.confirmPlan();
    const headers = await h.entered.promise;
    expect(headers["Waypoint-Execution"]).toBe(h.acceptance.executionId);
    const other = h.replacement("execution-of-plan-b");
    h.client.setPlan({
      ...other,
      id: "plan-b",
      plan: { ...other.plan, id: "plan-b" },
    });
    expect(h.client.getSnapshot().plan).toMatchObject({
      id: "plan-b",
      recovery: { executionId: other.recovery.executionId },
    });
    h.step.reject(new Error("step failed"));
    await run;
    expect(h.intents).toEqual([
      expect.objectContaining({
        kind: "stop",
        cause: "step-failed",
        planId: h.running.id,
        target: { type: "execution", id: h.acceptance.executionId },
      }),
    ]);
  } finally {
    h.client.dispose();
    diagnostics.mockRestore();
  }
});

it("a replacement agreement reads the new execution without stopping it for a retired run", async () => {
  let refuse = false;
  let record: PlanRecord | undefined;
  const h = interruptionClient({
    agreement: true,
    read: async () => {
      if (refuse) {
        refuse = false;
        throw { code: "agreement-expired" };
      }
      return record ?? h.running;
    },
  });
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await h.ready;
    const run = h.client.confirmPlan();
    await h.entered.promise;
    record = h.replacement();
    refuse = true;
    await h.client.readPlan();
    await until(
      () =>
        h.client.getSnapshot().plan?.recovery?.executionId ===
        record?.recovery?.executionId,
    );
    const start = h.observations.length;
    h.step.reject(new Error("retired step failed"));
    await run;
    expect(h.observations.slice(start)).toEqual([]);
    expect(h.intents).toEqual([]);
  } finally {
    h.client.dispose();
    diagnostics.mockRestore();
  }
});

const warning: Problem = { code: "needs-attention", id: "plan-read" };

describe("a failed legacy step request", () => {
  const clients: WaypointClient[] = [];
  const lost = new Error("connection lost");

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    for (const client of clients.splice(0)) client.dispose();
    vi.restoreAllMocks();
  });

  async function legacyClient() {
    const base = config();
    const manual = createManualClock(100);
    const offer = structuredClone(samples.PlanRecord) as PlanRecord;
    offer.state = "awaiting-confirmation";
    const running = { ...offer, state: "running" } as PlanRecord;
    delete running.confirmation;
    const other = structuredClone(offer);
    other.id = other.plan.id = other.confirmation!.planId = "plan-b";
    const readPlan = vi.fn(async (_id: string) => running);
    const request = vi.fn(async () => {});
    const heartbeat = vi.fn(async () => {});
    const stepUp = vi.fn(async (): Promise<string | null> => "code");
    const onRecord = vi.fn<(record: PlanRecord) => void>();
    const negotiate = vi.fn<typeof base.transport.negotiate>(async () => ({
      protocol: "1.0",
      capabilities: ["plans"],
      agreementId: "agreement",
    }));
    const read = vi.fn(base.transport.read);
    const send = vi.fn(base.transport.send);
    const edit = vi.fn(async () => {});
    const memory = createMemoryStorage();
    const get = vi.fn(memory.get);
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
      storage: { ...memory, get },
      versions: { edit, select: async () => {}, regenerate: async () => {} },
      transport: { ...base.transport, negotiate, read, send },
      plans: { read: readPlan, request, heartbeat, stepUp, onRecord },
    });
    clients.push(client);
    const problems: (Problem | null)[] = [];
    client.on((event) => {
      if (event.type === "problem") {
        const problem = client.getSnapshot().problem;
        expect(event.problemId).toBe(problem?.id);
        problems.push(problem);
      }
    });
    await client.ready;
    const start = async () => {
      const entered = deferred<void>();
      const step = deferred<void>();
      request.mockImplementationOnce(() => {
        entered.resolve();
        return step.promise;
      });
      client.setPlan(offer);
      const done = client.confirmPlan();
      await entered.promise;
      return { done, step };
    };
    return {
      client,
      offer,
      other,
      running,
      digest: samples.PlanRecord.plan.digest,
      readPlan,
      read,
      send,
      edit,
      get,
      negotiate,
      request,
      heartbeat,
      stepUp,
      onRecord,
      problems,
      start,
      manual,
    };
  }

  it.each(["lost", "running", "join", "stop", "hidden"] as const)(
    "reports the step warning once before settlement (%s)",
    async (order) => {
      const h = await legacyClient();
      const { done, step } = await h.start();
      const entered = deferred<void>();
      const readBack = deferred<PlanRecord>();
      h.readPlan.mockImplementationOnce(() => {
        entered.resolve();
        return readBack.promise;
      });
      const join =
        order === "join" ? h.client.runPlan(h.running.id, h.digest) : undefined;
      if (order === "stop") h.client.stopPlan(h.running.id);
      step.reject(lost);
      await entered.promise;
      expect(h.problems).toEqual([]);
      let settled = false;
      void done.then(() => {
        settled = true;
      });
      await h.manual.advance(5000);
      expect(settled).toBe(false);
      expect(h.problems).toEqual([]);
      if (order === "hidden") h.client.setPlan(h.other);
      if (order === "lost") readBack.reject(lost);
      else readBack.resolve(h.running);
      await Promise.all([done, join]);
      expect(h.client.getSnapshot().plan?.id).toBe(
        order === "hidden" ? h.other.id : h.running.id,
      );
      expect(h.readPlan).toHaveBeenCalledTimes(3);
      expect(h.request).toHaveBeenCalledOnce();
      expect(h.send).toHaveBeenCalledOnce();
      expect(h.client.getSnapshot().problem).toEqual(warning);
      expect(h.problems).toEqual([warning]);
    },
  );

  const attributed412 = { stepId: "step-a", status: 412, attributed: true };
  it.each([
    ["old 412", attributed412],
    ["unattributed 412", { ...attributed412, attributed: false }],
    ["new 200", { ...attributed412, status: 200 }],
    ["new 412", attributed412],
  ] as const)(
    "warns regardless of a running plan's %s result",
    async (name, outcome) => {
      const h = await legacyClient();
      if (name === "old 412") h.running.outcomes = [outcome];
      const { done, step } = await h.start();
      h.readPlan.mockResolvedValueOnce({ ...h.running, outcomes: [outcome] });
      step.reject(lost);
      await done;
      expect(h.client.getSnapshot().plan?.outcomes).toEqual([outcome]);
      expect(h.request).toHaveBeenCalledOnce();
      expect(h.problems).toEqual([warning]);
    },
  );

  const states = [
    "proposed",
    "awaiting-confirmation",
    "running",
    "undoing",
    "completed",
    "submitted",
    "undone",
    "needs-attention",
    "cancelled",
  ] as const satisfies readonly PlanRecord["state"][];
  it.each(
    states.flatMap((state) =>
      (["lost", "running", "callback switches then throws"] as const).map(
        (answer) => ({ state, answer }),
      ),
    ),
  )(
    "uses the gated answer and current display ($state / $answer)",
    async ({ state, answer }) => {
      const h = await legacyClient();
      const shown = {
        ...(state === "awaiting-confirmation" ? h.offer : h.running),
        state,
      };
      const { done, step } = await h.start();
      if (answer === "callback switches then throws") {
        h.readPlan.mockResolvedValueOnce(shown);
        h.onRecord.mockImplementationOnce(() => {
          h.client.setPlan(h.other);
          throw lost;
        });
      } else {
        h.readPlan.mockImplementationOnce(async () => {
          h.client.setPlan(shown);
          if (answer === "lost") throw lost;
          return h.running;
        });
      }
      step.reject(lost);
      await done;
      expect(h.client.getSnapshot().plan).toMatchObject(
        answer === "callback switches then throws"
          ? { id: h.other.id }
          : { id: shown.id, state },
      );
      const eligible =
        answer === "callback switches then throws"
          ? state === "running"
          : state !== "completed";
      expect(h.problems).toEqual(eligible ? [warning] : []);
    },
  );

  it.each([
    { code: "sign-in", id: "sign-in" },
    { code: "in-doubt", id: "old-reply" },
  ] as const)(
    "retains an existing $code / $id Problem without another event",
    async (problem) => {
      const h = await legacyClient();
      const { done, step } = await h.start();
      h.client.report(problem);
      h.readPlan.mockRejectedValueOnce(lost);
      step.reject(lost);
      await done;
      expect(h.client.getSnapshot().problem).toBe(problem);
      expect(h.problems).toEqual([problem]);
    },
  );

  it.each([
    "stop alone",
    "missing proof",
    "failed heartbeat",
    "renewal refused",
    "empty step-up",
    "throwing step-up",
  ] as const)("does not produce the step warning for %s", async (source) => {
    const h = await legacyClient();
    if (source === "failed heartbeat") h.heartbeat.mockRejectedValueOnce(lost);
    if (source === "empty step-up" || source === "throwing step-up") {
      if (
        h.running.plan.kind !== "immediate" ||
        h.running.plan.stage !== "final"
      )
        throw new Error("Expected a final immediate plan");
      h.running.plan.steps[0]!.stepUp = true;
      if (source === "empty step-up") h.stepUp.mockResolvedValueOnce(null);
      else h.stepUp.mockRejectedValueOnce(lost);
    }
    if (
      source === "stop alone" ||
      source === "missing proof" ||
      source === "renewal refused"
    ) {
      const { done, step } = await h.start();
      if (source === "stop alone") h.client.stopPlan(h.running.id);
      if (source === "renewal refused") {
        h.heartbeat.mockRejectedValueOnce(lost);
        await h.manual.advance(10000);
      }
      step.resolve();
      await h.manual.advance(5000);
      await done;
      expect(h.request).toHaveBeenCalledOnce();
    } else {
      await h.client.runPlan(h.running.id, h.digest);
      expect(h.request).not.toHaveBeenCalled();
    }
    if (source === "throwing step-up")
      expect(h.problems).toEqual([{ code: "invalid-plan", id: h.running.id }]);
    else expect(h.problems).toEqual([]);
  });

  it.each([
    "gate refusal",
    "read-only recovery",
    "dispose",
    "leave",
    "expired agreement",
  ] as const)(
    "suppresses reporting when the halt read-back meets %s",
    async (source) => {
      const h = await legacyClient();
      const { done, step } = await h.start();
      const entered = deferred<void>();
      const readBack = deferred<PlanRecord>();
      h.readPlan.mockImplementationOnce(() => {
        entered.resolve();
        return readBack.promise;
      });
      step.reject(lost);
      await entered.promise;
      if (source === "dispose") h.client.dispose();
      if (source === "leave")
        await h.client.switchConversation("conversation-b");
      if (source === "expired agreement") {
        h.negotiate.mockResolvedValueOnce({
          protocol: "1.0",
          capabilities: ["plans"],
          agreementId: "fresh",
        });
        readBack.reject({ code: "agreement-expired" });
      } else if (source === "gate refusal" || source === "read-only recovery") {
        readBack.resolve({
          ...h.running,
          recovery: {
            ...samples.RecoveryView,
            conversationId:
              source === "gate refusal" ? "conversation-b" : "conversation-a",
          },
        });
      } else readBack.reject(lost);
      await done;
      expect(h.problems).toEqual(
        source === "gate refusal"
          ? [{ code: "invalid-plan", id: h.running.id }]
          : [],
      );
    },
  );

  it.each(["form-fill", "adopted recovery", "other completed"] as const)(
    "checks the current conversation and plan after a lost read-back (%s)",
    async (change) => {
      const h = await legacyClient();
      const { done, step } = await h.start();
      const entered = deferred<void>();
      const back = deferred<PlanRecord>();
      h.readPlan.mockImplementationOnce(() => {
        entered.resolve();
        return back.promise;
      });
      step.reject(lost);
      await entered.promise;
      if (change === "form-fill") {
        h.read.mockResolvedValueOnce({
          ...h.client.getSnapshot().conversation!,
          mode: "form-fill",
        });
        await h.client.refresh();
        expect(h.client.getSnapshot().conversation?.mode).toBe("form-fill");
      } else if (change === "adopted recovery") {
        h.client.setPlan({
          ...h.running,
          recovery: {
            ...samples.RecoveryView,
            conversationId: "conversation-a",
          },
        });
        expect(h.client.getSnapshot().plan?.recovery).toBeDefined();
      } else {
        h.client.setPlan({ ...h.other, state: "completed" });
        expect(h.client.getSnapshot().plan?.id).toBe(h.other.id);
      }
      back.reject(lost);
      await done;
      expect(h.problems).toEqual(change === "other completed" ? [warning] : []);
    },
  );

  it("does not warn on a running recovery answer for a different plan", async () => {
    const h = await confirmationClient();
    clients.push(h.client);
    h.offer("plan-a");
    const done = h.client.confirmPlan();
    await flush();
    h.accept(0);
    await flush();
    expect(h.writes).toEqual(["plan-a"]);
    const other = h.offer("plan-b");
    const record: PlanRecord = {
      ...other,
      state: "running",
      recovery: { ...samples.RecoveryView, conversationId: "conversation-a" },
    };
    delete record.confirmation;
    h.readPlan.mockResolvedValueOnce(record);
    h.step.reject(lost);
    await done;
    expect(h.client.getSnapshot().plan).toEqual(record);
    expect(h.problemIds).toEqual([]);
  });

  it.each(["without a recovery record", "protected"] as const)(
    "does not warn about an accepted run %s",
    async (kind) => {
      if (kind === "protected") {
        const h = interruptionClient();
        clients.push(h.client);
        await h.ready;
        const done = h.client.confirmPlan();
        await h.entered.promise;
        h.step.reject(lost);
        await done;
        expect(h.intents).toEqual([
          expect.objectContaining({ cause: "step-failed" }),
        ]);
        expect(h.client.getSnapshot().problem).toBeNull();
      } else {
        const h = await legacyClient();
        h.send.mockImplementationOnce(async (reply) => ({
          id: reply.clientReplyId,
          acceptance: samples.ExecutionAcceptance,
        }));
        const { done, step } = await h.start();
        h.readPlan.mockRejectedValueOnce(lost);
        step.reject(lost);
        await done;
        expect(h.problems).toEqual([]);
      }
    },
  );

  it.each([false, true])(
    "keeps the real busy notice when the open step fails (Stop: %s)",
    async (stop) => {
      const h = await confirmationClient();
      clients.push(h.client);
      h.offer("plan-a");
      const first = h.client.confirmPlan();
      await flush();
      h.accept(0);
      await flush();
      expect(h.writes).toEqual(["plan-a"]);
      if (stop) h.client.stopPlan("plan-a");
      h.offer("plan-b");
      const second = h.client.confirmPlan();
      await flush();
      h.accept(1);
      await second;
      expect(h.client.getSnapshot().problem).toEqual(planBusy);
      h.readPlan.mockRejectedValueOnce(lost);
      h.step.reject(lost);
      await first;
      expect(h.client.getSnapshot().problem).toEqual(planBusy);
      expect(h.problemIds).toEqual([planBusy.id]);
      expect(h.writes).toEqual(["plan-a"]);
    },
  );

  it.each(["conversation read", "confirmation refusal", "observer"] as const)(
    "keeps a Problem from a %s while a step fails",
    async (source) => {
      const h = await legacyClient();
      const { done, step } = await h.start();
      if (source === "conversation read") {
        h.read.mockRejectedValueOnce(lost);
        await h.client.refresh();
      } else if (source === "confirmation refusal") {
        h.client.setPlan(h.other);
        h.send.mockRejectedValueOnce({
          code: "refused",
          confirmation: { reason: "stale" },
        });
        await h.client.confirmPlan();
      } else {
        h.onRecord.mockImplementationOnce(() => {
          h.client.report({ code: "sign-in", id: "observer" });
          throw lost;
        });
      }
      if (source !== "observer") h.readPlan.mockRejectedValueOnce(lost);
      step.reject(lost);
      await done;
      const problem = h.client.getSnapshot().problem;
      if (source === "conversation read") {
        expect(problem?.id).toBe("conversation-read");
        expect(problemAction(problem!)).toBe("retry");
      } else if (source === "confirmation refusal") {
        expect(problem).toMatchObject({
          code: "refused",
          confirmation: { reason: "stale" },
        });
      } else expect(problem).toEqual({ code: "sign-in", id: "observer" });
      expect(h.problems).toEqual([problem]);
    },
  );

  it("retains the stopped-here notice when another plan's step fails", async () => {
    const h = await legacyClient();
    h.send.mockImplementation(async (reply) => ({
      id: reply.clientReplyId,
      acceptance: samples.ExecutionAcceptance,
    }));
    const { done, step } = await h.start();
    step.reject(lost);
    await done;
    expect(h.problems).toEqual([]);
    h.client.setPlan({
      ...h.offer,
      confirmation: { ...h.offer.confirmation!, token: "second-offer" },
    });
    await h.client.confirmPlan();
    expect(h.client.getSnapshot().problem).toEqual(planStoppedHere);

    const other: PlanRecord = { ...h.other, state: "running" };
    delete other.confirmation;
    h.readPlan
      .mockResolvedValueOnce(other)
      .mockResolvedValueOnce(other)
      .mockRejectedValueOnce(lost);
    h.request.mockRejectedValueOnce(lost);
    await h.client.runPlan(other.id, h.digest);
    expect(h.request).toHaveBeenCalledTimes(2);
    expect(h.client.getSnapshot().problem).toEqual(planStoppedHere);
    expect(h.problems).toEqual([planStoppedHere]);
  });

  const unrelated: Problem = { ...warning, id: "another-step" };
  it.each([
    [warning, planStoppedHere],
    [unrelated, unrelated],
  ] as const)(
    "only replaces the exact step warning on a stopped-here Confirm (%s)",
    async (problem, expected) => {
      const h = await legacyClient();
      h.send.mockImplementationOnce(async (reply) => ({
        id: reply.clientReplyId,
        acceptance: samples.ExecutionAcceptance,
      }));
      const { done, step } = await h.start();
      step.reject(lost);
      await done;
      expect(h.problems).toEqual([]);

      const other: PlanRecord = { ...h.other, state: "running" };
      delete other.confirmation;
      h.client.setPlan(h.other);
      h.readPlan.mockResolvedValue(other);
      h.request.mockRejectedValueOnce(lost);
      await h.client.confirmPlan();
      expect(h.client.getSnapshot().problem).toEqual(warning);
      if (problem !== warning) h.client.report(problem);

      h.client.setPlan({
        ...h.offer,
        confirmation: { ...h.offer.confirmation!, token: "second-offer" },
      });
      await h.client.confirmPlan();
      expect(h.send).toHaveBeenCalledTimes(3);
      expect(h.request).toHaveBeenCalledTimes(2);
      expect(h.client.getSnapshot().problem).toEqual(expected);
      expect(h.problems).toEqual([warning, expected]);
    },
  );

  it("lets a later busy notice replace the warning", async () => {
    const h = await legacyClient();
    const { done, step } = await h.start();
    step.reject(lost);
    await done;
    const earlier = h.client.getSnapshot().problem;
    const entered = deferred<void>();
    const readBack = deferred<PlanRecord>();
    h.readPlan.mockImplementationOnce(() => {
      entered.resolve();
      return readBack.promise;
    });
    const run = h.client.runPlan(h.running.id, h.digest);
    await entered.promise;
    h.client.setPlan(h.other);
    try {
      await h.client.confirmPlan();
      expect(h.client.getSnapshot().problem).toEqual(planBusy);
    } finally {
      readBack.resolve({ ...h.running, state: "completed" });
      await run;
    }
    expect(earlier).toEqual(warning);
    expect(h.problems).toEqual([warning, planBusy]);
  });

  it.each([
    "completion",
    "another run",
    "another confirmation",
    "accepted edit",
    "accepted message",
    "exit",
    "reload",
  ] as const)(
    "keeps the step warning for its documented lifetime (%s)",
    async (next) => {
      const h = await legacyClient();
      const { done, step } = await h.start();
      if (next === "another confirmation")
        h.readPlan.mockImplementationOnce(async () => {
          h.client.setPlan(h.offer);
          throw lost;
        });
      step.reject(lost);
      await done;
      const earlier = h.client.getSnapshot().problem;
      const completed: PlanRecord = {
        ...h.running,
        state: "completed",
        outcomes: [{ ...attributed412, status: 200 }],
      };
      if (next === "completion") h.client.setPlan(completed);
      if (next === "another run" || next === "another confirmation") {
        h.readPlan
          .mockResolvedValueOnce(h.running)
          .mockResolvedValueOnce(h.running)
          .mockResolvedValueOnce(completed);
        if (next === "another confirmation") await h.client.confirmPlan();
        else await h.client.runPlan(h.running.id, h.digest);
        expect(h.request).toHaveBeenCalledTimes(2);
        expect(h.client.getSnapshot().plan?.state).toBe("completed");
      }
      if (next === "accepted edit") {
        const conversation = h.client.getSnapshot().conversation!;
        const message = {
          id: "user",
          role: "user" as const,
          content: "Original text",
          blocks: [],
          createdAt: 0,
        };
        h.read.mockResolvedValue({ ...conversation, messages: [message] });
        await h.client.refresh();
        expect(await h.client.editMessage(message.id, "Edited text")).toBe(
          true,
        );
        expect(h.edit).toHaveBeenCalledOnce();
      }
      if (next === "accepted message") {
        await h.client.setDraft("A new question");
        expect(await h.client.send()).toBe(true);
        await until(() => !h.client.getSnapshot().sending);
        expect(h.send.mock.calls.at(-1)?.[0]).toMatchObject({
          kind: "message",
        });
      }
      if (next === "exit") {
        await h.client.switchConversation("conversation-b");
        await h.client.switchConversation("conversation-a");
        expect(h.client.getSnapshot().plan).toBeNull();
      }
      if (next === "reload") {
        await h.client.refresh();
        expect(h.client.getSnapshot().problem).toBe(earlier);
        h.read.mockRejectedValueOnce(lost);
        await h.client.refresh();
        expect(h.client.getSnapshot().problem).toEqual({
          code: "unavailable",
          id: "conversation-read",
        });
        await h.client.refresh();
        expect(h.client.getSnapshot().problem).toBeNull();
      } else {
        expect(h.client.getSnapshot().problem).toEqual(
          next === "accepted message" || next === "exit" ? null : warning,
        );
      }
      expect(earlier).toEqual(warning);
      expect(h.problems).toEqual(
        next === "reload"
          ? [warning, { code: "unavailable", id: "conversation-read" }]
          : [warning],
      );
    },
  );

  it.each(
    ["read", "storage"].flatMap((source) =>
      [false, true].map((warned) => ({ source, warned })),
    ),
  )(
    "handles background $source failure after an earlier reply (warning: $warned)",
    async ({ source, warned }) => {
      const h = await legacyClient();
      const sent = deferred<void>();
      const answer = deferred<ReplyDelivery>();
      h.send.mockImplementationOnce(() => {
        sent.resolve();
        return answer.promise;
      });
      const id = "earlier-answer";
      const previous = h.client.reply({
        kind: "action",
        clientReplyId: id,
        blockId: "card",
        actionId: "apply",
      });
      await sent.promise;
      await h.client.switchConversation("conversation-b");
      await h.client.switchConversation("conversation-a");
      if (warned) {
        const { done, step } = await h.start();
        step.reject(lost);
        await done;
      }
      const failure = deferred<void>();
      if (source === "read")
        h.read.mockImplementationOnce(async () => {
          failure.resolve();
          throw lost;
        });
      else
        h.get.mockImplementationOnce(async () => {
          failure.resolve();
          throw lost;
        });
      answer.resolve({ id });
      await previous;
      await failure.promise;
      await flush();
      const problem = h.client.getSnapshot().problem;
      expect(problem).toEqual(
        warned
          ? warning
          : {
              code: "unavailable",
              id: source === "read" ? "conversation-read" : "storage-write",
            },
      );
      expect(problemAction(problem!)).toBe(warned ? undefined : "retry");
      expect(h.problems).toEqual([problem]);
    },
  );
});

it("a run without an acceptance retains automatic Stop for an adopted protected record", async () => {
  let current: PlanRecord = structuredClone(samples.PlanRecord) as PlanRecord;
  const h = interruptionClient({ legacy: true, read: async () => current });
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await h.ready;
    const run = h.client.runPlan(
      samples.PlanRecord.id,
      samples.PlanRecord.plan.digest,
    );
    expect((await h.entered.promise)["Waypoint-Execution"]).toBeUndefined();
    current = h.replacement();
    h.client.setPlan(current);
    h.step.reject(new Error("step failed"));
    await run;
    expect(h.intents).toEqual([
      expect.objectContaining({
        cause: "step-failed",
        target: { type: "execution", id: current.recovery?.executionId },
      }),
    ]);
  } finally {
    h.client.dispose();
    diagnostics.mockRestore();
  }
});
