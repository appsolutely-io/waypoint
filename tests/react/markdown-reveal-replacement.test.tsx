// @vitest-environment jsdom
// A reply being written that is replaced by one with a different start
// reveals the replacement from its own first word, even when more of the
// replacement arrives before its next animation frame, and even when it
// arrives in the same render as a frame of the replaced reply.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Markdown from "../../src/react/markdown";
import { installBrowserClock } from "../support/browser-clock";
import { frame, mountReply } from "../support/reply-reveal";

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

it.each([false, true])(
  "a replacement that lands in the same render as a frame of the replaced reply is revealed from its own beginning, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Alpha Beta Gamma", true);
    expect(view.container.textContent).toBe("Alpha");
    // The frame's words of the replaced reply and the replacement text
    // reach React together, so one render shows them both.
    act(() => {
      vi.advanceTimersToNextFrame();
      view.draw("Delta epsilon", true);
    });
    expect(
      view.container.textContent,
      "The replacement shows none of the replaced reply's progress",
    ).toBe("");
    // That render committed once: the frame's words never reached the
    // screen on their own.
    expect(view.committed).toEqual(["Alpha", ""]);
    frame();
    expect(view.container.textContent).toBe("Delta");
  },
);
