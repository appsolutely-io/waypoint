import type { SpawnSyncReturns } from "node:child_process";

export const CHILD_TIMEOUT_SIGNAL: NodeJS.Signals = "SIGKILL";

export function childProcessDiagnostics(
  result: SpawnSyncReturns<string>,
  timeoutMs: number,
): string {
  return [
    `timeout: ${timeoutMs} ms`,
    `error: ${result.error?.message ?? "none"}`,
    `signal: ${result.signal ?? "none"}`,
    `stdout: ${result.stdout}`,
    `stderr: ${result.stderr}`,
  ].join("\n");
}
