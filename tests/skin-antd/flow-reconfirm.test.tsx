// @vitest-environment jsdom
// The antd drawer that asks again for a changed request: its notice
// describes the dialog, and focus enters the drawer as it opens.
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { WaypointChat } from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd/index";
import { createWaypointClient } from "../../src/core/client";
import type { Flow } from "../../src/protocol/generated";
import { config } from "../support/client";

afterEach(cleanup);

const CHANGED =
  "This request changed since you last ran it. Review it, then run it again.";
const flow: Flow = {
  format: "1.0",
  id: "flow-a",
  title: "Rename",
  kind: "prompt",
  parameters: [
    { name: "title", type: "string", required: true, label: "Title" },
  ],
  tags: [],
  body: "Rename",
};

it("the antd re-confirm drawer is described by its notice and holds focus", async () => {
  const client = createWaypointClient({
    ...config(),
    tabs: ["presets"],
    flowSource: {
      list: () => [{ id: "flow-a", title: "Rename" }],
      setFavourite: () => {},
      run: async () => ({ conversationId: "conversation-a" }),
      load: async () => structuredClone(flow),
    },
  });
  await client.ready;
  let refuse!: (problem: unknown) => void;
  vi.spyOn(client, "runFlow").mockImplementationOnce(
    () => new Promise((_resolve, reject) => (refuse = reject)),
  );
  render(<WaypointChat client={client} {...antdSkin} />);
  fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
  const first = await screen.findByRole("dialog");
  fireEvent.change(
    await within(first).findByRole("textbox", { name: "Title (required)" }),
    { target: { value: "New" } },
  );
  fireEvent.click(within(first).getByRole("button", { name: "Run" }));
  await act(async () => {
    refuse({ code: "refused", id: "flow-changed" });
  });
  const notice = await screen.findByText(CHANGED, {}, { timeout: 2000 });
  const dialog = notice.closest<HTMLElement>('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(notice.id).not.toBe("");
  expect(dialog.getAttribute("aria-describedby")).toBe(notice.id);
  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true),
  );
  client.dispose();
});
