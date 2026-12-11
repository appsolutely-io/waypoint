// @vitest-environment jsdom
// The outline's filter never lists a message for text the renderer does
// not show (a link or image destination, a comment, raw HTML, a reference
// definition), including while the Markdown parser has not arrived.
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import {
  filterOutline,
  outlineIds,
  outlineStatus,
  showOutline,
} from "../support/outline";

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

it("does not match text the renderer will not show, before or after the parser is ready", async () => {
  await vi.importActual("../../src/react/markdown");
  const contents = [
    "Public [label](https://example.com/HIDDEN-LINK)",
    "Pears <!-- HIDDEN-COMMENT -->",
    "Plain label words",
    "<div>HIDDEN-HTML</div>\n\nShown after a block",
    "![Chart](https://images.invalid/HIDDEN-IMAGE.png)",
    "Words\n\n[unused]: https://example.com/HIDDEN-DEFINITION",
  ];
  const client = await showOutline(contents);
  const seen: (string | null)[][] = [];
  const observer = new MutationObserver(() => seen.push(outlineIds()));
  observer.observe(document.querySelector("nav[data-outline]")!, {
    subtree: true,
    childList: true,
  });
  await filterOutline("hidden");
  // The parser is not there: nothing may be listed for text it would hide.
  expect(document.querySelectorAll(".wp-markdown")).toHaveLength(0);
  expect(outlineIds()).toEqual([]);
  await act(async () => {
    gate.open();
  });
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-markdown")).toHaveLength(
      contents.length,
    ),
  );
  await waitFor(() => expect(outlineStatus()).toBe("No messages match"));
  observer.disconnect();
  expect(outlineIds()).toEqual([]);
  // At no point were the hidden texts listed as matches.
  expect(
    seen.filter((list) => list.length > 0 && list.length < contents.length),
  ).toEqual([]);
  // The label of the first message is shown text.
  await filterOutline("label");
  await waitFor(() => expect(outlineIds()).toEqual(["m1", "m3"]));
  client.dispose();
});
