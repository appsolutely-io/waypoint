export const CONFORMANCE_TIMING = { deadlineMs: 5000, pollMs: 250 } as const;

export interface ConformanceRun {
  id(label: string): string;
  content(label: string): string;
  pollMs: number;
  deadlineMs: number;
}

let serial = 0;

export function createConformanceRun(
  timing: { pollMs: number; deadlineMs: number } = CONFORMANCE_TIMING,
): ConformanceRun {
  const token = `${Date.now().toString(36)}-${(++serial).toString(36)}-${Math.random().toString(36).slice(2)}`;
  return {
    ...timing,
    id: (label: string): string => `${label}-${token}`,
    content: (label: string): string => `${label} ${token}`,
  };
}
