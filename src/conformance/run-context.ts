import type { ScopeSignal } from "../core/scope";

export const CONFORMANCE_TIMING = { deadlineMs: 5000, pollMs: 250 } as const;
export const CONFORMANCE_RUN_TIMEOUT_MS = 600000;

export interface ConformanceRun {
  id(label: string): string;
  content(label: string): string;
  pollMs: number;
  deadlineMs: number;
  signal?: ScopeSignal;
  progress?: { failures: string[]; scenarios: string[]; skipped: string[] };
}

let serial = 0;

export function createConformanceRun(
  timing: Pick<
    ConformanceRun,
    "pollMs" | "deadlineMs" | "signal"
  > = CONFORMANCE_TIMING,
): ConformanceRun {
  const token = `${Date.now().toString(36)}-${(++serial).toString(36)}-${Math.random().toString(36).slice(2)}`;
  return {
    ...timing,
    id: (label: string): string => `${label}-${token}`,
    content: (label: string): string => `${label} ${token}`,
  };
}
