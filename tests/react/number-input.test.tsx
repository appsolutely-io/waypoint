// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { FormFillFields } from "../../src/react/form-fill";
import { WaypointProvider } from "../../src/react/ui";
import { createFormSession } from "../../src/core/form-session";
import { createWaypointClient } from "../../src/core/client";
import { config } from "../support/client";
import { StrictMode, useState } from "react";
import { NumberInput } from "../../src/react/number-input";
import type { InputProps } from "../../src/react/ui";

afterEach(cleanup);

const Input = (props: InputProps) => (
  <input
    aria-label={props.label}
    value={props.value}
    onChange={(event) => props.onChange(event.target.value)}
  />
);

it("keeps numeric spelling and forwards the host primitive props", () => {
  const seen = vi.fn();
  const HostInput = (props: InputProps) => {
    seen(props);
    return <Input {...props} />;
  };
  function Field() {
    const [value, setValue] = useState("10");
    return (
      <NumberInput
        as={HostInput}
        value={value}
        onChange={(text) => setValue(String(Number(text)))}
        label="Count"
        required
        invalid
        disabled
        describedBy="reason"
      />
    );
  }
  render(<Field />);
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "10.0" } });
  expect((input as HTMLInputElement).value).toBe("10.0");
  expect(seen.mock.lastCall![0]).toEqual({
    value: "10.0",
    onChange: expect.any(Function),
    label: "Count",
    type: "number",
    required: true,
    invalid: true,
    disabled: true,
    describedBy: "reason",
  });
});

it.each([
  ["1.0", "1", "1.0"],
  ["1.10", "1.1", "1.10"],
  ["0.05", "0.05", "0.05"],
  ["007", "7", "007"],
  ["1e3", "1000", "1e3"],
  ["1.5e-7", "1.5e-7", "1.5e-7"],
  ["-0", "0", "-0"],
  ["-0.0", "0", "-0.0"],
  ["+0.00e-999999999999999999999", "0", "+0.00e-999999999999999999999"],
  ["9007199254740993", "9007199254740992", "9007199254740992"],
  ["0.1000000000000000055", "0.1", "0.1"],
  ["1e-400", "0", "0"],
  ["1e-999999999999999999999", "0", "0"],
  ["1e400", "", ""],
  ["0x10", "16", "16"],
])(
  "shows %s only when its exact decimal value is stored in StrictMode",
  (typed, stored, shown) => {
    function Field() {
      const [value, setValue] = useState("2");
      return (
        <>
          <NumberInput
            as={Input}
            label="Count"
            value={value}
            onChange={(text) => {
              const next = Number(text);
              setValue(
                text.trim() && Number.isFinite(next) ? String(next) : "",
              );
            }}
          />
          <output aria-label="Stored number">{value}</output>
        </>
      );
    }
    render(
      <StrictMode>
        <Field />
      </StrictMode>,
    );
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: typed } });
    expect(input.value).toBe(shown);
    expect(
      screen.getByRole("status", { name: "Stored number" }).textContent,
    ).toBe(stored);
  },
);

it("replaces text when an external value changes, including a round trip", () => {
  const props = { as: Input, label: "Count", onChange: () => {} };
  const view = render(<NumberInput {...props} value="10" />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "10.0" } });
  expect(input.value).toBe("10.0");
  view.rerender(<NumberInput {...props} value="10" />);
  expect(input.value).toBe("10.0");
  view.rerender(<NumberInput {...props} value="7" />);
  expect(input.value).toBe("7");
  view.rerender(<NumberInput {...props} value="10" />);
  expect(input.value).toBe("10");
});

it("resets spelling for another owner with the same numeric value", () => {
  const props = { as: Input, label: "Count", onChange: () => {}, value: "10" };
  const view = render(<NumberInput {...props} owner={{}} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "10.0" } });
  expect(input.value).toBe("10.0");
  view.rerender(<NumberInput {...props} owner={{}} />);
  expect(input.value).toBe("10");
});

it("uses authoritative invalid text without treating an empty entry as zero", () => {
  const props = { as: Input, label: "Count", onChange: () => {} };
  const view = render(<NumberInput {...props} value="0" />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "0.0" } });
  expect(input.value).toBe("0.0");
  view.rerender(<NumberInput {...props} value="" />);
  expect(input.value).toBe("");
  fireEvent.change(input, { target: { value: "0" } });
  expect(input.value).toBe("");
  view.rerender(<NumberInput {...props} value="1e" />);
  expect(input.value).toBe("1e");
  fireEvent.change(input, { target: { value: "1e3" } });
  expect(input.value).toBe("1e");
  view.rerender(<NumberInput {...props} value="3" />);
  expect(input.value).toBe("3");
});

it("form values follow accepted proposals, fill reverts and another session", () => {
  const fields = [
    { name: "count", label: "Count", tier: "low" as const, value: 10 },
  ];
  const session = createFormSession({ fields, ids: () => "fill" });
  const client = createWaypointClient(config());
  const field = (current: typeof session) => (
    <WaypointProvider client={client}>
      <FormFillFields session={current} onRegenerate={() => {}} />
    </WaypointProvider>
  );
  const view = render(field(session));
  const input = screen.getByRole("spinbutton") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "10.0" } });
  expect(input.value).toBe("10.0");
  expect(session.getSnapshot().fields.count!.localText).toBeUndefined();
  act(() => {
    const request = session.begin({ text: "Fill" });
    expect(
      session.receive({
        requestId: request.requestId,
        values: {
          count: { value: 7, validation: { status: "valid", messages: [] } },
        },
      }),
    ).toBe(true);
  });
  expect(input.value).toBe("10.0");
  act(() => {
    const draft = session.getSnapshot().fields.count!;
    expect(
      session.replace("count", draft.revision, draft.replacement!.fill),
    ).toBe(true);
  });
  expect(input.value).toBe("7");
  act(() => {
    const request = session.begin({ text: "Fill again" });
    session.receive({
      requestId: request.requestId,
      values: {
        count: { value: 12, validation: { status: "valid", messages: [] } },
      },
    });
  });
  expect(input.value).toBe("12");
  act(() => {
    expect(session.revert("fill")).toBe(true);
  });
  expect(input.value).toBe("7");
  fireEvent.change(input, { target: { value: "7.0" } });
  expect(input.value).toBe("7.0");
  const other = createFormSession({
    fields: [{ ...fields[0]!, value: 7 }],
    ids: () => "other-request",
  });
  view.rerender(field(other));
  expect(input.value).toBe("7");
  fireEvent.change(input, { target: { value: "" } });
  expect(other.getSnapshot().fields.count).toMatchObject({
    value: 7,
    localInvalid: true,
    localText: "",
  });
  act(() => other.edit("count", 0));
  expect(input.value).toBe("0");
  client.dispose();
});
