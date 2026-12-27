import type { PlatformPorts } from "../core/client";

/** ids() throws without crypto.getRandomValues so identifiers never use weak randomness. */
export function createBrowserPlatform(): PlatformPorts {
  const online = (): boolean => globalThis.navigator?.onLine ?? true;
  const visibility = (): boolean =>
    typeof document === "undefined" || document.visibilityState !== "hidden";
  return {
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    online,
    visibility,
    ids() {
      if (typeof globalThis.crypto?.getRandomValues !== "function")
        throw new Error("Random identifiers unavailable");
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) =>
        byte.toString(16).padStart(2, "0"),
      );
      return [
        hex.slice(0, 4).join(""),
        hex.slice(4, 6).join(""),
        hex.slice(6, 8).join(""),
        hex.slice(8, 10).join(""),
        hex.slice(10).join(""),
      ].join("-");
    },
    subscribeOnline(listener) {
      if (typeof window === "undefined") return () => {};
      const target = window;
      const notify = (): void => listener(online());
      target.addEventListener("online", notify);
      target.addEventListener("offline", notify);
      return () => {
        target.removeEventListener("online", notify);
        target.removeEventListener("offline", notify);
      };
    },
    subscribeVisibility(listener) {
      if (typeof document === "undefined") return () => {};
      const target = document;
      const notify = (): void => listener(visibility());
      target.addEventListener("visibilitychange", notify);
      return () => target.removeEventListener("visibilitychange", notify);
    },
  };
}
