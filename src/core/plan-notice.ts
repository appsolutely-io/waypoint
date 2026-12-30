import type { Problem } from "../protocol/generated";

export const planBusy = {
  code: "refused",
  id: "active-plan",
} as const satisfies Problem;
export const planStoppedHere = {
  code: "stopped",
  id: "plan-stopped-here",
} as const satisfies Problem;

export const planReadId = "plan-read";
export const stepUncertain = {
  code: "needs-attention",
  id: planReadId,
} as const satisfies Problem;

export function isPlanNotice(problem: Problem | null): boolean {
  return (
    !!problem &&
    ((problem.code === planBusy.code && problem.id === planBusy.id) ||
      (problem.code === planStoppedHere.code &&
        problem.id === planStoppedHere.id))
  );
}
