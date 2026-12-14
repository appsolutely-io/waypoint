// @vitest-environment jsdom
// Until a Stop is handed to the transport the reply stays as the host
// writes it, and the Stop control says that stopping is under way.
import { it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WaypointChat } from "../../src/react/index";
import {
  createWaypointClient,
  type TransportEvent,
} from "../../src/core/client";
import type { Reply } from "../../src/protocol/generated";
import { config } from "../support/client";

// Holds each Stop between the press and its hand-off.
const actions = vi.hoisted(() => {
  const held = { wait: Promise.resolve(), release: () => {} };
  return {
    held,
    hold() {
      held.wait = new Promise<void>((resolve) => {
        held.release = resolve;
      });
    },
  };
});
vi.mock("../../src/core/on-demand", async (original) => {
  const module = await original<typeof import("../../src/core/on-demand")>();
  return {
    ...module,
    createOnDemand: (context: Parameters<typeof module.createOnDemand>[0]) => {
      const made = module.createOnDemand(context);
      return {
        ...made,
        async stopReply(...input: Parameters<typeof made.stopReply>) {
          await actions.held.wait;
          return made.stopReply(...input);
        },
      };
    },
  };
});
beforeEach(() => actions.hold());
afterEach(() => {
  actions.held.release();
  cleanup();
});

async function writingChat(locale?: string) {
  const sent: Reply[] = [];
  let listener: (event: TransportEvent) => void = () => {};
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
      subscribe: (_id, next) => {
        listener = next;
        return () => {};
      },
      send: async (reply) => {
        sent.push(reply);
        return { id: reply.clientReplyId };
      },
    },
  });
  await client.ready;
  await import("../../src/react/reply-controls");
  render(<WaypointChat client={client} locale={locale} />);
  const status = () => client.getSnapshot().conversation!.messages.at(-1)!;
  const said = (words: string) =>
    screen
      .getAllByRole("status")
      .some((region) => region.textContent === words);
  return {
    client,
    sent,
    status,
    said,
    emit: (event: TransportEvent) => listener(event),
  };
}

it.each([
  [undefined, "Stop", "Stopping…", "Writing"],
  ["zh-CN", "停止", "正在停止…", "正在回复"],
] as const)(
  "shows Stop as stopping (locale %s) until it is handed off",
  async (locale, stop, stopping, writing) => {
    const h = await writingChat(locale);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: stop }));
    const pending = await screen.findByRole("button", { name: stopping });
    expect(pending.getAttribute("aria-disabled")).toBe("true");
    expect(pending.getAttribute("aria-busy")).toBe("true");
    expect(h.said(stopping), "said by the reply row's status").toBe(true);
    expect(h.said(writing)).toBe(false);
    expect(h.status().status).toBe("writing");
    await user.click(pending);
    actions.held.release();
    await waitFor(() => expect(h.sent).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: stopping })).toBeNull(),
    );
    expect(h.status().status).toBe("stopped");
    h.client.dispose();
  },
);

it("returns a focused Stop to normal when a new attempt withdraws it", async () => {
  const h = await writingChat();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Stop" }));
  const pending = await screen.findByRole("button", { name: "Stopping…" });
  expect(document.activeElement).toBe(pending);
  act(() =>
    h.emit({
      type: "frame",
      frame: {
        type: "message.start",
        protocol: "1.0",
        sequence: 1,
        messageId: "a",
        role: "assistant",
      },
    }),
  );
  const stop = await screen.findByRole("button", { name: "Stop" });
  expect(stop).toBe(pending);
  expect(stop.getAttribute("aria-busy")).toBeNull();
  expect(stop.getAttribute("aria-disabled")).toBeNull();
  expect(document.activeElement).toBe(stop);
  expect(h.said("Writing")).toBe(true);
  actions.held.release();
  await act(async () => {});
  expect(h.sent).toHaveLength(0);
  h.client.dispose();
});
