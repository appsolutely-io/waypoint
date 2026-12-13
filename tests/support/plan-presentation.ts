import type {
  ConfirmationRecord,
  PlanRecord,
} from "../../src/protocol/generated";
import samples from "../protocol/samples.json" with { type: "json" };

export const titles = [
  ["Original heading", "Revised heading"],
  ["Original summary", "Revised summary"],
] as const;
export const valuedItems: ConfirmationRecord["items"] = titles.map(
  ([before, after], index) => ({
    label: `Update entry ${index + 1}`,
    before,
    after,
  }),
);
export function presentationRecord(
  items: ConfirmationRecord["items"] = valuedItems,
): PlanRecord {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  record.confirmation = {
    ...record.confirmation!,
    expiresAt: "2999-01-01T00:00:00Z",
    heading: "Review these updates",
    items: structuredClone(items),
    actionLabel: "Apply updates",
  };
  if (record.plan.kind === "immediate" && record.plan.stage === "final") {
    const original = record.plan.steps[0]!;
    record.plan.steps = titles.map(([before, after], index) => ({
      ...structuredClone(original),
      id: `internal-step-${index}`,
      resource: "internal-resource",
      operation: "internal-operation",
      rows: [`internal-row-${index}`],
      fields: ["internal-field"],
      before: { "internal-field": before },
      after: { "internal-field": after },
      tier: index ? "sensitive" : "low",
      undo: index ? "none" : "compare-and-set",
      stepUp: index > 0,
    }));
    record.plan.stepUpCount = 1;
  }
  return record;
}
export const presentationLabels = {
  resource: () => "Document",
  field: () => "Heading",
};
