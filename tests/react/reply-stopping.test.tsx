// @vitest-environment jsdom
// Until a Stop is handed to the transport the reply stays as the host
// writes it, and the Stop control says that stopping is under way.
import { it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WaypointChat } from "../../src/react/index";
import { createWaypointClient } from "../../src/core/client";
import type { Reply } from "../../src/protocol/generated";
import { config } from "../support/client";

const actions = vi.hoisted(() => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
});
vi.mock("../../src/core/on-demand", async (original) => {
  await actions.wait;
  return original();
});
afterEach(() => {
  actions.release();
  cleanup();
});

it.each([[undefined, "Stop", "Stopping…"]] as const)(
  "shows Stop as stopping (locale %s) until it is handed off",
  async (locale, stop, stopping) => {
    const sent: Reply[] = [];
    const base = config();
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: ["reply-stop"],
          agreementId: "binding",
        }),
        read: async () => ({
          protocol: "1.0",
          id: "conversation-a",
          title: "Chat",
          messages: [
            { id: "u", role: "user", content: "Hi", blocks: [], createdAt: 0 },
            {
              id: "a",
              role: "assistant",
              content: "The first order shipped",
              blocks: [],
              createdAt: 1,
              status: "writing",
            },
          ],
        }),
        send: async (reply) => {
          sent.push(reply);
          return { id: reply.clientReplyId };
        },
      },
    });
    await client.ready;
    await import("../../src/react/reply-controls");
    render(<WaypointChat client={client} locale={locale} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: stop }));
    const pending = await screen.findByRole("button", { name: stopping });
    expect(pending.getAttribute("aria-disabled")).toBe("true");
    expect(pending.getAttribute("aria-busy")).toBe("true");
    expect(client.getSnapshot().conversation!.messages.at(-1)!.status).toBe(
      "writing",
    );
    await user.click(pending);
    actions.release();
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: stopping })).toBeNull(),
    );
    expect(client.getSnapshot().conversation!.messages.at(-1)!.status).toBe(
      "stopped",
    );
    client.dispose();
  },
);
