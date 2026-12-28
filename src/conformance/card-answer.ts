import type { ReplyAction } from "../protocol/generated";

export function namesAppliedAnswer(
  answer: unknown,
  applied: Pick<ReplyAction, "kind" | "clientReplyId" | "blockId" | "actionId">,
): boolean {
  if (answer === undefined) return true;
  if (typeof answer !== "object" || answer === null || Array.isArray(answer))
    return false;
  return Object.entries(applied).every(
    ([key, value]) => (answer as Record<string, unknown>)[key] === value,
  );
}
