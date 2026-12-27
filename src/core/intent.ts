// Loaded on first use by a terminal action (Stop, Cancel, Decline, Leave,
// Keep) on a protected plan, outside the core bundle. It builds the intent
// request from what the core captured before any await, keeps one pending
// overlay per plan with its delivery state, delivers within the logical
// budget, and accepts only a reply that answers this exact request.
import { NOT_CANCELLED, reportHostError, UNCONTAINED } from "./host-callback";
import { acknowledgmentOf } from "./acknowledgment";
import { readProblem } from "./problem";
import { onAbort, type ScopeSignal } from "./scope";
import { createRetryWait, MAX_TIMEOUT_MS, type RetryWait } from "./retry-wait";
import {
  FINAL_HISTORY_RELATIONS,
  INTENT_CAUSES,
  INTENT_KINDS,
  INTENT_REQUEST_KEYS,
  INTENT_TARGET_TYPES,
  KEEP_EFFECTS,
  RECOVERY_PHASES,
  SAVED_DISPOSITION_PHASES,
  WINNER_KINDS,
} from "../protocol/plan-values";
import type {
  IntentCause,
  IntentKind,
  IntentRequest,
  LeaveAcknowledgment,
  IntentTarget,
  PlanIntentReply,
  PlanRecord,
  Problem,
} from "../protocol/generated";

export interface CapturedIntent {
  kind: IntentKind;
  planId: string;
  target: IntentTarget;
  capturedRound: number;
  expectedSlotVersion: number;
  correlation: string;
  acknowledgment?: LeaveAcknowledgment;
  review?: IntentRequest["review"];
}
interface Clock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
// Every intent submission keeps a 10 s logical budget; a timeout releases
// only the local owner and proves nothing about delivery.
const INTENT_BUDGET_MS = 10000;
const RETRY_CLOCK_RECHECK_MS: number = 1_000;
const RESULTS: readonly PlanIntentReply["result"][] = [
  "applied",
  "replaced",
  "already-closed",
  "already-stopped",
  "defeated",
  "superseded",
  "needs-review",
  "conflict",
  "unavailable",
  "invalid-target",
  "refused",
  "kept",
  "already-kept",
  "sealed",
];

/** What the core captured synchronously: the adopted record it saw. */
export interface IntentSource {
  record: PlanRecord;
  kind: IntentKind;
  correlation: string;
}
/** The exact target, round, slot version and acknowledgment of a capture. */
export function captureFrom(source: IntentSource): CapturedIntent {
  const { record, kind } = source;
  const view = record.recovery!;
  return {
    kind,
    planId: record.id,
    target:
      kind === "cancel-review" && view.reviewId
        ? { type: "review", id: view.reviewId }
        : view.executionId
          ? { type: "execution", id: view.executionId }
          : { type: "generation", id: view.generation },
    capturedRound: view.round,
    expectedSlotVersion: view.slots[kind],
    correlation: source.correlation,
    ...(kind === "keep"
      ? {
          review:
            (view.remaining ?? 0) > 0
              ? ("forward-only" as const)
              : ("end-retention" as const),
        }
      : {}),
    ...(kind === "leave" || kind === "keep"
      ? { acknowledgment: acknowledgmentOf(record) }
      : {}),
  };
}
export function buildIntent(
  captured: CapturedIntent,
  cause: IntentCause,
): IntentRequest {
  return {
    ...captured,
    target: { ...captured.target },
    ...(captured.acknowledgment
      ? { acknowledgment: { ...captured.acknowledgment } }
      : {}),
    cause,
  };
}

const MAX_REPLY_TOKEN_LENGTH = 128;
const MAX_NOTICE_KEY_LENGTH = 64;
const MAX_CONTRADICTED_STEPS = 256;
type Check = (value: unknown) => boolean;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const oneOf =
  (values: readonly unknown[]): Check =>
  (value) =>
    values.includes(value);
const shape =
  (
    fields: Readonly<Record<string, Check>>,
  ): ((value: unknown) => value is Record<string, unknown>) =>
  (value): value is Record<string, unknown> =>
    isObject(value) &&
    Object.keys(value).every((key) => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, check]) => check(value[key]));
const isReplyText = (
  value: unknown,
  max: number = MAX_REPLY_TOKEN_LENGTH,
): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max * 2 &&
  [...value].length <= max;
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isBoolean = (value: unknown): value is boolean =>
  typeof value === "boolean";
const isReplyTexts = (
  value: unknown,
  max: number = MAX_REPLY_TOKEN_LENGTH,
): value is string[] => {
  if (!Array.isArray(value)) return false;
  for (const item of value) if (!isReplyText(item, max)) return false;
  return true;
};
const isWinner = shape({
  kind: oneOf(WINNER_KINDS),
  cause: oneOf(INTENT_CAUSES),
});
const isTarget = shape({
  type: oneOf(INTENT_TARGET_TYPES),
  id: isReplyText,
});
const isSavedDisposition = shape({
  phase: oneOf(SAVED_DISPOSITION_PHASES),
  count: isCount,
});
const isKeptFact = shape({
  keepEffect: oneOf(KEEP_EFFECTS),
  actorCause: oneOf(INTENT_CAUSES),
  round: isCount,
});
const isFinalHistory = shape({
  winner: isWinner,
  keptFact: isKeptFact,
  relation: optional(oneOf(FINAL_HISTORY_RELATIONS)),
  requestedTargetApplied: optional(isBoolean),
  contradictedAfterSeal: optional(
    (value) => isReplyTexts(value) && value.length <= MAX_CONTRADICTED_STEPS,
  ),
});
const isReply = shape({
  planId: isReplyText,
  kind: oneOf(INTENT_KINDS),
  capturedRound: isCount,
  correlation: isReplyText,
  effectiveRound: isCount,
  slotVersion: isCount,
  resolvedTarget: optional(isReplyText),
  requestedTargetApplied: optional(isBoolean),
  replacement: optional(isTarget),
  result: oneOf(RESULTS),
  keys: (value) => isReplyTexts(value, MAX_NOTICE_KEY_LENGTH),
  winner: optional(isWinner),
  phase: oneOf(RECOVERY_PHASES),
  safetyApplied: optional(isBoolean),
  dispositionApplied: optional(isBoolean),
  forwardClosed: optional(isBoolean),
  count: optional(isCount),
  requestKey: optional(oneOf(INTENT_REQUEST_KEYS)),
  savedDisposition: optional(isSavedDisposition),
  finalHistory: optional(isFinalHistory),
} satisfies Record<keyof PlanIntentReply, Check>);

/** A reply is accepted only when its full shape answers this exact request. */
export function answers(
  reply: unknown,
  request: IntentRequest,
): reply is PlanIntentReply {
  return (
    isReply(reply) &&
    reply.planId === request.planId &&
    reply.kind === request.kind &&
    reply.correlation === request.correlation &&
    reply.capturedRound === request.capturedRound
  );
}

/** One protected plan's pending terminal intent, as the snapshot shows it. */
export interface IntentOverlay {
  planId: string;
  kind: IntentKind;
  // The complete wire request, exactly as first built (cause included);
  // every redelivery sends it unchanged.
  request: IntentRequest;
  producer: "user" | "automatic";
  delivery: "sending" | "uncertain" | "not-sent";
  // Stop only: this window inhibited its own run.
  ownRun: boolean;
  // Rate-limited: when Retry becomes eligible (clock time).
  retryAt?: number;
  lastProblem?: { key: string; cause: IntentFailure };
}
export type IntentFailure =
  | "offline"
  | "sign-in"
  | "forbidden"
  | "rate-limited"
  | "timeout"
  | "connection-lost";
export type IntentNotice = Omit<PlanIntentReply, "slotVersion"> & {
  resolvedSlotVersion: number;
};
// The alert for the most recent failure among live intents, with the one
// action to focus. A new serial is raised only when that failure's cause or
// action differs from the alert shown; a wait alert turns to Retry under the
// same serial once no wait is still running. With no failure left, a success
// asks once to restore the previous focus; a withdrawal clears it to null.
export type IntentAlert =
  | {
      serial: number;
      action: "checkStatus" | "retry" | "signIn" | "hostGuidance" | "wait";
    }
  | { serial: number; restoreFocus: true };
/** A terminal action handed to the machine by the core. */
export interface IntentPress {
  captured: IntentSource;
  cause: IntentCause;
  producer: "user" | "automatic";
  scope: ScopeSignal;
  capability?: string;
  ownRun: boolean;
  // When the logical operation started: its 10 s deadline counts from here.
  startedAt: number;
  done(): void;
}
export interface IntentContext {
  // The client's own configuration: its intent port and platform.
  config: {
    plans?: { intent?(request: IntentRequest): Promise<PlanIntentReply> };
    platform: { clock: Clock };
  };
  // The platform's readings, through the client's reporting reads: a host
  // callback that throws is reported once by them.
  readNow(): number;
  readId(): string;
  readOnline(): boolean;
  // `contained`: a subscriber error is reported and swallowed here, so a
  // publication made while a completed read finishes cannot fail that read.
  publish(
    patch: {
      intentOverlays?: Record<string, IntentOverlay>;
      intentNotice?: IntentNotice | null;
      intentAlert?: IntentAlert | null;
    },
    contained?: boolean,
  ): void;
  // The client, for its current capabilities and to publish a record
  // through the gate.
  client: {
    getSnapshot(): { capabilities: readonly string[] };
    setPlan(record: PlanRecord): void;
  };
  // The current conversation scope.
  scope(): ScopeSignal;
  report(problem: Problem, contained: boolean): void;
  // A factual read of the plan under the core's read ownership: its scope,
  // the read, and whether it is still the live read when it settles.
  read(
    planId: string,
  ): [
    { signal: ScopeSignal; abort(): void },
    Promise<PlanRecord>,
    () => boolean,
  ];
}
export interface IntentMachine {
  // A deferred press (made while the chunk loaded) is decided now and
  // delivered with the rest of its batch.
  press(press: IntentPress, deferred?: boolean, contained?: boolean): void;
  // The core's entry point: the same press, positional, settled when its
  // delivery settles. Only the runner's automatic Stop has a cause other
  // than the user, and only Leave needs a capability beyond plan recovery.
  submit(
    record: PlanRecord,
    kind: IntentKind,
    cause: IntentCause,
    ownRun: boolean,
    // The press time of a press made while the chunk loaded: it is
    // delivered with the rest of its batch, within its own budget.
    pressedAt?: number,
    contained?: boolean,
  ): Promise<void>;
  status(planId: string): Promise<void>;
  retryAt(planId: string, now: number): number | undefined;
  // `contained`: the call runs while a completed read finishes, so nothing a
  // subscriber or the intent adapter throws may escape into that read.
  authenticated(contained: boolean): void;
  pending(planId: string): boolean;
  // What "Keep these changes" would confirm for an adopted record, or why
  // not; a review is sent only as this machine issued it.
  keepReview(record: PlanRecord | undefined): KeepReviewResult;
  keepChanges(review: object): Promise<void>;
}
export type KeepReviewResult =
  | {
      review: "forward-only" | "end-retention";
      remaining: number;
      acknowledgment: LeaveAcknowledgment;
    }
  | {
      disabled:
        | "capabilityMissing"
        | "keepNoDecision"
        | "sealed"
        | "keepBlockedActive"
        | "keepBlockedUnknown";
    };
interface Attempt {
  id: number;
  timer: unknown;
  waiters: (() => void)[];
}
interface Live {
  overlay: IntentOverlay;
  scope: ScopeSignal;
  capability?: string;
  attempt?: Attempt;
  // Waiters of a deferred press, until flush starts its attempt.
  waiting: (() => void)[];
  autoRetried: boolean;
  retryTimer?: unknown;
  retryWait?: RetryWait;
  // Order of its latest failure among all intents, for the shared alert.
  failed?: number;
}
/**
 * Whether a sign-in-blocked intent may be sent once more after a successful
 * authenticated call: it is waiting on sign-in, has no delivery in flight,
 * has not used its one automatic retry, and its scope is still alive.
 */
export function signInRetryAllowed(live: {
  attempt?: unknown;
  autoRetried: boolean;
  overlay: { lastProblem?: { cause: IntentFailure } };
  scope: { aborted: boolean };
}): boolean {
  return (
    !live.attempt &&
    !live.autoRetried &&
    live.overlay.lastProblem?.cause === "sign-in" &&
    !live.scope.aborted
  );
}
// Stop > both Cancel kinds > Keep > Leave.
const RANK: Record<IntentKind, number> = {
  stop: 4,
  "cancel-initial": 3,
  "cancel-review": 3,
  keep: 2,
  leave: 1,
};
const PREFIX: Record<IntentKind, string> = {
  stop: "stop",
  "cancel-initial": "cancelInitial",
  "cancel-review": "cancelReview",
  leave: "leave",
  keep: "keep",
};
/** Equal for two requests the host treats as the same intent. */
export const semantic = (request: IntentRequest) =>
  JSON.stringify([
    request.target,
    request.capturedRound,
    request.expectedSlotVersion,
    request.acknowledgment ?? null,
    request.review ?? null,
    request.payload ?? null,
  ]);
const keyOf = (overlay: IntentOverlay, failure: IntentFailure) => {
  const prefix = PREFIX[overlay.kind];
  if (
    (failure === "timeout" && overlay.delivery !== "not-sent") ||
    failure === "connection-lost"
  )
    return `${prefix}Unconfirmed`;
  if (failure === "forbidden") return `${prefix}Refused`;
  return overlay.kind === "stop" && !overlay.ownRun
    ? "stopNotSentElsewhere"
    : `${prefix}NotSent`;
};
const ALERT: Record<
  IntentFailure,
  Extract<IntentAlert, { action: unknown }>["action"]
> = {
  timeout: "checkStatus",
  "connection-lost": "checkStatus",
  offline: "retry",
  "sign-in": "signIn",
  forbidden: "hostGuidance",
  "rate-limited": "wait",
};

export function createIntentMachine(context: IntentContext): IntentMachine {
  const clock = context.config.platform.clock;
  const clockNow = context.readNow;
  const allowed = (capability: string) =>
    context.client.getSnapshot().capabilities.includes(capability);
  const lives = new Map<string, Live>();
  const keepReviews = new WeakMap<
    object,
    { source: IntentSource; scope: ScopeSignal }
  >();
  let sequence = 0;
  let serial = 0;
  let failures = 0;
  // The alert currently shown, so a change is compared with what the user
  // sees.
  let shown:
    | {
        cause: IntentFailure;
        action: Extract<IntentAlert, { action: unknown }>["action"];
      }
    | undefined;
  const reads = new Map<string, () => void>();
  const publish = (contained = false) => {
    const intentOverlays: Record<string, IntentOverlay> = {};
    for (const [planId, live] of lives)
      intentOverlays[planId] = { ...live.overlay };
    context.publish({ intentOverlays }, contained);
  };
  const settleAll = (waiters: (() => void)[]) => {
    for (const waiter of waiters.splice(0)) waiter();
  };
  // Derives the shared alert from the live intents, after any change to
  // them, their problems or their wait timers: the most recent failure, its
  // action, and for a rate limit "wait" while any rate-limited intent still
  // holds its wait timer. "Still waiting" is that timer, never a clock
  // comparison: the timer re-arms itself until the clock reaches the
  // deadline, and only then clears its handle. A Retry in flight (its
  // deadline dropped when delivery started) has finished waiting.
  const syncAlert = (resolved = false, contained = false) => {
    let latest: Live | undefined;
    let waiting = false;
    for (const live of lives.values()) {
      const cause = live.overlay.lastProblem?.cause;
      if (cause === undefined) continue;
      if ((live.failed ?? 0) >= (latest?.failed ?? 0)) latest = live;
      if (
        cause === "rate-limited" &&
        live.overlay.retryAt !== undefined &&
        live.retryTimer !== undefined
      )
        waiting = true;
    }
    const cause = latest?.overlay.lastProblem?.cause;
    if (cause === undefined) {
      if (shown === undefined) return;
      shown = undefined;
      context.publish(
        { intentAlert: resolved ? { serial, restoreFocus: true } : null },
        contained,
      );
      return;
    }
    const action =
      cause === "rate-limited" && !waiting ? "retry" : ALERT[cause];
    if (shown?.cause === cause && shown.action === action) return;
    // The end of a wait offers Retry without moving focus again.
    const waitEnded =
      cause === "rate-limited" &&
      shown?.cause === cause &&
      shown.action === "wait" &&
      action === "retry";
    shown = { cause, action };
    context.publish(
      { intentAlert: { serial: waitEnded ? serial : ++serial, action } },
      contained,
    );
  };
  const retire = (planId: string, live: Live) => {
    if (live.attempt) {
      clock.clearTimeout(live.attempt.timer);
      settleAll(live.attempt.waiters);
      live.attempt = undefined;
    }
    if (live.retryTimer !== undefined) clock.clearTimeout(live.retryTimer);
    settleAll(live.waiting);
    if (lives.get(planId) === live) lives.delete(planId);
  };
  // The factual read after an outcome where the host may have acted: in the
  // background, with its own budget, never changing the overlay.
  // Owned by the scope that sent the intent: a retired scope's read reports
  // nothing, whether or not its promise ever settles.
  const factualRead = (planId: string, scope: ScopeSignal) => {
    reads.get(planId)?.();
    // Owned twice over: by the scope that sent the intent, and by the core's
    // read ownership, which a newer read or a publication supersedes. Either
    // ending retires the read silently. It may publish only inside its
    // absolute deadline; a result arriving later expires it instead.
    const [owner, reading, live] = context.read(planId);
    const deadline = clockNow() + INTENT_BUDGET_MS;
    let over = false;
    const end = () => {
      over = true;
      clock.clearTimeout(timer);
      if (reads.get(planId) === stop) reads.delete(planId);
    };
    const stop = () => {
      if (over) return;
      end();
      owner.abort();
    };
    const expire = () => {
      if (over) return;
      // Authority to report is read before the read is ended.
      const authorized = !scope.aborted && !owner.signal.aborted;
      end();
      owner.abort();
      if (authorized)
        context.report({ code: "unavailable", id: "plan-read" }, true);
    };
    const timer = clock.setTimeout(expire, INTENT_BUDGET_MS);
    onAbort(scope, stop);
    onAbort(owner.signal, stop);
    reads.set(planId, stop);
    const settle = (apply: (owned: boolean) => unknown) => {
      if (!over && clockNow() >= deadline) expire();
      if (over) return live();
      end();
      apply(live());
    };
    reading.then(
      (record) => settle((owned) => owned && context.client.setPlan(record)),
      (error: unknown) =>
        settle(
          (owned) =>
            owned &&
            !scope.aborted &&
            context.report(readProblem(error, "plan-read"), true),
        ),
    );
  };
  const fail = (
    live: Live,
    failure: IntentFailure,
    delivery: IntentOverlay["delivery"],
    contained = false,
  ) => {
    const overlay = { ...live.overlay, delivery };
    live.overlay = {
      ...overlay,
      lastProblem: { key: keyOf(overlay, failure), cause: failure },
    };
    live.failed = ++failures;
    syncAlert(false, contained);
    publish(contained);
  };
  const attempt = (
    planId: string,
    live: Live,
    deadlineAt: number,
    contained = false,
    // Readings the caller already took, so a host that fails on a later
    // call cannot leave the intent half sent.
    taken?: { now: number; online: boolean },
  ) => {
    const waiters = live.waiting.splice(0);
    if (live.scope.aborted) {
      settleAll(waiters);
      retire(planId, live);
      syncAlert(false, contained);
      publish(contained);
      return;
    }
    if (live.capability && !allowed(live.capability)) {
      context.report({ code: "unavailable", id: live.capability }, contained);
      settleAll(waiters);
      retire(planId, live);
      syncAlert(false, contained);
      publish(contained);
      return;
    }
    if (live.retryTimer !== undefined) {
      clock.clearTimeout(live.retryTimer);
      live.retryTimer = undefined;
    }
    live.retryWait = undefined;
    const { retryAt: ignored, ...overlay } = live.overlay;
    void ignored;
    live.overlay = { ...overlay, delivery: "sending" };
    // A rate-limited intent being sent has finished its wait, so the shared
    // alert may now offer Retry. A replacing intent with no failure of its
    // own leaves the shown alert until it settles.
    if (live.overlay.lastProblem?.cause === "rate-limited")
      syncAlert(false, contained);
    // Proven not dispatched (offline, or the operation's budget already
    // spent): the port is not called.
    const now = taken ? taken.now : clockNow();
    const spent = now >= deadlineAt;
    if (spent || !(taken ? taken.online : context.readOnline())) {
      fail(live, spent ? "timeout" : "offline", "not-sent", contained);
      settleAll(waiters);
      return;
    }
    const id = ++sequence;
    const current: Attempt = { id, timer: undefined, waiters };
    live.attempt = current;
    publish(contained);
    const expire = () => {
      end();
      fail(live, "timeout", "uncertain", true);
      factualRead(planId, live.scope);
      settleAll(waiters);
    };
    // An outcome counts only for the current attempt within its deadline;
    // one arriving after the deadline (before the timer ran) expires it.
    const isCurrent = () => {
      if (live.attempt !== current || lives.get(planId) !== live) return false;
      if (clockNow() < deadlineAt) return true;
      expire();
      return false;
    };
    const end = () => {
      clock.clearTimeout(current.timer);
      live.attempt = undefined;
    };
    current.timer = clock.setTimeout(() => {
      if (live.attempt === current && lives.get(planId) === live) expire();
    }, deadlineAt - now);
    const callback = "plans.intent";
    let delivery: Promise<PlanIntentReply>;
    try {
      delivery = context.config.plans!.intent!(live.overlay.request);
    } catch (error) {
      // A recovery triggered by a completed read must not fail that read or
      // the other waiting intents: the throw ends this attempt through the
      // rejection handler, as an adapter rejection with no status does.
      if (!contained) {
        reportHostError(callback, error, NOT_CANCELLED);
        throw error;
      }
      delivery = Promise.reject(error);
    }
    delivery.then(
      (reply) => {
        if (!isCurrent()) return;
        if (answers(reply, live.overlay.request)) {
          end();
          // Resolved: the notice copies the reply's own facts.
          const { slotVersion, ...facts } = reply;
          retire(planId, live);
          syncAlert(true, contained);
          context.publish(
            {
              intentNotice: { ...facts, resolvedSlotVersion: slotVersion },
            },
            contained,
          );
          publish(contained);
        } else {
          end();
          context.report({ code: "unavailable", id: "intent" }, contained);
          fail(live, "connection-lost", "uncertain", contained);
        }
        factualRead(planId, live.scope);
        settleAll(waiters);
      },
      (error: { status?: unknown; retryAfter?: unknown }) => {
        const stillCurrent = isCurrent();
        reportHostError(callback, error, !stillCurrent);
        if (!stillCurrent) return;
        end();
        const status =
          typeof error === "object" && error ? error.status : undefined;
        if (status === 401) {
          fail(live, "sign-in", "not-sent", contained);
          context.report({ code: "sign-in", id: "intent" }, contained);
        } else if (status === 403)
          fail(live, "forbidden", "not-sent", contained);
        else if (status === 429) {
          const seconds =
            // Only a whole number of seconds, as the Retry-After header has.
            Number.isInteger(error.retryAfter) &&
            (error.retryAfter as number) >= 0
              ? (error.retryAfter as number)
              : 1;
          if (live.retryTimer !== undefined) {
            clock.clearTimeout(live.retryTimer);
            live.retryTimer = undefined;
          }
          let notified = false;
          let checkingClock = false;
          const wait: RetryWait = createRetryWait(
            { now: clockNow },
            seconds,
            (deadline, now) => {
              if (lives.get(planId) !== live || live.retryWait !== wait) return;
              if (checkingClock) {
                if (live.retryTimer !== undefined)
                  clock.clearTimeout(live.retryTimer);
                live.retryTimer = undefined;
                checkingClock = false;
              }
              if (!Object.is(live.overlay.retryAt, deadline)) {
                live.overlay = { ...live.overlay, retryAt: deadline };
                // A renderer can observe clock recovery during its render.
                void Promise.resolve().then(() => {
                  if (lives.get(planId) === live && live.retryWait === wait)
                    publish(true);
                });
              }
              if (live.retryTimer !== undefined || notified) return;
              const notify = () => {
                if (lives.get(planId) !== live || live.retryWait !== wait)
                  return;
                live.retryTimer = undefined;
                if (live.overlay.lastProblem?.cause !== "rate-limited") return;
                const current = clockNow();
                if (!Number.isFinite(current)) {
                  live.retryTimer = clock.setTimeout(
                    notify,
                    RETRY_CLOCK_RECHECK_MS,
                  );
                  return;
                }
                if (current < deadline) {
                  wait.deadline(current);
                  return;
                }
                notified = true;
                syncAlert(false, true);
              };
              live.retryTimer = clock.setTimeout(
                notify,
                Math.min(Math.max(deadline - now, 0), MAX_TIMEOUT_MS),
              );
            },
          );
          live.retryWait = wait;
          live.overlay = {
            ...live.overlay,
            retryAt: wait.deadline(),
          };
          const recheck = (): void => {
            if (
              !checkingClock ||
              lives.get(planId) !== live ||
              live.retryWait !== wait
            )
              return;
            live.retryTimer = undefined;
            if (!Number.isFinite(wait.deadline()))
              live.retryTimer = clock.setTimeout(
                recheck,
                RETRY_CLOCK_RECHECK_MS,
              );
          };
          if (!Number.isFinite(live.overlay.retryAt)) {
            checkingClock = true;
            live.retryTimer = clock.setTimeout(recheck, RETRY_CLOCK_RECHECK_MS);
          }
          fail(live, "rate-limited", "not-sent", contained);
        } else {
          // The request may have left: the outcome is unknown.
          fail(live, "connection-lost", "uncertain", contained);
          factualRead(planId, live.scope);
        }
        settleAll(waiters);
      },
    );
  };
  const deferredPlans = new Set<string>();
  const deadlines = new Map<string, number>();
  const flush = () => {
    for (const planId of deferredPlans) {
      const live = lives.get(planId);
      if (live && !live.attempt)
        attempt(
          planId,
          live,
          deadlines.get(planId) ?? clockNow() + INTENT_BUDGET_MS,
          true,
        );
    }
    deferredPlans.clear();
    deadlines.clear();
  };
  const press = (item: IntentPress, deferred = false, contained = false) => {
    const planId = item.captured.record.id;
    if (item.scope.aborted) return item.done();
    if (item.capability && !allowed(item.capability)) {
      context.report({ code: "unavailable", id: item.capability }, contained);
      return item.done();
    }
    const request = buildIntent(captureFrom(item.captured), item.cause);
    const live = lives.get(planId);
    if (live && live.overlay.kind === request.kind) {
      if (semantic(live.overlay.request) !== semantic(request)) {
        context.report({ code: "refused", id: "intentPending" }, contained);
        return item.done();
      }
      // The same intent: join it.
      if (live.attempt) live.attempt.waiters.push(item.done);
      else if (deferredPlans.has(planId)) live.waiting.push(item.done);
      else item.done();
      return;
    }
    if (live && RANK[request.kind] <= RANK[live.overlay.kind]) {
      context.report({ code: "refused", id: "intentPending" }, contained);
      return item.done();
    }
    // The replacing intent carries the plan on: the shown alert stays until
    // it settles, so its own failure is compared with what the user sees.
    if (live) retire(planId, live);
    const next: Live = {
      overlay: {
        planId,
        kind: request.kind,
        request,
        producer: item.producer,
        delivery: "sending",
        ownRun: item.ownRun,
      },
      scope: item.scope,
      ...(item.capability ? { capability: item.capability } : {}),
      waiting: [item.done],
      autoRetried: false,
    };
    lives.set(planId, next);
    onScopeEnd(planId, next);
    if (deferred) {
      // The batch of presses made during the load is decided first; only
      // the surviving intent of each plan is delivered.
      if (!deferredPlans.size) void Promise.resolve().then(flush);
      deferredPlans.add(planId);
      deadlines.set(planId, item.startedAt + INTENT_BUDGET_MS);
      publish(contained);
    } else attempt(planId, next, item.startedAt + INTENT_BUDGET_MS, contained);
  };
  const onScopeEnd = (planId: string, live: Live) => {
    live.scope.addEventListener(
      "abort",
      () => {
        if (lives.get(planId) !== live) return;
        retire(planId, live);
        syncAlert();
        publish();
      },
      { once: true },
    );
  };
  return {
    press,
    submit: (record, kind, cause, ownRun, pressedAt, contained = false) =>
      new Promise<void>((done) =>
        press(
          {
            captured: {
              record,
              kind,
              correlation: context.readId(),
            },
            cause,
            producer: cause === "user" ? "user" : "automatic",
            scope: context.scope(),
            ...(kind === "leave" ? { capability: "plan-leave" } : {}),
            ownRun,
            startedAt: pressedAt ?? clockNow(),
            done,
          },
          pressedAt !== undefined,
          contained,
        ),
      ),
    retryAt(planId, now) {
      const live = lives.get(planId);
      if (live?.overlay.lastProblem?.cause !== "rate-limited") return undefined;
      return live.retryWait?.deadline(now) ?? live.overlay.retryAt;
    },
    status(planId) {
      const live = lives.get(planId);
      if (!live) return Promise.resolve();
      return new Promise<void>((resolve) => {
        if (live.attempt) {
          live.attempt.waiters.push(resolve);
          return;
        }
        if (live.overlay.lastProblem?.cause === "rate-limited") {
          const now = clockNow();
          const retryAt = live.retryWait?.deadline(now) ?? live.overlay.retryAt;
          if (
            !Number.isFinite(now) ||
            retryAt === undefined ||
            !Number.isFinite(retryAt) ||
            now < retryAt
          ) {
            context.report(
              {
                code: "rate-limited",
                id: "intent",
                retryAfter:
                  Number.isFinite(now) &&
                  retryAt !== undefined &&
                  Number.isFinite(retryAt)
                    ? Math.ceil((retryAt - now) / 1000)
                    : (live.retryWait?.seconds ?? 1),
              },
              UNCONTAINED,
            );
            resolve();
            return;
          }
        }
        live.waiting.push(resolve);
        attempt(planId, live, clockNow() + INTENT_BUDGET_MS);
      });
    },
    authenticated(contained: boolean) {
      for (const [planId, live] of lives)
        if (signInRetryAllowed(live)) {
          let taken: { now: number; online: boolean };
          try {
            // Read before the retry changes anything, and hand the readings
            // on: a platform that cannot answer must leave the intent waiting
            // for the user's Retry, not half sent.
            taken = { now: clockNow(), online: context.readOnline() };
          } catch (error) {
            // Already reported by the platform helper; a completed read must
            // not fail over it.
            if (contained) continue;
            throw error;
          }
          live.autoRetried = true;
          attempt(planId, live, taken.now + INTENT_BUDGET_MS, contained, taken);
        }
    },
    pending: (planId) => lives.has(planId),
    keepReview(record) {
      const view = record?.recovery;
      const phase = view?.phase;
      const capabilities = context.client.getSnapshot().capabilities;
      const disabled = !capabilities.includes("plan-keep")
        ? "capabilityMissing"
        : !view?.executionId || !capabilities.includes("plan-recovery")
          ? "keepNoDecision"
          : view.sealed
            ? "sealed"
            : phase === "forward-active"
              ? "keepBlockedActive"
              : (view.unknownCount ?? 0) > 0 ||
                  (phase !== "readback" &&
                    phase !== "completed" &&
                    phase !== "left-known")
                ? "keepBlockedUnknown"
                : undefined;
      if (disabled) return { disabled };
      const remaining = view!.remaining ?? 0;
      const review = {
        review:
          remaining > 0
            ? ("forward-only" as const)
            : ("end-retention" as const),
        remaining,
        acknowledgment: acknowledgmentOf(record!),
      };
      keepReviews.set(review, {
        source: {
          record: record!,
          kind: "keep",
          correlation: context.readId(),
        },
        scope: context.scope(),
      });
      return review;
    },
    keepChanges(review) {
      // Only a review this machine issued, sent exactly as it was captured.
      const issued = keepReviews.get(review);
      if (!issued) {
        context.report({ code: "unavailable", id: "plan-keep" }, UNCONTAINED);
        return Promise.resolve();
      }
      return new Promise<void>((done) =>
        press({
          captured: issued.source,
          cause: "user",
          producer: "user",
          scope: issued.scope,
          capability: "plan-keep",
          ownRun: false,
          startedAt: clockNow(),
          done,
        }),
      );
    },
  };
}
