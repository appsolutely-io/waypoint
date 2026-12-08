import type {
  FinalHistory,
  IntentCause,
  IntentKind,
  IntentTarget,
  KeptFact,
  PlanIntentReply,
  RecoveryPhase,
} from "./generated";

export const RECOVERY_PHASES = [
  "proposal",
  "initial-review",
  "forward-active",
  "readback",
  "completed",
  "cancelled",
  "left-known",
  "left-unconfirmed",
  "left-reopened",
] as const satisfies readonly RecoveryPhase[];

export const INTENT_KINDS: readonly IntentKind[] = [
  "stop",
  "cancel-initial",
  "cancel-review",
  "leave",
  "keep",
];

export const INTENT_CAUSES: readonly IntentCause[] = [
  "user",
  "connection-lost",
  "renewal-refused",
  "step-failed",
  "step-up-failed",
  "identity-lost",
  "attribution-missing",
  "plan-changed",
  "adapter-configuration",
];

export const INTENT_TARGET_TYPES = [
  "generation",
  "review",
  "execution",
] as const satisfies readonly IntentTarget["type"][];

export const KEEP_EFFECTS = [
  "forward-closed",
  "decision-closed",
  "retention-ended",
  "leave-completed",
] as const satisfies readonly KeptFact["keepEffect"][];

export const FINAL_HISTORY_RELATIONS = [
  "keptElsewhere",
  "leaveCompletedByKeep",
  "leaveCoveredByKeep",
] as const satisfies readonly Exclude<FinalHistory["relation"], undefined>[];

export const INTENT_REQUEST_KEYS = [
  "requestAlreadyStopped",
  "requestTargetStopped",
] as const satisfies readonly Exclude<
  PlanIntentReply["requestKey"],
  undefined
>[];

export const SAVED_DISPOSITION_PHASES = [
  "left-known",
  "left-unconfirmed",
] as const satisfies readonly NonNullable<
  PlanIntentReply["savedDisposition"]
>["phase"][];
