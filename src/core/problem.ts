import type { Problem } from "../protocol/generated";

export class ConversationReadError extends Error {
  /** A validated typed problem from the response, without any raw body. */
  readonly problem?: Problem;
  constructor(
    readonly conversationId: string,
    readonly status: number,
    problem?: unknown,
  ) {
    super("Conversation read failed");
    this.name = "ConversationReadError";
    const candidate = problem as Partial<Problem> | null | undefined;
    if (
      candidate &&
      typeof candidate.id === "string" &&
      candidate.id !== "" &&
      PROBLEM_CODES.includes(candidate.code!)
    )
      this.problem = asProblem(candidate, candidate.id);
  }
}
const MAX_HOST_DETAIL_LENGTH = 128;
export function hostDetail(value: unknown): Problem["host"] {
  if (value === null) return null;
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as { code?: unknown; qualifier?: unknown };
  const valid = (text: unknown): text is string =>
    typeof text === "string" &&
    [...text].length > 0 &&
    [...text].length <= MAX_HOST_DETAIL_LENGTH;
  if (
    !valid(candidate.code) ||
    (candidate.qualifier !== undefined && !valid(candidate.qualifier))
  )
    return undefined;
  return {
    code: candidate.code,
    ...(candidate.qualifier !== undefined && {
      qualifier: candidate.qualifier,
    }),
  };
}
export function asProblem(error: unknown, id: string): Problem {
  const candidate = error as Partial<Problem> | null;
  const code = candidate?.code;
  const reason = candidate?.confirmation?.reason;
  const wait = candidate?.retryAfter;
  const host = hostDetail(candidate?.host);
  return PROBLEM_CODES.includes(code!)
    ? {
        code: code!,
        id,
        ...(host !== undefined && { host }),
        ...(code === "refused" &&
          REASONS.includes(reason!) && { confirmation: { reason: reason! } }),
        ...(Number.isInteger(wait) && wait! >= 0 && { retryAfter: wait }),
      }
    : { code: "in-doubt", id };
}
/** A failed read's problem: a host's whole-second wait makes it a rate limit. */
export function readProblem(error: unknown, id: string): Problem {
  const normalized = asProblem(
    error instanceof ConversationReadError ? error.problem : error,
    id,
  );
  const { retryAfter, host } = normalized;
  return {
    code: retryAfter === undefined ? "unavailable" : "rate-limited",
    id,
    ...(retryAfter !== undefined && { retryAfter }),
    ...(host !== undefined && { host }),
  };
}

const REASONS = ["expired", "used", "stale", "mismatch", "missing"];
const PROBLEM_CODES: readonly Problem["code"][] = [
  "update-required",
  "in-doubt",
  "replaced",
  "retryable",
  "refused",
  "closed",
  "full",
  "declined",
  "unavailable",
  "sign-in",
  "rate-limited",
  "step-up-cancelled",
  "mismatch",
  "invalid-read",
  "invalid-plan",
  "needs-attention",
  "stopped",
  "plan-changed",
  "agreement-expired",
  "attachments-lost",
];
