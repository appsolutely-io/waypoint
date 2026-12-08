import type { PlatformPorts } from "./client";

export const MAX_TIMEOUT_MS: number = 2_147_483_647;

export interface RetryWait {
  readonly seconds: number;
  deadline(now?: number): number;
}

export function createRetryWait(
  clock: Pick<PlatformPorts["clock"], "now">,
  seconds: number,
  observe?: (deadline: number, now: number) => void,
): RetryWait {
  let until: number | undefined;
  return {
    seconds,
    deadline(now = clock.now()): number {
      if (until === undefined && Number.isFinite(now)) {
        const candidate = now + seconds * 1000;
        if (Number.isFinite(candidate)) until = candidate;
      }
      if (until !== undefined && Number.isFinite(now)) observe?.(until, now);
      return until ?? NaN;
    },
  };
}
