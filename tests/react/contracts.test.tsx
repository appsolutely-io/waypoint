// @vitest-environment jsdom
import { it, expect, describe, beforeEach, afterEach, vi } from "vitest";
import { createElement, useRef, type KeyboardEvent } from "react";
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
const suite = {
  test: it,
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
    return createElement("textarea", {
      ref: props.inputRef,
      disabled: props.disabled,
      value: props.value,
      "aria-label": props.label,
      "aria-describedby": props.describedBy,
      onChange: (event: { target: { value: string } }) =>
        props.onChange?.(event.target.value),
      onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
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
      },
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
    expect(later.container.isConnected).toBe(true);
    expect(later.getByText("Later render")).toBeTruthy();
  } finally {
    later.unmount();
    later.container.remove();
  }
});
