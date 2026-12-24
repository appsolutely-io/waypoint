// @vitest-environment jsdom
// A reply being written appears a word at a time on animation frames,
// never a character at a time; a finished reply, or one read with reduced
// motion, appears whole.
import { it, expect, afterEach, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Profiler, StrictMode } from "react";
import Markdown, { nextReveal } from "../../src/react/markdown";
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
  async (writing) => {
    const { container, rerender } = render(
      <Markdown text="Partial" writing={writing} />,
    );
    await waitFor(() => expect(container.textContent).toBe("Partial"));
    rerender(<Markdown text="Version 1" writing />);
    await waitFor(() => expect(container.textContent).toBe("Version 1"));
    rerender(<Markdown text="Partial" writing />);
    await waitFor(() => expect(container.textContent).toBe("Partial"));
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
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) =>
      frames.delete(handle),
    );
    const container = document.createElement("div");
    const committed: string[] = [];
    const draw = (text: string) => {
      const body = (
        <Profiler
          id="reveal"
          onRender={() => {
            committed.push(container.textContent ?? "");
          }}
        >
          <Markdown text={text} writing />
        </Profiler>
      );
      return strict ? <StrictMode>{body}</StrictMode> : body;
    };
    const view = render(draw("The first old tail"), { container });
    act(() => {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(16);
    });
    expect(container.textContent).toBe("The first");
    committed.length = 0;
    view.rerender(draw("The first corrected ending"));
    for (let step = 0; step < 3; step++)
      act(() => {
        const pending = [...frames.values()];
        frames.clear();
        for (const callback of pending) callback(16 * (step + 2));
      });
    expect(committed.length).toBeGreaterThan(1);
    expect(
      committed.every((text) => text.startsWith("The first")),
      "Every committed render keeps the shown prefix",
    ).toBe(true);
  },
);

it.each([false, true])(
  "handles identical, appended, shorter, empty and finished text, strict %s",
  (strict) => {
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
    const draw = (text: string, writing: boolean) => {
      const body = <Markdown text={text} writing={writing} />;
      return strict ? <StrictMode>{body}</StrictMode> : body;
    };
    const view = render(draw("Alpha Beta", false));
    view.rerender(draw("Alpha Beta", true));
    expect(
      view.container.textContent,
      "Already displayed finished words stay visible",
    ).toBe("Alpha Beta");
    view.rerender(draw("Alpha Beta added tail", true));
    expect(
      view.container.textContent,
      "An append retains the displayed prefix",
    ).toBe("Alpha Beta");
    tick();
    expect(view.container.textContent).toBe("Alpha Beta added");
    view.rerender(draw("Alpha now", true));
    tick();
    expect(
      view.container.textContent,
      "A shorter replacement resets revealed progress",
    ).toBe("Alpha");
    view.rerender(draw("Alpha now", true));
    expect(view.container.textContent).toBe("Alpha");
    view.rerender(draw("", true));
    expect(view.container.textContent).toBe("");
    view.rerender(draw("Omega words", true));
    expect(
      view.container.textContent,
      "A different reply starts at its own beginning",
    ).toBe("");
    tick();
    expect(view.container.textContent).toBe("Omega");
    view.rerender(draw("Omega words", false));
    expect(view.container.textContent).toBe("Omega words");
    expect(frames.size).toBe(0);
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
