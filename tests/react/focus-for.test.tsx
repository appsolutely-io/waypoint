// @vitest-environment jsdom
// A focus move's fallback: where focus goes when the move's own target
// cannot take it, after the element that held focus was removed.
import { afterEach, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useContext } from "react";
import {
  ChatFocusContext,
  focusFor,
  type ChatFocus,
} from "../../src/react/chat-focus";
import { TestChat } from "../support/chat-focus";

afterEach(cleanup);

async function removedFocus() {
  let focus: ChatFocus | null = null;
  function Expose() {
    focus = useContext(ChatFocusContext);
    return <button type="button">Held</button>;
  }
  render(
    <TestChat>
      <Expose />
    </TestChat>,
  );
  const held = screen.getByRole("button", { name: "Held" });
  act(() => held.focus());
  act(() => held.remove());
  expect(document.activeElement).toBe(document.body);
  return { focus: focus!, held, box: screen.getByTestId("transcript") };
}

it("a move whose target is missing or no longer in the document goes to its fallback; a refused move tries nothing else", async () => {
  for (const target of [undefined, document.createElement("article")]) {
    const { focus, held, box } = await removedFocus();
    let moved = false;
    act(() => {
      moved = focusFor(focus, target, {
        owner: focus.owner(),
        removed: held,
        fallback: box,
      });
    });
    expect(moved).toBe(true);
    expect(document.activeElement).toBe(box);
    cleanup();
  }
  const { focus, held, box } = await removedFocus();
  act(() => {
    focusFor(focus, undefined, {
      owner: focus.owner(),
      stillCurrent: () => false,
      removed: held,
      fallback: box,
    });
  });
  expect(document.activeElement).toBe(document.body);
});
