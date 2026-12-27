import { afterEach, expect, it, vi } from "vitest";
import { createBrowserPlatform } from "../../src/browser/platform";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("constructs without consulting browser globals and uses epoch time and native timers", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1700000000000);
  vi.stubGlobal("navigator", undefined);
  vi.stubGlobal("document", undefined);
  const platform = createBrowserPlatform();
  expect(platform.online()).toBe(true);
  expect(platform.visibility()).toBe(true);
  expect(platform.clock.now()).toBe(Date.now());
  const run = vi.fn();
  const handle = platform.clock.setTimeout(run, 10);
  platform.clock.clearTimeout(handle);
  vi.advanceTimersByTime(20);
  expect(run).not.toHaveBeenCalled();
  platform.clock.setTimeout(run, 5);
  vi.advanceTimersByTime(5);
  expect(run).toHaveBeenCalledOnce();
});

it("subscribes to browser changes only while requested", () => {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible",
  });
  const navigator = { onLine: true };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("navigator", navigator);
  const platform = createBrowserPlatform();
  const online = vi.fn();
  const visible = vi.fn();
  const stopOnline = platform.subscribeOnline!(online);
  const stopVisible = platform.subscribeVisibility!(visible);
  navigator.onLine = false;
  window.dispatchEvent(new Event("offline"));
  expect(platform.online()).toBe(false);
  expect(online).toHaveBeenLastCalledWith(false);
  navigator.onLine = true;
  window.dispatchEvent(new Event("online"));
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(platform.visibility()).toBe(false);
  expect(visible).toHaveBeenLastCalledWith(false);
  stopOnline();
  stopOnline();
  stopVisible();
  window.dispatchEvent(new Event("offline"));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(online).toHaveBeenCalledTimes(2);
  expect(visible).toHaveBeenCalledOnce();
});

it("makes v4 UUIDs with getRandomValues even without randomUUID", () => {
  let byte = 0;
  vi.stubGlobal("crypto", {
    getRandomValues: (bytes: Uint8Array): Uint8Array => {
      bytes.fill(byte++);
      return bytes;
    },
  });
  const platform = createBrowserPlatform();
  expect(platform.ids()).toBe("00000000-0000-4000-8000-000000000000");
  expect(platform.ids()).toBe("01010101-0101-4101-8101-010101010101");
});

it("does not invent ids when cryptographic randomness is unavailable", () => {
  vi.stubGlobal("crypto", undefined);
  const platform = createBrowserPlatform();
  expect(() => platform.ids()).toThrow("Random identifiers unavailable");
});
