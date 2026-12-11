// @vitest-environment jsdom
// The outline's filter never lists a message for text the renderer does
// not show (a link or image destination, a comment, raw HTML, a reference
// definition), including while the Markdown parser has not arrived.
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { WaypointChat } from "../../src/react/index";
import { english } from "../../src/react/i18n";
import { createWaypointClient } from "../../src/core/client";
import type { Conversation, Message } from "../../src/protocol/generated";
import { config } from "../support/client";

// The parser's chunk arrives only when the test lets it.
const gate = vi.hoisted(() => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
});
vi.mock("../../src/react/markdown", async (original) => {
  await gate.opened;
  return original();
});

afterEach(() => cleanup());

const status = () =>
  document.querySelector("nav[data-outline] [role=status]")?.textContent ?? "";
const links = () => document.querySelectorAll("[data-outline-link]").length;

it("does not match text the renderer will not show, before or after the parser is ready", async () => {
  await vi.importActual("../../src/react/markdown");
  const messages = [
    "Public [label](https://example.com/HIDDEN-LINK)",
    "Pears <!-- HIDDEN-COMMENT -->",
    "Plain label words",
    "<div>HIDDEN-HTML</div>\n\nShown after a block",
    "![Chart](https://images.invalid/HIDDEN-IMAGE.png)",
    "Words\n\n[unused]: https://example.com/HIDDEN-DEFINITION",
  ].map(
    (content, index) =>
      ({
        id: `m${index + 1}`,
        role: index % 2 ? "assistant" : "user",
        content,
        blocks: [],
        createdAt: index,
        status: "completed",
      }) as Message,
  );
  const base = config();
  const client = createWaypointClient({
    ...base,
    conversationId: "b",
    transport: {
      ...base.transport,
      read: async (id) =>
        ({ protocol: "1.0", id, title: id, messages }) as Conversation,
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  await act(async () => {
    screen.getByRole("button", { name: english["chat.outline"] }).click();
  });
  await waitFor(() => expect(links()).toBe(messages.length));
  const filter = () =>
    screen.getByRole("searchbox", { name: english["chat.outlineFilter"] });
  const ids = () =>
    [...document.querySelectorAll("[data-outline-link]")].map((link) =>
      link.getAttribute("data-outline-link"),
    );
  const pause = () =>
    act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  const seen: (string | null)[][] = [];
  const observer = new MutationObserver(() => seen.push(ids()));
  observer.observe(document.querySelector("nav[data-outline]")!, {
    subtree: true,
    childList: true,
  });
  fireEvent.change(filter(), { target: { value: "hidden" } });
  await pause();
  // The parser is not there: nothing may be listed for text it would hide.
  expect(document.querySelectorAll(".wp-markdown")).toHaveLength(0);
  expect(ids()).toEqual([]);
  await act(async () => {
    gate.open();
  });
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-markdown")).toHaveLength(
      messages.length,
    ),
  );
  await waitFor(() => expect(status()).toBe("No messages match"));
  observer.disconnect();
  expect(ids()).toEqual([]);
  // At no point were the hidden texts listed as matches.
  expect(
    seen.filter((list) => list.length > 0 && list.length < messages.length),
  ).toEqual([]);
  // The label of the first message is shown text.
  fireEvent.change(filter(), { target: { value: "label" } });
  await pause();
  await waitFor(() => expect(ids()).toEqual(["m1", "m3"]));
  client.dispose();
});
