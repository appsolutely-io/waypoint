// @vitest-environment jsdom
import { it, expect, describe, beforeEach, afterEach, vi } from "vitest";
import { createElement, useEffect, useRef, type KeyboardEvent } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { PartProps } from "../../src/react/index";
import {
  defineSkinContract,
  defineFormFillContract,
  defineWidgetContract,
  defineOverrideContract,
  defineAccessibilityContract,
} from "../../src/testing/index";
// Every contract must leave the document as it found it: its render
// unmounted and its container removed, and the caller's own nodes in place
// and untouched. A node of the caller's sits in the document while it runs.
const suite = {
  test: (name: string, run: () => Promise<void>) =>
    it(name, async () => {
      const caller = document.body.appendChild(document.createElement("p"));
      caller.textContent = "Caller node";
      try {
        const children = [...document.body.children];
        const markup = document.body.innerHTML;
        await run();
        const after = [...document.body.children];
        expect(after.length).toBe(children.length);
        after.forEach((child, index) => expect(child).toBe(children[index]));
        expect(document.body.innerHTML).toBe(markup);
      } finally {
        caller.remove();
      }
    }),
  assert: {
    equal: (a: unknown, b: unknown) => expect(a).toEqual(b),
    ok: (a: unknown) => expect(a).toBeTruthy(),
  },
};
defineSkinContract(suite);
defineOverrideContract(suite);
defineAccessibilityContract(suite);

defineWidgetContract(suite);

defineFormFillContract(suite);
describe("with only Date faked", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  defineSkinContract(suite);
});
describe("with all timers faked", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  defineSkinContract(suite);
});
function textarea(
  props: PartProps,
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void,
) {
  return createElement("textarea", {
    ref: props.inputRef,
    disabled: props.disabled,
    value: props.value,
    "aria-label": props.label,
    "aria-describedby": props.describedBy,
    onChange: (event: { target: { value: string } }) =>
      props.onChange?.(event.target.value),
    onKeyDown,
  });
}
const messageField = () => screen.queryByRole("textbox", { name: "Message" });
// A skin whose Shift+Enter send arrives late: it holds back the text present
// at Shift+Enter and, on the next Enter, puts that text back and sends it
// instead of the text then in the field. One message is sent and the field
// clears, as after an Enter send, so only the text sent tells them apart.
// Each render keeps its own held text, and every late send is recorded so the
// test can let it settle before it ends.
function createLateShiftEnterSkin() {
  const lateSends: Promise<void>[] = [];
  function LateShiftEnterTextarea(props: PartProps) {
    const held = useRef<string | undefined>(undefined);
    return textarea(props, (event) => {
      if (event.key === "Enter" && event.shiftKey)
        held.current = event.currentTarget.value;
      else if (event.key === "Enter" && held.current !== undefined) {
        event.preventDefault();
        const target = event.currentTarget;
        const text = held.current;
        held.current = undefined;
        lateSends.push(
          (async () => {
            await act(async () => {
              props.onChange?.(text);
            });
            await act(async () => {
              fireEvent.keyDown(target, { key: "Enter" });
            });
          })(),
        );
        return;
      }
      props.onKeyDown?.(event);
    });
  }
  return { textarea: LateShiftEnterTextarea, lateSends };
}
function captureSkinContract(skin?: Parameters<typeof defineSkinContract>[1]) {
  let run: (() => Promise<void>) | undefined;
  defineSkinContract(
    {
      test: (_name, body) => {
        run = body;
      },
      assert: suite.assert,
    },
    skin,
  );
  return run!;
}
it("the keyboard contract fails a skin that sends the Shift+Enter text late", async () => {
  const late = createLateShiftEnterSkin();
  const run = captureSkinContract({ primitives: { textarea: late.textarea } });
  // The contract must catch it on the text Enter sent, not on anything else.
  await expect(run()).rejects.toThrow(/Send/);
  await Promise.allSettled(late.lateSends);
  expect(messageField()).toBeNull();
});
// A skin whose Enter never sends: it swallows a plain Enter.
function SilentEnterTextarea(props: PartProps) {
  return textarea(props, (event) => {
    if (event.key === "Enter" && !event.shiftKey) event.preventDefault();
    else props.onKeyDown?.(event);
  });
}
it("the keyboard contract names a skin whose Enter sends nothing", async () => {
  const run = captureSkinContract({
    primitives: { textarea: SilentEnterTextarea },
  });
  await expect(run()).rejects.toThrow("Enter sent nothing within 1 s");
  expect(messageField()).toBeNull();
}, 15000);
// A skin that keeps the page busy: every few milliseconds it blocks for
// 150 ms, so each of the contract's short waits takes far longer than asked.
function BusyTextarea(props: PartProps) {
  useEffect(() => {
    const busy = setInterval(() => {
      const end = performance.now() + 150;
      while (performance.now() < end) {
        // Hold the thread.
      }
    }, 5);
    return () => clearInterval(busy);
  }, []);
  return textarea(props, (event) => props.onKeyDown?.(event));
}
it("the keyboard contract stops once its waiting passes the total cap", async () => {
  const run = captureSkinContract({ primitives: { textarea: BusyTextarea } });
  await expect(run()).rejects.toThrow(
    "waiting took more than 2000 ms in total",
  );
  expect(messageField()).toBeNull();
}, 15000);
// A skin that fails the keyboard contract (Shift+Enter replaces the draft)
// and whose field also throws when it is unmounted.
function FailingAndThrowingTextarea(props: PartProps) {
  useEffect(
    () => () => {
      throw new Error("skin unmount failed");
    },
    [],
  );
  return textarea(props, (event) => {
    if (event.key === "Enter" && event.shiftKey) props.onChange?.("Replaced");
    else props.onKeyDown?.(event);
  });
}
it("a contract failure is reported even when the skin also throws on unmount", async () => {
  const run = captureSkinContract({
    primitives: { textarea: FailingAndThrowingTextarea },
  });
  const failure = await run().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(String(failure)).toMatch(/Replaced/);
  expect(String(failure)).not.toMatch(/skin unmount failed/);
  expect(messageField()).toBeNull();
});
it("a keyboard contract still running after its test has moved on leaves a later render mounted", async () => {
  const running = captureSkinContract()();
  // Wait until the contract has rendered and is inside its window, as when a
  // runner has timed it out and started the next test.
  await waitFor(() => {
    if (!screen.queryByRole("textbox", { name: "Message" }))
      throw new Error("The contract has not rendered yet");
  });
  const later = render(createElement("p", null, "Later render"));
  try {
    await running;
    expect(messageField()).toBeNull();
    expect(later.container.isConnected).toBe(true);
    expect(later.getByText("Later render")).toBeTruthy();
  } finally {
    later.unmount();
    later.container.remove();
  }
});
