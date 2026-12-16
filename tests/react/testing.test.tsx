// @vitest-environment jsdom
import { it, expect, afterEach, vi } from "vitest";
import { useState } from "react";
import {
  screen,
  cleanup,
  configure,
  getConfig,
  fireEvent,
} from "@testing-library/react";
import {
  createScriptedTransport,
  createTestPlatform,
  renderWithWaypoint,
} from "../../src/testing/index";
import { WaypointChat, useWaypointClient } from "../../src/react/index";
import { ConversationRail } from "../../src/react/conversation-rail";
import { createWaypointClient } from "../../src/core/client";
import { flush } from "../support/client";
const reactStrictMode = getConfig().reactStrictMode;
afterEach(() => {
  cleanup();
  configure({ reactStrictMode });
});
it.each([false, true])(
  "rerender keeps the supplied client and skin with reactStrictMode=%s",
  async (reactStrictMode) => {
    configure({ reactStrictMode });
    const fixture = createScriptedTransport();
    const client = createWaypointClient({
      accountId: "test",
      conversationId: "conversation-a",
      platform: createTestPlatform(),
      transport: fixture.transport,
    });
    const observeClient = vi.fn();
    function Rail({ title }: { title: string }) {
      observeClient(useWaypointClient());
      return (
        <ConversationRail conversations={[{ id: "conversation-a", title }]} />
      );
    }
    try {
      await client.ready;
      const view = renderWithWaypoint(<Rail title="Before" />, {
        client,
        skin: { format: (key) => `Skin ${key}` },
      });
      expect(
        view.getByRole("navigation", { name: "Skin chat.rail" }),
      ).toBeTruthy();
      expect(view.getByRole("button", { name: "Before" })).toBeTruthy();
      expect(observeClient).toHaveBeenLastCalledWith(client);
      view.rerender(<Rail title="After" />);
      expect(
        view.getByRole("navigation", { name: "Skin chat.rail" }),
      ).toBeTruthy();
      expect(view.getByRole("button", { name: "After" })).toBeTruthy();
      expect(view.queryByRole("button", { name: "Before" })).toBeNull();
      expect(observeClient).toHaveBeenLastCalledWith(client);
    } finally {
      client.dispose();
    }
  },
);
it.each([false, true])(
  "rerender preserves component state with reactStrictMode=%s",
  async (reactStrictMode) => {
    configure({ reactStrictMode });
    const fixture = createScriptedTransport();
    const client = createWaypointClient({
      accountId: "test",
      conversationId: "conversation-a",
      platform: createTestPlatform(),
      transport: fixture.transport,
    });
    function Counter({ label }: { label: string }) {
      const [count, setCount] = useState(0);
      return (
        <button onClick={() => setCount(count + 1)}>
          {label} {count}
        </button>
      );
    }
    try {
      await client.ready;
      const view = renderWithWaypoint(<Counter label="Before" />, { client });
      const button = view.getByRole("button", { name: "Before 0" });
      fireEvent.click(button);
      expect(view.getByRole("button", { name: "Before 1" })).toBe(button);
      view.rerender(<Counter label="After" />);
      expect(view.getByRole("button", { name: "After 1" })).toBe(button);
    } finally {
      client.dispose();
    }
  },
);
it("scripted blocks reach real registry replacements through renderWithWaypoint", async () => {
  const fixture = createScriptedTransport();
  fixture.enqueue({
    blocks: [
      {
        type: "notice",
        id: "notice-a",
        fallback: "Fallback",
        body: { text: "Fixture notice" },
      },
    ],
  });
  const client = createWaypointClient({
    accountId: "test",
    conversationId: "conversation-a",
    platform: createTestPlatform(),
    transport: fixture.transport,
  });
  await client.ready;
  await client.setDraft("Send");
  await client.send();
  // The queued row leaves with its delivery; the scripted reply and its
  // replacement settle after.
  await flush();
  renderWithWaypoint(<WaypointChat />, {
    client,
    skin: {
      widgets: [
        {
          type: "notice",
          render: ({ block }) => <p>Replacement {block.id}</p>,
        },
      ],
    },
  });
  expect(screen.getByText("Replacement notice-a")).toBeTruthy();
  client.dispose();
});
