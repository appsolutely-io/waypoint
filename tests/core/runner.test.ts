import { it, expect, onTestFinished, vi } from "vitest";
import {
  createPlanRunner,
  canTransition,
  PlanReadRefused,
} from "../../src/core/runner";
import type {
  PlanRecord,
  CanonicalRequest,
  ExecutionAcceptance,
} from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { reorder } from "../support/reorder";
import { createManualClock, deferred, flush } from "../support/client";
const plan = () => structuredClone(samples.PlanRecord) as PlanRecord;
it("sends canonical bytes, ephemeral code and verified outcome; refuses duplicate starts", async () => {
  const record = plan();
  const requests: unknown[] = [];
  const runner = createPlanRunner({
    read: async () => record,
    heartbeat: async () => {},
    stop: async () => record,
    stepUp: async () => "ephemeral",
    request: async (request, context) => {
      requests.push([request, context]);
      record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
      record.state = "completed";
    },
  });
  await Promise.all([
    runner.run("plan-a", "plan-digest"),
    runner.run("plan-a", "plan-digest"),
  ]);
  expect(requests).toHaveLength(1);
  expect((requests[0] as [CanonicalRequest])[0].body).toBe('{"title":"After"}');
  expect(JSON.stringify(record)).not.toContain("ephemeral");
});
it("Stop drains an in-flight write, dispatches nothing more and never asks for an undo", async () => {
  const record = plan();
  const sent: string[] = [];
  let stops = 0;
  let reads = 0;
  let release: () => void = () => {};
  let entered: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const runner = createPlanRunner({
    read: async () => {
      reads++;
      return record;
    },
    heartbeat: async () => {},
    stop: async () => {
      stops++;
      return record;
    },
    request: async (_request, context) => {
      sent.push(context.planId);
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
  });
  const running = runner.run("plan-a", "plan-digest");
  await started;
  runner.stop();
  const readsBefore = reads;
  release();
  await running;
  expect(sent).toEqual(["plan-a"]);
  expect(stops).toBe(0);
  // Facts are read again after stopping.
  expect(reads).toBeGreaterThan(readsBefore);
});
for (const [refusal, cause] of [
  ["412", "attribution-missing"],
  ["cancel", "step-up-failed"],
  ["empty-code", "step-up-failed"],
  ["mismatch", "attribution-missing"],
  ["throw", "step-failed"],
] as const)
  it(`failure ${refusal} never retries, asks for no undo and reports ${cause}`, async () => {
    const record = plan();
    const cancelled = refusal === "cancel" || refusal === "empty-code";
    if (cancelled && record.plan.kind === "immediate")
      record.plan.steps[0]!.stepUp = true;
    let writes = 0;
    let stops = 0;
    const causes: string[] = [];
    const time = createManualClock();
    let readsAfterInterrupt = 0;
    let interrupted = false;
    const runner = createPlanRunner({
      clock: time.clock,
      read: async () => {
        if (interrupted) readsAfterInterrupt++;
        return record;
      },
      heartbeat: async () => {},
      stepUp: async () => (refusal === "empty-code" ? "" : null),
      stop: async () => {
        stops++;
        return record;
      },
      interrupted: async (_id, reason) => {
        causes.push(reason);
        interrupted = true;
      },
      request: async () => {
        writes++;
        if (refusal === "throw") throw new Error("refused");
        record.outcomes = [
          {
            stepId: "step-a",
            status: refusal === "412" ? 412 : 200,
            attributed: false,
          },
        ];
      },
    });
    const running = runner.run("plan-a", "plan-digest");
    await time.advance(5000);
    await running;
    expect(writes).toBe(cancelled ? 0 : 1);
    expect(stops).toBe(0);
    expect(causes).toEqual([cause]);
    // Every step is read after the Stop intent was submitted.
    expect(readsAfterInterrupt).toBeGreaterThan(0);
  });
it("timed plans execute nothing and only valid transitions are offered", async () => {
  const record = plan();
  record.plan = samples.TimedPlan as PlanRecord["plan"];
  let writes = 0;
  const runner = createPlanRunner({
    read: async () => record,
    heartbeat: async () => {},
    stop: async () => record,
    request: async () => {
      writes++;
    },
  });
  await runner.run("plan-a", "plan-digest");
  expect(writes).toBe(0);
  expect(canTransition("completed", "undoing")).toBe(true);
  expect(canTransition("undone", "running")).toBe(false);
  expect(canTransition("needs-attention", "running")).toBe(true);
});
it("cleans heartbeat timers after a failure", async () => {
  const record = plan();
  let next = 0;
  const timers = new Set<unknown>();
  const runner = createPlanRunner({
    clock: {
      now: () => 0,
      setTimeout: () => {
        const id = ++next;
        timers.add(id);
        return id;
      },
      clearTimeout: (id) => {
        timers.delete(id);
      },
    },
    read: async () => record,
    heartbeat: async () => {},
    request: async () => {
      throw new Error("refused");
    },
  });
  await runner.run("plan-a", "plan-digest");
  expect(timers.size).toBe(0);
});
it("an accepted execution's id and fence travel with every step and renewal", async () => {
  const record = plan();
  const headers: Record<string, string>[] = [];
  const renewals: unknown[] = [];
  const runner = createPlanRunner({
    read: async () => record,
    heartbeat: async (_id, acceptance) => {
      renewals.push(acceptance);
    },
    request: async (_request, context) => {
      headers.push(context.headers);
      record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
      record.state = "completed";
    },
  });
  const acceptance = { planId: "plan-a", executionId: "plan-a.e1", fence: 3 };
  await runner.run("plan-a", "plan-digest", acceptance);
  expect(headers[0]).toMatchObject({
    "Waypoint-Execution": "plan-a.e1",
    "Waypoint-Fence": "3",
  });
  expect(renewals[0]).toEqual(acceptance);
});
it("a shared mutable server response cannot change the confirmed request snapshot", async () => {
  const record = plan();
  let reads = 0;
  let writes = 0;
  const runner = createPlanRunner({
    read: async () => {
      if (
        ++reads === 2 &&
        record.plan.kind === "immediate" &&
        record.plan.stage === "final"
      )
        record.plan.steps[0]!.request!.body =
          '{"title":"Changed after confirmation"}';
      return record;
    },
    heartbeat: async () => {},
    stop: async () => record,
    request: async () => {
      writes++;
    },
  });
  await expect(runner.run("plan-a", "plan-digest")).rejects.toThrow(
    "invalid-plan",
  );
  expect(writes).toBe(0);
});
it("rejects delete requests at the runtime boundary even when an adapter violates its type", async () => {
  const record = plan();
  if (record.plan.kind === "immediate" && record.plan.stage === "final")
    record.plan.steps[0]!.request!.method = "DELETE" as never;
  let writes = 0;
  const runner = createPlanRunner({
    read: async () => record,
    heartbeat: async () => {},
    stop: async () => record,
    request: async () => {
      writes++;
    },
  });
  await expect(runner.run("plan-a", "plan-digest")).rejects.toThrow(
    "invalid-plan",
  );
  expect(writes).toBe(0);
});
for (const interruption of ["stop", "dispose", "state"] as const)
  it(`rechecks permission to write after a step-up wait: ${interruption}`, async () => {
    const record = plan();
    if (record.plan.kind === "immediate") record.plan.steps[0]!.stepUp = true;
    let entered!: () => void;
    let release!: (code: string) => void;
    const prompt = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let writes = 0;
    let stops = 0;
    const runner = createPlanRunner({
      read: async () => record,
      heartbeat: async () => {},
      stepUp: () => {
        entered();
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      },
      stop: async () => {
        stops++;
        record.state = "needs-attention";
        return record;
      },
      request: async () => {
        writes++;
        record.state = "completed";
        record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
      },
    });
    const running = runner.run("plan-a", "plan-digest");
    await prompt;
    if (interruption === "stop") runner.stop();
    else if (interruption === "dispose") runner.dispose();
    else record.state = "cancelled";
    release("ephemeral");
    await running;
    expect(writes).toBe(0);
    // A stopped run never asks the host to stop or undo.
    expect(stops).toBe(0);
  });
for (const interruption of ["stop", "dispose"] as const)
  it(`checks cancellation after a pre-write state read: ${interruption}`, async () => {
    const record = plan();
    let reads = 0;
    let entered!: () => void;
    let release!: (value: PlanRecord) => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let writes = 0;
    let stops = 0;
    const runner = createPlanRunner({
      read: async () => {
        if (++reads === 2) {
          entered();
          return new Promise<PlanRecord>((resolve) => {
            release = resolve;
          });
        }
        return record;
      },
      heartbeat: async () => {},
      stop: async () => {
        stops++;
        record.state = "needs-attention";
        return record;
      },
      request: async () => {
        writes++;
        record.state = "completed";
        record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
      },
    });
    const running = runner.run("plan-a", "plan-digest");
    await waiting;
    if (interruption === "stop") runner.stop();
    else runner.dispose();
    release(record);
    await running;
    expect(writes).toBe(0);
    // A stopped run never asks the host to stop or undo.
    expect(stops).toBe(0);
  });
it("a stop recorded before run prevents writes", async () => {
  const record = plan();
  let writes = 0;
  const runner = createPlanRunner({
    read: async () => record,
    heartbeat: async () => {},
    stop: async () => record,
    request: async () => {
      writes++;
    },
  });
  runner.stop("plan-a");
  await runner.run("plan-a", "plan-digest");
  expect(writes).toBe(0);
});
it("starting a different plan while active refuses instead of sharing its promise", async () => {
  const record = plan();
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const runner = createPlanRunner({
    read: async () => record,
    heartbeat: async () => {},
    stop: async () => record,
    request: async () => {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      record.state = "completed";
      record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
    },
  });
  const active = runner.run("plan-a", "plan-digest");
  await started;
  try {
    const other = runner.run("plan-b", "plan-digest");
    expect(other).not.toBe(active);
    await expect(other).rejects.toThrow("active-plan");
  } finally {
    release();
    await active;
  }
});
it("a step request read again with its keys in another order is the same request, written byte for byte", async () => {
  const record = plan();
  const reordered = plan();
  if (reordered.plan.kind === "immediate" && reordered.plan.stage === "final")
    reordered.plan.steps[0]!.request = reorder(
      reordered.plan.steps[0]!.request!,
    );
  expect(
    JSON.stringify(
      (reordered.plan as { steps: { request: unknown }[] }).steps[0]!.request,
    ),
  ).not.toBe(
    JSON.stringify(
      (record.plan as { steps: { request: unknown }[] }).steps[0]!.request,
    ),
  );
  let reads = 0;
  let stops = 0;
  const written: CanonicalRequest[] = [];
  const runner = createPlanRunner({
    read: async () => (++reads === 1 ? record : reordered),
    heartbeat: async () => {},
    stop: async () => {
      stops++;
      return record;
    },
    request: async (request) => {
      written.push(request);
      record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
      record.state = "completed";
      reordered.outcomes = record.outcomes;
      reordered.state = "completed";
    },
  });
  await runner.run("plan-a", "plan-digest");
  expect(written).toHaveLength(1);
  expect(written[0]!.body).toBe('{"title":"After"}');
  expect(stops).toBe(0);
});
it("refuses a server plan whose digest differs from the confirmed digest", async () => {
  const record = plan();
  let writes = 0;
  const runner = createPlanRunner({
    read: async () => record,
    heartbeat: async () => {},
    stop: async () => record,
    request: async () => {
      writes++;
    },
  });
  await expect(runner.run("plan-a", "different-digest")).rejects.toThrow(
    "invalid-plan",
  );
  expect(writes).toBe(0);
});
it("a successful resumed outcome supersedes a failed earlier attempt", async () => {
  const record = plan();
  record.outcomes = [{ stepId: "step-a", status: 412, attributed: false }];
  let stops = 0;
  let writes = 0;
  const runner = createPlanRunner({
    read: async () => record,
    heartbeat: async () => {},
    stop: async () => {
      stops++;
      return record;
    },
    request: async () => {
      writes++;
      record.outcomes.push({ stepId: "step-a", status: 200, attributed: true });
      record.state = "completed";
    },
  });
  await runner.run("plan-a", "plan-digest");
  expect(writes).toBe(1);
  expect(stops).toBe(0);
});

for (const failure of ["step-up", "initial-shape", "mid-run-shape"] as const)
  for (const truth of ["done", "not-done", "unknown"] as const)
    it(`halts an accepted ${failure} exception and retains ${truth} read-back facts`, async () => {
      const record = plan();
      record.recovery = structuredClone(samples.RecoveryView) as NonNullable<
        PlanRecord["recovery"]
      >;
      if (record.plan.kind !== "immediate" || record.plan.stage !== "final")
        throw new Error("expected immediate fixture");
      const first = record.plan.steps[0]!;
      record.plan.steps.push({ ...structuredClone(first), id: "step-b" });
      if (failure === "step-up") first.stepUp = true;
      const factual = structuredClone(record);
      factual.state = "needs-attention";
      factual.recovery!.phase = "readback";
      factual.recovery!.steps = [
        { stepId: "step-a", truth },
        { stepId: "step-b", truth: "not-done" },
      ];
      if (failure === "initial-shape") first.request = undefined;
      const adapterError = new Error("adapter rejected");
      let interrupted = false;
      let writes = 0;
      let deprecatedStops = 0;
      const events: string[] = [];
      const published: PlanRecord[] = [];
      const timers = new Set<unknown>();
      const runner = createPlanRunner({
        read: async () => {
          if (interrupted) {
            events.push("read-back");
            return factual;
          }
          if (failure === "mid-run-shape" && writes === 1) {
            const malformed = structuredClone(record);
            if (malformed.plan.kind === "immediate")
              malformed.plan.steps = null as never;
            return malformed;
          }
          return record;
        },
        heartbeat: async () => {},
        clock: {
          now: () => 0,
          setTimeout: () => {
            const timer = {};
            timers.add(timer);
            return timer;
          },
          clearTimeout: (timer) => {
            timers.delete(timer);
          },
        },
        stepUp: async () => {
          throw adapterError;
        },
        request: async (_request, context) => {
          writes++;
          events.push(`write:${context.stepId}`);
          record.outcomes = [
            { stepId: context.stepId, status: 200, attributed: true },
          ];
        },
        interrupted: async (_id, cause) => {
          expect(timers.size).toBe(0);
          interrupted = true;
          events.push(`stop:${cause}`);
        },
        stop: async () => {
          deprecatedStops++;
          return record;
        },
        onRecord: (value) => {
          published.push(value);
        },
      });
      const acceptance = {
        planId: "plan-a",
        executionId: "plan-a.e1",
        fence: 1,
      };
      const running = runner.run("plan-a", "plan-digest", acceptance);
      if (failure === "step-up")
        await expect(running).rejects.toBe(adapterError);
      else await expect(running).rejects.toThrow();
      expect(events).toEqual([
        ...(failure === "mid-run-shape" ? ["write:step-a"] : []),
        `stop:${failure === "step-up" ? "step-up-failed" : "plan-changed"}`,
        "read-back",
      ]);
      expect(published.at(-1)?.recovery?.steps).toEqual([
        { stepId: "step-a", truth },
        { stepId: "step-b", truth: "not-done" },
      ]);
      expect(deprecatedStops).toBe(0);
      expect(timers.size).toBe(0);
      const dispatched = writes;
      await runner.run("plan-a", "plan-digest", acceptance);
      expect(writes).toBe(dispatched);
      expect(events.filter((event) => event.startsWith("stop:"))).toHaveLength(
        1,
      );
      runner.dispose();
    });

it("preserves the step-up error when Stop delivery also rejects", async () => {
  const record = plan();
  record.recovery = structuredClone(samples.RecoveryView) as NonNullable<
    PlanRecord["recovery"]
  >;
  if (record.plan.kind === "immediate") record.plan.steps[0]!.stepUp = true;
  const adapterError = new Error("adapter rejected");
  const events: string[] = [];
  let stops = 0;
  let writes = 0;
  const runner = createPlanRunner({
    read: async () => {
      if (stops) events.push("read-back");
      return record;
    },
    heartbeat: async () => {},
    stepUp: async () => {
      throw adapterError;
    },
    interrupted: async (_id, cause) => {
      stops++;
      events.push(`stop:${cause}`);
      throw new Error("control unavailable");
    },
    request: async () => {
      writes++;
    },
  });
  await expect(
    runner.run("plan-a", "plan-digest", {
      planId: "plan-a",
      executionId: "plan-a.e1",
      fence: 1,
    }),
  ).rejects.toBe(adapterError);
  expect(events).toEqual(["stop:step-up-failed", "read-back"]);
  expect(stops).toBe(1);
  expect(writes).toBe(0);
  runner.dispose();
});

for (const retirement of ["interrupt", "dispose"] as const)
  it(`a late step-up rejection after ${retirement} sends no Stop or further read`, async () => {
    const record = plan();
    if (record.plan.kind === "immediate") record.plan.steps[0]!.stepUp = true;
    let entered!: () => void;
    let reject!: (error: Error) => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let reads = 0;
    let stops = 0;
    let writes = 0;
    const runner = createPlanRunner({
      read: async () => {
        reads++;
        return record;
      },
      heartbeat: async () => {},
      stepUp: () => {
        entered();
        return new Promise<string>((_resolve, fail) => {
          reject = fail;
        });
      },
      interrupted: async () => {
        stops++;
      },
      request: async () => {
        writes++;
      },
    });
    const running = runner.run("plan-a", "plan-digest", {
      planId: "plan-a",
      executionId: "plan-a.e1",
      fence: 1,
    });
    await started;
    const readsBefore = reads;
    if (retirement === "interrupt") runner.interrupt!();
    else runner.dispose();
    reject(new Error("late adapter rejection"));
    await expect(running).resolves.toBeUndefined();
    expect(stops).toBe(0);
    expect(writes).toBe(0);
    expect(reads).toBe(readsBefore);
    runner.dispose();
  });
for (const failure of [
  "initial-read",
  "forward-read",
  "step-up-read",
  "write-read",
  "invalid-shape",
  "changed-shape",
  "changed-step-up-shape",
] as const)
  it(`preserves the ${failure} error when Stop delivery rejects`, async () => {
    const record = plan();
    if (record.plan.kind !== "immediate")
      throw new Error("expected immediate fixture");
    record.plan.steps[0]!.stepUp =
      failure === "step-up-read" || failure === "changed-step-up-shape";
    if (failure === "invalid-shape") record.plan.steps[0]!.request = undefined;
    const refusal = new PlanReadRefused();
    let reads = 0;
    let stops = 0;
    let readBacks = 0;
    let writes = 0;
    const runner = createPlanRunner({
      read: async () => {
        if (stops) {
          readBacks++;
          return record;
        }
        reads++;
        if (
          (failure === "initial-read" && reads === 1) ||
          (failure === "forward-read" && reads === 2) ||
          (failure === "step-up-read" && reads === 3) ||
          (failure === "write-read" && writes === 1)
        )
          throw refusal;
        if (
          (failure === "changed-shape" && reads === 2) ||
          (failure === "changed-step-up-shape" && reads === 3)
        ) {
          const changed = structuredClone(record);
          if (
            changed.plan.kind === "immediate" &&
            changed.plan.stage === "final"
          )
            changed.plan.digest = "changed";
          return changed;
        }
        return record;
      },
      heartbeat: async () => {},
      stepUp: async () => "ephemeral",
      interrupted: async () => {
        stops++;
        throw new Error("control unavailable");
      },
      request: async (_request, context) => {
        writes++;
        record.outcomes = [
          { stepId: context.stepId, status: 200, attributed: true },
        ];
      },
    });
    const running = runner.run("plan-a", "plan-digest", {
      planId: "plan-a",
      executionId: "plan-a.e1",
      fence: 1,
    });
    if (failure.endsWith("read")) await expect(running).rejects.toBe(refusal);
    else await expect(running).rejects.toThrow("invalid-plan");
    expect(stops).toBe(1);
    expect(readBacks).toBe(1);
    expect(writes).toBe(failure === "write-read" ? 1 : 0);
    runner.dispose();
  });

for (const retirement of ["interrupt", "dispose"] as const)
  it(`a late read rejection after ${retirement} resolves without Stop or further reads`, async () => {
    let reject!: (error: Error) => void;
    let reads = 0;
    let stops = 0;
    let writes = 0;
    const runner = createPlanRunner({
      read: () => {
        reads++;
        return new Promise<PlanRecord>((_resolve, fail) => {
          reject = fail;
        });
      },
      heartbeat: async () => {},
      interrupted: async () => {
        stops++;
      },
      request: async () => {
        writes++;
      },
    });
    const running = runner.run("plan-a", "plan-digest", {
      planId: "plan-a",
      executionId: "plan-a.e1",
      fence: 1,
    });
    if (retirement === "interrupt") runner.interrupt!();
    else runner.dispose();
    reject(new PlanReadRefused());
    await expect(running).resolves.toBeUndefined();
    expect(reads).toBe(1);
    expect(stops).toBe(0);
    expect(writes).toBe(0);
    runner.dispose();
  });

it("a rejected Stop submission still reads facts without resubmitting Stop", async () => {
  const record = plan();
  let stops = 0;
  let readBacks = 0;
  const runner = createPlanRunner({
    read: async () => {
      if (stops) readBacks++;
      return record;
    },
    heartbeat: async () => {},
    request: async () => {
      throw new Error("write outcome unknown");
    },
    interrupted: async () => {
      stops++;
      throw new Error("control unavailable");
    },
  });
  await expect(
    runner.run("plan-a", "plan-digest", {
      planId: "plan-a",
      executionId: "plan-a.e1",
      fence: 1,
    }),
  ).rejects.toThrow("control unavailable");
  expect(stops).toBe(1);
  expect(readBacks).toBe(1);
  runner.dispose();
});

function proofRun(options: {
  readAfterWrite: (
    read: number,
    record: PlanRecord,
  ) => PlanRecord | Promise<PlanRecord>;
  publish?: (record: PlanRecord) => void;
  renew?: (beat: number) => void;
  twoSteps?: boolean;
  holdSecond?: Promise<void>;
  acceptance?: ExecutionAcceptance;
}) {
  const time = createManualClock();
  const clock = {
    ...time.clock,
    now: () => {
      throw new Error("runner read the clock");
    },
  };
  const record = plan();
  if (record.plan.kind !== "immediate" || record.plan.stage !== "final")
    throw new Error("expected an immediate final plan");
  if (options.twoSteps)
    record.plan.steps.push({
      ...structuredClone(record.plan.steps[0]!),
      id: "step-b",
    });
  const events: string[] = [];
  const interruptions: unknown[] = [];
  const beganRequest = deferred<void>();
  const request = deferred<void>();
  let reads = 0;
  let writes = 0;
  let beats = 0;
  const runner = createPlanRunner({
    clock,
    heartbeatMs: 250,
    heartbeat: async () => options.renew?.(++beats),
    read: async () => {
      if (writes === 0) {
        events.push("read:initial");
        return record;
      }
      events.push(`read:${++reads}`);
      return options.readAfterWrite(reads, record);
    },
    onRecord: (value) => {
      events.push(`publish:${value.reason ?? value.state}`);
      options.publish?.(value);
    },
    request: async (_request, context) => {
      writes++;
      events.push(`write:${context.stepId}`);
      if (writes === 1) {
        beganRequest.resolve();
        await request.promise;
      } else if (options.holdSecond) await options.holdSecond;
    },
    interrupted: async (id, cause, acceptance) => {
      events.push(`interrupt:${cause}`);
      interruptions.push([id, cause, acceptance]);
    },
    stop: async () => {
      throw new Error("unexpected call to deprecated stop");
    },
  });
  const running = runner.run(
    record.id,
    record.plan.digest!,
    options.acceptance,
  );
  void running.catch(() => {});
  return {
    runner,
    running,
    time,
    events,
    interruptions,
    beganRequest,
    request,
  };
}

const hasProof = (record: PlanRecord, stepId = "step-a"): PlanRecord => ({
  ...record,
  reason: `proof:${stepId}`,
  outcomes: [{ stepId, attributed: true, status: 299 }],
});

it("publishes delayed proof with receiver-sensitive global timers", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const allowedReceiver = (receiver: unknown): boolean =>
    receiver === undefined || receiver === globalThis;
  const record = plan();
  const published: PlanRecord[] = [];
  let readsAfterWrite = 0;
  let wrote = false;
  const runner = createPlanRunner({
    heartbeat: async () => {},
    read: async () =>
      wrote && ++readsAfterWrite >= 2 ? hasProof(record) : record,
    request: async () => {
      wrote = true;
    },
    onRecord: (value) => published.push(value),
  });
  onTestFinished(() => {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    runner.dispose();
  });
  globalThis.setTimeout = Object.assign(function (
    this: unknown,
    ...args: Parameters<typeof setTimeout>
  ) {
    if (!allowedReceiver(this))
      throw new TypeError("Illegal setTimeout receiver");
    return originalSetTimeout(...args);
  }, originalSetTimeout);
  globalThis.clearTimeout = function (
    this: unknown,
    ...args: Parameters<typeof clearTimeout>
  ) {
    if (!allowedReceiver(this))
      throw new TypeError("Illegal clearTimeout receiver");
    originalClearTimeout(...args);
  };
  await expect(runner.run(record.id, "plan-digest")).resolves.toBeUndefined();
  expect(readsAfterWrite).toBe(2);
  expect(published.at(-1)).toEqual(hasProof(record));
});

it.each(["immediate", "delayed"] as const)(
  "publishes %s proof before sending the next step",
  async (delivery) => {
    const initial = [
      "read:initial",
      "publish:running",
      "read:initial",
      "publish:running",
      "write:step-a",
    ];
    const waiting = delivery === "delayed";
    const run = proofRun({
      twoSteps: true,
      readAfterWrite: (read, record) => {
        if (waiting && read <= 2)
          return {
            ...record,
            reason: `missing:${read}`,
            outcomes: [
              {
                stepId: "step-a",
                attributed: read === 1,
                status: read === 1 ? 300 : 200,
              },
            ],
          };
        return hasProof(
          record,
          read === (waiting ? 5 : 3) ? "step-b" : "step-a",
        );
      },
    });
    await run.beganRequest.promise;
    run.request.resolve();
    if (waiting) {
      await run.time.advance(499);
      expect(run.events).toEqual([...initial, "read:1", "publish:missing:1"]);
      await run.time.advance(500);
      expect(run.events).toEqual([
        ...initial,
        "read:1",
        "publish:missing:1",
        "read:2",
      ]);
      await run.time.advance(1);
    }
    await run.running;
    expect(run.events).toEqual([
      ...initial,
      ...(waiting ? ["read:1", "publish:missing:1", "read:2"] : []),
      `read:${waiting ? 3 : 1}`,
      "publish:proof:step-a",
      `read:${waiting ? 4 : 2}`,
      "publish:proof:step-a",
      "write:step-b",
      `read:${waiting ? 5 : 3}`,
      "publish:proof:step-b",
    ]);
    expect(run.time.pending()).toBe(0);
  },
);

it.each([
  "network",
  "renewal",
  "unreadable outcomes",
  "unreadable state",
] as const)(
  "continues to the proof after %s during the wait",
  async (fault) => {
    const run = proofRun({
      twoSteps: true,
      renew: (beat) => {
        if (fault === "renewal" && beat === 2)
          throw new Error("renewal refused");
      },
      readAfterWrite: (read, record) => {
        if (read === 1) return record;
        if (read === 2 && fault === "network") throw new Error("unavailable");
        if (read === 2 && fault === "unreadable outcomes")
          return { ...record, outcomes: null as never };
        if (read === 2 && fault === "unreadable state")
          return { ...record, state: undefined as never };
        if (read === 5) return hasProof(record, "step-b");
        return hasProof(record);
      },
    });
    await run.beganRequest.promise;
    run.request.resolve();
    await run.time.advance(1000);
    await run.running;
    expect(run.events.slice(5, 10)).toEqual([
      "read:1",
      "publish:running",
      "read:2",
      ...(fault === "renewal"
        ? ["publish:proof:step-a", "interrupt:renewal-refused"]
        : ["read:3", "publish:proof:step-a"]),
    ]);
    expect(run.events.filter((event) => event.startsWith("write:"))).toEqual(
      fault === "renewal" ? ["write:step-a"] : ["write:step-a", "write:step-b"],
    );
    expect(run.time.pending()).toBe(0);
  },
);

it.each(["completed", "undone", "needs-attention"] as const)(
  "halts on a %s record without proof",
  async (state) => {
    for (const duringWait of [false, true]) {
      const run = proofRun({
        readAfterWrite: (read, record) =>
          read === 1 && duringWait ? record : { ...record, state },
      });
      await run.beganRequest.promise;
      run.request.resolve();
      await run.time.advance(duringWait ? 500 : 0);
      await run.running;
      const terminalRead = duringWait ? 2 : 1;
      expect(run.events.slice(5)).toEqual([
        ...(duringWait ? ["read:1", "publish:running"] : []),
        `read:${terminalRead}`,
        `publish:${state}`,
        ...(state === "needs-attention"
          ? ["interrupt:attribution-missing"]
          : []),
        `read:${terminalRead + 1}`,
        `publish:${state}`,
      ]);
      expect(run.time.pending()).toBe(0);
    }
  },
);

it.each([
  "first read",
  "silent refusal",
  "proof publication",
  "terminal publication",
] as const)(
  "preserves the original error and reads back after %s fails",
  async (fault) => {
    const error =
      fault === "silent refusal" ? new PlanReadRefused() : new Error("failed");
    const run = proofRun({
      readAfterWrite: (read, record) => {
        if (fault === "first read" && read === 1) throw error;
        if (fault === "silent refusal" && read === 2) throw error;
        if (fault === "proof publication" && read === 2)
          return hasProof(record);
        if (fault === "terminal publication" && read === 2)
          return { ...record, state: "completed", reason: "terminal" };
        return record;
      },
      publish: (record) => {
        if (record.reason === "proof:step-a" || record.reason === "terminal")
          throw error;
      },
    });
    await run.beganRequest.promise;
    run.request.resolve();
    await run.time.advance(500);
    await expect(run.running).rejects.toBe(error);
    expect(run.events.slice(-3)).toEqual([
      `interrupt:${fault === "silent refusal" ? "plan-changed" : "connection-lost"}`,
      `read:${fault === "first read" ? 2 : 3}`,
      "publish:running",
    ]);
    expect(run.time.pending()).toBe(0);
  },
);

it.each([
  "before post-answer read",
  "during post-answer read",
  "between reads",
  "hanging read",
] as const)("retires without publishing further records %s", async (stage) => {
  const pending = deferred<PlanRecord>();
  const run = proofRun({
    acceptance: samples.ExecutionAcceptance,
    readAfterWrite: (read, record) =>
      (read === 1 && stage === "during post-answer read") ||
      (read === 2 && stage === "hanging read")
        ? pending.promise
        : record,
  });
  await run.beganRequest.promise;
  if (stage === "before post-answer read") run.runner.interrupt!();
  run.request.resolve();
  await run.time.advance(stage === "hanging read" ? 500 : 0);
  const before = [...run.events];
  run.runner.interrupt!();
  await run.time.advance(0);
  expect(run.time.pending()).toBe(0);
  if (stage === "during post-answer read") pending.resolve(hasProof(plan()));
  await run.running;
  if (stage === "hanging read") pending.reject(new PlanReadRefused());
  await run.time.advance(5000);
  expect(run.interruptions).toEqual([]);
  expect(run.events).toEqual(before);
  expect(run.events.includes("read:1")).toBe(
    stage !== "before post-answer read",
  );
});

it.each([
  "interval",
  "late proof",
  "late rejection",
  "stopped during read",
] as const)("ends the proof wait at the budget with %s", async (ending) => {
  const pending = deferred<PlanRecord>();
  const run = proofRun({
    twoSteps: true,
    readAfterWrite: (read, record) =>
      read === 2 && ending !== "interval" ? pending.promise : record,
  });
  await run.beganRequest.promise;
  await run.time.advance(1000);
  run.request.resolve();
  await run.time.advance(4999);
  if (ending === "stopped during read") run.runner.stop();
  expect(run.events.filter((event) => event.startsWith("interrupt:"))).toEqual(
    [],
  );
  await run.time.advance(1);
  expect(run.events.slice(-2)).toEqual([
    `read:${ending === "interval" ? 11 : 3}`,
    "publish:running",
  ]);
  await run.running;
  expect(run.events.filter((event) => event.startsWith("interrupt:"))).toEqual(
    ending === "stopped during read" ? [] : ["interrupt:attribution-missing"],
  );
  const finished = [...run.events];
  if (ending === "late proof") pending.resolve(hasProof(plan()));
  if (ending === "late rejection") pending.reject(new PlanReadRefused());
  await flush();
  expect(run.events).toEqual(finished);
  expect(run.time.pending()).toBe(0);
});

it.each([
  ["before the next step", false, false],
  ["before the next step", false, true],
  ["after step-up", true, false],
  ["after step-up", true, true],
] as const)(
  "halts on another execution %s (step-up: %s, proof: %s)",
  async (_when, stepUp, proof) => {
    const acceptance = samples.ExecutionAcceptance;
    const record = plan();
    if (record.plan.kind !== "immediate" || record.plan.stage !== "final")
      throw new Error("expected an immediate final plan");
    record.plan.steps.push({
      ...record.plan.steps[0]!,
      id: "step-b",
      stepUp,
    });
    record.recovery = samples.RecoveryView as NonNullable<
      PlanRecord["recovery"]
    >;
    const replacement = {
      ...(proof ? hasProof(record, "step-b") : record),
      recovery: { ...record.recovery, executionId: "execution-elsewhere" },
    };
    const writes: string[] = [];
    const observations: unknown[] = [];
    let reads = 0;
    const runner = createPlanRunner({
      read: async () => {
        if (++reads === (stepUp ? 5 : 4)) return replacement;
        return writes.length ? hasProof(record, writes.at(-1)) : record;
      },
      onRecord: (seen) => {
        if (seen === replacement) observations.push(seen);
      },
      heartbeat: async () => {},
      stepUp: async () => "ephemeral",
      request: async (_request, context) => {
        writes.push(context.stepId);
      },
      interrupted: async (id, cause, target) => {
        observations.push([id, cause, target]);
      },
    });
    await runner.run(record.id, record.plan.digest!, acceptance);
    expect(writes).toEqual(["step-a"]);
    expect(observations).toEqual([
      replacement,
      [record.id, "plan-changed", acceptance],
    ]);
  },
);

it.each([
  ["before dispatch", "local Stop", "another execution", true, false],
  ["after step-up", "local Stop", "another execution", true, false],
  ["after step-up", "failed renewal", "another execution", false, true],
  [
    "after step-up",
    "local Stop and failed renewal",
    "another execution",
    true,
    true,
  ],
  ["after an answer", "local Stop", "another execution", true, false],
  ["after an answer", "local Stop", "needs-attention", true, false],
] as const)(
  "during a read %s, gives %s precedence over %s",
  async (when, _cause, observed, stop, failRenewal) => {
    const stepUp = when === "after step-up";
    const afterAnswer = when === "after an answer";
    const acceptance = samples.ExecutionAcceptance;
    const record = plan();
    if (record.plan.kind !== "immediate" || record.plan.stage !== "final")
      throw new Error("expected an immediate final plan");
    record.plan.steps[0]!.stepUp = stepUp;
    record.recovery = samples.RecoveryView as NonNullable<
      PlanRecord["recovery"]
    >;
    const response: PlanRecord =
      observed === "needs-attention"
        ? { ...record, state: observed }
        : {
            ...record,
            recovery: {
              ...record.recovery,
              executionId: "execution-elsewhere",
            },
          };
    const time = createManualClock();
    const beganRead = deferred<void>();
    const pendingRead = deferred<PlanRecord>();
    const writes: string[] = [];
    const interruptions: unknown[] = [];
    let reads = 0;
    let renewals = 0;
    const runner = createPlanRunner({
      clock: time.clock,
      heartbeatMs: 250,
      read: async () => {
        if (++reads !== (stepUp || afterAnswer ? 3 : 2)) return record;
        beganRead.resolve();
        return pendingRead.promise;
      },
      heartbeat: async () => {
        if (++renewals === 2 && failRenewal) throw new Error("renewal failed");
      },
      stepUp: async () => "ephemeral",
      request: async (_request, context) => {
        writes.push(context.stepId);
      },
      interrupted: async (id, cause, target) => {
        interruptions.push([id, cause, target]);
      },
    });
    const running = runner.run(record.id, record.plan.digest!, acceptance);
    await beganRead.promise;
    if (stop) runner.stop();
    if (failRenewal) await time.advance(250);
    pendingRead.resolve(response);
    await running;
    expect(interruptions).toEqual(
      failRenewal ? [[record.id, "renewal-refused", acceptance]] : [],
    );
    expect(writes).toEqual(afterAnswer ? ["step-a"] : []);
  },
);

it.each(["accepted", "observed"] as const)(
  "continues when the %s execution ID is missing before a write",
  async (missing) => {
    const record = plan();
    const recovery = samples.RecoveryView as NonNullable<
      PlanRecord["recovery"]
    >;
    const acceptance =
      missing === "accepted" ? undefined : samples.ExecutionAcceptance;
    if (acceptance) record.recovery = recovery;
    const beforeWrite = {
      ...record,
      recovery: missing === "observed" ? undefined : recovery,
    };
    const writes: string[] = [];
    const interruptions: string[] = [];
    let reads = 0;
    const runner = createPlanRunner({
      read: async () => {
        if (++reads === 1) return record;
        return writes.length ? hasProof(record) : beforeWrite;
      },
      heartbeat: async () => {},
      request: async (_request, context) => {
        writes.push(context.stepId);
      },
      interrupted: async (_id, cause) => {
        interruptions.push(cause);
      },
    });
    await runner.run(record.id, "plan-digest", acceptance);
    expect(writes).toEqual(["step-a"]);
    expect(interruptions).toEqual([]);
  },
);

it.each([
  "replacement during wait",
  "replacement with unreadable state during wait",
  "replacement on first read without proof",
  "replacement on first read with proof",
  "budget",
  "user Stop",
] as const)(
  "reports an accepted proof wait ending by %s without a duplicate interruption",
  async (ending) => {
    const acceptance = structuredClone(samples.ExecutionAcceptance);
    const replacement = {
      ...samples.RecoveryView,
      executionId: "execution-elsewhere",
    } as NonNullable<PlanRecord["recovery"]>;
    const run = proofRun({
      acceptance,
      twoSteps: true,
      readAfterWrite: (read, record) => {
        if (!ending.startsWith("replacement")) return record;
        if (read !== (ending.endsWith("during wait") ? 2 : 1)) return record;
        return {
          ...(ending === "replacement on first read with proof"
            ? hasProof(record)
            : record),
          ...(ending === "replacement with unreadable state during wait"
            ? { state: undefined as never }
            : {}),
          recovery: replacement,
        };
      },
    });
    try {
      await run.beganRequest.promise;
      run.request.resolve();
      await run.time.advance(0);
      if (ending === "user Stop") run.runner.stop();
      await run.time.advance(ending === "budget" ? 5000 : 500);
      expect(run.interruptions).toEqual(
        ending === "user Stop"
          ? []
          : [
              [
                acceptance.planId,
                ending.startsWith("replacement")
                  ? "plan-changed"
                  : "attribution-missing",
                acceptance,
              ],
            ],
      );
      await run.running;
      expect(run.events.filter((event) => event.startsWith("write:"))).toEqual([
        "write:step-a",
      ]);
      expect(run.time.pending()).toBe(0);
    } finally {
      run.runner.dispose();
    }
  },
);

it.each(["first read", "interval", "silent read", "with proof"] as const)(
  "halts after a local Stop at the %s check",
  async (when) => {
    const run = proofRun({
      twoSteps: true,
      readAfterWrite: (read, record) => {
        if (read === 2 && (when === "silent read" || when === "with proof"))
          run.runner.stop();
        return read === 2 && when === "with proof" ? hasProof(record) : record;
      },
    });
    await run.beganRequest.promise;
    if (when === "first read") run.runner.stop();
    run.request.resolve();
    await run.time.advance(0);
    if (when === "interval") run.runner.stop();
    await run.time.advance(500);
    await run.running;
    expect(run.events.slice(5)).toEqual([
      "read:1",
      "publish:running",
      "read:2",
      ...(when === "silent read" ? ["read:3"] : []),
      ...(when === "with proof" ? ["publish:proof:step-a", "read:3"] : []),
      "publish:running",
    ]);
    expect(run.time.pending()).toBe(0);
  },
);

it("refuses to write when the outcomes are unreadable before a step", async () => {
  const record = { ...plan(), outcomes: null as never };
  const writes: string[] = [];
  const causes: string[] = [];
  const runner = createPlanRunner({
    read: async () => record,
    request: async (_request, context) => {
      writes.push(context.stepId);
    },
    heartbeat: async () => {},
    interrupted: async (_id, cause) => {
      causes.push(cause);
    },
  });
  await expect(runner.run(record.id, "plan-digest")).rejects.toThrow(TypeError);
  expect(writes).toEqual([]);
  expect(causes).toEqual(["plan-changed"]);
});

it("honors a local Stop triggered by publishing a non-running record", async () => {
  const run = proofRun({
    readAfterWrite: (read, record) =>
      read === 2 ? { ...record, state: "needs-attention" } : record,
    publish: (record) => {
      if (record.state === "needs-attention") run.runner.stop();
    },
  });
  await run.beganRequest.promise;
  run.request.resolve();
  await run.time.advance(500);
  await run.running;
  expect(run.events.slice(5)).toEqual([
    "read:1",
    "publish:running",
    "read:2",
    "publish:needs-attention",
    "read:3",
    "publish:running",
  ]);
  expect(run.time.pending()).toBe(0);
});

it("stops using the proof-wait record if publication retires the run", async () => {
  const stateRead = vi.fn(() => "completed" as const);
  const run = proofRun({
    readAfterWrite: (read, record) =>
      read === 1
        ? record
        : {
            ...record,
            reason: "terminal",
            get state() {
              return stateRead();
            },
          },
    publish: (record) => {
      if (record.reason !== "terminal") return;
      stateRead.mockClear();
      run.runner.interrupt!();
    },
  });
  onTestFinished(() => run.runner.dispose());
  await run.beganRequest.promise;
  run.request.resolve();
  await run.time.advance(500);
  await run.running;
  expect(run.events.at(-1)).toBe("publish:terminal");
  expect(stateRead).not.toHaveBeenCalled();
});

it("clears the proof budget and listener before a later step", async () => {
  const second = deferred<void>();
  const run = proofRun({
    twoSteps: true,
    holdSecond: second.promise,
    readAfterWrite: (read, record) =>
      read === 1 ? record : hasProof(record, read === 4 ? "step-b" : "step-a"),
  });
  await run.beganRequest.promise;
  const register = vi.spyOn(AbortSignal.prototype, "addEventListener");
  const unregister = vi.spyOn(AbortSignal.prototype, "removeEventListener");
  onTestFinished(() => {
    register.mockRestore();
    unregister.mockRestore();
    run.runner.dispose();
  });
  run.request.resolve();
  await run.time.advance(0);
  expect(register).toHaveBeenCalledExactlyOnceWith(
    "abort",
    expect.any(Function),
    { once: true },
  );
  const waitListener = register.mock.calls[0]![1];
  const invocationSignal = register.mock.contexts[0];
  await run.time.advance(500);
  expect(run.events.at(-1)).toBe("write:step-b");
  expect(unregister).toHaveBeenCalledExactlyOnceWith("abort", waitListener);
  expect(unregister.mock.contexts[0]).toBe(invocationSignal);
  expect(run.time.pending()).toBe(1); // The heartbeat continues.
  await run.time.advance(5000);
  expect(run.events.at(-1)).toBe("write:step-b");
  second.resolve();
  await run.running;
  expect(run.events.at(-1)).toBe("publish:proof:step-b");
  expect(run.time.pending()).toBe(0);
});
