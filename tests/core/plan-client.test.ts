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
        expect(intent).not.toHaveBeenCalled();
        if (action === "supersede proof") {
          expect(client.getSnapshot().plan?.id).toBe(second.id);
          expect(
            published.mock.calls.map(([record]) => record.state),
            "callback sequence",
          ).toEqual(["completed"]);
        } else expect(published).not.toHaveBeenCalled();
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
function planObservations(
  protectedPlan: boolean,
  twoSteps = false,
  negotiate: ClientConfig["transport"]["negotiate"] = async () => ({
    protocol: "1.0",
    capabilities: ["plans", "plan-recovery", "form-fill"],
  }),
) {
  const time = createManualClock(100);
  const sample = structuredClone(samples.PlanRecord) as PlanRecord;
  const acceptance = structuredClone(samples.ExecutionAcceptance);
  const plan = sample.plan;
  if (plan.kind !== "immediate" || plan.stage !== "final")
    throw new Error("expected a final immediate plan");
  if (twoSteps) plan.steps.push({ ...plan.steps[0]!, id: "step-b" });

  const offer: PlanRecord = { ...sample, state: "awaiting-confirmation" };
  const running: PlanRecord = { ...sample, state: "running" };
  delete running.confirmation;
  if (protectedPlan) {
    offer.recovery = {
      ...samples.RecoveryView,
      revision: offer.confirmation!.revision,
      phase: "initial-review",
    };
    delete offer.recovery.executionId;
    running.recovery = { ...samples.RecoveryView };
  }
  const other = structuredClone(offer);
  other.id = other.plan.id = other.confirmation!.planId = "plan-b";
  const end = (
    state: PlanRecord["state"] = "completed",
    revision = 4,
  ): PlanRecord => ({
    ...running,
    state,
    outcomes: [{ stepId: "step-a", attributed: true, status: 200 }],
    ...(running.recovery && {
      recovery: {
        ...running.recovery,
        revision,
        phase:
          state === "completed"
            ? ("completed" as const)
            : ("readback" as const),
      },
    }),
  });
  const read = vi.fn(async (id: string) => (id === other.id ? other : running));
  const write = vi.fn(async () => {});
  const callback = vi.fn<(record: PlanRecord) => void>();
  const undo = vi.fn(async () => end("undone", 5));
  const resume = vi.fn(async () => running);
  const heartbeat = vi.fn(async () => {});
  const stepUp = vi.fn(async (): Promise<string | null> => "test-code");
  const intent = vi.fn(
    async (request: IntentRequest): Promise<PlanIntentReply> => ({
      ...(samples.PlanIntentReply as PlanIntentReply),
      correlation: request.correlation,
    }),
  );
  const base = config();
  let receive: ((event: TransportEvent) => void) | undefined;
  const load = vi.fn(base.transport.read);
  const send = vi.fn<typeof base.transport.send>(async (reply) => ({
    id: reply.clientReplyId,
    ...(protectedPlan && reply.kind === "confirm" && { acceptance }),
  }));
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: time.clock },
    transport: {
      ...base.transport,
      negotiate,
      read: load,
      send,
      subscribe: (_id, listener) => {
        receive = listener;
        return () => {};
      },
    },
    plans: {
      read,
      request: write,
      onRecord: callback,
      retryUndo: undo,
      resume,
      heartbeat,
      stepUp,
      intent,
    },
  });
  const reports = () =>
    callback.mock.calls.map(([record]) => ({
      id: record.id,
      state: record.state,
      revision: record.recovery?.revision,
    }));
  const notice = (record: PlanRecord) => ({
    id: record.id,
    state: record.state,
    revision: record.recovery?.revision,
  });
  const confirm = async () => {
    await client.ready;
    client.setPlan(offer);
    await client.confirmPlan();
  };
  return {
    client,
    time,
    offer,
    running,
    other,
    end,
    acceptance,
    load,
    read,
    write,
    callback,
    undo,
    resume,
    heartbeat,
    stepUp,
    intent,
    send,
    reports,
    notice,
    confirm,
    finalFrame: () =>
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
    runningReports: () =>
      Array.from({ length: protectedPlan ? 1 : 2 }, () => notice(running)),
  };
}

function pausedPlanProof(h: ReturnType<typeof planObservations>) {
  const stepStarted = deferred<void>();
  const stepAnswer = deferred<void>();
  const proofStarted = deferred<void>();
  const proof = deferred<PlanRecord>();
  h.write.mockImplementationOnce(() => {
    stepStarted.resolve();
    return stepAnswer.promise;
  });
  const run = h.confirm();
  const open = async (poll = false) => {
    h.read.mockImplementationOnce(() => {
      proofStarted.resolve();
      return proof.promise;
    });
    if (poll) await h.time.advance(500);
    else stepAnswer.resolve();
    await proofStarted.promise;
  };
  return { run, open, proof, stepAnswer, stepStarted: stepStarted.promise };
}

it.each([
  {
    order: "own read first",
    protectedPlan: true,
    poll: false,
    end: "completed",
  },
  { order: "silent poll", protectedPlan: true, poll: true, end: "completed" },
  { order: "Resume", protectedPlan: true, poll: true, end: "completed" },
  { order: "own read first", protectedPlan: true, poll: false, end: "undone" },
  {
    order: "own read first",
    protectedPlan: false,
    poll: false,
    end: "completed",
  },
  { order: "silent poll", protectedPlan: false, poll: true, end: "completed" },
  { order: "Resume", protectedPlan: false, poll: true, end: "completed" },
] as const)(
  "displays the end after $order ($end, recovery=$protectedPlan)",
  async ({ order, protectedPlan, poll, end }) => {
    const h = planObservations(protectedPlan);
    const proof = pausedPlanProof(h);
    const result = h.end(end, 5);
    if (end === "undone") result.recovery!.phase = "completed";
    const running = structuredClone(h.running);
    if (running.recovery) running.recovery.revision++;
    try {
      await proof.stepStarted;
      if (poll) {
        proof.stepAnswer.resolve();
        await flush(32);
      }
      const ownStarted = deferred<void>();
      const ownAnswer = deferred<PlanRecord>();
      let reader: Promise<void>;
      if (order === "Resume") {
        await proof.open(poll);
        h.resume.mockImplementationOnce(() => {
          ownStarted.resolve();
          return ownAnswer.promise;
        });
        reader = h.client.resumePlan();
        await ownStarted.promise;
        ownAnswer.resolve(running);
        await flush(32);
      } else {
        h.read.mockImplementationOnce(() => {
          ownStarted.resolve();
          return ownAnswer.promise;
        });
        reader = h.client.readPlan(running.id);
        await ownStarted.promise;
        await proof.open(poll);
        ownAnswer.resolve(running);
        await reader;
      }
      expect(h.client.getSnapshot().plan).toEqual(running);
      proof.proof.resolve(result);
      await proof.run;
      await reader;
      expect(h.client.getSnapshot().plan, "display after proof").toEqual(
        protectedPlan ? result : running,
      );
      expect(h.reports()).toEqual([
        ...h.runningReports(),
        ...(poll && !protectedPlan ? [h.notice(running)] : []),
        h.notice(result),
      ]);
      expect(h.read).toHaveBeenCalledTimes(
        3 + Number(poll) + Number(order !== "Resume"),
      );
      expect(h.write).toHaveBeenCalledOnce();
    } finally {
      h.client.dispose();
    }
  },
);

it.each(["read", "push", "resume", "undone"] as const)(
  "preserves the legacy record shown through %s after Undo starts",
  async (writer) => {
    const h = planObservations(false);
    const proof = pausedPlanProof(h);
    const result = h.end();
    const visible: PlanRecord = {
      ...result,
      state: writer === "undone" ? "undone" : "running",
    };
    try {
      await proof.stepStarted;
      await proof.open();
      let resume: Promise<void> | undefined;
      if (writer === "push") h.client.setPlan(visible);
      else if (writer === "resume") {
        h.resume.mockResolvedValueOnce(visible);
        resume = h.client.resumePlan();
        await flush(32);
      } else {
        h.read.mockResolvedValueOnce(visible);
        await h.client.readPlan(visible.id);
      }
      expect(h.client.getSnapshot().plan).toEqual(visible);
      proof.proof.resolve(result);
      await proof.run;
      await resume;
      expect(h.client.getSnapshot().plan, "display after proof").toEqual(
        visible,
      );
      expect(h.reports()).toEqual([...h.runningReports(), h.notice(result)]);
      expect(h.client.getSnapshot().problem).toBeNull();
      expect(h.write).toHaveBeenCalledOnce();
    } finally {
      h.client.dispose();
    }
  },
);

async function pendingResume(h: ReturnType<typeof planObservations>) {
  const started = deferred<void>();
  const answer = deferred<PlanRecord>();
  h.resume.mockImplementationOnce(() => {
    started.resolve();
    return answer.promise;
  });
  const resumed = h.client.resumePlan();
  await started.promise;
  return { answer, resumed };
}

it.each([
  { source: "runner", reply: "same result" },
  { source: "runner", reply: "older running" },
  { source: "runner", reply: "undone" },
  { source: "runner", reply: "same result with another plan shown" },
  { source: "plan.final", reply: "same result" },
] as const)(
  "ignores a pending Resume returning $reply after completion by $source",
  async ({ source, reply }) => {
    const h = planObservations(true);
    const result = h.end(reply === "undone" ? "undone" : "completed", 5);
    result.recovery!.phase = "completed";
    const running = structuredClone(h.running);
    running.recovery!.revision++;
    try {
      const proof = source === "runner" ? pausedPlanProof(h) : undefined;
      if (proof) await proof.stepStarted;
      else await h.client.ready;
      const readStarted = deferred<void>();
      const snapshot = deferred<PlanRecord>();
      h.read.mockImplementationOnce(() => {
        readStarted.resolve();
        return snapshot.promise;
      });
      const read = h.client.readPlan(running.id);
      await readStarted.promise;
      await proof?.open();
      snapshot.resolve(running);
      await read;
      expect(h.client.getSnapshot().plan).toEqual(running);
      const { answer, resumed } = await pendingResume(h);
      if (proof) {
        proof.proof.resolve(result);
        await proof.run;
      } else {
        h.read.mockResolvedValueOnce(result);
        h.finalFrame();
        await until(() => h.client.getSnapshot().plan?.state === "completed");
      }
      expect(h.client.getSnapshot().plan).toEqual(result);
      const visible =
        reply === "same result with another plan shown" ? h.other : result;
      if (visible === h.other) h.client.setPlan(visible);
      const events: string[] = [];
      h.client.on((event) => events.push(event.type));
      answer.resolve(reply === "older running" ? running : result);
      await resumed;
      expect(h.client.getSnapshot().problem).toBeNull();
      expect(h.client.getSnapshot().plan).toEqual(visible);
      expect(events).toEqual([]);
      expect(h.write).toHaveBeenCalledTimes(proof ? 1 : 0);
    } finally {
      h.client.dispose();
    }
  },
);

it("reports a changed plan when Resume and the completed plan name no execution", async () => {
  const h = planObservations(true);
  const result = h.end("completed", 5);
  delete result.recovery!.executionId;
  try {
    await h.client.ready;
    h.client.setPlan(h.running);
    const { answer, resumed } = await pendingResume(h);
    h.client.setPlan(result);
    expect(h.client.getSnapshot().plan).toEqual(result);
    answer.resolve(result);
    await resumed;
    expect(h.client.getSnapshot().problem?.code).toBe("plan-changed");
  } finally {
    h.client.dispose();
  }
});

function renewingPlan() {
  let recovery = true;
  let agreement = 0;
  const h = planObservations(true, false, async () => ({
    protocol: "1.0",
    capabilities: recovery ? ["plans", "plan-recovery"] : ["plans"],
    agreementId: `agreement-${++agreement}`,
  }));
  const fresh = deferred<PlanRecord>();
  const renew = async (shown: PlanRecord) => {
    for (const enabled of [false, true]) {
      recovery = enabled;
      const before = h.read.mock.calls.length;
      h.read
        .mockRejectedValueOnce({ code: "agreement-expired" })
        .mockReturnValueOnce(recovery ? fresh.promise : Promise.resolve(shown));
      await h.client.readPlan();
      await until(() => h.read.mock.calls.length === before + 2);
      expect(
        h.client.getSnapshot().capabilities.includes("plan-recovery"),
      ).toBe(recovery);
      expect(h.client.getSnapshot().planReadOnly).toBe(true);
    }
    expect(h.client.getSnapshot().plan).toEqual(shown);
  };
  return { ...h, fresh, renew };
}

it("keeps a completed plan read-only when Resume answers before the new agreement's read", async () => {
  const h = renewingPlan();
  const result = h.end("completed", 5);
  const { fresh } = h;
  try {
    await h.client.ready;
    h.client.setPlan(h.running);
    const { answer, resumed } = await pendingResume(h);
    h.client.setPlan(result);
    await h.renew(result);
    answer.resolve(result);
    await resumed;
    expect(h.client.getSnapshot().planReadOnly).toBe(true);
    expect(h.client.getSnapshot().problem).toBeNull();
    fresh.resolve(result);
    await until(() => !h.client.getSnapshot().planReadOnly);
    expect(h.client.getSnapshot().problem).toBeNull();
  } finally {
    h.client.dispose();
  }
});

it.each([
  { kind: "timed", state: "running" },
  { kind: "draft", state: "running" },
  { kind: "timed", state: "completed" },
  { kind: "draft", state: "completed" },
] as const)(
  "refuses a late $kind Resume reply while the same $state plan is read-only",
  async ({ kind, state }) => {
    const h = renewingPlan();
    try {
      await h.client.ready;
      h.client.setPlan(h.running);
      const { answer, resumed } = await pendingResume(h);
      const shown = state === "completed" ? h.end(state, 5) : h.running;
      if (state === "completed") h.client.setPlan(shown);
      await h.renew(shown);
      h.fresh.reject(new Error("offline"));
      await flush(32);
      const reply = h.end("running", 6);
      if (reply.plan.kind !== "immediate")
        throw new Error("expected immediate plan");
      reply.plan =
        kind === "timed"
          ? { ...samples.TimedPlan, kind, id: reply.id }
          : {
              kind: "immediate",
              stage: kind,
              id: reply.id,
              steps: reply.plan.steps,
            };
      answer.resolve(reply);
      await resumed;
      const snapshot = h.client.getSnapshot();
      expect(snapshot.problem).toEqual({ code: "refused", id: reply.id });
      expect(snapshot.planReadOnly).toBe(true);
      expect(snapshot.plan).toEqual(shown);
      expect(h.write).not.toHaveBeenCalled();
      expect(h.send).not.toHaveBeenCalled();
    } finally {
      h.client.dispose();
    }
  },
);

describe.each(["Undo", "Resume"] as const)("late %s reply", (action) => {
  it.each([
    ["pending", "same"],
    ["pending", "newer"],
    ["failed", "same"],
    ["failed", "newer"],
    ["accepted", "newer"],
  ] as const)("renewal read %s, reply revision %s", async (read, reply) => {
    const h = renewingPlan();
    const undo = action === "Undo";
    const shown = undo ? h.end("completed", 5) : h.running;
    const answer = deferred<PlanRecord>();
    const adapter = undo ? h.undo : h.resume;
    adapter.mockReturnValueOnce(answer.promise);
    try {
      await h.client.ready;
      h.client.setPlan(shown);
      const pending = undo ? h.client.retryUndo() : h.client.resumePlan();
      await until(() => adapter.mock.calls.length === 1);
      await h.renew(shown);
      if (read === "failed") {
        h.fresh.reject(new Error("offline"));
        await flush(32);
      } else if (read === "accepted") {
        h.fresh.resolve(shown);
        await until(() => !h.client.getSnapshot().planReadOnly);
      }
      const result = structuredClone(shown);
      if (reply === "newer") {
        result.recovery!.revision++;
        if (undo) result.state = "undone";
      }
      answer.resolve(result);
      await pending;
      const snapshot = h.client.getSnapshot();
      expect(h.write).not.toHaveBeenCalled();
      expect(h.send).not.toHaveBeenCalled();
      expect(snapshot.planReadOnly).toBe(read !== "accepted");
      if (read !== "accepted") {
        expect(snapshot.plan).toEqual(shown);
        expect(snapshot.problem).toEqual({ code: "refused", id: shown.id });
      } else if (undo) {
        expect(snapshot.plan).toEqual(result);
        expect(snapshot.problem).toBeNull();
      } else {
        expect(snapshot.plan).toEqual({
          ...result,
          state: "awaiting-confirmation",
        });
        expect(snapshot.problem).toEqual({
          code: "plan-changed",
          id: shown.id,
        });
      }
      if (read === "pending") {
        h.fresh.resolve(shown);
        await until(() => !h.client.getSnapshot().planReadOnly);
        expect(h.client.getSnapshot().plan).toEqual(shown);
      }
    } finally {
      h.client.dispose();
    }
  });
});

it.each([
  "undone",
  "running",
  "conflicting state",
  "other generation",
] as const)(
  "checks a pending Resume returning %s against the completed record",
  async (order) => {
    const h = planObservations(true);
    const result = h.end("completed", 5);
    result.recovery!.phase = "completed";
    try {
      await h.client.ready;
      h.client.setPlan(h.running);
      const { answer, resumed } = await pendingResume(h);
      h.client.setPlan(result);
      expect(h.client.getSnapshot().plan).toEqual(result);
      const reply = structuredClone(order === "running" ? h.running : result);
      const newer = order === "undone" || order === "running";
      if (newer) reply.recovery!.revision = 6;
      if (order === "undone" || order === "conflicting state")
        reply.state = "undone";
      if (order === "other generation") reply.recovery!.generation += "-other";
      answer.resolve(reply);
      await resumed;
      expect(h.client.getSnapshot().plan).toEqual(newer ? reply : result);
      expect(h.client.getSnapshot().problem).toEqual(
        newer ? null : { code: "invalid-plan", id: result.id },
      );
      expect(h.write).not.toHaveBeenCalled();
    } finally {
      h.client.dispose();
    }
  },
);

it.each([
  "other execution",
  "changed digest",
  "Stop",
  "protected Stop",
] as const)(
  "keeps the confirmation check for a pending Resume after %s",
  async (order) => {
    const protectedPlan =
      order === "protected Stop" || order === "other execution";
    const h = planObservations(protectedPlan);
    try {
      if (protectedPlan) {
        await h.client.ready;
        h.client.setPlan(h.running);
      } else {
        const proof = pausedPlanProof(h);
        await proof.stepStarted;
        await proof.open();
        proof.proof.resolve(h.end("needs-attention"));
        await proof.run;
        expect(h.client.getSnapshot().plan?.state).toBe("needs-attention");
        h.write.mockClear();
      }
      const { answer, resumed } = await pendingResume(h);
      const reply = structuredClone(h.running);
      if (order === "Stop" || order === "protected Stop")
        h.client.stopPlan(reply.id);
      else if (order === "changed digest") {
        if (reply.plan.kind !== "immediate" || reply.plan.stage !== "final")
          throw new Error("expected a final immediate plan");
        reply.plan.digest = "revised-digest";
      } else {
        h.client.setPlan(h.end());
        reply.recovery!.executionId = "plan-a.e2";
      }
      answer.resolve(reply);
      await resumed;
      expect(h.client.getSnapshot().problem?.code).toBe("plan-changed");
      expect(h.write).not.toHaveBeenCalled();
      if (order === "changed digest")
        expect(h.client.getSnapshot().plan?.state).toBe(
          "awaiting-confirmation",
        );
    } finally {
      h.client.dispose();
    }
  },
);

it("reports completion once when onRecord stops the run and reads back the same revision", async () => {
  const h = planObservations(true);
  const proof = pausedPlanProof(h);
  const result = h.end("completed", 5);
  h.callback.mockImplementation((record) => {
    if (record.state === "completed") h.client.stopPlan(record.id);
  });
  try {
    await proof.stepStarted;
    await proof.open();
    const running = structuredClone(h.running);
    running.recovery!.revision++;
    h.client.setPlan(running);
    h.read.mockResolvedValue(result);
    const reads = h.read.mock.calls.length;
    proof.proof.resolve(result);
    await proof.run;
    expect(h.intent).toHaveBeenCalledOnce();
    expect(h.read.mock.calls.length).toBeGreaterThan(reads);
    expect(h.client.getSnapshot().plan).toEqual(result);
    expect(h.reports()).toEqual([...h.runningReports(), h.notice(result)]);
  } finally {
    h.client.dispose();
  }
});

describe("a plan end behind a pending read", () => {
  const start = async (h: ReturnType<typeof planObservations>) => {
    const proof = pausedPlanProof(h);
    await proof.stepStarted;
    await proof.open();
    const shown = structuredClone(h.running);
    if (shown.recovery) shown.recovery.revision++;
    h.client.setPlan(shown);
    const finish = async (end = h.end("completed", 5)) => {
      proof.proof.resolve(end);
      await proof.run;
      expect(h.reports()).toEqual([...h.runningReports(), h.notice(end)]);
    };
    const read = async () => {
      const answer = deferred<PlanRecord>();
      const started = deferred<void>();
      h.read.mockImplementationOnce(() => {
        started.resolve();
        return answer.promise;
      });
      const done = h.client.readPlan();
      await started.promise;
      return { ...answer, done };
    };
    return { shown, finish, read };
  };

  it.each([
    "failed",
    "older",
    "same",
    "invalid",
    "superseded",
    "Undo for another execution",
    "undone",
  ] as const)(
    "shows the recorded end once after the last ordinary read (%s)",
    async (order) => {
      const h = planObservations(true);
      try {
        if (order === "Undo for another execution") {
          await h.client.ready;
          h.client.setPlan({
            ...h.other,
            recovery: { ...samples.RecoveryView, executionId: "plan-b.e1" },
          });
          h.undo.mockRejectedValueOnce(new Error("lost reply"));
          await expect(h.client.retryUndo()).rejects.toThrow("lost reply");
        }
        const { shown, finish, read } = await start(h);
        const first = await read();
        const end = h.end(order === "undone" ? "undone" : "completed", 5);
        end.recovery!.phase = "completed";
        const expected = structuredClone(end);
        await finish(end);
        end.state = "running";
        const last = order === "superseded" ? await read() : first;
        if (last !== first) {
          first.resolve(h.other);
          await first.done;
        }
        expect(h.client.getSnapshot().plan).toEqual(shown);
        const reads = h.read.mock.calls.length;
        const publications = vi.fn();
        h.client.on((event) => {
          if (event.type === "plan.state") publications(event.planId);
        });
        if (order === "older") last.resolve(h.running);
        else if (order === "same") last.resolve(shown);
        else if (order === "invalid") last.resolve(h.end("completed", 4));
        else last.reject(new Error("offline"));
        await last.done;
        expect(h.client.getSnapshot().problem).toEqual(
          order === "invalid"
            ? { code: "invalid-plan", id: shown.id }
            : order === "older" || order === "same"
              ? null
              : { code: "unavailable", id: "plan-read" },
        );
        expect(
          h.client.getSnapshot().plan,
          "display after the last read",
        ).toEqual(expected);
        expect(publications.mock.calls).toEqual([[shown.id]]);
        expect(h.read).toHaveBeenCalledTimes(reads);
        expect(h.reports()).toEqual([
          ...h.runningReports(),
          h.notice(expected),
        ]);
        expect(h.write).toHaveBeenCalledOnce();
      } finally {
        h.client.dispose();
      }
    },
  );

  it("waits for a frame read started by the failure notification", async () => {
    const h = planObservations(true);
    try {
      const { shown, finish, read } = await start(h);
      const first = await read();
      await finish();
      const frame = deferred<PlanRecord>();
      const reads = h.read.mock.calls.length;
      h.read.mockReturnValueOnce(frame.promise);
      const unsubscribe = h.client.subscribe(() => {
        if (h.client.getSnapshot().problem?.id === "plan-read") {
          unsubscribe();
          h.finalFrame();
        }
      });
      first.reject(new Error("offline"));
      await first.done;
      expect(h.read).toHaveBeenCalledTimes(reads + 1);
      expect(h.client.getSnapshot().plan, "frame still owns the read").toEqual(
        shown,
      );
      frame.reject(new Error("offline"));
      await flush(32);
      expect(
        h.client.getSnapshot().plan,
        "display after the frame read",
      ).toEqual(h.end("completed", 5));
    } finally {
      h.client.dispose();
    }
  });

  it("logs a host error raised while showing the held end", async () => {
    const h = planObservations(true);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const readClock = h.time.clock.now;
    try {
      const { finish, read } = await start(h);
      const pending = await read();
      await finish();
      const hostError = new Error("clock unavailable");
      h.time.clock.now = () => {
        if (h.client.getSnapshot().plan?.state === "completed") throw hostError;
        return readClock();
      };
      pending.reject(new Error("offline"));
      await pending.done;
      await flush();
      expect(h.client.getSnapshot().plan).toEqual(h.end("completed", 5));
      expect(consoleError).toHaveBeenCalledWith(
        "Waypoint client.read failed",
        hostError,
      );
    } finally {
      h.time.clock.now = readClock;
      h.client.dispose();
      consoleError.mockRestore();
    }
  });

  it("discards the held end while a replacement agreement is still pending", async () => {
    const renewal = deferred<never>();
    const negotiate = vi.fn(async () => ({
      protocol: "1.0" as const,
      agreementId: "original",
      capabilities: ["plans", "plan-recovery"],
    }));
    const h = planObservations(true, false, negotiate);
    try {
      const { shown, finish, read } = await start(h);
      const pending = await read();
      await finish();
      negotiate.mockReturnValueOnce(renewal.promise);
      pending.reject({ code: "agreement-expired" });
      await pending.done;
      expect(negotiate).toHaveBeenCalledTimes(2);
      expect(h.client.getSnapshot().plan).toEqual(shown);
    } finally {
      h.client.dispose();
    }
  });

  it.each([
    "successful read",
    "other plan",
    "new run",
    "publication",
    "Stop",
    "switch back",
    "renewal",
    "legacy",
  ] as const)("discards the held end on %s", async (order) => {
    const renewal = order === "renewal" ? renewingPlan() : undefined;
    const h = renewal ?? planObservations(order !== "legacy");
    try {
      const { shown, finish, read } = await start(h);
      const pending = await read();
      const visible: (PlanRecord | null)[] = [];
      let expected = shown;
      h.client.subscribe(() => visible.push(h.client.getSnapshot().plan));
      await finish();
      if (order === "other plan") {
        expected = h.other;
        h.client.setPlan(expected);
      }
      if (order === "new run" || order === "publication") {
        expected = structuredClone(shown);
        expected.recovery!.revision++;
        if (order === "new run") expected.recovery!.executionId = "plan-a.e2";
        h.client.setPlan(expected);
      }
      if (order === "switch back") {
        await h.client.switchConversation("conversation-b");
        pending.reject(new Error("offline"));
        await pending.done;
        expect(h.client.getSnapshot().problem).toBeNull();
        await h.client.switchConversation("conversation-a");
        h.read.mockResolvedValueOnce(shown);
        await h.client.readPlan(shown.id);
      }
      if (order === "Stop") {
        h.read.mockRejectedValueOnce(new Error("offline"));
        h.client.stopPlan(shown.id);
        await until(() => h.intent.mock.calls.length > 0);
      }
      if (renewal) {
        await renewal.renew(shown);
        renewal.fresh.reject(new Error("offline"));
      }
      if (order !== "switch back") {
        if (order === "successful read") {
          expected = h.end("undone", 6);
          pending.resolve(expected);
        } else pending.reject(new Error("offline"));
        await pending.done;
      }
      await flush(32);
      expect(visible.map((plan) => plan?.state)).not.toContain("completed");
      expect(h.client.getSnapshot().plan).toEqual(expected);
    } finally {
      h.client.dispose();
    }
  });

  const withKeep = () =>
    planObservations(true, false, async () => ({
      protocol: "1.0",
      capabilities: ["plans", "plan-recovery", "plan-keep"],
    }));

  it.each(["superseded", "lost"] as const)(
    "keeps Keep blocked when Undo was %s before proof and a read fails",
    async (order) => {
      const h = withKeep();
      try {
        const { shown, finish, read } = await start(h);
        const answer = deferred<PlanRecord>();
        h.undo.mockReturnValueOnce(answer.promise);
        const undo = h.client.retryUndo();
        await until(() => h.undo.mock.calls.length === 1);
        if (order === "superseded") {
          shown.recovery!.revision++;
          h.client.setPlan(shown);
        }
        const pending = await read();
        if (order === "lost") {
          answer.reject(new Error("lost reply"));
          await expect(undo).rejects.toThrow("lost reply");
        }
        await finish(h.end("completed", 6));
        pending.reject(new Error("offline"));
        await pending.done;
        expect(h.client.getSnapshot().plan).toEqual(shown);
        expect(h.client.keepChangesReview()).toEqual({
          disabled: "keepBlockedActive",
        });
        if (order === "superseded") {
          answer.resolve(h.end("undone", 7));
          await undo;
          expect(h.client.getSnapshot().plan).toEqual(shown);
        }
      } finally {
        h.client.dispose();
      }
    },
  );

  it.each([
    "before proof",
    "while reading",
    "second retry",
    "lost before proof",
  ] as const)(
    "keeps the existing display after a lost Undo reply (%s)",
    async (order) => {
      const h = withKeep();
      try {
        const { shown, finish, read } = await start(h);
        const pending =
          order === "before proof" || order === "lost before proof"
            ? undefined
            : await read();
        const loseUndo = async () => {
          const answer = deferred<PlanRecord>();
          h.undo.mockReturnValueOnce(answer.promise);
          const calls = h.undo.mock.calls.length;
          const done = expect(h.client.retryUndo()).rejects.toThrow(
            "lost reply",
          );
          await until(() => h.undo.mock.calls.length > calls);
          return async () => {
            answer.reject(new Error("lost reply"));
            await done;
          };
        };
        if (pending) await finish();
        const lose = await loseUndo();
        const second = order === "second retry" ? await loseUndo() : undefined;
        if (order === "lost before proof") await lose();
        if (!pending) await finish();
        if (pending) {
          pending.reject(new Error("offline"));
          await pending.done;
        }
        if (order !== "lost before proof") await lose();
        await second?.();
        if (order === "lost before proof") {
          expect(h.client.getSnapshot().plan).toEqual(h.end("completed", 5));
          return;
        }
        expect(h.client.getSnapshot().plan).toEqual(shown);
        expect(h.client.keepChangesReview()).toEqual({
          disabled: "keepBlockedActive",
        });
        expect(h.intent).not.toHaveBeenCalled();
        h.read.mockResolvedValueOnce(h.end("undone", 6));
        await h.client.readPlan();
        expect(h.client.getSnapshot().plan?.state).toBe("undone");
      } finally {
        h.client.dispose();
      }
    },
  );
});

it("preserves a pending Undo response when newer proof arrives", async () => {
  const h = planObservations(true);
  const proof = pausedPlanProof(h);
  const result = h.end("completed", 5);
  const undoAnswer = deferred<PlanRecord>();
  const undoStarted = deferred<void>();
  h.undo.mockImplementationOnce(() => {
    undoStarted.resolve();
    return undoAnswer.promise;
  });
  try {
    await proof.stepStarted;
    await proof.open();
    const running = structuredClone(h.running);
    running.recovery!.revision++;
    h.client.setPlan(running);
    const undo = h.client.retryUndo();
    await undoStarted.promise;
    proof.proof.resolve(result);
    await proof.run;
    const duringUndo = h.client.getSnapshot().plan;
    const undone = h.end("undone", 6);
    undone.recovery!.phase = "completed";
    undoAnswer.resolve(undone);
    await undo;
    expect(h.client.getSnapshot().plan, "display after Undo").toEqual(undone);
    expect(duringUndo).toEqual(running);
    expect(h.reports()).toEqual([...h.runningReports(), h.notice(result)]);
  } finally {
    h.client.dispose();
  }
});

it.each([
  "other plan",
  "other displayed execution",
  "other result execution",
  "older result",
  "non-running display",
  "non-terminal result",
  "pending latest read",
  "retired visit",
  "stopped run",
] as const)("preserves the display after supersession by %s", async (order) => {
  const h = planObservations(true);
  const proof = pausedPlanProof(h);
  const result = h.end(
    order === "non-terminal result" ? "needs-attention" : "completed",
    5,
  );
  const running = structuredClone(h.running);
  running.recovery!.revision++;
  let visible = running;
  if (order === "other plan") {
    visible = {
      ...running,
      id: h.other.id,
      plan: { ...running.plan, id: h.other.id },
    };
  }
  if (order === "other displayed execution")
    visible.recovery!.executionId = "plan-a.e2";
  if (order === "other result execution")
    result.recovery!.executionId = visible.recovery!.executionId = "plan-a.e2";
  if (order === "older result") visible.recovery!.revision = 6;
  if (order === "non-running display") visible = h.end("needs-attention");
  try {
    await proof.stepStarted;
    await proof.open();
    h.client.setPlan(visible);
    expect(h.client.getSnapshot().plan).toEqual(visible);
    const nextAnswer = deferred<PlanRecord>();
    let nextRead: Promise<void> | undefined;
    if (order !== "retired visit" && order !== "stopped run") {
      const nextStarted = deferred<void>();
      h.read.mockImplementationOnce(() => {
        nextStarted.resolve();
        return nextAnswer.promise;
      });
      nextRead = h.client.readPlan(h.other.id);
      await nextStarted.promise;
    }
    if (order === "retired visit")
      await h.client.switchConversation("conversation-b");
    const stopAnswer = deferred<PlanIntentReply>();
    if (order === "stopped run") {
      const stopStarted = deferred<void>();
      h.intent.mockImplementationOnce(() => {
        stopStarted.resolve();
        return stopAnswer.promise;
      });
      h.client.stopPlan(visible.id);
      await stopStarted.promise;
    }
    proof.proof.resolve(result);
    if (order === "older result") {
      await flush(32);
      await h.time.advance(5000);
    }
    await proof.run;
    expect(h.client.getSnapshot().plan ?? null, "display after proof").toEqual(
      order === "retired visit" ? null : visible,
    );
    if (nextRead) {
      if (order === "pending latest read") nextAnswer.resolve(h.other);
      else nextAnswer.reject(new Error("offline"));
      await nextRead;
      expect(
        h.client.getSnapshot().plan,
        "display after latest reader",
      ).toEqual(order === "pending latest read" ? h.other : visible);
    }
    const reportsResult = ![
      "retired visit",
      "other result execution",
      "older result",
    ].includes(order);
    expect(h.reports()).toEqual([
      ...h.runningReports(),
      ...(reportsResult ? [h.notice(result)] : []),
    ]);
    expect(h.write).toHaveBeenCalledOnce();
  } finally {
    h.client.dispose();
  }
});

const planWriters = [
  "ordinary",
  "push B",
  "public read A",
  "both",
  "Undo",
  "leave and return",
] as const;
const resultStates = ["completed", "needs-attention"] as const;

it.each(
  [false, true].flatMap((protectedPlan) =>
    resultStates.map((state) => ({ protectedPlan, state })),
  ),
)(
  "leaves the reported $state callback sequence intact after Undo (recovery=$protectedPlan)",
  async ({ protectedPlan, state }) => {
    const h = planObservations(protectedPlan);
    const result = h.end(state);
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(result);
    try {
      await h.confirm();
      const expected = [...h.runningReports(), h.notice(result)];
      expect(h.reports()).toEqual(expected);
      await h.client.retryUndo();
      expect(h.undo).toHaveBeenCalledOnce();
      expect(h.client.getSnapshot().plan?.state).toBe("undone");
      expect(h.reports()).toEqual(expected);
    } finally {
      h.client.dispose();
    }
  },
);

const planObservationOrders = [false, true].flatMap((protectedPlan) =>
  planWriters.flatMap((writer) =>
    resultStates.map((state) => ({ protectedPlan, writer, state })),
  ),
);

it.each(planObservationOrders)(
  "reports runner results after $writer ($state, recovery=$protectedPlan)",
  async ({ protectedPlan, writer, state }) => {
    const h = planObservations(protectedPlan);
    const result = h.end(state);
    const pending = deferred<PlanRecord>();
    const readStarted = deferred<void>();
    const displayed = vi.fn<(id: string) => void>();
    h.client.on((event) => {
      if (event.type === "plan.state") displayed(event.planId);
    });
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockImplementationOnce(() => {
        readStarted.resolve();
        return pending.promise;
      });
    try {
      const run = h.confirm();
      await readStarted.promise;
      expect(h.reports()).toEqual(h.runningReports());
      const before = displayed.mock.calls.length;
      if (writer === "push B" || writer === "both") h.client.setPlan(h.other);
      if (writer === "public read A" || writer === "both") {
        h.read.mockResolvedValueOnce(result);
        await h.client.readPlan(h.running.id);
      }
      if (writer === "Undo") {
        h.client.setPlan(result);
        await h.client.retryUndo();
        expect(h.undo).toHaveBeenCalledOnce();
      }
      if (writer === "leave and return") {
        await h.client.switchConversation("conversation-b");
        await h.client.switchConversation("conversation-a");
      }
      expect(h.reports()).toEqual(h.runningReports());
      const after = displayed.mock.calls.length;
      pending.resolve(result);
      await run;
      await flush();
      if (writer === "leave and return") {
        expect(h.client.getSnapshot().plan).toBeFalsy();
      } else {
        const visible =
          writer === "push B"
            ? h.other
            : writer === "Undo"
              ? h.end("undone", 5)
              : result;
        expect(h.client.getSnapshot().plan).toMatchObject({
          id: visible.id,
          state: visible.state,
        });
        expect(displayed.mock.calls.length - after).toBe(
          writer === "ordinary" ? 1 : 0,
        );
      }
      if (writer === "ordinary") expect(after).toBe(before);
      expect(h.write).toHaveBeenCalledOnce();
      expect(h.send).toHaveBeenCalledOnce();
      expect(h.read).toHaveBeenCalledTimes(
        writer === "public read A" || writer === "both" ? 4 : 3,
      );
      expect(h.intent).not.toHaveBeenCalled();
      const reported =
        writer === "Undo" && protectedPlan ? h.end("undone", 5) : result;
      expect(h.reports(), "callback sequence").toEqual([
        ...h.runningReports(),
        ...(writer === "leave and return" ? [] : [h.notice(reported)]),
      ]);
    } finally {
      h.client.dispose();
    }
  },
);

it.each([false, true])(
  "reports an undisplayed result and a later adoption in order (recovery=%s)",
  async (protectedPlan) => {
    const h = planObservations(protectedPlan, true);
    const result = h.end();
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockImplementationOnce(async () => {
        h.client.setPlan(h.other);
        return result;
      })
      .mockResolvedValueOnce(result);
    try {
      await h.confirm();
      expect(h.read).toHaveBeenCalledTimes(4);
      expect(h.write).toHaveBeenCalledOnce();
      expect(h.client.getSnapshot().plan).toMatchObject({
        id: result.id,
        state: result.state,
      });
      expect(h.reports(), "callback sequence").toEqual([
        ...h.runningReports(),
        h.notice(result),
        h.notice(result),
      ]);
    } finally {
      h.client.dispose();
    }
  },
);

it.each([
  { writer: "push B", failure: "throw" },
  { writer: "push B", failure: "reject" },
  { writer: "public read A", failure: "throw" },
  { writer: "public read A", failure: "reject" },
  { writer: "push B", failure: "mutate" },
  { writer: "ordinary", failure: "throw" },
  { writer: "ordinary", failure: "reject" },
] as const)(
  "keeps host callback behavior when $writer and the callback attempts to $failure",
  async ({ writer, failure }) => {
    const h = planObservations(true);
    const result = h.end();
    const diagnostic = new Error("observer failed");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.callback.mockImplementation((record) => {
      if (record.state !== "completed") return;
      if (failure === "throw") throw diagnostic;
      if (failure === "reject") return Promise.reject(diagnostic);
      record.outcomes.length = 0;
    });
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockImplementationOnce(async () => {
        if (writer === "push B") h.client.setPlan(h.other);
        if (writer === "public read A") {
          h.read.mockResolvedValueOnce(result);
          await h.client.readPlan(result.id);
        }
        return result;
      })
      .mockResolvedValue(result);
    try {
      await h.confirm();
      const adoptedThrow = writer === "ordinary" && failure === "throw";
      expect(h.read).toHaveBeenCalledTimes(
        writer === "public read A" ? 4 : adoptedThrow ? 5 : 3,
      );
      expect(h.intent.mock.calls.map(([request]) => request.cause)).toEqual(
        adoptedThrow ? ["connection-lost"] : [],
      );
      expect(h.write).toHaveBeenCalledOnce();
      expect(h.client.getSnapshot().plan?.id).toBe(
        writer === "push B" ? h.other.id : result.id,
      );
      expect(result.outcomes).toHaveLength(1);
      expect(h.reports(), "callback sequence").toEqual([
        ...h.runningReports(),
        h.notice(result),
      ]);
      expect(
        log.mock.calls.filter(([, error]) => error === diagnostic),
      ).toEqual(
        failure === "mutate"
          ? []
          : [["Waypoint plans.onRecord failed", diagnostic]],
      );
    } finally {
      h.client.dispose();
      log.mockRestore();
    }
  },
);

it.each([false, true])(
  "deduplicates only protected reports that the runner could not adopt (recovery=%s)",
  async (protectedPlan) => {
    const h = planObservations(protectedPlan);
    const completed = { ...h.end(), outcomes: [] };
    const hiddenCompletion = async () => {
      if (h.other.recovery) h.other.recovery.revision++;
      h.client.setPlan(h.other);
      return completed;
    };
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockImplementationOnce(hiddenCompletion)
      .mockImplementationOnce(hiddenCompletion);
    try {
      await h.confirm();
      expect(h.read).toHaveBeenCalledTimes(4);
      expect(h.write).toHaveBeenCalledOnce();
      expect(h.intent).not.toHaveBeenCalled();
      expect(h.client.getSnapshot().plan?.id).toBe(h.other.id);
      expect(h.reports(), "callback sequence").toEqual([
        ...h.runningReports(),
        h.notice(completed),
        ...(protectedPlan ? [] : [h.notice(completed)]),
      ]);
    } finally {
      h.client.dispose();
    }
  },
);

it("reports hidden completions for consecutive accepted executions of the same plan", async () => {
  const h = planObservations(true);
  const first = h.end();
  const hiddenCompletion = (record: PlanRecord) => async () => {
    h.other.recovery!.revision++;
    h.client.setPlan(h.other);
    return record;
  };
  h.read
    .mockResolvedValueOnce(h.running)
    .mockResolvedValueOnce(h.running)
    .mockImplementationOnce(hiddenCompletion(first));
  try {
    await h.confirm();
    const firstRunning = h.notice(h.running);
    h.offer.confirmation = {
      ...h.offer.confirmation!,
      revision: 5,
      token: "second-offer",
    };
    h.offer.recovery = { ...h.offer.recovery!, revision: 5 };
    h.acceptance.executionId = "plan-a.e2";
    h.running.recovery = {
      ...h.running.recovery!,
      executionId: h.acceptance.executionId,
      revision: 6,
    };
    const second = h.end("completed", 7);
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockImplementationOnce(hiddenCompletion(second));
    await h.confirm();
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.write).toHaveBeenCalledTimes(2);
    expect(h.read).toHaveBeenCalledTimes(6);
    expect(h.intent).not.toHaveBeenCalled();
    expect(h.client.getSnapshot().plan?.id).toBe(h.other.id);
    expect(h.reports(), "callback sequence").toEqual([
      firstRunning,
      h.notice(first),
      h.notice(h.running),
      h.notice(second),
    ]);
  } finally {
    h.client.dispose();
  }
});

const stopObservations = [
  { cause: "user", reads: 5, writes: 1 },
  { cause: "step-failed", reads: 4, writes: 1 },
  { cause: "renewal-refused", reads: 3, writes: 0 },
  { cause: "step-up-failed", reads: 4, writes: 0 },
  { cause: "connection-lost", reads: 5, writes: 1 },
  { cause: "plan-changed", reads: 4, writes: 0 },
  { cause: "attribution-missing", reads: 14, writes: 1 },
] as const;

it.each(
  stopObservations.flatMap((entry) =>
    ["cancelled", "needs-attention", "completed"].map((state) => ({
      ...entry,
      state: state as "cancelled" | "needs-attention" | "completed",
    })),
  ),
)(
  "reports $state adopted by a $cause Stop before runner read-back",
  async ({ cause, state, reads, writes }) => {
    const h = planObservations(true);
    const result = h.end(state, cause === "plan-changed" ? 5 : 4);
    const diagnostic = new Error("host operation failed");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.intent.mockImplementation(async (request) => {
      h.read.mockResolvedValue(result);
      return {
        ...(samples.PlanIntentReply as PlanIntentReply),
        correlation: request.correlation,
      };
    });
    if (cause === "user")
      h.write.mockImplementationOnce(async () => {
        h.client.stopPlan(h.running.id);
        await h.client.checkIntentStatus(h.running.id);
      });
    if (cause === "step-failed") h.write.mockRejectedValueOnce(diagnostic);
    if (cause === "renewal-refused")
      h.heartbeat.mockRejectedValueOnce(diagnostic);
    if (cause === "step-up-failed") {
      const plan = h.running.plan;
      if (plan.kind !== "immediate" || plan.stage !== "final")
        throw new Error("expected final plan");
      plan.steps[0]!.stepUp = true;
      h.stepUp.mockResolvedValueOnce(null);
    }
    if (cause === "connection-lost")
      h.read
        .mockResolvedValueOnce(h.running)
        .mockResolvedValueOnce(h.running)
        .mockRejectedValueOnce(diagnostic);
    const changed = structuredClone(h.running);
    if (cause === "plan-changed") {
      if (changed.plan.kind !== "immediate" || changed.plan.stage !== "final")
        throw new Error("expected final plan");
      changed.plan.digest = "new-digest";
      changed.recovery!.revision++;
      h.read.mockResolvedValueOnce(h.running).mockResolvedValueOnce(changed);
    }
    try {
      const run = h.confirm();
      if (cause === "attribution-missing") await h.time.advance(5000);
      await run;
      expect(h.read).toHaveBeenCalledTimes(reads);
      expect(h.write).toHaveBeenCalledTimes(writes);
      expect(h.intent.mock.calls.map(([request]) => request.cause)).toEqual([
        cause,
      ]);
      expect(h.client.getSnapshot().plan?.state).toBe(state);
      expect(h.reports(), "callback sequence").toEqual([
        ...h.runningReports(),
        ...(cause === "plan-changed" ? [h.notice(changed)] : []),
        h.notice(result),
      ]);
    } finally {
      h.client.dispose();
      log.mockRestore();
    }
  },
);

it.each(["legacy Stop", "new offer", "replacement execution"] as const)(
  "keeps the ordinary read-back callback rules after %s",
  async (order) => {
    const h = planObservations(order !== "legacy Stop");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const cancelled = h.end("cancelled");
    if (order === "legacy Stop") {
      h.write.mockImplementationOnce(async () => {
        h.client.stopPlan(h.running.id);
        h.read.mockResolvedValue(cancelled);
      });
    } else if (order === "new offer") {
      h.write.mockRejectedValueOnce(new Error("step failed"));
      h.intent.mockImplementationOnce(async (request) => {
        const offer = structuredClone(h.offer);
        offer.confirmation = {
          ...offer.confirmation!,
          revision: 5,
          token: "reissued",
        };
        offer.recovery!.revision = 5;
        h.read
          .mockResolvedValueOnce(cancelled)
          .mockImplementationOnce(async () => {
            h.client.setPlan(offer);
            return cancelled;
          });
        return {
          ...(samples.PlanIntentReply as PlanIntentReply),
          correlation: request.correlation,
        };
      });
    } else {
      h.write.mockImplementationOnce(async () => {
        cancelled.recovery!.executionId = "plan-a.e2";
        h.client.setPlan(cancelled);
        h.read.mockResolvedValue(cancelled);
        throw new Error("step failed");
      });
    }
    try {
      await h.confirm();
      expect(h.write).toHaveBeenCalledOnce();
      expect(h.read).toHaveBeenCalledTimes(
        order === "replacement execution" ? 3 : 4,
      );
      expect(h.intent).toHaveBeenCalledTimes(order === "new offer" ? 1 : 0);
      expect(h.client.getSnapshot().plan?.state).toBe(
        order === "new offer" ? "awaiting-confirmation" : "cancelled",
      );
      expect(h.reports(), "callback sequence").toEqual([
        ...h.runningReports(),
        ...(order === "legacy Stop"
          ? [h.notice(cancelled), h.notice(cancelled)]
          : []),
      ]);
    } finally {
      h.client.dispose();
      log.mockRestore();
    }
  },
);

it.each([
  "legacy offer",
  "protected offer",
  "equal revision conflict",
  "read-only",
  "another plan",
] as const)("adds no callback for an unadopted %s", async (order) => {
  const h = planObservations(order !== "legacy offer");
  const candidate = h.end();
  h.read
    .mockResolvedValueOnce(h.running)
    .mockResolvedValueOnce(h.running)
    .mockImplementationOnce(async () => {
      h.client.setPlan(h.other);
      if (order === "legacy offer" || order === "protected offer") {
        const offer = {
          ...h.end("awaiting-confirmation"),
          confirmation: h.offer.confirmation,
        };
        if (offer.recovery) offer.recovery.phase = "initial-review";
        return offer;
      }
      if (order === "equal revision conflict")
        candidate.recovery!.revision = h.running.recovery!.revision;
      if (order === "read-only")
        candidate.recovery!.profile = "unknown-profile";
      if (order === "another plan")
        return {
          ...candidate,
          id: "plan-c",
          plan: { ...candidate.plan, id: "plan-c" },
          recovery: undefined,
        };
      return candidate;
    });
  try {
    await h.confirm();
    expect(h.write).toHaveBeenCalledOnce();
    expect(h.client.getSnapshot().plan?.id).toBe(h.other.id);
    expect(h.reports()).toEqual(h.runningReports());
    if (order === "equal revision conflict")
      expect(h.client.getSnapshot().problem).toMatchObject({
        code: "invalid-plan",
      });
  } finally {
    h.client.dispose();
  }
});

it.each(
  [false, true].flatMap((protectedPlan) =>
    (["running", "proposed"] as const).map((state) => ({
      protectedPlan,
      state,
    })),
  ),
)(
  "adds no callback for a hidden $state record (recovery=$protectedPlan)",
  async ({ protectedPlan, state }) => {
    const h = planObservations(protectedPlan);
    const hidden: PlanRecord = { ...h.end(state), outcomes: [] };
    const completed = h.end("completed", 5);
    h.read
      .mockResolvedValueOnce(h.running)
      .mockImplementationOnce(async () => {
        h.client.setPlan(h.other);
        return hidden;
      })
      .mockResolvedValueOnce(completed);
    try {
      await h.confirm();
      const continues = state === "running";
      expect(h.read).toHaveBeenCalledTimes(continues ? 3 : 2);
      expect(h.write).toHaveBeenCalledTimes(continues ? 1 : 0);
      expect(h.intent).not.toHaveBeenCalled();
      expect(h.client.getSnapshot().plan?.id).toBe(
        continues ? completed.id : h.other.id,
      );
      expect(h.reports(), "callback sequence").toEqual([
        h.notice(h.running),
        ...(continues ? [h.notice(completed)] : []),
      ]);
    } finally {
      h.client.dispose();
    }
  },
);

it.each([false, true])(
  "adds no callback once a refresh turns the conversation to form-fill (recovery=%s)",
  async (protectedPlan) => {
    const h = planObservations(protectedPlan);
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockImplementationOnce(async () => {
        const conversation =
          await h.load.getMockImplementation()!("conversation-a");
        h.load.mockResolvedValue({ ...conversation, mode: "form-fill" });
        await h.client.refresh();
        return h.end();
      });
    try {
      await h.confirm();
      expect(h.client.getSnapshot().conversation?.mode).toBe("form-fill");
      expect(h.read).toHaveBeenCalledTimes(3);
      expect(h.write).toHaveBeenCalledOnce();
      expect(h.intent).not.toHaveBeenCalled();
      expect(h.reports(), "callback sequence").toEqual(h.runningReports());
    } finally {
      h.client.dispose();
    }
  },
);

it("does not report a hidden cancellation without an execution id to a legacy run", async () => {
  const h = planObservations(false);
  const cancelled = h.end("cancelled");
  cancelled.recovery = {
    ...samples.RecoveryView,
    revision: 4,
    phase: "cancelled",
  };
  delete cancelled.recovery.executionId;
  h.read
    .mockResolvedValueOnce(h.running)
    .mockResolvedValueOnce(h.running)
    .mockImplementationOnce(async () => {
      h.client.setPlan(h.other);
      return cancelled;
    });
  try {
    await h.confirm();
    expect(h.read).toHaveBeenCalledTimes(3);
    expect(h.write).toHaveBeenCalledOnce();
    expect(h.client.getSnapshot().plan?.id).toBe(h.other.id);
    expect(h.reports(), "callback sequence").toEqual(h.runningReports());
  } finally {
    h.client.dispose();
  }
});

const arrivals = [
  "other content",
  "read-only",
  "newer completion",
  "dispose on conflict",
] as const;
it.each(arrivals)(
  "checks a result against a record that arrives just before its callback (%s)",
  async (arrival) => {
    // Keep A visible for a conflict during adoption. B would abort the read.
    const holdResult = async () => {
      const h = planObservations(true);
      const pending = deferred<PlanRecord>();
      const readStarted = deferred<void>();
      h.read
        .mockResolvedValueOnce(h.running)
        .mockResolvedValueOnce(h.running)
        .mockImplementationOnce(() => {
          readStarted.resolve();
          return pending.promise;
        });
      const run = h.confirm();
      await readStarted.promise;
      if (arrival !== "dispose on conflict") h.client.setPlan(h.other);
      return { ...h, run, pending };
    };
    const control = await holdResult();
    const h = await holdResult();
    try {
      // The control gives the last turn before the runner's callback, which
      // is after the read itself passed the gate.
      const before = control.callback.mock.calls.length;
      let turns = 0;
      control.pending.resolve(control.end());
      while (control.callback.mock.calls.length === before && turns < 100) {
        await Promise.resolve();
        turns++;
      }
      await control.run;
      expect(control.reports()).toEqual([
        ...control.runningReports(),
        control.notice(control.end()),
      ]);

      const stored =
        arrival === "other content" || arrival === "dispose on conflict"
          ? h.end("needs-attention")
          : h.end("completed", 5);
      if (arrival === "read-only") stored.recovery!.profile = "unknown-profile";
      if (arrival === "dispose on conflict") {
        h.client.on((event) => {
          if (event.type === "problem" && event.problemId === h.running.id) {
            // The newer record clears the conflict at the second gate.
            h.client.setPlan(h.end("completed", 5));
            h.client.dispose();
          }
        });
      }
      h.pending.resolve(h.end());
      for (let turn = 1; turn < turns; turn++) await Promise.resolve();
      h.client.setPlan(stored);
      if (arrival !== "dispose on conflict") {
        h.other.recovery!.revision++;
        h.client.setPlan(h.other);
      }
      expect(h.reports()).toEqual(h.runningReports());
      await h.run;

      expect(h.read).toHaveBeenCalledTimes(3);
      expect(h.write).toHaveBeenCalledOnce();
      // A read refused at the gate would have stopped the run.
      expect(h.intent).not.toHaveBeenCalled();
      if (arrival === "dispose on conflict")
        expect(h.client.getSnapshot().plan).toEqual(h.end("completed", 5));
      else expect(h.client.getSnapshot().plan?.id).toBe(h.other.id);
      expect(h.reports(), "callback sequence").toEqual([
        ...h.runningReports(),
        ...(arrival === "newer completion" ? [h.notice(stored)] : []),
      ]);
    } finally {
      control.client.dispose();
      h.client.dispose();
    }
  },
);

it("does not repeat a hidden result after an older record is adopted", async () => {
  const h = planObservations(true, true);
  const undone = h.end("undone", 7);
  undone.outcomes.push({ ...undone.outcomes[0]!, stepId: "step-b" });
  const running = h.end("running", 5);
  const hiddenUndone = async () => {
    h.other.recovery!.revision++;
    h.client.setPlan(h.other);
    return undone;
  };
  h.read
    .mockResolvedValueOnce(h.running)
    .mockResolvedValueOnce(h.running)
    .mockImplementationOnce(hiddenUndone)
    .mockResolvedValueOnce(running)
    .mockImplementationOnce(hiddenUndone);
  try {
    await h.confirm();
    expect(h.read).toHaveBeenCalledTimes(5);
    expect(h.write).toHaveBeenCalledTimes(2);
    expect(h.intent).not.toHaveBeenCalled();
    expect(h.client.getSnapshot().plan?.id).toBe(h.other.id);
    expect(h.reports(), "callback sequence").toEqual([
      ...h.runningReports(),
      h.notice(undone),
      h.notice(running),
    ]);
  } finally {
    h.client.dispose();
  }
});

it.each(["dispose", "leave"] as const)(
  "still reports an adopted result when a listener chooses to %s",
  async (action) => {
    const h = planObservations(true);
    const result = h.end();
    const order: string[] = [];
    let left: Promise<unknown> | undefined;
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(result);
    h.client.on((event) => {
      if (
        event.type !== "plan.state" ||
        h.client.getSnapshot().plan?.state !== "completed"
      )
        return;
      order.push("plan.state");
      if (action === "dispose") h.client.dispose();
      else left = h.client.switchConversation("conversation-b");
    });
    h.callback.mockImplementation((record) => {
      if (record.state === "completed") order.push("onRecord");
    });
    try {
      await h.confirm();
      await left;
      expect(order).toEqual(["plan.state", "onRecord"]);
      expect(h.reports()).toEqual([...h.runningReports(), h.notice(result)]);
    } finally {
      h.client.dispose();
    }
  },
);

it.each(["push B", "user Stop"] as const)(
  "reports one protected result when %s wins during a proof read",
  async (action) => {
    const h = planObservations(true);
    const pending = deferred<PlanRecord>();
    const result = h.end(action === "user Stop" ? "cancelled" : "completed");
    const proofStarted = vi.fn();
    h.read
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockResolvedValueOnce(h.running)
      .mockImplementationOnce(() => {
        proofStarted();
        return pending.promise;
      })
      .mockResolvedValue(result);
    try {
      const run = h.confirm();
      await h.time.advance(500);
      expect(proofStarted).toHaveBeenCalledOnce();
      expect(h.reports()).toEqual(h.runningReports());
      if (action === "user Stop") {
        h.client.stopPlan(h.running.id);
        await h.client.checkIntentStatus(h.running.id);
      } else h.client.setPlan(h.other);
      expect(h.reports()).toEqual(h.runningReports());
      pending.resolve(result);
      await run;
      expect(h.write).toHaveBeenCalledOnce();
      expect(h.read).toHaveBeenCalledTimes(action === "user Stop" ? 6 : 4);
      expect(h.intent.mock.calls.map(([request]) => request.cause)).toEqual(
        action === "user Stop" ? ["user"] : [],
      );
      expect(h.client.getSnapshot().plan?.id).toBe(
        action === "user Stop" ? result.id : h.other.id,
      );
      expect(h.reports(), "callback sequence").toEqual([
        ...h.runningReports(),
        h.notice(result),
      ]);
    } finally {
      h.client.dispose();
    }
  },
);

it("adopts completion after the first step without dispatching the second", async () => {
  const h = planObservations(true, true);
  const completed = h.end();
  h.read
    .mockResolvedValueOnce(h.running)
    .mockResolvedValueOnce(h.running)
    .mockResolvedValue(completed);
  try {
    await h.confirm();
    expect(h.write).toHaveBeenCalledOnce();
    expect(h.read).toHaveBeenCalledTimes(4);
    expect(h.reports()).toEqual([...h.runningReports(), h.notice(completed)]);
  } finally {
    h.client.dispose();
  }
});

it("reports an undisplayed newer result without preventing adoption of an older read-back", async () => {
  const h = planObservations(true);
  const readStarted = deferred<void>();
  const pendingRead = deferred<PlanRecord>();
  const stopStarted = deferred<IntentRequest>();
  const pendingStop = deferred<PlanIntentReply>();
  const undone = h.end("undone", 7);
  const completed = h.end("completed", 5);
  h.read
    .mockResolvedValueOnce(h.running)
    .mockResolvedValueOnce(h.running)
    .mockImplementationOnce(() => {
      readStarted.resolve();
      return pendingRead.promise;
    })
    .mockResolvedValue(completed);
  h.intent.mockImplementationOnce((request) => {
    stopStarted.resolve(request);
    return pendingStop.promise;
  });
  try {
    const run = h.confirm();
    await readStarted.promise;
    h.client.stopPlan(h.running.id);
    const stop = await stopStarted.promise;
    h.client.setPlan({
      ...h.running,
      recovery: { ...h.running.recovery!, revision: 4 },
    });
    pendingRead.resolve(undone);
    await run;
    expect(h.client.getSnapshot().plan).toMatchObject({
      state: "completed",
      recovery: { revision: 5 },
    });
    pendingStop.resolve({
      ...(samples.PlanIntentReply as PlanIntentReply),
      correlation: stop.correlation,
    });
    await h.client.checkIntentStatus(h.running.id);
    expect(h.write).toHaveBeenCalledOnce();
    expect(h.intent.mock.calls.map(([request]) => request.cause)).toEqual([
      "user",
    ]);
    expect(h.reports(), "callback sequence").toEqual([
      ...h.runningReports(),
      h.notice(undone),
      h.notice(completed),
    ]);
  } finally {
    h.client.dispose();
  }
});

it("lets an undisplayed result callback confirm the displayed plan", async () => {
  const h = planObservations(false);
  const completed = h.end();
  const runningB: PlanRecord = { ...h.other, state: "running" };
  const completedB: PlanRecord = {
    ...runningB,
    state: "completed",
    outcomes: completed.outcomes,
  };
  let next: Promise<void> | undefined;
  h.read
    .mockResolvedValueOnce(h.running)
    .mockResolvedValueOnce(h.running)
    .mockImplementationOnce(async () => {
      h.client.setPlan(h.other);
      return completed;
    })
    .mockResolvedValueOnce(runningB)
    .mockResolvedValueOnce(runningB)
    .mockResolvedValueOnce(completedB);
  h.callback.mockImplementation((record) => {
    if (record.id === completed.id && record.state === "completed")
      next = h.client.confirmPlan();
  });
  try {
    await h.confirm();
    expect(h.reports().slice(0, 3), "callback sequence").toEqual([
      ...h.runningReports(),
      h.notice(completed),
    ]);
    await next;
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.write).toHaveBeenCalledTimes(2);
    expect(h.read).toHaveBeenCalledTimes(6);
    expect(h.reports().slice(3)).toEqual([
      h.notice(runningB),
      h.notice(runningB),
      h.notice(completedB),
    ]);
    expect(h.client.getSnapshot().plan).toMatchObject({
      id: completedB.id,
      state: "completed",
    });
  } finally {
    h.client.dispose();
  }
});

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
    onRecord?: NonNullable<ClientConfig["plans"]>["onRecord"];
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
      onRecord: options.onRecord,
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

it.each([
  { failure: "throws", state: "running" },
  { failure: "returns no code", state: "running" },
  { failure: "returns no code", state: "completed" },
] as const)(
  "an accepted run leaves the $state execution read after a stream frame alone when step-up $failure",
  async ({ failure, state }) => {
    const prompted = deferred<void>();
    const code = deferred<string | null>();
    const onRecord = vi.fn<(record: PlanRecord) => void>();
    const h = interruptionClient({
      onRecord,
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
      newer.state = state;
      if (state === "completed") newer.recovery.phase = "completed";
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
      expect(h.observations.slice(start)).toEqual(["read"]);
      expect(h.intents).toEqual([]);
      expect(onRecord.mock.calls.map(([record]) => record.state)).toEqual([
        "running",
      ]);
      expect(h.client.getSnapshot().plan?.state).toBe(state);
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

  it("reports a hidden plan's completion without a step warning when the host callback throws", async () => {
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
    h.client.setPlan(h.other);
    h.onRecord.mockClear();
    const failure = new Error("host record failure");
    h.onRecord.mockImplementationOnce(() => {
      throw failure;
    });
    const diagnostic = vi.spyOn(console, "error").mockReturnValue(undefined);
    readBack.resolve({ ...h.running, state: "completed" });
    await done;
    expect(h.onRecord.mock.calls).toMatchObject([
      [{ id: h.running.id, state: "completed" }],
    ]);
    expect(diagnostic).toHaveBeenCalledWith(
      "Waypoint plans.onRecord failed",
      failure,
    );
    expect(h.client.getSnapshot()).toMatchObject({
      plan: { id: h.other.id, state: "awaiting-confirmation" },
      problem: null,
    });
    expect(h.problems).toEqual([]);
  });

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
