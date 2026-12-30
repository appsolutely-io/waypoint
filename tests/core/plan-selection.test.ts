import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createWaypointClient,
  type ClientConfig,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import type {
  FramePlanFinal,
  PlanIntentReply,
  PlanRecord,
  RecoveryView,
} from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { config, createManualClock, deferred, flush } from "../support/client";
import { atRevision, withRecovery } from "../support/host-plans";

const A = "plan-a";
const B = "plan-b";
const phases = {
  "awaiting-confirmation": "initial-review",
  running: "forward-active",
  completed: "completed",
  cancelled: "cancelled",
  "needs-attention": "readback",
  undone: "completed",
} as const;

function record(state: keyof typeof phases, id = A, revision = 6): PlanRecord {
  const plan = structuredClone(samples.PlanRecord) as PlanRecord;
  plan.id = id;
  plan.state = state;
  plan.recovery = {
    ...(structuredClone(samples.RecoveryView) as RecoveryView),
    phase: phases[state],
    revision,
  };
  if (state === "awaiting-confirmation") {
    plan.confirmation = {
      ...plan.confirmation!,
      planId: id,
      revision,
      expiresAt: new Date(600_000).toISOString(),
    };
  } else delete plan.confirmation;
  return plan;
}

const clients: WaypointClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
});

async function setup() {
  const time = createManualClock();
  const base = config();
  const { conversationId } = base;
  let receive: ((event: TransportEvent) => void) | undefined;
  let agreement = 0;
  const read = vi.fn<NonNullable<ClientConfig["plans"]>["read"]>();
  const retryUndo = vi.fn<(id: string) => Promise<PlanRecord>>();
  const resume = vi.fn<(id: string) => Promise<PlanRecord>>();
  const intent = vi.fn<
    NonNullable<NonNullable<ClientConfig["plans"]>["intent"]>
  >(async (request) => ({
    ...(samples.PlanIntentReply as PlanIntentReply),
    planId: request.planId,
    correlation: request.correlation,
    capturedRound: request.capturedRound,
    effectiveRound: request.capturedRound,
    slotVersion: request.expectedSlotVersion + 1,
  }));
  const send = vi.fn(base.transport.send);
  const request = vi.fn<NonNullable<ClientConfig["plans"]>["request"]>();
  const onRecord = vi.fn();
  const storage = {
    get: () => null,
    set: vi.fn(),
    remove: vi.fn(),
    compareAndSet: vi.fn(() => true),
  };
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: time.clock },
    storage,
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities: ["plans", "plan-recovery"],
        agreementId: `agreement-${++agreement}`,
      }),
      send,
      subscribe: (_id, listener) => {
        receive = listener;
        return () => {};
      },
    },
    plans: {
      read,
      heartbeat: async () => {},
      request,
      resume,
      retryUndo,
      intent,
      onRecord,
    },
  });
  clients.push(client);
  await client.ready;
  return {
    client,
    display: () => client.getSnapshot().plan,
    revisit: () => client.switchConversation(conversationId),
    frame: (plan: PlanRecord) =>
      receive!({
        type: "frame",
        frame: {
          type: "plan.final",
          protocol: "1.0",
          sequence: 1,
          messageId: "message-a",
          plan: {
            ...(samples.FramePlanFinal as FramePlanFinal).plan,
            id: plan.id,
          },
        },
      }),
    open: (answer: PlanRecord) => {
      read.mockResolvedValueOnce(answer);
      return client.readPlan(A);
    },
    read,
    send,
    intent,
    resume,
    retryUndo,
    onRecord,
    request,
    storage,
  };
}

describe("opening a previously seen protected plan", () => {
  describe.each([
    "running",
    "completed",
    "cancelled",
    "needs-attention",
  ] as const)("when the client last saw it %s", (state) => {
    it.each(["identical", "older"] as const)(
      "shows the held record on a %s answer without adopting it",
      async (answer) => {
        const h = await setup();
        const a = record(state);
        h.client.setPlan(a);
        const original = h.display();
        h.client.setPlan(record("completed", B));
        await flush();
        const events = vi.fn();
        const shownPlans: (PlanRecord | null)[] = [h.display()];
        h.client.on(events);
        h.client.subscribe(() => {
          const shown = h.display();
          if (shown !== shownPlans.at(-1)) shownPlans.push(shown);
        });
        const writes = [
          h.storage.set,
          h.storage.remove,
          h.storage.compareAndSet,
        ];
        for (const write of writes) write.mockClear();
        const returned =
          answer === "identical"
            ? structuredClone(a)
            : record("awaiting-confirmation", A, 5);
        await h.open(returned);
        expect(h.display(), "reopened the held record").toEqual(a);
        expect(h.display()).not.toBe(original);
        expect(h.display()).not.toBe(returned);
        expect(shownPlans.map((plan) => plan?.id)).toEqual([B, A]);
        expect(events).not.toHaveBeenCalled();
        expect(h.onRecord).not.toHaveBeenCalled();
        expect(h.send).not.toHaveBeenCalled();
        expect(h.intent).not.toHaveBeenCalled();
        expect(h.request).not.toHaveBeenCalled();
        for (const write of writes) expect(write).not.toHaveBeenCalled();
        const shown = h.display();
        await h.open(a);
        expect(h.display()).toBe(shown);
        expect(shownPlans.map((plan) => plan?.id)).toEqual([B, A]);
      },
    );
  });

  it("keeps edits to the displayed copy out of the held record", async () => {
    const h = await setup();
    const a = record("running");
    const b = record("completed", B);
    h.client.setPlan(a);
    h.client.setPlan(b);
    await h.open(a);
    const shown = h.display();
    expect(shown).toEqual(a);
    shown!.recovery!.phase = "readback";
    h.client.setPlan(atRevision(b, 7));
    await h.open(a);
    expect(h.display(), "reopening restores the unedited held record").toEqual(
      a,
    );
    expect(h.client.getSnapshot().problem).toBeNull();
  });

  it.each(["identical", "older"] as const)(
    "fills an empty panel on a new visit with a %s answer",
    async (answer) => {
      const h = await setup();
      const a = record("running");
      h.client.setPlan(a);
      await h.revisit();
      expect(h.display()).toBeNull();
      await h.open(answer === "identical" ? a : atRevision(a, 5));
      expect(h.display(), "reopened on the new visit").toEqual(a);
    },
  );

  it.each([
    ["Confirm", "awaiting-confirmation"],
    ["Stop", "running"],
    ["Resume", "needs-attention"],
    ["Undo", "completed"],
  ] as const)(
    "%s acts on the reviewed copy as when the plan stays visible",
    async (action, state) => {
      const a = record(state);
      const exercise = async (returning: boolean) => {
        const h = await setup();
        h.client.setPlan(a);
        if (returning) {
          h.client.setPlan(record("completed", B));
          await h.open(a);
          expect(h.display(), "showed the plan before the press").toEqual(a);
        }
        if (action === "Confirm") {
          await h.client.confirmPlan();
          expect(h.send).toHaveBeenCalledOnce();
          expect(h.send.mock.calls[0]?.[0]).toEqual(
            expect.objectContaining({
              kind: "confirm",
              planId: A,
              confirmationToken: a.confirmation!.token,
            }),
          );
        } else if (action === "Stop") {
          h.read.mockResolvedValue(record("cancelled", A, 7));
          h.client.stopPlan();
          await h.client.checkIntentStatus(A);
          await flush();
          expect(h.intent).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ kind: "stop", planId: A }),
          );
          expect(h.display()?.state).toBe("cancelled");
        } else if (action === "Resume") {
          h.resume.mockResolvedValue(record("running", A, 7));
          await h.client.resumePlan();
          expect(h.resume).toHaveBeenCalledExactlyOnceWith(A);
          expect(h.client.getSnapshot().problem).toMatchObject({
            code: "plan-changed",
            id: A,
          });
        } else {
          h.retryUndo.mockResolvedValue(record("undone", A, 7));
          await h.client.retryUndo();
          expect(h.retryUndo).toHaveBeenCalledExactlyOnceWith(A);
          expect(h.display()?.state).toBe("undone");
        }
        return h.display();
      };
      const stayed = await exercise(false);
      expect(await exercise(true)).toEqual(stayed);
    },
  );

  it("keeps an already sent Confirm on Return but starts a new reply on a new visit", async () => {
    const h = await setup();
    const a = record("awaiting-confirmation");
    h.client.setPlan(a);
    const sent = deferred<void>();
    const answer = deferred<Awaited<ReturnType<typeof h.send>>>();
    h.send.mockImplementationOnce(() => {
      sent.resolve();
      return answer.promise;
    });
    const first = h.client.confirmPlan();
    await sent.promise;
    h.client.setPlan(record("completed", B));
    await h.open(a);
    expect(h.display(), "showed the confirmation again").toEqual(a);
    const joined = h.client.confirmPlan();
    await flush();
    expect(h.send).toHaveBeenCalledOnce();
    await h.revisit();
    await h.open(a);
    expect(h.display()).toEqual(a);
    await h.client.confirmPlan();
    expect(h.send).toHaveBeenCalledTimes(2);
    const [before, after] = h.send.mock.calls.map(([reply]) => reply);
    expect(after).toMatchObject({
      kind: "confirm",
      planId: A,
      confirmationToken: a.confirmation!.token,
    });
    expect(after!.clientReplyId).not.toBe(before!.clientReplyId);
    answer.resolve({ id: before!.clientReplyId });
    await Promise.all([first, joined]);
  });

  it("shows a stopped plan again without lifting the local Stop", async () => {
    const h = await setup();
    const a = record("running");
    h.client.setPlan(a);
    const outstanding = deferred<PlanIntentReply>();
    h.intent.mockImplementationOnce(() => outstanding.promise);
    h.client.stopPlan();
    await flush();
    expect(h.intent).toHaveBeenCalledOnce();
    await h.revisit();
    await h.open(a);
    expect(h.display(), "reopened the stopped plan").toEqual(a);
    await h.client.resumePlan();
    expect(h.resume).not.toHaveBeenCalled();
    expect(h.client.getSnapshot().problem).toMatchObject({
      code: "stopped",
      id: A,
    });
    h.read.mockResolvedValue(record("cancelled", A, 7));
    h.client.stopPlan();
    await h.client.checkIntentStatus(A);
    expect(h.intent).toHaveBeenCalledTimes(2);
    outstanding.resolve(samples.PlanIntentReply as PlanIntentReply);
  });

  it("leaves a pending Undo alive; its reply can replace the copy and retire an Undo on it", async () => {
    const h = await setup();
    const a = record("completed");
    h.client.setPlan(a);
    h.client.setPlan(record("completed", B));
    const other = deferred<PlanRecord>();
    const opened = deferred<PlanRecord>();
    h.retryUndo
      .mockReturnValueOnce(other.promise)
      .mockReturnValueOnce(opened.promise);
    const undoB = h.client.retryUndo();
    await flush();
    expect(h.retryUndo).toHaveBeenCalledWith(B);
    await h.open(a);
    expect(h.display(), "showed the copy before the pending answer").toEqual(a);
    const undoA = h.client.retryUndo();
    await flush();
    expect(h.retryUndo).toHaveBeenLastCalledWith(A);
    const b = record("undone", B, 7);
    other.resolve(b);
    await undoB;
    expect(h.display()).toEqual(b);
    opened.resolve(record("undone", A, 7));
    await undoA;
    expect(h.display()).toEqual(b);
    await h.open(record("undone", A, 7));
    expect(h.display()?.state).toBe("undone");
  });

  it("does not restore an Undo retired before opening the plan again", async () => {
    const h = await setup();
    const a = record("completed");
    h.client.setPlan(a);
    const pending = deferred<PlanRecord>();
    h.retryUndo.mockReturnValueOnce(pending.promise);
    const undo = h.client.retryUndo();
    await flush();
    expect(h.retryUndo).toHaveBeenCalledWith(A);
    h.client.setPlan(record("completed", B));
    await h.open(a);
    expect(
      h.display(),
      "showed the copy while the retired answer was pending",
    ).toEqual(a);
    pending.resolve(record("undone", A, 7));
    await undo;
    expect(h.display()).toEqual(a);
  });

  it("reopens the stored review after Resume needs new confirmation, but refuses the original same-revision result", async () => {
    const h = await setup();
    h.client.setPlan(record("needs-attention"));
    await h.revisit();
    await h.open(record("needs-attention"));
    expect(h.display()?.id, "showed the plan before Resume").toBe(A);
    const running = record("running", A, 7);
    h.resume.mockResolvedValue(running);
    await h.client.resumePlan();
    const review = h.display();
    expect(review?.state).toBe("awaiting-confirmation");
    expect(h.client.getSnapshot().problem?.code).toBe("plan-changed");
    h.client.setPlan(record("completed", B));
    await h.open(running);
    expect(h.display()?.id).toBe(B);
    expect(h.client.getSnapshot().problem?.code).toBe("invalid-plan");
    await h.open(structuredClone(review!));
    expect(h.display()).toEqual(review);
  });

  it.each(["Confirm", "Undo", "Resume"] as const)(
    "a %s pressed as the open answer arrives follows the same dispatch rules as a newer plan",
    async (action) => {
      const state =
        action === "Confirm"
          ? "awaiting-confirmation"
          : action === "Undo"
            ? "completed"
            : "needs-attention";
      const exercise = async (revision: number) => {
        const h = await setup();
        const a = record(state);
        const b = record(state, B);
        h.client.setPlan(a);
        h.client.setPlan(b);
        h.retryUndo.mockResolvedValue(b);
        h.resume.mockResolvedValue(a);
        await h.open(b);
        const pending = deferred<PlanRecord>();
        const started = deferred<void>();
        h.read.mockImplementationOnce(() => {
          started.resolve();
          return pending.promise;
        });
        const open = h.client.readPlan(A);
        await started.promise;
        pending.resolve(
          revision === a.recovery!.revision ? a : atRevision(a, revision),
        );
        await Promise.resolve();
        expect(h.display()?.id).toBe(B);
        const press =
          action === "Confirm"
            ? h.client.confirmPlan()
            : action === "Undo"
              ? h.client.retryUndo()
              : h.client.resumePlan();
        await open;
        expect(
          h.display()?.id,
          "showed the requested plan before dispatch",
        ).toBe(A);
        await press;
        return {
          sent: h.send.mock.calls.length,
          undo: h.retryUndo.mock.calls,
          resume: h.resume.mock.calls,
        };
      };
      const adopted = await exercise(7);
      expect(adopted).toEqual({
        sent: 0,
        undo: [],
        resume: action === "Resume" ? [[A]] : [],
      });
      expect(await exercise(6)).toEqual(adopted);
    },
  );

  it("keeps the Stop overlay for the plan the host is still answering", async () => {
    const h = await setup();
    const a = record("running");
    const pending = deferred<PlanIntentReply>();
    h.client.setPlan(a);
    h.intent.mockReturnValueOnce(pending.promise);
    h.client.stopPlan();
    await flush();
    const overlay = h.client.getSnapshot().intentOverlays[A];
    expect(overlay?.delivery).toBe("sending");
    h.client.setPlan(record("completed", B));
    await h.open(a);
    expect(h.display(), "showed the plan with its pending Stop").toEqual(a);
    expect(h.client.getSnapshot().intentOverlays[A]).toEqual(overlay);
  });

  it("rereads the displayed copy on a subsequent agreement renewal", async () => {
    const h = await setup();
    const a = record("running");
    h.client.setPlan(a);
    await h.revisit();
    await h.open(a);
    expect(h.display(), "showed the copy before renewal").toEqual(a);
    h.read.mockRejectedValueOnce({
      code: "agreement-expired",
      id: "agreement",
    });
    h.read.mockResolvedValue(a);
    await h.client.readPlan(B);
    await flush();
    expect(h.read.mock.calls.map(([id]) => id)).toEqual([A, B, A]);
    expect(h.display()).toEqual(a);
  });
});

describe("reads outside the reopen case", () => {
  it("adopts a newer record and publishes its normal plan event", async () => {
    const h = await setup();
    h.client.setPlan(record("running"));
    h.client.setPlan(record("completed", B));
    const events = vi.fn();
    h.client.on(events);
    const newer = record("completed", A, 7);
    await h.open(newer);
    expect(h.display()).toEqual(newer);
    expect(events).toHaveBeenCalledExactlyOnceWith({
      type: "plan.state",
      planId: A,
    });
  });

  it("refreshes the plan shown at the call without reopening it after another plan appears", async () => {
    const h = await setup();
    const a = record("completed");
    const b = record("completed", B);
    h.client.setPlan(a);
    h.client.setPlan(b);
    const pending = deferred<PlanRecord>();
    const started = deferred<void>();
    h.read.mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const refresh = h.client.readPlan();
    const newer = atRevision(a, 7);
    h.client.setPlan(newer);
    await started.promise;
    expect(h.read.mock.calls.map(([id]) => id)).toEqual([B]);
    pending.resolve(b);
    await refresh;
    expect(
      h.display(),
      "an id-less refresh must not reopen its target",
    ).toEqual(newer);
  });

  it.each([
    "no id",
    "push",
    "frame",
    "error",
    "superseded",
    "wrong id",
  ] as const)("does not reopen a held record from %s", async (source) => {
    const h = await setup();
    const a = record("running");
    const b = record("completed", B);
    h.client.setPlan(a);
    h.client.setPlan(b);
    if (source === "no id") {
      h.read.mockResolvedValue(a);
      await h.client.readPlan();
      expect(h.read.mock.calls.map(([id]) => id)).toEqual([B]);
    } else if (source === "push") {
      h.client.setPlan(a);
    } else if (source === "frame") {
      h.read.mockResolvedValue(a);
      h.frame(a);
      await flush();
      expect(h.read.mock.calls.map(([id]) => id)).toEqual([A]);
    } else if (source === "error") {
      h.read.mockRejectedValueOnce({ code: "unavailable", id: "plan-read" });
      await h.client.readPlan(A);
      expect(h.client.getSnapshot().problem?.code).toBe("unavailable");
    } else if (source === "superseded") {
      const pending = deferred<PlanRecord>();
      const started = deferred<void>();
      h.read.mockImplementationOnce(() => {
        started.resolve();
        return pending.promise;
      });
      const first = h.client.readPlan(A);
      await started.promise;
      h.read.mockResolvedValueOnce(b);
      await h.client.readPlan(B);
      pending.resolve(a);
      await first;
    } else {
      h.read.mockResolvedValueOnce(a);
      await h.client.readPlan("another-plan");
    }
    expect(h.display()).toEqual(b);
  });

  it.each([
    { phase: "readback" },
    { generation: "other-generation" },
    { conversationId: "other-conversation" },
  ])("keeps the shown plan on a gate error (%o)", async (mismatch) => {
    const h = await setup();
    const a = record("running");
    const b = record("completed", B);
    h.client.setPlan(a);
    h.client.setPlan(b);
    await h.open(withRecovery(a, mismatch));
    expect(h.display()).toEqual(b);
    expect(h.client.getSnapshot().problem).toMatchObject({
      code: "invalid-plan",
      id: A,
    });
  });

  it("does not reopen from a runner read of the held record", async () => {
    const h = await setup();
    const a = record("awaiting-confirmation");
    const running = record("running", A, 7);
    const b = record("completed", B);
    h.client.setPlan(a);
    h.send.mockImplementation(async (reply) => ({
      id: reply.clientReplyId,
      acceptance: samples.ExecutionAcceptance,
    }));
    h.read.mockResolvedValue(running);
    h.request.mockImplementation(async () => h.client.setPlan(b));
    const run = h.client.confirmPlan();
    await flush();
    expect(h.request).toHaveBeenCalledOnce();
    expect(h.read.mock.calls.map(([id]) => id)).toEqual([A, A, A]);
    expect(h.display()).toEqual(b);
    h.client.dispose();
    await run;
  });

  it("keeps the existing adoption behavior for a legacy answer", async () => {
    const h = await setup();
    const a = record("running");
    delete a.recovery;
    h.client.setPlan(a);
    h.client.setPlan(record("completed", B));
    const events = vi.fn();
    h.client.on(events);
    await h.open(a);
    expect(h.display()).toEqual(a);
    expect(events).toHaveBeenCalledExactlyOnceWith({
      type: "plan.state",
      planId: A,
    });
  });
});
