// @vitest-environment jsdom
// Stop is within reach while a reply is written; stopping keeps its text
// and marks it stopped.
import { it, expect, afterEach, vi } from "vitest";
import { StrictMode, useLayoutEffect } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WaypointChat } from "../../src/react/index";
import {
  createWaypointClient,
  type TransportEvent,
} from "../../src/core/client";
import { defaults, type ButtonProps } from "../../src/react/ui";
import type { Message, Reply } from "../../src/protocol/generated";
import { config } from "../support/client";
afterEach(cleanup);

async function chat(capabilities: string[], locale?: string) {
  const sent: Reply[] = [];
  let status: Message["status"] = "writing";
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => ({ protocol: "1.0", capabilities }),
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
  expect(sent.map((reply) => reply.kind)).toEqual(["stop"]);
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
  "keeps the stopped reply's recovery anchor focused after %s",
  async (navigation) => {
    const h = await streamingChat();
    try {
      await userEvent.click(screen.getByRole("button", { name: "Stop" }));
      const anchor = screen.getByRole("group", {
        name: "Reply recovery",
      });
      await waitFor(() => expect(document.activeElement).toBe(anchor));
      await act(async () => {
        await h.client.switchConversation(
          navigation === "reselection" ? "conversation-a" : "another",
        );
      });
      expect(document.activeElement).toBe(anchor);
      expect(screen.getByRole("group", { name: "Reply recovery" })).toBe(
        anchor,
      );
    } finally {
      h.client.dispose();
    }
  },
);

it("keeps client replacement's transcript handoff after Stop", async () => {
  const h = await streamingChat();
  const next = createWaypointClient(config());
  try {
    await next.ready;
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    const anchor = screen.getByRole("group", {
      name: "Reply recovery",
    });
    await waitFor(() => expect(document.activeElement).toBe(anchor));
    h.view.rerender(<WaypointChat client={next} />);
    expect(anchor.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      document.querySelector(".wp-transcript"),
    );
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
