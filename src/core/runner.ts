import { reportHostError } from "./host-callback";
import type {
  CanonicalRequest,
  ExecutionAcceptance,
  IntentCause,
  IntentRequest,
  PlanIntentReply,
  PlanRecord,
  PlanState,
  ImmediatePlan,
} from "../protocol/generated";
import type { PlatformPorts, ReaderRequestContext } from "./client";
import { createScope, onAbort, type Scope, type ScopeSignal } from "./scope";
import { sameJson } from "./same-json";
export interface StepContext {
  planId: string;
  stepId: string;
  headers: Record<string, string>;
  stepUpCode?: string;
  /**
   * Aborted when the run is retired, stopped by dispose or interrupted; an
   * adapter may pass it to its request. It is a standard AbortSignal.
   */
  signal?: ScopeSignal;
}
export interface RunnerPorts {
  /** `context` carries the client's current agreement when one exists. */
  read(id: string, context?: ReaderRequestContext): Promise<PlanRecord>;
  request(request: CanonicalRequest, context: StepContext): Promise<void>;
  /** `acceptance` is the accepted execution's identity, when one exists. */
  heartbeat(id: string, acceptance?: ExecutionAcceptance): Promise<void>;
  /**
   * @deprecated The runner never asks the host to stop or undo a plan: a
   * stopped or interrupted run only stops dispatching and reads its facts.
   */
  stop?(id: string): Promise<PlanRecord>;
  /**
   * Called once when a run is interrupted by a failure, with its cause,
   * before the runner reads every step again. The third argument is the
   * invocation's acceptance, or undefined for a run without one. Existing
   * handlers that take only the id and cause continue to work.
   */
  interrupted?(
    id: string,
    cause: IntentCause,
    acceptance?: ExecutionAcceptance,
  ): Promise<void>;
  /**
   * Delivers a terminal intent (Stop or Cancel) for a protected plan through
   * the host's safety-control route. A client offers `plan-recovery` only
   * when this is present.
   */
  intent?(request: IntentRequest): Promise<PlanIntentReply>;
  stepUp?(planId: string, stepId: string): Promise<string | null>;
  clock?: PlatformPorts["clock"];
  /** Aborting it disposes the runner, as `dispose()` does. */
  signal?: ScopeSignal;
  heartbeatMs?: number;
  onRecord?(record: PlanRecord): void;
}
export interface PlanRunner {
  run(
    id: string,
    confirmedDigest: string,
    acceptance?: ExecutionAcceptance,
  ): Promise<void>;
  stop(id?: string): void;
  /**
   * Retires the active invocation locally: it dispatches nothing more and
   * keeps no step-up code, and no remote stop or undo is requested. A later
   * explicit run starts a fresh invocation.
   */
  interrupt?(): void;
  dispose(): void;
}
/**
 * Thrown by a plan port's read when the client's record gate refused the
 * record; the run ends as an interruption with cause `plan-changed`.
 */
export class PlanReadRefused extends Error {
  constructor() {
    super("plan-read-refused");
    this.name = "PlanReadRefused";
  }
}
const readCause = (error: unknown): IntentCause =>
  error instanceof PlanReadRefused ? "plan-changed" : "connection-lost";
export function canTransition(from: PlanState, to: PlanState): boolean {
  const allowed: Record<PlanState, readonly PlanState[]> = {
    proposed: ["awaiting-confirmation", "cancelled"],
    "awaiting-confirmation": ["running", "submitted", "cancelled"],
    running: ["undoing", "completed", "needs-attention"],
    undoing: ["undone", "needs-attention"],
    completed: ["undoing"],
    submitted: [],
    undone: [],
    "needs-attention": ["running", "undoing"],
    cancelled: [],
  };
  return allowed[from].includes(to);
}
declare const setTimeout: (callback: () => void, ms: number) => unknown;
declare const clearTimeout: (timer: unknown) => void;
const PROOF_BUDGET_MS = 5000;
const PROOF_INTERVAL_MS = 500;

const hasStepProof = (
  record: PlanRecord | undefined,
  stepId: string,
): boolean =>
  Array.isArray(record?.outcomes) &&
  record.outcomes.some(
    (outcome) =>
      outcome?.stepId === stepId &&
      outcome.attributed === true &&
      outcome.status >= 200 &&
      outcome.status < 300,
  );

const retired = new Error("retired");
export function createPlanRunner(ports: RunnerPorts): PlanRunner {
  let active: Promise<void> | null = null;
  const stoppedPlans = new Set<string>();
  let activeId: string | undefined;
  // The runner's scope is aborted on dispose; each invocation's scope is its
  // child and is also aborted by interrupt. Every effect of a run checks its
  // invocation signal where it lands.
  const runnerScope = createScope("runner", ports.signal);
  let heartbeatFailed = false;
  interface Invocation {
    scope: Scope;
    signal: ScopeSignal;
    context?: StepContext;
    acceptance?: ExecutionAcceptance;
  }
  let current: Invocation | undefined;
  const read = async (id: string, invocation: Invocation) => {
    // A retired invocation dispatches no further read.
    if (invocation.signal.aborted) throw retired;
    const record = await ports.read(id);
    // A retired invocation's read never publishes.
    if (!invocation.signal.aborted) ports.onRecord?.(record);
    return record;
  };
  const execute = async (
    id: string,
    confirmedDigest: string,
    invocation: Invocation,
  ): Promise<void> => {
    let timer: unknown;
    let finished = false;
    let halting = false;
    const endHeartbeat = () => {
      finished = true;
      if (timer !== undefined) ports.clock?.clearTimeout(timer);
      timer = undefined;
    };
    const releaseHeartbeat = onAbort(invocation.signal, endHeartbeat);
    // The client owns protected Stop delivery; read-back remains necessary
    // even when delivery fails, because failure proves nothing about effects.
    const halt = async (cause?: IntentCause) => {
      if (halting) return;
      halting = true;
      endHeartbeat();
      if (invocation.context) delete invocation.context.stepUpCode;
      if (invocation.signal.aborted) return;
      if (invocation.acceptance) stoppedPlans.add(id);
      try {
        if (cause && ports.interrupted)
          await ports.interrupted(id, cause, invocation.acceptance);
      } finally {
        // A failing read-back never stops again.
        if (!invocation.signal.aborted)
          await read(id, invocation).catch(() => undefined);
      }
    };
    const guardRead = async <T>(
      operation: () => T | Promise<T>,
    ): Promise<T> => {
      try {
        return await operation();
      } catch (error) {
        if (error !== retired)
          await halt(readCause(error)).catch(() => undefined);
        throw error;
      }
    };
    const guardedRead = () => guardRead(() => read(id, invocation));
    const differentExecution = (record: PlanRecord): boolean => {
      const accepted = invocation.acceptance?.executionId;
      const observed = record.recovery?.executionId;
      return !!accepted && !!observed && observed !== accepted;
    };
    const waitForProof = async (
      stepId: string,
    ): Promise<PlanRecord | undefined> => {
      const clock: Pick<PlatformPorts["clock"], "setTimeout" | "clearTimeout"> =
        ports.clock ?? {
          setTimeout: (fn, ms) => setTimeout(fn, ms),
          clearTimeout: (handle) =>
            clearTimeout(handle as ReturnType<typeof setTimeout>),
        };
      let budget: unknown;
      let interval: unknown;
      let release = () => {};
      const ended = new Promise<void>((resolve) => {
        release = onAbort(invocation.signal, resolve);
        budget = clock.setTimeout(resolve, PROOF_BUDGET_MS);
      });
      const observe = async (): Promise<
        PlanRecord | PlanReadRefused | null
      > => {
        try {
          return (await ports.read(id)) ?? null;
        } catch (error) {
          return error instanceof PlanReadRefused ? error : null;
        }
      };
      try {
        for (;;) {
          const elapsed = await Promise.race([
            ended,
            new Promise<true>((resolve) => {
              interval = clock.setTimeout(
                () => resolve(true),
                PROOF_INTERVAL_MS,
              );
            }),
          ]);
          if (!elapsed || invocation.signal.aborted || stoppedPlans.has(id))
            return;
          interval = undefined;
          // Only this side of the race can publish a record. The read may
          // still settle after the budget or the invocation has ended.
          const seen = await Promise.race([ended, observe()]);
          if (invocation.signal.aborted || seen === undefined) return;
          if (
            seen &&
            !(seen instanceof PlanReadRefused) &&
            hasStepProof(seen, stepId)
          )
            return seen;
          if (stoppedPlans.has(id)) return;
          if (seen instanceof PlanReadRefused) throw seen;
          if (
            seen &&
            (differentExecution(seen) ||
              (typeof seen.state === "string" && seen.state !== "running"))
          )
            return seen;
        }
      } finally {
        release();
        clock.clearTimeout(budget);
        if (interval !== undefined) clock.clearTimeout(interval);
      }
    };
    const tick = async () => {
      if (finished || invocation.signal.aborted) return;
      try {
        await ports.heartbeat(id, invocation.acceptance);
      } catch (error) {
        // An aborted invocation is cancellation the core asked for, not a
        // host failure.
        reportHostError("plans.heartbeat", error, invocation.signal.aborted);
        if (!invocation.signal.aborted) heartbeatFailed = true;
      }
      if (!finished && !invocation.signal.aborted && ports.clock)
        timer = ports.clock.setTimeout(() => {
          timer = undefined;
          void tick();
        }, ports.heartbeatMs ?? 10000);
    };
    let authorized = false;
    try {
      let record: PlanRecord;
      try {
        record = await read(id, invocation);
      } catch (error) {
        // An accepted execution whose read fails is interrupted at once.
        if (
          error !== retired &&
          !invocation.signal.aborted &&
          invocation.acceptance
        )
          await halt(readCause(error)).catch(() => undefined);
        throw error;
      }
      if (invocation.signal.aborted) return;
      // A protected plan runs only under its own private acceptance; any other
      // entry point is refused before renewal or dispatch.
      if (
        record.recovery &&
        (invocation.acceptance?.planId !== id ||
          invocation.acceptance.executionId !== record.recovery.executionId)
      )
        throw new Error("unauthorized-run");
      authorized = true;
      if (
        record.plan.kind !== "immediate" ||
        record.plan.stage !== "final" ||
        record.state !== "running"
      )
        return;
      if (!confirmedDigest || record.plan.digest !== confirmedDigest)
        throw new Error("invalid-plan");
      const confirmed = {
        ...record.plan,
        steps: record.plan.steps.map((step) => ({
          ...step,
          request: step.request
            ? { ...step.request, headers: { ...step.request.headers } }
            : undefined,
        })),
      } as ImmediatePlan;
      const steps = confirmed.steps;
      const irreversible = steps.filter((step) => step.undo === "none");
      if (
        irreversible.length > 1 ||
        (irreversible.length === 1 && steps.at(-1)?.undo !== "none") ||
        steps.some(
          (step) =>
            !step.request ||
            !["POST", "PUT", "PATCH"].includes(step.request.method),
        )
      )
        throw new Error("invalid-plan");
      await tick();
      for (const [position, step] of steps.entries()) {
        if (invocation.signal.aborted) return;
        if (heartbeatFailed) return halt("renewal-refused");
        if (stoppedPlans.has(id)) return halt();
        record = await guardedRead();
        if (invocation.signal.aborted) return;
        if (heartbeatFailed) return halt("renewal-refused");
        if (stoppedPlans.has(id)) return halt();
        if (differentExecution(record)) return halt("plan-changed");
        if (record.state !== "running") return;
        if (
          record.outcomes.some(
            (outcome) =>
              outcome.stepId === step.id &&
              outcome.attributed &&
              outcome.status >= 200 &&
              outcome.status < 300,
          )
        )
          continue;
        const latest = record.plan;
        if (
          latest.kind !== "immediate" ||
          latest.stage !== "final" ||
          latest.digest !== confirmed.digest ||
          !sameJson(latest.steps[position]?.request, step.request)
        ) {
          await halt("plan-changed").catch(() => undefined);
          throw new Error("invalid-plan");
        }
        const request = step.request!;
        const context: StepContext = {
          signal: invocation.signal,
          planId: id,
          stepId: step.id,
          headers: {
            ...request.headers,
            "Waypoint-Step": `${id}.${position}`,
            ...(invocation.acceptance
              ? {
                  "Waypoint-Execution": invocation.acceptance.executionId,
                  "Waypoint-Fence": String(invocation.acceptance.fence),
                }
              : {}),
          },
        };
        if (step.stepUp) {
          let code: string | null | undefined;
          try {
            code = await ports.stepUp?.(id, step.id);
          } catch (error) {
            reportHostError("plans.stepUp", error, invocation.signal.aborted);
            // Stop delivery must not mask the adapter error needed for diagnosis.
            await halt("step-up-failed").catch(() => undefined);
            if (invocation.signal.aborted) return;
            throw error;
          }
          if (!code) return halt("step-up-failed");
          if (invocation.signal.aborted) return;
          if (heartbeatFailed) return halt("renewal-refused");
          if (stoppedPlans.has(id)) return halt();
          record = await guardedRead();
          if (invocation.signal.aborted) return;
          if (stoppedPlans.has(id))
            return halt(heartbeatFailed ? "renewal-refused" : undefined);
          if (differentExecution(record))
            return halt(heartbeatFailed ? "renewal-refused" : "plan-changed");
          if (record.state !== "running") return;
          if (
            record.plan.kind !== "immediate" ||
            record.plan.stage !== "final" ||
            record.plan.digest !== confirmed.digest ||
            !sameJson(record.plan.steps[position]?.request, request)
          ) {
            await halt("plan-changed").catch(() => undefined);
            throw new Error("invalid-plan");
          }
          if (
            record.outcomes.some(
              (outcome) =>
                outcome.stepId === step.id &&
                outcome.attributed &&
                outcome.status >= 200 &&
                outcome.status < 300,
            )
          )
            continue;
          context.stepUpCode = code;
        }
        if (invocation.signal.aborted) return;
        if (heartbeatFailed) return halt("renewal-refused");
        if (stoppedPlans.has(id)) return halt();
        try {
          invocation.context = context;
          await ports.request(
            { ...request, headers: { ...request.headers } },
            context,
          );
        } catch (error) {
          reportHostError("plans.request", error, invocation.signal.aborted);
          delete context.stepUpCode;
          if (invocation.context === context) invocation.context = undefined;
          return halt("step-failed");
        } finally {
          delete context.stepUpCode;
          if (invocation.context === context) invocation.context = undefined;
        }
        record = await guardedRead();
        if (invocation.signal.aborted) return;
        if (stoppedPlans.has(id)) return halt();
        if (differentExecution(record)) return halt("plan-changed");
        if (hasStepProof(record, step.id)) continue;
        if (record.state === "running") {
          const seen = await guardRead(() => waitForProof(step.id));
          if (invocation.signal.aborted) return;
          const replaced = seen !== undefined && differentExecution(seen);
          const proved = !replaced && hasStepProof(seen, step.id);
          if (seen) {
            await guardRead(() => ports.onRecord?.(seen));
            record = seen;
          }
          if (invocation.signal.aborted) return;
          if (stoppedPlans.has(id)) return halt();
          if (replaced) return halt("plan-changed");
          if (proved) continue;
        }
        return record.state === "completed" || record.state === "undone"
          ? halt()
          : halt("attribution-missing");
      }
    } catch (error) {
      if (
        authorized &&
        error !== retired &&
        !invocation.signal.aborted &&
        !halting
      )
        await halt("plan-changed").catch(() => undefined);
      throw error;
    } finally {
      endHeartbeat();
      releaseHeartbeat();
    }
  };
  return {
    run(id, confirmedDigest, acceptance) {
      if (active)
        return activeId === id
          ? active
          : Promise.reject(new Error("active-plan"));
      if (stoppedPlans.has(id) || runnerScope.signal.aborted)
        return Promise.resolve();
      activeId = id;
      heartbeatFailed = false;
      const scope = createScope("invocation", runnerScope.signal);
      const invocation: Invocation = {
        scope,
        signal: scope.signal,
        ...(acceptance ? { acceptance } : {}),
      };
      // Retiring the invocation also takes back the live step's code.
      onAbort(invocation.signal, () => {
        if (invocation.context) delete invocation.context.stepUpCode;
      });
      current = invocation;
      active = execute(id, confirmedDigest, invocation)
        .catch((error: unknown) => {
          if (!invocation.signal.aborted && error !== retired) throw error;
        })
        .finally(() => {
          scope.end();
          if (current === invocation) current = undefined;
          active = null;
          activeId = undefined;
        });
      return active;
    },
    stop(id = activeId) {
      if (id) stoppedPlans.add(id);
    },
    interrupt() {
      current?.scope.abort();
    },
    dispose() {
      runnerScope.abort();
    },
  };
}
