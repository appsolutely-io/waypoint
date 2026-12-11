// @vitest-environment jsdom
// The outline's search texts are made once the Markdown parser is ready:
// until then the filter says "Searching…", never "No messages match", and
// when the texts are made it says how many match.
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { english } from "../../src/react/i18n";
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

it("makes the search texts once the parser is ready", async () => {
  await vi.importActual("../../src/react/markdown");
  const client = await showOutline([
    "About **apples**",
    "About pears",
    "More **apples**",
  ]);
  await filterOutline("apples");
  // The raw source is not what the messages show, so no text is made, and
  // nothing is listed, until the parser is there.
  await waitFor(() =>
    expect(outlineStatus()).toBe(english["chat.outlineSearching"]),
  );
  expect(outlineIds()).toEqual([]);
  expect(document.querySelectorAll(".wp-markdown")).toHaveLength(0);
  const seen: string[] = [];
  const observer = new MutationObserver(() => seen.push(outlineStatus()));
  observer.observe(document.querySelector("nav[data-outline]")!, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  await act(async () => {
    gate.open();
  });
  await waitFor(() =>
    expect(document.querySelectorAll(".wp-markdown")).toHaveLength(3),
  );
  await waitFor(() => expect(outlineStatus()).toBe("2 messages match"));
  observer.disconnect();
  expect(outlineIds()).toEqual(["m1", "m3"]);
  expect(seen).not.toContain("No messages match");
  client.dispose();
});
