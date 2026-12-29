// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { restoreBrowserClockAfterPendingTimers } from "./browser-clock";

it("keeps real animation frames running after a focused button is disabled and removed under the fake clock", async () => {
  const button = document.createElement("button");
  document.body.append(button);
  let frame: number | undefined;
  try {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    button.focus();
    expect(document.activeElement).toBe(button);
    button.disabled = true;
    button.remove();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await restoreBrowserClockAfterPendingTimers();

    const callback = vi.fn();
    frame = requestAnimationFrame(callback);
    await expect.poll(() => callback).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    if (frame !== undefined) cancelAnimationFrame(frame);
    button.remove();
  }
});
