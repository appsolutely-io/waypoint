import type {
  FinalHistory,
  IntentCause,
  IntentKind,
  WinnerKind,
  IntentTarget,
  KeptFact,
  PlanIntentReply,
} from "../../src/protocol/generated";
import {
  FINAL_HISTORY_RELATIONS,
  INTENT_CAUSES,
  INTENT_KINDS,
  WINNER_KINDS,
  INTENT_REQUEST_KEYS,
  INTENT_TARGET_TYPES,
  KEEP_EFFECTS,
  SAVED_DISPOSITION_PHASES,
} from "../../src/protocol/plan-values";

type Assert<T extends true> = T;
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

export type IntentKindCoverage = Assert<
  Equal<(typeof INTENT_KINDS)[number], IntentKind>
>;
export type IntentCauseCoverage = Assert<
  Equal<(typeof INTENT_CAUSES)[number], IntentCause>
>;
export type WinnerKindCoverage = Assert<
  Equal<(typeof WINNER_KINDS)[number], WinnerKind>
>;
export type IntentTargetCoverage = Assert<
  Equal<(typeof INTENT_TARGET_TYPES)[number], IntentTarget["type"]>
>;
export type KeepEffectCoverage = Assert<
  Equal<(typeof KEEP_EFFECTS)[number], KeptFact["keepEffect"]>
>;
export type FinalHistoryRelationCoverage = Assert<
  Equal<
    (typeof FINAL_HISTORY_RELATIONS)[number],
    Exclude<FinalHistory["relation"], undefined>
  >
>;
export type IntentRequestKeyCoverage = Assert<
  Equal<
    (typeof INTENT_REQUEST_KEYS)[number],
    Exclude<PlanIntentReply["requestKey"], undefined>
  >
>;
export type SavedDispositionPhaseCoverage = Assert<
  Equal<
    (typeof SAVED_DISPOSITION_PHASES)[number],
    NonNullable<PlanIntentReply["savedDisposition"]>["phase"]
  >
>;
