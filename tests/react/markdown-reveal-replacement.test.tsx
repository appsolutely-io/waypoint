// @vitest-environment jsdom
// A reply being written that is replaced by one with a different start
// reveals the replacement from its own first word, even when more of the
// replacement arrives before its next animation frame.
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Markdown from "../../src/react/markdown";
import { installBrowserClock } from "../support/browser-clock";
import { frame } from "../support/reply-reveal";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("a replacement that grows before its next frame is revealed from its own beginning", () => {
  installBrowserClock();
  const view = render(<Markdown text="Alpha Beta added tail" writing />);
  frame();
  expect(view.container.textContent).toBe("Alpha Beta");
  frame();
  expect(view.container.textContent).toBe("Alpha Beta added");
  view.rerender(<Markdown text="Gamma delta epsilon zeta" writing />);
  view.rerender(<Markdown text="Gamma delta epsilon zeta eta" writing />);
  expect(
    view.container.textContent,
    "The replacement waits for its first frame: none of it is shown yet",
  ).toBe("");
  frame();
  expect(
    view.container.textContent,
    "The replacement's first frame shows its first word",
  ).toBe("Gamma");
});
