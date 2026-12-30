import type {
  CanonicalRequest,
  ExecutionAcceptance,
  IntentCause,
  IntentRequest,
  PlanIntentReply,
  PlanRecord,
  PlanState,
} from "../protocol/generated";
import type { PlatformPorts, ReaderRequestContext } from "./client";
import type { ScopeSignal } from "./scope";
import { createInternalPlanRunner } from "./runner-internal";
export { PlanReadRefused } from "./runner-internal";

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
export function createPlanRunner(ports: RunnerPorts): PlanRunner {
  const { run, stop, interrupt, dispose } = createInternalPlanRunner(ports);
  return { run, stop, interrupt, dispose };
}
