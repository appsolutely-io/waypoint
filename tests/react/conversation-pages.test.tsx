// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  createWaypointClient,
  type ConversationPageInput,
} from "../../src/core/client";
import { WaypointChat } from "../../src/react/index";
import type {
  ConversationPage,
  Message,
  OutlineMessage,
} from "../../src/protocol/generated";
import { config } from "../support/client";
afterEach(cleanup);
const messages: Message[] = [
  {
    id: "old",
    role: "user",
    content: "Earlier shipping question",
    blocks: [],
    createdAt: 1,
  },
  {
    id: "middle",
    role: "assistant",
    content: "Earlier shipping answer",
    blocks: [],
    createdAt: 2,
  },
  {
    id: "latest",
    role: "assistant",
    content: "Latest reply",
    blocks: [],
    createdAt: 3,
  },
];
const outline: OutlineMessage[] = messages.map((message) => ({
  id: message.id,
  role: message.role,
  text: message.content,
  revision: "1",
}));
async function show(older?: "rejects" | "empty") {
  await import("../../src/react/markdown");
  const cfg = config();
  const readPage = vi.fn(
    async (
      _id: string,
      input: ConversationPageInput,
    ): Promise<ConversationPage> => {
      if (input.cursor && older === "rejects") throw new Error("unavailable");
      return {
        conversation: {
          protocol: "1.0",
          id: "conversation-a",
          title: "Chat",
          messages: input.cursor
            ? older === "empty"
              ? []
              : messages.slice(0, 2)
            : messages.slice(2),
        },
        snapshotId: "snapshot",
        outline,
        olderCursor: input.cursor ? null : "older",
        heldClientMessageIds: [],
      };
    },
  );
  cfg.transport.readPage = readPage;
  const client = createWaypointClient(cfg);
  await client.ready;
  const rendered = render(<WaypointChat client={client} />);
  await screen.findByText("Latest reply");
  return { client, readPage, ...rendered };
}
it("an unloaded outline target loads before navigation and receives focus", async () => {
  const { client, readPage, container } = await show();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Message outline" }));
    const target = await screen.findByRole("link", {
      name: /message 1: Earlier shipping question/,
    });
    expect(container.querySelector('[data-message-id="old"]')).toBeNull();
    target.focus();
    fireEvent.click(target);
    await waitFor(() =>
      expect(container.querySelector('[data-message-id="old"]')).not.toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-message-id")).toBe(
        "old",
      ),
    );
    expect(readPage).toHaveBeenCalledTimes(2);
  } finally {
    client.dispose();
  }
});
it.each(["rejects", "empty"] as const)(
  "an outline target whose page %s leaves focus and the loaded messages alone",
  async (older) => {
    const { client, readPage, container } = await show(older);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Message outline" }));
      const target = await screen.findByRole("link", {
        name: /message 1: Earlier shipping question/,
      });
      target.focus();
      fireEvent.click(target);
      await waitFor(() => expect(readPage).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(client.getSnapshot().history?.failed).toBe(true),
      );
      expect(container.querySelector('[data-message-id="old"]')).toBeNull();
      // Focus stays on the link that was pressed.
      expect(document.activeElement).toBe(target);
      expect(
        container.querySelector('[data-message-id="latest"]'),
      ).not.toBeNull();
      expect(
        client.getSnapshot().conversation?.messages.map((m) => m.id),
      ).toEqual(["latest"]);
      const composer = screen.getByRole("textbox", { name: "Message" });
      fireEvent.change(composer, { target: { value: "still works" } });
      expect((composer as HTMLTextAreaElement).value).toBe("still works");
    } finally {
      client.dispose();
    }
  },
);
it("paged feed positions use the complete outline", async () => {
  const { client, container } = await show();
  try {
    const row = container.querySelector('[data-message-id="latest"]');
    expect(row?.getAttribute("aria-posinset")).toBe("3");
    expect(row?.getAttribute("aria-setsize")).toBe("3");
  } finally {
    client.dispose();
  }
});
it("scrolling older requests one page and keeps an explicit loading control", async () => {
  const { client, readPage } = await show();
  try {
    const control = screen.getByRole("button", { name: "Load older messages" });
    expect(control).not.toBeNull();
    await act(async () => {
      fireEvent.scroll(screen.getByRole("region", { name: "Messages" }));
    });
    expect(readPage).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Earlier shipping question")).not.toBeNull();
  } finally {
    client.dispose();
  }
});
it("the outline can filter unloaded host text without loading message bodies", async () => {
  const { client, readPage } = await show();
  try {
    fireEvent.click(screen.getByRole("button", { name: "Message outline" }));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Filter messages" }),
      { target: { value: "shipping" } },
    );
    await screen.findByRole("link", {
      name: /message 1: Earlier shipping question/,
    });
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /message 3/ })).toBeNull(),
    );
    expect(readPage).toHaveBeenCalledOnce();
  } finally {
    client.dispose();
  }
});

it("Page Up loads the preceding unloaded outline message", async () => {
  const { client, container, readPage } = await show();
  try {
    const latest = container.querySelector<HTMLElement>(
      '[data-message-id="latest"]',
    )!;
    latest.focus();
    fireEvent.keyDown(latest, { key: "PageUp" });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-message-id")).toBe(
        "middle",
      ),
    );
    expect(readPage).toHaveBeenCalledTimes(2);
  } finally {
    client.dispose();
  }
});

it("loads older history explicitly, suppresses duplicate scrolls and retries only on request", async () => {
  const h = await show();
  let reject!: (error: unknown) => void;
  let resolve!: (page: ConversationPage) => void;
  const held = new Promise<ConversationPage>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  h.readPage.mockImplementationOnce(() => held);
  try {
    fireEvent.click(
      screen.getByRole("button", { name: "Load older messages" }),
    );
    await waitFor(() => expect(h.readPage).toHaveBeenCalledTimes(2));
    const region = screen.getByRole("region", { name: "Messages" });
    expect(h.client.getSnapshot().history?.loading).toBe(true);
    expect(screen.getByRole("button", { name: /Loading/ })).toHaveProperty(
      "disabled",
      true,
    );
    await act(async () => {
      for (let i = 0; i < 3; i++) fireEvent.scroll(region);
    });
    expect(h.readPage).toHaveBeenCalledTimes(2);
    await act(async () => {
      reject(new Error("History unavailable"));
    });
    const history = h.container.querySelector<HTMLElement>("[data-history]")!;
    const retry = await within(history).findByRole("button", { name: "Retry" });
    expect(h.client.getSnapshot().history?.failed).toBe(true);
    expect(screen.getByText("Latest reply")).toBeTruthy();
    await act(async () => {
      for (let i = 0; i < 3; i++) fireEvent.scroll(region);
    });
    expect(h.readPage).toHaveBeenCalledTimes(2);
    fireEvent.click(retry);
    expect(await screen.findByText("Earlier shipping question")).toBeTruthy();
    expect(h.readPage).toHaveBeenCalledTimes(3);
    expect(h.client.getSnapshot().history?.failed).toBe(false);
    expect(within(region).queryByRole("button", { name: "Retry" })).toBeNull();
  } finally {
    resolve({
      conversation: {
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        messages: [],
      },
      snapshotId: "snapshot",
      outline,
      olderCursor: null,
      heldClientMessageIds: [],
    });
    h.client.dispose();
  }
});
