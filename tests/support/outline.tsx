// A chat of plain texts with its outline open, and what the outline's filter
// shows, for the tests that decide when the Markdown renderer arrives.
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect } from "vitest";
import { createWaypointClient } from "../../src/core/client";
import type { Conversation, Message } from "../../src/protocol/generated";
import { english } from "../../src/react/i18n";
import { WaypointChat } from "../../src/react/index";
import { config } from "./client";
import { outlineIds, outlineStatus } from "./outline-dom";

export { outlineIds, outlineStatus };

export async function waitForOutline(): Promise<void> {
  await waitFor(() =>
    expect(
      screen.getByRole("searchbox", { name: english["chat.outlineFilter"] }),
    ).toBeTruthy(),
  );
}

/** Shows messages `m1`, `m2`, … with these texts and opens their outline. */
export async function showOutline(contents: readonly string[]) {
  const messages = contents.map(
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
    conversationId: "a",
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
  await waitFor(() => expect(outlineIds()).toHaveLength(contents.length));
  return client;
}

/** Types into the outline's filter and lets the typing pause pass. */
export async function filterOutline(value: string) {
  fireEvent.change(
    screen.getByRole("searchbox", { name: english["chat.outlineFilter"] }),
    { target: { value } },
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
}
