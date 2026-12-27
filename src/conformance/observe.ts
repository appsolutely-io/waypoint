import type { ScopeSignal } from "../core/scope";
import type { ConformanceRun } from "./run-context";

declare const setTimeout: (callback: () => void, ms: number) => unknown;

type Timing = Pick<ConformanceRun, "pollMs" | "deadlineMs">;

export async function allUnchanged(
  reads: readonly (() => Promise<boolean | undefined>)[],
): Promise<boolean | undefined> {
  let readable = true;
  for (const read of reads) {
    const value = await read().catch(() => undefined);
    if (value === false) return false;
    if (value === undefined) readable = false;
  }
  return readable ? true : undefined;
}

export async function readAvailable<T>(
  read: () => Promise<T | undefined>,
  timing: Timing,
  posted = Date.now(),
  signal?: ScopeSignal,
): Promise<T | undefined> {
  for (;;) {
    if (signal?.aborted) return undefined;
    const last = Date.now() - posted >= timing.deadlineMs;
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    if (last || signal?.aborted) return undefined;
    const wait = Math.min(
      timing.pollMs,
      Math.max(0, posted + timing.deadlineMs - Date.now()),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, wait));
  }
}

export async function refusalUnchanged(
  read: () => Promise<boolean | undefined>,
  timing: Timing,
  signal?: ScopeSignal,
): Promise<boolean> {
  const posted = Date.now();
  if ((await readAvailable(read, timing, posted, signal)) !== true)
    return false;
  await new Promise<void>((resolve) => setTimeout(resolve, timing.pollMs));
  return (await readAvailable(read, timing, posted, signal)) === true;
}
