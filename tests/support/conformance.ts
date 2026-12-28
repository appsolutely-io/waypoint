import { vi } from "vitest";
import * as runContext from "../../src/conformance/run-context";

export const FAST = { clientIdDeadlineMs: 300, clientIdPollMs: 25 } as const;
const createRun = runContext.createConformanceRun;

export function useFastConformance(): void {
  // Standalone entry points do not accept observation timing options.
  vi.spyOn(runContext, "createConformanceRun").mockImplementation((timing) =>
    createRun(
      timing ?? {
        deadlineMs: FAST.clientIdDeadlineMs,
        pollMs: FAST.clientIdPollMs,
      },
    ),
  );
}
