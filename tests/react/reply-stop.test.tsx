// @vitest-environment jsdom
// Stop is within reach while a reply is written; stopping keeps its text
// and marks it stopped.
import { it, expect, afterEach, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WaypointChat, WaypointProvider } from "../../src/react/index";
import { FormFillPopup } from "../../src/react/form-fill";
import { createFormSession } from "../../src/core/form-session";
import {
  createWaypointClient,
  ConversationReadError,
  type TransportEvent,
} from "../../src/core/client";
import type { Message, Reply } from "../../src/protocol/generated";
import { config } from "../support/client";
// A pressed Stop reaches the transport only once this opens.
const handOff = vi.hoisted(() => ({
  wait: Promise.resolve(),
  open: () => {},
}));
vi.mock("../../src/core/on-demand", async (original) => {
  const actual = await original<typeof import("../../src/core/on-demand")>();
  return {
    ...actual,
    createOnDemand(context: Parameters<typeof actual.createOnDemand>[0]) {
      const actions = actual.createOnDemand(context);
      return {
        ...actions,
        async stopReply(...args: Parameters<typeof actions.stopReply>) {
          await handOff.wait;
          return actions.stopReply(...args);
        },
      };
    },
  };
});
afterEach(() => {
  handOff.open();
  handOff.wait = Promise.resolve();
  cleanup();
});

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

it.each([
  { outcome: "refused", after: "Writing" },
  { outcome: "newer start", after: "Writing" },
  { outcome: "handed off", after: "" },
] as const)(
  "keeps saying Stopping while a modal drawer makes the reply row inert, then says the latest state once: $outcome",
  async ({ outcome, after }) => {
    const base = config();
    let listener: (event: TransportEvent) => void = () => {};
    let refusing = false;
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        negotiate: async () => {
          if (refusing) await new Promise(() => {});
          return {
            protocol: "1.0",
            capabilities: ["reply-stop"],
            agreementId: "binding",
          };
        },
        read: async (id) => {
          if (refusing)
            throw new ConversationReadError(id, 409, {
              code: "agreement-expired",
              id: "agreement",
            });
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
                versionIndex: 1,
              },
            ],
          };
        },
        send: () => new Promise(() => {}),
        subscribe: (_id, next) => {
          listener = next;
          return () => {};
        },
      },
    });
    await client.ready;
    await import("../../src/react/reply-controls");
    const session = createFormSession({
      fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
      ids: () => "fill",
    });
    const view = (open: boolean) => (
      <WaypointProvider client={client}>
        <WaypointChat client={client} />
        <FormFillPopup session={session} open={open} onClose={() => {}} />
      </WaypointProvider>
    );
    const { rerender } = render(view(false));
    const row = () =>
      document.querySelector<HTMLElement>("[data-reply-state]")!;
    const settle = () =>
      act(async () => {
        for (let turn = 0; turn < 12; turn++)
          await new Promise<void>((resolve) => setImmediate(resolve));
      });
    try {
      handOff.wait = new Promise((resolve) => {
        handOff.open = resolve;
      });
      await userEvent
        .setup()
        .click(await screen.findByRole("button", { name: "Stop" }));
      expect(client.isStoppingReply()).toBe(true);
      await waitFor(() => expect(row().textContent).toBe("Stopping…"));
      await act(async () => rerender(view(true)));
      await waitFor(() => expect(row().closest("[inert]")).not.toBeNull());
      // The row learns of the attribute from an observer, after it is set.
      await settle();
      const said: (string | null)[] = [];
      const watch = new MutationObserver(() => said.push(row().textContent));
      watch.observe(row(), {
        childList: true,
        characterData: true,
        subtree: true,
      });
      if (outcome === "refused") {
        refusing = true;
        await act(async () => void client.refresh());
      } else if (outcome === "newer start")
        await act(async () =>
          listener({
            type: "frame",
            frame: {
              type: "message.start",
              protocol: "1.0",
              sequence: 1,
              messageId: "a",
              role: "assistant",
              versionIndex: 2,
            },
          }),
        );
      else handOff.open();
      await settle();
      expect(client.isStoppingReply()).toBe(false);
      expect(said, "nothing is said while inert").toEqual([]);
      expect(row().textContent).toBe("Stopping…");
      await act(async () => rerender(view(false)));
      await waitFor(() => expect(row().textContent).toBe(after));
      await settle();
      expect(said).toEqual([after]);
      watch.disconnect();
    } finally {
      client.dispose();
    }
  },
);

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
