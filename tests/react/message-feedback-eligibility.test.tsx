// @vitest-environment jsdom
// The default actions and client.sendFeedback rate the same replies: for
// every role and status, the rating buttons are shown exactly when the
// headless call reaches the feedback port.
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { WaypointChat } from "../../src/react/ui";
import {
  createWaypointClient,
  type FeedbackInput,
} from "../../src/core/client";
import type { Message } from "../../src/protocol/generated";
import { config } from "../support/client";
afterEach(cleanup);

const message = (
  id: string,
  role: Message["role"],
  status?: Message["status"],
): Message => ({
  id,
  role,
  content: `Text of ${id}`,
  blocks: [],
  createdAt: 0,
  ...(status && { status }),
});
const shown: Message[] = [
  message("u", "user"),
  message("n", "notice", "completed"),
  message("a0", "assistant"),
  message("a1", "assistant", "completed"),
  message("as", "assistant", "stopped"),
  message("af", "assistant", "failed"),
  message("au", "assistant", "unavailable"),
  message("aw", "assistant", "writing"),
];
const rateable: Record<string, boolean> = {
  u: false,
  n: false,
  a0: true,
  a1: true,
  as: true,
  af: false,
  au: false,
  aw: false,
};

it("the default actions and sendFeedback agree on every role and status", async () => {
  const sent: FeedbackInput[] = [];
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: structuredClone(shown),
      }),
    },
    feedback: { send: async (input) => void sent.push(input) },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  await screen.findByText("Text of a1", {}, { timeout: 5000 });
  const actionsOf = (id: string) =>
    document.querySelector<HTMLElement>(
      `[data-message-id="${id}"] [data-part="messageActions"]`,
    );
  await within(actionsOf("a1")!).findByRole("button", {
    name: "Good response",
  });
  const results: Record<string, { offered: boolean; accepted: boolean }> = {};
  for (const { id } of shown) {
    const actions = actionsOf(id);
    const offered = actions
      ? within(actions).queryByRole("button", { name: "Good response" }) !==
        null
      : false;
    const accepted = await client.sendFeedback(id, "positive");
    results[id] = { offered, accepted };
  }
  expect(results).toEqual(
    Object.fromEntries(
      Object.entries(rateable).map(([id, yes]) => [
        id,
        { offered: yes, accepted: yes },
      ]),
    ),
  );
  expect(sent.map((input) => input.messageId)).toEqual(["a0", "a1", "as"]);
  client.dispose();
});
