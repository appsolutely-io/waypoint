// @vitest-environment jsdom
import { it, expect, describe, beforeEach, afterEach, vi } from "vitest";
import { createElement, type KeyboardEvent } from "react";
import { act, fireEvent } from "@testing-library/react";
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
let heldText: string | undefined;
function LateShiftEnterTextarea(props: PartProps) {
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
        heldText = event.currentTarget.value;
      else if (event.key === "Enter" && heldText !== undefined) {
        event.preventDefault();
        const target = event.currentTarget;
        const text = heldText;
        heldText = undefined;
        void (async () => {
          await act(async () => {
            props.onChange?.(text);
          });
          await act(async () => {
            fireEvent.keyDown(target, { key: "Enter" });
          });
        })();
        return;
      }
      props.onKeyDown?.(event);
    },
  });
}
it("the keyboard contract fails a skin that sends the Shift+Enter text late", async () => {
  let run: (() => Promise<void>) | undefined;
  defineSkinContract(
    {
      test: (_name, body) => {
        run = body;
      },
      assert: suite.assert,
    },
    { primitives: { textarea: LateShiftEnterTextarea } },
  );
  // The contract must catch it on the text Enter sent, not on anything else.
  await expect(run!()).rejects.toThrow(/Send/);
});
