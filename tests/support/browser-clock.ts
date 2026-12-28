import { vi } from "vitest";

const MAX_TIMER_DRAIN_PASSES = 20;

export async function restoreBrowserClockAfterPendingTimers(): Promise<void> {
  try {
    // Discarding jsdom's pending rendering timer can strand future animation frames.
    for (let pass = 0; vi.getTimerCount() > 0; pass++) {
      if (pass === MAX_TIMER_DRAIN_PASSES)
        throw new Error(
          "Pending browser timers did not drain before clock restore",
        );
      await vi.runOnlyPendingTimersAsync();
    }
  } finally {
    vi.useRealTimers();
  }
}

export function installBrowserClock(): () => void {
  vi.useFakeTimers({
    toFake: [
      "performance",
      "setTimeout",
      "clearTimeout",
      ...(typeof requestAnimationFrame === "function"
        ? (["requestAnimationFrame", "cancelAnimationFrame"] as const)
        : []),
    ],
  });
  const idle = new Map<number, IdleRequestCallback>();
  let nextIdle = 0;
  vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
    idle.set(++nextIdle, callback);
    return nextIdle;
  });
  vi.stubGlobal("cancelIdleCallback", (handle: number) => idle.delete(handle));
  return () => {
    idle.clear();
    vi.clearAllTimers();
    // Fake timers must retain their installed function markers until uninstall.
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
}
