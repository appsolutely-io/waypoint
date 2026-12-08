// The monotone gate every protected plan record passes, wherever it comes
// from: a lower revision never regresses facts, an equal revision must be
// the same record by content, and a record for another conversation or
// generation is a peer error that keeps the stored record.
import type { PlanRecord } from "../protocol/generated";
import { sameJson } from "./same-json";

/** What the gate keeps for a protected plan it adopted. */
export interface AdoptedEntry {
  generation: string;
  revision: number;
  // The record as first received, serialised once at adoption. It is kept
  // as received and never compared: an equal read never rewrites it.
  bytes: string;
  // The first-adopted record itself, whose strings (each step's canonical
  // request body among them) stay byte for byte as received.
  record: PlanRecord;
}

export type GateDecision = "adopt" | "ignore" | "error";

/** The entry for a record with a recovery view, as first received. */
export const adoptedEntry = (plan: PlanRecord): AdoptedEntry => {
  const bytes = JSON.stringify(plan);
  return {
    generation: plan.recovery!.generation,
    revision: plan.recovery!.revision,
    bytes,
    record: JSON.parse(bytes) as PlanRecord,
  };
};

export function gateDecision(
  plan: PlanRecord,
  stored: AdoptedEntry | undefined,
  conversationId: string,
): GateDecision {
  const view = plan.recovery;
  // A protected plan never silently becomes a legacy one.
  if (!view) return stored ? "error" : "adopt";
  // A profile, phase or capability this client lacks is shown read-only;
  // the monotone rules hold for every profile, so their fields must be
  // there and well typed.
  if (
    typeof view.generation !== "string" ||
    !Number.isSafeInteger(view.revision) ||
    view.revision < 0 ||
    view.conversationId !== conversationId ||
    (stored && stored.generation !== view.generation)
  )
    return "error";
  if (!stored || view.revision > stored.revision) return "adopt";
  if (view.revision < stored.revision) return "ignore";
  // Object key order does not matter; strings, including canonical request
  // bytes, compare exactly.
  return sameJson(plan, stored.record) ? "ignore" : "error";
}
