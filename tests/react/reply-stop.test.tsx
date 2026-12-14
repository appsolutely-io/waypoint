// @vitest-environment jsdom
// Stop is within reach while a reply is written; stopping keeps its text
// and marks it stopped.
import { it, expect, afterEach, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WaypointChat } from "../../src/react/index";
import {
  createWaypointClient,
  ConversationReadError,
} from "../../src/core/client";
import type { Message, Reply } from "../../src/protocol/generated";
import { config } from "../support/client";
afterEach(cleanup);

async function chat(capabilities: string[], locale?: string, agreed = true) {
  const sent: Reply[] = [];
  let status: Message["status"] = "writing";
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities,
        ...(agreed && { agreementId: "binding" }),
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
            status,
          },
        ],
      }),
      send: async (reply) => {
        sent.push(reply);
        status = "stopped";
        return { id: reply.clientReplyId };
      },
    },
  });
  await client.ready;
  // Cold module transformation must finish before timing the Stop interaction.
  await import("../../src/react/reply-controls");
  render(<WaypointChat client={client} locale={locale} />);
  await waitFor(() =>
    expect(document.querySelector('[data-message-id="a"]')).not.toBeNull(),
  );
  return { client, sent };
}

async function renewalChat() {
  const base = config();
  let expired = false;
  let fail = false;
  let issued = 0;
  let releaseNegotiation!: () => void;
  let renewal = new Promise<void>((resolve) => {
    releaseNegotiation = resolve;
  });
  let releaseRead!: () => void;
  const reading = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const negotiate = vi.fn(async () => {
    if (issued) await renewal;
    if (fail) throw new Error("negotiation unavailable");
    return {
      protocol: "1.0",
      capabilities: ["reply-stop"],
      agreementId: `binding-${++issued}`,
    };
  });
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate,
      read: async (id) => {
        if (expired) {
          expired = false;
          throw new ConversationReadError(id, 409, {
            code: "agreement-expired",
            id: "agreement",
          });
        }
        if (issued > 1) await reading;
        return {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "a",
              role: "assistant",
              content: "Partial",
              blocks: [],
              createdAt: 1,
              status: "writing",
              versionIndex: 2,
            },
          ],
        };
      },
    },
  });
  await client.ready;
  await import("../../src/react/reply-controls");
  render(<WaypointChat client={client} />);
  await screen.findByRole("button", { name: "Stop" });
  return {
    client,
    releaseRead,
    releaseNegotiation,
    async expire(failed = false) {
      fail = failed;
      expired = true;
      await act(async () => {
        void client.refresh();
      });
      await waitFor(() => expect(negotiate).toHaveBeenCalledTimes(2));
    },
    retry() {
      fail = false;
      renewal = Promise.resolve();
      void client.refresh();
    },
  };
}

it.each([false, true])(
  "moves focus from a Stop that a refused agreement takes away to its group, and leaves it there when Stop returns (failed %s)",
  async (failed) => {
    const h = await renewalChat();
    const stop = () => screen.queryByRole("button", { name: "Stop" });
    const group = stop()!.closest("[data-reply-recovery]");
    try {
      stop()!.focus();
      await h.expire(failed);
      expect(stop()).toBeNull();
      expect(document.activeElement).toBe(group);
      await act(async () => h.releaseNegotiation());
      if (failed) {
        expect(stop()).toBeNull();
        expect(document.activeElement).toBe(group);
        await act(async () => h.retry());
      }
      expect(stop()).not.toBeNull();
      expect(document.activeElement).toBe(group);
      await userEvent.setup().tab();
      expect(document.activeElement).toBe(stop());
    } finally {
      h.releaseNegotiation();
      h.releaseRead();
      h.client.dispose();
    }
  },
);

it("takes Stop away without moving focus that is elsewhere", async () => {
  const h = await renewalChat();
  try {
    screen.getByRole("button", { name: "Stop" }).focus();
    const composer = screen.getByRole("textbox");
    composer.focus();
    await h.expire();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(document.activeElement).toBe(composer);
  } finally {
    h.releaseNegotiation();
    h.releaseRead();
    h.client.dispose();
  }
});

it("offers Stop while a reply is written; Stop keeps the text and marks it stopped", async () => {
  const { client, sent } = await chat(["reply-stop"]);
  const stop = await screen.findByRole("button", { name: "Stop" });
  await userEvent.click(stop);
  const article = document.querySelector('[data-message-id="a"]')!;
  await waitFor(() =>
    expect(article.querySelector("[data-stopped]")?.textContent).toBe(
      "Stopped",
    ),
  );
  await waitFor(() =>
    expect(article.textContent).toContain("The first order shipped"),
  );
  expect(article.hasAttribute("aria-busy")).toBe(false);
  await waitFor(() =>
    expect(sent.map((reply) => reply.kind)).toEqual(["stop"]),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull(),
  );
  client.dispose();
});

it("says Stop and Stopped in Simplified Chinese", async () => {
  const { client } = await chat(["reply-stop"], "zh-CN");
  await userEvent.click(await screen.findByRole("button", { name: "停止" }));
  await waitFor(() =>
    expect(document.querySelector("[data-stopped]")?.textContent).toBe(
      "已停止",
    ),
  );
  client.dispose();
});

it("offers no Stop when the capability has no agreement", async () => {
  const { client, sent } = await chat(["reply-stop"], undefined, false);
  try {
    expect(client.getSnapshot().conversation?.messages.at(-1)?.content).toBe(
      "The first order shipped",
    );
    expect(client.getSnapshot().replyState).toBe("writing");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    await client.stopReply();
    expect(sent).toEqual([]);
  } finally {
    client.dispose();
  }
});

it("offers no Stop when the host cannot stop a reply", async () => {
  const { client } = await chat([]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  client.dispose();
});
