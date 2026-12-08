import type { IntentCause, IntentKind, RecoveryPhase } from "./generated";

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
