// @vitest-environment jsdom
import { afterEach, it, expect } from "vitest";
import { createRef, useLayoutEffect } from "react";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { WaypointChat, WaypointProvider } from "../../src/react/index";
import { antdSkin, antdPrimitives } from "../../src/skin-antd/index";
import { config } from "../support/client";
import { createWaypointClient } from "../../src/core/client";
import { defaults } from "../../src/react/ui";
import { DatePicker as AntdDatePicker } from "antd";
afterEach(cleanup);

it.each([
  ["neutral", defaults.drawer],
  ["antd", antdPrimitives.drawer],
] as const)(
  "%s drawer uses the chat locale for an omitted or empty close label",
  async (_, Drawer) => {
    const client = createWaypointClient(config());
    try {
      await client.ready;
      const drawer = (closeLabel?: string) => (
        <WaypointProvider client={client} locale="zh-Hans">
          <Drawer open label="Title" closeLabel={closeLabel} onClose={() => {}}>
            <p>Body</p>
          </Drawer>
        </WaypointProvider>
      );
      const view = render(drawer());
      expect(screen.getByRole("button", { name: "关闭" })).toBeDefined();
      view.rerender(drawer(""));
      expect(screen.getByRole("button", { name: "关闭" })).toBeDefined();
    } finally {
      client.dispose();
    }
  },
);

it("installed antd keeps one close button with an empty drawer title", () => {
  const Drawer = antdPrimitives.drawer;
  render(
    <Drawer open label="" onClose={() => {}}>
      <p>Body</p>
    </Drawer>,
  );
  const dialog = screen.getByRole("dialog");
  expect(
    Array.from(dialog.querySelectorAll("button"), (button) =>
      button.getAttribute("aria-label"),
    ),
  ).toEqual(["Close"]);
});

it("antd replaces presentation while preserving controlled composer and dark switching", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const view = render(<WaypointChat client={client} {...antdSkin} />);
  const field = screen.getByRole("textbox", { name: "Message" });
  expect(field.className).toContain("ant-input");
  fireEvent.change(field, { target: { value: "Keep" } });
  view.rerender(
    <WaypointChat client={client} {...antdSkin} colorScheme="dark" />,
  );
  expect(screen.getByRole("textbox", { name: "Message" })).toBe(field);
  expect(client.getSnapshot().draft).toBe("Keep");
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(client.getSnapshot().draft).toBe(""));
  client.dispose();
});
it("pixel token dimensions map without multiplying them as rem values", async () => {
  const { theme } = await import("antd");
  function Tokens() {
    const { token } = theme.useToken();
    return <output>{token.borderRadius}</output>;
  }
  const client = createWaypointClient(config());
  await client.ready;
  render(
    <WaypointProvider client={client} {...antdSkin} theme={{ radius: "8px" }}>
      <Tokens />
    </WaypointProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("8");
  client.dispose();
});

it("disables the controlled textarea when the conversation is unavailable", () => {
  const Textarea = antdPrimitives.textarea;
  render(
    <Textarea value="Keep" label="Message" disabled onChange={() => {}} />,
  );
  expect(
    (screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement)
      .disabled,
  ).toBe(true);
});

it("keeps the native textarea ref available to preceding sibling layout effects on updates", () => {
  const Textarea = antdPrimitives.textarea;
  const inputRef = createRef<HTMLTextAreaElement>();
  const seen: (HTMLTextAreaElement | null)[] = [];
  function Before() {
    useLayoutEffect(() => {
      seen.push(inputRef.current);
    });
    return null;
  }
  const tree = (value: string) => (
    <>
      <Before />
      <Textarea value={value} label="Message" inputRef={inputRef} />
    </>
  );
  const view = render(tree("First"));
  const field = screen.getByRole("textbox", { name: "Message" });
  expect(inputRef.current).toBe(field);
  view.rerender(tree("Second"));
  expect(seen).toEqual([null, field]);
  expect(inputRef.current).toBe(field);
  view.unmount();
  expect(inputRef.current).toBeNull();
});

it("keeps a callback textarea ref until unmount rather than clearing it on updates", () => {
  const Textarea = antdPrimitives.textarea;
  const seen: (HTMLTextAreaElement | null)[] = [];
  const inputRef = (element: HTMLTextAreaElement | null) => {
    seen.push(element);
  };
  const view = render(
    <Textarea value="First" label="Message" inputRef={inputRef} />,
  );
  const field = screen.getByRole("textbox", { name: "Message" });
  view.rerender(
    <Textarea value="Second" label="Message" inputRef={inputRef} />,
  );
  expect(seen).toEqual([field]);
  view.unmount();
  expect(seen).toEqual([field, null]);
});

// The date picker's description, invalid and required state, read from the
// element that takes focus, by what they mean to assistive technology.
const DatePicker = antdPrimitives.datePicker;
const dateField = (label = "Due") =>
  screen.getByLabelText(label) as HTMLInputElement;
const stateOf = (input: HTMLInputElement) => ({
  describedBy: (input.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean),
  invalid: input.getAttribute("aria-invalid") === "true",
  required: input.getAttribute("aria-required") === "true",
});
const picker = (input: HTMLInputElement) => input.closest(".ant-picker")!;

it("antd datePicker exposes describedBy on its input", () => {
  render(
    <DatePicker value="" label="Due" describedBy="d1 d2" onChange={() => {}} />,
  );
  expect(dateField().getAttribute("aria-describedby")).toBe("d1 d2");
});
it("antd datePicker exposes invalid as aria-invalid and error status", () => {
  render(<DatePicker value="" label="Due" invalid onChange={() => {}} />);
  expect(dateField().getAttribute("aria-invalid")).toBe("true");
  expect(picker(dateField()).className).toContain("ant-picker-status-error");
});
it("antd datePicker exposes required as aria-required", () => {
  render(<DatePicker value="" label="Due" required onChange={() => {}} />);
  expect(dateField().getAttribute("aria-required")).toBe("true");
});
it("antd datePicker without those props exposes none of them", () => {
  const view = render(<DatePicker value="" label="Due" onChange={() => {}} />);
  const none = { describedBy: [], invalid: false, required: false };
  expect(stateOf(dateField())).toEqual(none);
  expect(picker(dateField()).className).not.toContain(
    "ant-picker-status-error",
  );
  view.rerender(
    <DatePicker
      value=""
      label="Due"
      invalid={false}
      required={false}
      onChange={() => {}}
    />,
  );
  expect(stateOf(dateField())).toEqual(none);
  expect(picker(dateField()).className).not.toContain(
    "ant-picker-status-error",
  );
});
it("antd datePicker updates the state on the same input when it changes", () => {
  const view = render(
    <DatePicker value="" label="Due" invalid onChange={() => {}} />,
  );
  const input = dateField();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  view.rerender(
    <DatePicker value="" label="Due" invalid={false} onChange={() => {}} />,
  );
  expect(dateField()).toBe(input);
  expect(input.getAttribute("aria-invalid")).not.toBe("true");
  expect(picker(input).className).not.toContain("ant-picker-status-error");
});
it("antd datePicker keeps description and state while disabled", () => {
  render(
    <DatePicker
      value=""
      label="Due"
      disabled
      describedBy="d1"
      invalid
      required
      onChange={() => {}}
    />,
  );
  expect(dateField().disabled).toBe(true);
  expect(stateOf(dateField())).toEqual({
    describedBy: ["d1"],
    invalid: true,
    required: true,
  });
});
it.each([
  ["neutral", defaults],
  ["antd", antdPrimitives],
])("%s datePicker exposes the three states by meaning", (_, primitives) => {
  const Picker = primitives.datePicker;
  const view = render(
    <Picker
      value=""
      label="Due"
      describedBy="d1 d2"
      invalid
      required
      onChange={() => {}}
    />,
  );
  expect(stateOf(dateField())).toEqual({
    describedBy: ["d1", "d2"],
    invalid: true,
    required: true,
  });
  view.rerender(<Picker value="" label="Due" onChange={() => {}} />);
  expect(stateOf(dateField())).toEqual({
    describedBy: [],
    invalid: false,
    required: false,
  });
});
it("antd datePicker keeps the invalid state the picker gives typed text that does not parse", () => {
  // Whether the picker marks such text at all depends on the antd version
  // (later pickers do, the one antd 5.0 ships does not), so the adapter is
  // held to what antd's own picker does with the same text. Hosts pass
  // invalid={false} for a valid field; that must not clear the picker's mark.
  render(
    <>
      <AntdDatePicker showTime aria-label="Bare" />
      <DatePicker value="" label="Due" invalid={false} onChange={() => {}} />
    </>,
  );
  const bare = screen.getByLabelText("Bare") as HTMLInputElement;
  fireEvent.change(bare, { target: { value: "not a date" } });
  fireEvent.change(dateField(), { target: { value: "not a date" } });
  expect(dateField().getAttribute("aria-invalid")).toBe(
    bare.getAttribute("aria-invalid"),
  );
});
it("antd datePicker is invalid for a date that parses only while invalid is passed", () => {
  // The picker finds nothing wrong with this date, so "true" can only come
  // from the adapter.
  const date = "2026-01-02T03:04:05.000Z";
  const view = render(
    <DatePicker value={date} label="Due" invalid onChange={() => {}} />,
  );
  expect(dateField().value).not.toBe("");
  expect(dateField().getAttribute("aria-invalid")).toBe("true");
  view.rerender(
    <DatePicker value={date} label="Due" invalid={false} onChange={() => {}} />,
  );
  expect(dateField().getAttribute("aria-invalid")).not.toBe("true");
});
