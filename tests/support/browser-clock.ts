import { vi } from "vitest";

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
