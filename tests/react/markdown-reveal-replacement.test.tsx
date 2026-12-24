// @vitest-environment jsdom
// A reply being written that is replaced by one with a different start
// reveals the replacement from its own first word, even when more of the
// replacement arrives before its next animation frame.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Markdown from "../../src/react/markdown";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("a replacement that grows before its next frame is revealed from its own beginning", () => {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) =>
    frames.delete(handle),
  );
  const tick = () =>
    act(() => {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(16);
    });
  const view = render(<Markdown text="Alpha Beta added tail" writing />);
  tick();
  expect(view.container.textContent).toBe("Alpha Beta");
  tick();
  expect(view.container.textContent).toBe("Alpha Beta added");
  view.rerender(<Markdown text="Gamma delta epsilon zeta" writing />);
  view.rerender(<Markdown text="Gamma delta epsilon zeta eta" writing />);
  expect(
    view.container.textContent,
    "The replacement waits for its first frame: none of it is shown yet",
  ).toBe("");
  tick();
  expect(
    view.container.textContent,
    "The replacement's first frame shows its first word",
  ).toBe("Gamma");
});
