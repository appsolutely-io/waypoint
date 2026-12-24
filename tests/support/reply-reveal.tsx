// A reply as the chat draws it, for tests of how its text is revealed, and the
// animation frame and quiet time that reveal it. `frame` and `hold` step the
// browser clock: installBrowserClock before them.
import { act, render } from "@testing-library/react";
import { Profiler, StrictMode } from "react";
import { vi } from "vitest";
import Markdown, { HOLD_MS } from "../../src/react/markdown";

// The next animation frame.
export const frame = () =>
  act(() => {
    vi.advanceTimersToNextFrame();
  });
// The quiet time after which a last word shows.
export const hold = () =>
  act(() => {
    vi.advanceTimersByTime(HOLD_MS);
  });

// Draws a reply, with StrictMode's double render or without. `committed` lists
// the text on screen after each of its commits; `draw` replaces its text.
export function mountReply(strict: boolean, text: string, writing?: boolean) {
  // In the document, like the container Testing Library makes itself; its
  // cleanup removes it.
  const container = document.body.appendChild(document.createElement("div"));
  const committed: string[] = [];
  const reply = (next: string, isWriting?: boolean) => {
    const drawn = (
      <Profiler
        id="reveal"
        onRender={() => {
          committed.push(container.textContent ?? "");
        }}
      >
        <Markdown text={next} writing={isWriting} />
      </Profiler>
    );
    return strict ? <StrictMode>{drawn}</StrictMode> : drawn;
  };
  const view = render(reply(text, writing), { container });
  return {
    ...view,
    committed,
    draw: (next: string, isWriting?: boolean) =>
      view.rerender(reply(next, isWriting)),
  };
}
