// @vitest-environment jsdom
// A reply being written appears a word at a time on animation frames,
// never a character at a time; a finished reply, or one read with reduced
// motion, appears whole.
import { it, expect, afterEach, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import Markdown, { nextReveal } from "../../src/react/markdown";
import { installBrowserClock } from "../support/browser-clock";
import { frame, hold, mountReply } from "../support/reply-reveal";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const words = "The first order shipped on Monday and arrived a day early.";

it("reveals up to whole words, and more of them the further it is behind", () => {
  const one = nextReveal(words, 0, "en");
  expect(words.slice(0, one)).toBe("The");
  const two = nextReveal(words, one, "en");
  expect(words.slice(0, two)).toBe("The first");
  // Far behind, it catches up by several words a frame.
  const long = `${words} `.repeat(20);
  const step = nextReveal(long, 0, "en");
  expect(long.slice(0, step).trim().split(/\s+/).length).toBeGreaterThan(2);
  expect(/\S$/.test(long.slice(0, step))).toBe(true);
  expect(nextReveal(words, words.length, "en")).toBe(words.length);
  // A last word may still be arriving: it is not shown half typed.
  expect(
    "Here is what cha".slice(0, nextReveal("Here is what cha", 8, "en")),
  ).toBe("Here is what");
  expect(nextReveal("Here is what cha", 12, "en")).toBe(12);
});

it("finds word boundaries in Chinese text", () => {
  const text = "订单周一发货，提前一天送达。";
  const next = nextReveal(text, 0, "zh-CN");
  expect(next).toBeGreaterThan(0);
  expect(next).toBeLessThan(text.length);
});

it("types a reply being written out over frames", async () => {
  const { container, rerender } = render(<Markdown text={words} writing />);
  const first = container.textContent ?? "";
  expect(first.length).toBeLessThan(words.length);
  // Up to the last word, which may still be arriving.
  await waitFor(
    () =>
      expect(container.textContent).toBe(
        "The first order shipped on Monday and arrived a day",
      ),
    { timeout: 3000 },
  );
  // Nothing more arrives: the last word shows after a moment.
  await waitFor(() => expect(container.textContent).toBe(words), {
    timeout: 3000,
  });
  rerender(<Markdown text={words} />);
  expect(container.textContent).toBe(words);
});

it.each([false, true])(
  "reveals replacement text after an equal-length first step, initially writing %s",
  (writing) => {
    installBrowserClock();
    const view = render(<Markdown text="Partial" writing={writing} />);
    hold();
    expect(view.container.textContent).toBe("Partial");
    view.rerender(<Markdown text="Version 1" writing />);
    frame();
    expect(view.container.textContent).toBe("Version");
    hold();
    expect(view.container.textContent).toBe("Version 1");
    view.rerender(<Markdown text="Partial" writing />);
    hold();
    expect(view.container.textContent).toBe("Partial");
  },
);

it("shows a finished reply whole at once", () => {
  const { container } = render(<Markdown text={words} />);
  expect(container.textContent).toBe(words);
});

it("shows the text whole at once with reduced motion", () => {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: query.includes("reduce"),
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
  );
  const { container } = render(<Markdown text={words} writing />);
  expect(container.textContent).toBe(words);
  expect(
    container.querySelector(".wp-markdown")?.hasAttribute("data-fade"),
  ).toBe(true);
});

it.each([false, true])(
  "keeps shown words on every render when only the unseen tail changes, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "The first old tail", true);
    frame();
    expect(view.container.textContent).toBe("The first");
    view.committed.length = 0;
    view.draw("The first corrected ending", true);
    for (let step = 0; step < 3; step++) frame();
    expect(view.committed.length).toBeGreaterThan(1);
    expect(
      view.committed.every((text) => text.startsWith("The first")),
      "Every committed render keeps the shown prefix",
    ).toBe(true);
  },
);

it.each([false, true])(
  "keeps a finished reply on screen when the same text is written again, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Alpha Beta", false);
    view.draw("Alpha Beta", true);
    expect(
      view.container.textContent,
      "Already displayed finished words stay visible",
    ).toBe("Alpha Beta");
  },
);

it.each([false, true])(
  "keeps shown words when text is appended to a reply being written, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Alpha Beta", true);
    // The last word waits for quiet time; no frame is pending.
    expect(view.container.textContent).toBe("Alpha");
    hold();
    expect(view.container.textContent).toBe("Alpha Beta");
    view.draw("Alpha Beta added tail", true);
    expect(
      view.container.textContent,
      "An append retains the displayed prefix",
    ).toBe("Alpha Beta");
    frame();
    expect(view.container.textContent).toBe("Alpha Beta added");
  },
);

it.each([false, true])(
  "keeps the words shown when a reply being written is drawn again with the same text, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Alpha Beta Gamma", true);
    frame();
    expect(view.container.textContent).toBe("Alpha Beta");
    view.draw("Alpha Beta Gamma", true);
    expect(view.container.textContent).toBe("Alpha Beta");
    hold();
    expect(view.container.textContent).toBe("Alpha Beta Gamma");
  },
);

it.each([false, true])(
  "starts a shorter replacement from its first word, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Alpha Beta added tail", true);
    frame();
    frame();
    expect(view.container.textContent).toBe("Alpha Beta added");
    view.draw("Alpha now", true);
    expect(view.container.textContent).toBe("");
    frame();
    expect(
      view.container.textContent,
      "A shorter replacement resets revealed progress",
    ).toBe("Alpha");
  },
);

it.each([false, true])(
  "shows nothing while the text is empty, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Alpha now", true);
    expect(view.container.textContent).toBe("Alpha");
    view.draw("", true);
    expect(view.container.textContent).toBe("");
  },
);

it.each([false, true])(
  "starts a different reply at its own first word, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Alpha now", true);
    expect(view.container.textContent).toBe("Alpha");
    view.draw("Omega words", true);
    expect(
      view.container.textContent,
      "A different reply starts at its own beginning",
    ).toBe("");
    frame();
    expect(view.container.textContent).toBe("Omega");
  },
);

it.each([false, true])(
  "shows a reply whole as soon as it is finished, with nothing left to reveal, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Omega words", true);
    expect(view.container.textContent).toBe("Omega");
    // Its last word is still waiting for quiet time.
    expect(vi.getTimerCount()).toBe(1);
    view.draw("Omega words", false);
    expect(view.container.textContent).toBe("Omega words");
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("holds an unfinished last word and reveals it after quiet time", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const view = render(<Markdown text="One last" writing />);
  expect(view.container.textContent).toBe("One");
  act(() => vi.advanceTimersByTime(399));
  expect(view.container.textContent).toBe("One");
  act(() => vi.advanceTimersByTime(1));
  expect(view.container.textContent).toBe("One last");
  view.rerender(<Markdown text="One last word" writing />);
  expect(view.container.textContent).toBe("One last");
  view.rerender(<Markdown text="One last word" />);
  expect(view.container.textContent).toBe("One last word");
  act(() => vi.advanceTimersByTime(400));
  expect(view.container.textContent).toBe("One last word");
});

it.each([false, true])(
  "keeps a finished reply whole and types only what is new when writing goes on, strict %s",
  (strict) => {
    installBrowserClock();
    // It ends before its last words are typed out, then it goes on.
    const view = mountReply(strict, "Alpha Beta Gamma Delta", true);
    view.draw("Alpha Beta Gamma Delta", false);
    view.draw("Alpha Beta Gamma Delta epsilon zeta", true);
    expect(view.container.textContent).toBe("Alpha Beta Gamma Delta");
    frame();
    expect(view.container.textContent).toBe("Alpha Beta Gamma Delta epsilon");
    hold();
    expect(view.container.textContent).toBe(
      "Alpha Beta Gamma Delta epsilon zeta",
    );
    expect(view.committed).toEqual([
      "Alpha",
      "Alpha Beta Gamma Delta",
      "Alpha Beta Gamma Delta",
      "Alpha Beta Gamma Delta epsilon",
      "Alpha Beta Gamma Delta epsilon zeta",
    ]);
  },
);

it.each([false, true])(
  "keeps the text shown under reduced motion when motion turns on, strict %s",
  (strict) => {
    let reduce = true;
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: query.includes("reduce") && reduce,
          addEventListener() {},
          removeEventListener() {},
        }) as unknown as MediaQueryList,
    );
    installBrowserClock();
    const view = mountReply(strict, "Alpha Beta", true);
    view.draw("Alpha Beta Gamma Delta", true);
    expect(view.container.textContent).toBe("Alpha Beta Gamma Delta");
    // Motion turns on while the reply is still being written.
    reduce = false;
    view.draw("Alpha Beta Gamma Delta epsilon zeta", true);
    expect(view.container.textContent).toBe("Alpha Beta Gamma Delta");
    frame();
    expect(view.container.textContent).toBe("Alpha Beta Gamma Delta epsilon");
    hold();
    expect(view.container.textContent).toBe(
      "Alpha Beta Gamma Delta epsilon zeta",
    );
  },
);

// How far a reply was typed before it finished: the frames it was given and
// what they showed. Its last word shows only after quiet time.
const typedUpTo: {
  typed: string;
  frames: number;
  shown: string;
  afterQuiet?: string;
}[] = [
  { typed: "its first word", frames: 0, shown: "The" },
  { typed: "two words", frames: 1, shown: "The first" },
  { typed: "three words", frames: 2, shown: "The first old" },
  {
    typed: "the whole reply",
    frames: 2,
    shown: "The first old",
    afterQuiet: "The first old reply",
  },
];
it.each(
  typedUpTo.flatMap((row) =>
    [false, true].map((strict) => ({ ...row, strict })),
  ),
)(
  "starts another reply at its own beginning after a finished one typed $typed, strict $strict",
  ({ afterQuiet, frames, shown, typed, strict }) => {
    installBrowserClock();
    const view = mountReply(strict, "The first old reply", true);
    for (let count = 0; count < frames; count++) frame();
    expect(view.container.textContent, `typed ${typed}`).toBe(shown);
    if (afterQuiet) {
      hold();
      expect(view.container.textContent, `typed ${typed}`).toBe(afterQuiet);
    }
    view.draw("The first old reply", false);
    view.draw("The first new reply", true);
    expect(
      view.container.textContent,
      `another reply after it typed ${typed}`,
    ).toBe("");
    frame();
    expect(view.container.textContent).toBe("The");
  },
);

it.each([false, true])(
  "starts a replaced reply again when it returns before its next frame, strict %s",
  (strict) => {
    installBrowserClock();
    const view = mountReply(strict, "Alpha Beta Gamma", true);
    frame();
    expect(view.container.textContent).toBe("Alpha Beta");
    view.draw("Delta epsilon", true);
    view.draw("Alpha Beta Gamma", true);
    expect(view.container.textContent).toBe("");
    frame();
    expect(view.container.textContent).toBe("Alpha");
  },
);
