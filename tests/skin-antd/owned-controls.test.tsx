// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import {
  Button,
  Checkbox,
  ConfigProvider,
  Form,
  version as antdVersion,
} from "antd";
import type { ReactNode } from "react";
import { antdPrimitives, antdSkin } from "../../src/skin-antd/index";

afterEach(cleanup);
const OwnedButton = antdPrimitives.button;
const OwnedCheckbox = antdPrimitives.checkbox!;
const OwnedInput = antdPrimitives.input;
const OwnedDate = antdPrimitives.datePicker;

it("opens the owned date popup without logging an antd warning", async () => {
  const errors = vi.spyOn(console, "error");
  // antd reads a configured popup class only since 5.25.
  const popup =
    Number(antdVersion.split(".")[1]) >= 25
      ? ".wp-ui-owned.configured-popup"
      : ".ant-picker-dropdown.wp-ui-owned";
  try {
    render(
      <ConfigProvider
        {...{
          datePicker: { classNames: { popup: { root: "configured-popup" } } },
        }}
      >
        <OwnedDate label="Date" value="" onChange={() => {}} />
      </ConfigProvider>,
    );
    fireEvent.click(screen.getByRole("textbox", { name: "Date" }));
    await waitFor(() => expect(document.querySelector(popup)).not.toBeNull());
    expect(
      errors.mock.calls.filter(([message]) =>
        String(message).includes("[antd"),
      ),
    ).toEqual([]);
  } finally {
    errors.mockRestore();
  }
});

for (const [name, children] of [
  ["string", "Send"],
  ["number", 12],
  [
    "icon and text",
    [
      <i key="icon" data-host-icon="">
        Icon
      </i>,
      "Send",
    ],
  ],
  ["text and number", ["Send", 12]],
  ["empty", undefined],
  ["empty string", ""],
] as const)
  it(`keeps antd's button child structure for ${name}`, () => {
    const view = render(
      <>
        <div data-baseline="">
          <Button>{children}</Button>
        </div>
        <div data-adapter="">
          <OwnedButton>{children}</OwnedButton>
        </div>
      </>,
    );
    const read = (selector: string) =>
      Array.from(view.container.querySelector(selector)!.children, (child) => ({
        tag: child.tagName,
        text: child.textContent,
      }));
    expect(read("[data-adapter] button")).toEqual(
      read("[data-baseline] button"),
    );
    expect(
      view.container
        .querySelector("[data-host-icon]")
        ?.hasAttribute("data-wp-owned") ?? false,
    ).toBe(false);
  });

it("marks the field adornment's plain label", () => {
  const Adornment = antdSkin.parts.fieldAdornment;
  const view = render(<Adornment label="Generate" />);
  expect(
    view.container
      .querySelector("button > span")
      ?.hasAttribute("data-wp-owned"),
  ).toBe(true);
});

it("keeps the checkbox label as the flex column child without an adapter wrapper", () => {
  const view = render(
    <>
      <div data-baseline="">
        <Checkbox>Accept</Checkbox>
      </div>
      <div data-adapter="">
        <OwnedCheckbox label="Accept" checked={false} onChange={() => {}} />
      </div>
    </>,
  );
  expect(
    view.container.querySelector("[data-adapter]")?.firstElementChild?.tagName,
  ).toBe("LABEL");
  expect(view.container.querySelectorAll("[data-adapter] span")).toHaveLength(
    view.container.querySelectorAll("[data-baseline] span").length,
  );
});

for (const prefix of [undefined, "custom"])
  it(`server and client markup keep the same ownership boundaries, prefix=${prefix ?? "default"}`, () => {
    const controls = (children?: ReactNode) => (
      <ConfigProvider prefixCls={prefix}>
        <OwnedCheckbox label="Accept" checked={false} onChange={() => {}} />
        <OwnedDate label="Date" value="" onChange={() => {}} />
        <Form>
          <Form.Item hasFeedback validateStatus="error">
            <OwnedInput label="Title" value="" onChange={() => {}} />
          </Form.Item>
        </Form>
        {children}
      </ConfigProvider>
    );
    const html = renderToString(controls());
    const server = document.createElement("div");
    server.innerHTML = html;
    const view = render(controls());
    const read = (root: Element) =>
      Array.from(
        root.querySelectorAll("[data-wp-owned]"),
        (node) => `${node.tagName}:${node.getAttribute("aria-label") ?? ""}`,
      );
    expect(read(view.container)).toEqual(read(server));
  });
