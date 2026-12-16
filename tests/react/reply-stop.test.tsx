// @vitest-environment jsdom
// Stop is within reach while a reply is written; stopping keeps its text
// and marks it stopped.
import { it, expect, afterEach, vi } from "vitest";
import { StrictMode, useLayoutEffect } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ConfirmSheet,
  WaypointChat,
  WaypointProvider,
} from "../../src/react/index";
import { FormFillPopup } from "../../src/react/form-fill";
import { createFormSession } from "../../src/core/form-session";
import {
  createWaypointClient,
  ConversationReadError,
  type TransportEvent,
} from "../../src/core/client";
import { defaults, type ButtonProps } from "../../src/react/ui";
import type {
  Conversation,
  Message,
  Reply,
} from "../../src/protocol/generated";
import { config } from "../support/client";
import { antdPrimitives } from "../../src/skin-antd/index";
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

async function chat(
  capabilities: string[],
  locale?: string,
  agreed = true,
  deadline: Partial<Conversation> = {},
  skin: object = {},
) {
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
        ...deadline,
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
  await import("../../src/core/on-demand");
  render(<WaypointChat client={client} locale={locale} {...skin} />);
  await waitFor(() =>
    expect(document.querySelector('[data-message-id="a"]')).not.toBeNull(),
  );
  return { client, sent };
}

it.each([
  ["neutral", {}],
  ["antd", { primitives: antdPrimitives }],
  ["neutral without composer", { slots: { composer: (): null => null } }],
  [
    "antd without composer",
    { primitives: antdPrimitives, slots: { composer: (): null => null } },
  ],
] as const)(
  "Stop hands focus to the composer or transcript when its controls disappear (%s)",
  async (_, skin) => {
    const { client } = await chat(["reply-stop"], "en", true, {}, skin);
    try {
      const stop = await screen.findByRole("button", { name: "Stop" });
      stop.focus();
      await userEvent.setup().keyboard("{Enter}");
      await waitFor(() =>
        expect(client.getSnapshot().conversation?.messages.at(-1)?.status).toBe(
          "stopped",
        ),
      );
      expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.queryByRole("textbox", { name: "Message" }) ??
            screen.getByRole("region", { name: "Messages" }),
        ),
      );
    } finally {
      client.dispose();
    }
  },
);

async function renewalChat() {
  const base = config();
  let expired = false;
  let fail = false;
  let issued = 0;
  let releaseNegotiation!: () => void;
  const renewal = new Promise<void>((resolve) => {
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
  };
}

it.each([false, true])(
  "moves focus from a removed Stop to the composer and leaves it there when Stop returns (failed %s)",
  async (failed) => {
    const h = await renewalChat();
    const stop = () => screen.queryByRole("button", { name: "Stop" });
    const composer = screen.getByRole("textbox", { name: "Message" });
    try {
      stop()!.focus();
      await h.expire(failed);
      expect(stop()).toBeNull();
      expect(document.activeElement).toBe(composer);
      await act(async () => h.releaseNegotiation());
      expect(stop()).not.toBeNull();
      expect(document.activeElement).toBe(composer);
    } finally {
      h.releaseNegotiation();
      h.releaseRead();
      h.client.dispose();
    }
  },
);

it.each([false, true])(
  "returns focus to the group of a Stop that went while a sheet opened by host code outside the chat was on screen (own tabindex %s)",
  async (own) => {
    const h = await renewalChat();
    const stop = screen.getByRole("button", { name: "Stop" });
    const group = stop.closest("[data-reply-recovery]");
    try {
      if (own) stop.tabIndex = 0;
      stop.focus();
      const sheet = render(
        <ConfirmSheet
          title="Leave"
          body="Leave this page?"
          onProceed={() => {}}
          onCancel={() => {}}
        />,
      );
      const dialog = await screen.findByRole("dialog", { name: "Leave" });
      await waitFor(() =>
        expect(dialog.contains(document.activeElement)).toBe(true),
      );
      await h.expire();
      await act(async () => h.releaseNegotiation());
      expect(stop.isConnected).toBe(false);
      await act(async () => sheet.unmount());
      expect(document.activeElement).toBe(group);
    } finally {
      h.releaseNegotiation();
      h.releaseRead();
      h.client.dispose();
    }
  },
);

it.each([
  [
    "en",
    "Stop",
    "The reply is still being written and is taking longer than expected.",
    "Stopping…",
  ],
  ["zh-CN", "停止", "仍在回复，等待时间比预期更长。", "正在停止…"],
])(
  "keeps an overdue row's sentence in sight while a Stop waits, and says Stopping beside it (%s)",
  async (locale, name, overdue, stopping) => {
    handOff.wait = new Promise<void>((resolve) => {
      handOff.open = resolve;
    });
    const { client } = await chat(["reply-stop"], locale, true, {
      replyOverdueAt: 50,
      replyOverdueFor: "a",
      replyOverdueVersion: 1,
    });
    try {
      const stop = await screen.findByRole("button", { name });
      const row = document.querySelector('[data-reply-state="overdue"]')!;
      expect(row.textContent).toBe(overdue);
      await userEvent.click(stop);
      expect(screen.getByRole("button", { name: stopping })).toBe(stop);
      expect(row.textContent).toBe(`${overdue} ${stopping}`);
      const hidden = row.querySelectorAll(".wp-sr-only");
      expect([...hidden].map((part) => part.textContent)).toEqual([stopping]);
    } finally {
      handOff.open();
      client.dispose();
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
    await import("../../src/core/on-demand");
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

it("shows nothing of a pending Stop once another client took its client's place", async () => {
  const sent: string[] = [];
  const writing = async (name: string) => {
    const base = config();
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: ["reply-stop"],
          agreementId: name,
        }),
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "a",
              role: "assistant",
              content: `Partial ${name}`,
              blocks: [],
              createdAt: 1,
              status: "writing",
            },
          ],
        }),
        send: async (reply) => {
          sent.push(`${name} ${reply.kind}`);
          return { id: reply.clientReplyId };
        },
      },
    });
    await client.ready;
    return client;
  };
  const first = await writing("first");
  const next = await writing("next");
  await import("../../src/react/reply-controls");
  await import("../../src/core/on-demand");
  const view = (client: typeof first, inert: boolean) => (
    <div inert={inert}>
      <WaypointChat client={client} />
    </div>
  );
  const { rerender } = render(view(first, false));
  const row = () => document.querySelector<HTMLElement>("[data-reply-state]")!;
  const settle = () =>
    act(async () => {
      for (let turn = 0; turn < 12; turn++)
        await new Promise<void>((resolve) => setImmediate(resolve));
    });
  try {
    handOff.wait = new Promise((resolve) => {
      handOff.open = resolve;
    });
    await userEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(row().textContent).toBe("Stopping…"));
    rerender(view(first, true));
    await settle();
    rerender(view(next, true));
    await settle();
    expect(document.body.textContent).not.toContain("Stopping…");
    expect(row().textContent).toBe("Writing");
    rerender(view(next, false));
    await settle();
    expect(row().textContent).toBe("Writing");
    const stop = await screen.findByRole("button", { name: "Stop" });
    expect(stop.getAttribute("aria-disabled")).toBeNull();
    expect(stop.getAttribute("aria-busy")).toBeNull();
    handOff.open();
    await settle();
    expect(sent).toEqual(["first stop"]);
    expect(next.isStoppingReply()).toBe(false);
    expect(row().textContent).toBe("Writing");
    expect(document.querySelector("[data-stopped]")).toBeNull();
  } finally {
    first.dispose();
    next.dispose();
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

async function streamingChat(withSteps = false) {
  const base = config();
  let listener!: (event: TransportEvent) => void;
  let messages: Message[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.2",
        capabilities: ["reply-stop"],
        agreementId: "binding",
      }),
      read: async (id) => ({ protocol: "1.2", id, title: "Chat", messages }),
      send: async (reply) => {
        if (reply.kind === "message")
          messages = [
            {
              id: "user",
              role: "user",
              content: "Hello",
              blocks: [],
              createdAt: 0,
            },
          ];
        if (reply.kind === "stop")
          messages = messages.map((message) =>
            message.role === "assistant"
              ? { ...message, status: "stopped" }
              : message,
          );
        return { id: reply.clientReplyId };
      },
      subscribe: (_id, on) => {
        listener = on;
        return () => {};
      },
    },
  });
  await client.ready;
  await import("../../src/react/reply-controls");
  const view = render(<WaypointChat client={client} />);
  await userEvent.type(
    screen.getByRole("textbox", { name: "Message" }),
    "Hello",
  );
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  messages = [
    ...messages,
    {
      id: "stream",
      role: "assistant",
      content: "Working",
      blocks: [],
      createdAt: 1,
      status: "writing",
      ...(withSteps
        ? {
            steps: [
              { id: "one", label: "First step", status: "done" as const },
              { id: "two", label: "Second step", status: "done" as const },
            ],
          }
        : {}),
    },
  ];
  await act(async () => {
    listener({
      type: "frame",
      frame: {
        protocol: "1.2",
        sequence: 1,
        type: "message.start",
        messageId: "stream",
        role: "assistant",
      },
    });
    if (withSteps) await client.refresh();
  });
  await screen.findByRole("button", { name: "Stop" });
  return { client, view };
}

it.each(["another conversation", "reselection"])(
  "keeps the composer focused after Stop and %s",
  async (navigation) => {
    const h = await streamingChat();
    try {
      await userEvent.click(screen.getByRole("button", { name: "Stop" }));
      const anchor = screen.getByRole("textbox", { name: "Message" });
      await waitFor(() => expect(document.activeElement).toBe(anchor));
      await act(async () => {
        await h.client.switchConversation(
          navigation === "reselection" ? "conversation-a" : "another",
        );
      });
      expect(document.activeElement).toBe(anchor);
      expect(screen.getByRole("textbox", { name: "Message" })).toBe(anchor);
    } finally {
      h.client.dispose();
    }
  },
);

it("keeps the mounted composer focused after Stop and client replacement", async () => {
  const h = await streamingChat();
  const next = createWaypointClient(config());
  try {
    await next.ready;
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    const anchor = screen.getByRole("textbox", { name: "Message" });
    await waitFor(() => expect(document.activeElement).toBe(anchor));
    h.view.rerender(<WaypointChat client={next} />);
    expect(anchor.isConnected).toBe(true);
    expect(document.activeElement).toBe(anchor);
  } finally {
    h.client.dispose();
    next.dispose();
  }
});

it("keeps expanded tool steps on atomic reselection within one client", async () => {
  const h = await streamingChat(true);
  let snapshot = h.client.getSnapshot();
  const listeners = new Set<() => void>();
  const client: typeof h.client = {
    ...h.client,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    switchConversation: async (id) => {
      snapshot = {
        ...snapshot,
        conversationId: id,
        pendingRestoration: {
          visit: (snapshot.pendingRestoration?.visit ?? 0) + 1,
          ids: [],
        },
      };
      for (const listener of listeners) listener();
      return {
        kind: "loaded",
        conversationId: id,
        conversation: snapshot.conversation!,
      };
    },
  };
  try {
    h.view.rerender(<WaypointChat client={client} />);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Show all 2 steps",
      }),
    );
    expect(
      screen
        .getByRole("button", { name: "Hide the steps" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    await act(async () => {
      await client.switchConversation("conversation-a");
    });
    expect(
      screen
        .getByRole("button", { name: "Hide the steps" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  } finally {
    h.client.dispose();
  }
});

async function atomicReplyChat() {
  const h = await streamingChat(true);
  let snapshot = {
    ...h.client.getSnapshot(),
    replyBusy: { label: "Discussing", overdue: false },
  };
  const listeners = new Set<() => void>();
  const stop = vi.fn(async () => {});
  const hostStop = vi.fn(async () => {});
  const client: typeof h.client = {
    ...h.client,
    stopReply: stop,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    ...h,
    client,
    stop,
    hostStop,
    advance() {
      snapshot = {
        ...snapshot,
        pendingRestoration: {
          visit: (snapshot.pendingRestoration?.visit ?? 0) + 1,
          ids: [],
        },
      };
      for (const listener of listeners) listener();
    },
  };
}

for (const strict of [false, true]) {
  it.each(["steps", "Stop", "Stop discussion"])(
    `keeps the same focused %s button through an atomic visit, strict=${strict}`,
    async (target) => {
      const h = await atomicReplyChat();
      const callbacks = new Map<string, NonNullable<ButtonProps["onPress"]>>();
      function Button(props: ButtonProps) {
        if (typeof props.children === "string" && props.onPress)
          callbacks.set(props.children, props.onPress);
        return <defaults.button {...props} />;
      }
      const chat = (
        <WaypointChat
          client={h.client}
          expectedReplyStop={{ label: "Stop discussion", onPress: h.hostStop }}
          primitives={{ button: Button }}
        />
      );
      try {
        h.view.rerender(strict ? <StrictMode>{chat}</StrictMode> : chat);
        const disclosure = await screen.findByRole("button", {
          name: "Show all 2 steps",
        });
        const previousExpand = callbacks.get("Show all 2 steps")!;
        expect(previousExpand).toBeTypeOf("function");
        await userEvent.click(disclosure);
        const label = target === "steps" ? "Hide the steps" : target;
        const button = screen.getByRole("button", { name: label });
        const previous = callbacks.get(label)!;
        expect(previous).toBeTypeOf("function");
        act(() => button.focus());
        expect(document.activeElement).toBe(button);
        act(() => h.advance());
        expect(
          document.activeElement,
          "visit changes must keep the exact focused control",
        ).toBe(button);
        expect(button.isConnected).toBe(true);
        const steps = screen.getByRole("button", { name: "Hide the steps" });
        expect(steps).toBe(disclosure);
        expect(steps.getAttribute("aria-expanded")).toBe("true");
        await act(async () => previousExpand());
        expect(steps.getAttribute("aria-expanded")).toBe("true");
        expect(h.stop).not.toHaveBeenCalled();
        expect(h.hostStop).not.toHaveBeenCalled();
        await act(async () => previous());
        if (target === "steps") {
          expect(steps.getAttribute("aria-expanded")).toBe("false");
          expect(h.stop).not.toHaveBeenCalled();
          expect(h.hostStop).not.toHaveBeenCalled();
        } else {
          expect(target === "Stop" ? h.stop : h.hostStop).toHaveBeenCalledTimes(
            1,
          );
          expect(
            target === "Stop" ? h.hostStop : h.stop,
          ).not.toHaveBeenCalled();
        }
        await userEvent.click(button);
        if (target === "steps")
          expect(button.getAttribute("aria-expanded")).toBe("true");
        else
          expect(target === "Stop" ? h.stop : h.hostStop).toHaveBeenCalledTimes(
            2,
          );
      } finally {
        h.client.dispose();
      }
    },
  );

  it.each(["Stop", "Stop discussion"])(
    `admits the same client's %s from a primitive layout effect after restoration, strict=${strict}`,
    async (target) => {
      const h = await atomicReplyChat();
      let armed = false;
      function Button(props: ButtonProps) {
        useLayoutEffect(() => {
          if (armed && props.children === target) {
            armed = false;
            props.onPress?.();
          }
        }, [props.onPress]);
        return <defaults.button {...props} />;
      }
      const chat = (
        <WaypointChat
          client={h.client}
          expectedReplyStop={{ label: "Stop discussion", onPress: h.hostStop }}
          primitives={{ button: Button }}
        />
      );
      try {
        h.view.rerender(strict ? <StrictMode>{chat}</StrictMode> : chat);
        await screen.findByRole("button", { name: target });
        expect(h.stop).not.toHaveBeenCalled();
        expect(h.hostStop).not.toHaveBeenCalled();
        armed = true;
        act(() => h.advance());
        expect(
          target === "Stop" ? h.stop : h.hostStop,
          "the committed primitive's press must be delivered",
        ).toHaveBeenCalledTimes(1);
        expect(target === "Stop" ? h.hostStop : h.stop).not.toHaveBeenCalled();
      } finally {
        h.client.dispose();
      }
    },
  );
}

it("admits a retained Stop callback for the same client after reselection", async () => {
  const h = await streamingChat();
  let saved: ButtonProps["onPress"];
  function Button(props: ButtonProps) {
    if (props.children === "Stop") saved = props.onPress;
    return <defaults.button {...props} />;
  }
  try {
    h.view.rerender(
      <WaypointChat client={h.client} primitives={{ button: Button }} />,
    );
    await screen.findByRole("button", { name: "Stop" });
    const old = saved;
    expect(old).toBeTypeOf("function");
    await act(async () => {
      await h.client.switchConversation("conversation-a");
    });
    const stop = vi.spyOn(h.client, "stopReply");
    await act(async () => {
      old!();
    });
    expect(stop).toHaveBeenCalledTimes(1);
  } finally {
    h.client.dispose();
  }
});
