// @vitest-environment jsdom
// What the transcript says while a conversation is loading, empty, holding
// only a message that waits to send, not readable, or gone.
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { WaypointChat, type PrimitiveComponents } from "../../src/react/index";
import { english } from "../../src/react/i18n";
import { blockEnglish } from "../../src/react/block-messages";
import {
  ConversationReadError,
  createWaypointClient,
  type ClientConfig,
  type AttachmentPort,
  type FlowSource,
  type WaypointClient,
} from "../../src/core/client";
import type { Conversation, Flow } from "../../src/protocol/generated";
import { config, createManualClock, flush } from "../support/client";

afterEach(cleanup);
// The saved requests' panel loads as a separate chunk, which a busy machine
// can take longer than the default second to fetch.
configure({ asyncUtilTimeout: 10000 });

const empty = (id: string): Conversation => ({
  protocol: "1.0",
  id,
  title: "Chat",
  messages: [],
});
function clientWith(
  read: (id: string) => Promise<Conversation>,
  extra: Partial<ClientConfig["transport"]> = {},
): WaypointClient {
  const base = config();
  return createWaypointClient({
    ...base,
    transport: { ...base.transport, read, ...extra },
  });
}
it("offers Retry again after a stream subscription throws", async () => {
  const base = config();
  const manual = createManualClock(1000);
  let down = false;
  let receive!: Parameters<ClientConfig["transport"]["subscribe"]>[1];
  const subscribe = vi.fn<ClientConfig["transport"]["subscribe"]>(
    (_id, next) => {
      if (down) throw new Error("subscription unavailable");
      receive = next;
      return () => {};
    },
  );
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities: [],
        agreementId: "agreement-a",
      }),
      read: async (id) => empty(id),
      subscribe,
    },
  });
  try {
    await client.ready;
    render(<WaypointChat client={client} />);
    down = true;
    await act(async () => {
      receive({ type: "status", status: "reconnecting" });
      for (const delay of [250, 500, 1000, 2000, 4000])
        await manual.advance(delay);
    });
    const retry = () => screen.getByRole("button", { name: "Retry" });
    await act(async () => {
      fireEvent.click(retry());
      await flush();
    });
    expect(retry().getAttribute("aria-disabled")).toBeNull();
    expect(client.getSnapshot().streamUnavailable).toBe(true);
    down = false;
    await act(async () => {
      fireEvent.click(retry());
      await flush();
      receive({ type: "status", status: "open" });
    });
    expect(subscribe).toHaveBeenCalledTimes(8);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(client.getSnapshot().status).toBe("open");
  } finally {
    cleanup();
    client.dispose();
    error.mockRestore();
  }
});

const emptyText = () => screen.queryByText(english["chat.empty"]);
const missing =
  (status: number) =>
  async (id: string): Promise<never> => {
    throw new ConversationReadError(id, status);
  };

describe("the transcript's empty state", () => {
  it("a conversation still loading shows no empty text", async () => {
    const client = clientWith(() => new Promise<Conversation>(() => {}));
    render(<WaypointChat client={client} />);
    await flush();
    expect(screen.getByText(english["chat.startupLoading"])).toBeTruthy();
    expect(emptyText()).toBeNull();
    client.dispose();
  });
  it("a conversation that was read and holds nothing shows the empty text", async () => {
    const client = clientWith(async (id) => empty(id));
    render(<WaypointChat client={client} />);
    await waitFor(() => expect(emptyText()).toBeTruthy());
    expect(screen.queryByText(english["chat.startupLoading"])).toBeNull();
    client.dispose();
  });
  it("a message waiting to send replaces the empty text without client-message-ids", async () => {
    const client = clientWith(async (id) => empty(id), {
      send: async () => {
        throw new Error("offline");
      },
    });
    const view = render(<WaypointChat client={client} />);
    await client.ready;
    await client.setDraft("Queued text");
    await client.send();
    await flush();
    expect(client.getSnapshot().capabilities).not.toContain(
      "client-message-ids",
    );
    expect(
      view.container.querySelector("article[data-pending-id]"),
    ).toBeTruthy();
    expect(emptyText()).toBeNull();
    client.dispose();
  });
  it.each([404, 410])(
    "a missing conversation shows no empty text (%i)",
    async (status) => {
      const client = clientWith(missing(status));
      render(<WaypointChat client={client} />);
      await screen.findByText(/This conversation is unavailable/);
      expect(emptyText()).toBeNull();
      client.dispose();
    },
  );
  it("a conversation whose read failed shows no empty text", async () => {
    const client = clientWith(async () => {
      throw new Error("offline");
    });
    render(<WaypointChat client={client} />);
    await screen.findByRole("alert");
    expect(emptyText()).toBeNull();
    client.dispose();
  });
});

describe("controls of a conversation that is gone", () => {
  it("suggestions are disabled while the conversation is missing", async () => {
    let gone = false;
    const client = clientWith(async (id) => {
      if (gone) throw new ConversationReadError(id, 404);
      return empty(id);
    });
    render(<WaypointChat client={client} suggestions={["Ask about prices"]} />);
    const suggestion = await screen.findByRole("button", {
      name: "Ask about prices",
    });
    expect((suggestion as HTMLButtonElement).disabled).toBe(false);
    gone = true;
    await act(async () => {
      await client.refresh();
    });
    expect(client.getSnapshot().conversationUnavailable).toBe(true);
    const shown = screen.getByRole("button", { name: "Ask about prices" });
    expect((shown as HTMLButtonElement).disabled).toBe(false);
    expect(shown.getAttribute("aria-disabled")).toBe("true");
    expect(describedBy(shown)).toBe(english["chat.conversationUnavailable"]);
    fireEvent.click(shown);
    fireEvent.keyDown(shown, { key: "Enter" });
    fireEvent.keyDown(shown, { key: " " });
    expect(client.getSnapshot().draft).toBe("");
    client.dispose();
  });
});

const flowDocument = (parameters: Flow["parameters"]): Flow => ({
  format: "1.0",
  id: "flow-a",
  title: "Rename",
  kind: "prompt",
  parameters,
  tags: [],
  body: "Rename",
});
const titled: Flow["parameters"] = [
  { name: "title", type: "string", required: true, label: "Title" },
];
const unavailableText = /This conversation is unavailable/;
// A chat with one saved request, whose conversation can be made missing and
// read again; `run` is the host's own call.
async function flowChat(
  options: {
    // No loader: the host owns the document and a press runs at once.
    load?: FlowSource["load"] | null;
    run?: FlowSource["run"];
    // The first read already reports the conversation gone.
    gone?: boolean;
    primitives?: Partial<PrimitiveComponents>;
  } = {},
) {
  const base = config();
  let missing = options.gone ?? false;
  const run = vi.fn<NonNullable<FlowSource["run"]>>(
    options.run ?? (async () => ({ conversationId: "conversation-a" })),
  );
  const client = createWaypointClient({
    ...base,
    tabs: ["presets"],
    transport: {
      ...base.transport,
      read: async (id) => {
        if (missing) throw new ConversationReadError(id, 404);
        return empty(id);
      },
    },
    flowSource: {
      list: () => [{ id: "flow-a", title: "Rename" }],
      setFavourite: () => {},
      run: run as FlowSource["run"],
      ...(options.load !== null && {
        load: options.load ?? (async () => flowDocument(titled)),
      }),
    },
  });
  await client.ready;
  render(<WaypointChat client={client} primitives={options.primitives} />);
  const row = await screen.findByRole("button", { name: "Rename" });
  return {
    client,
    run,
    row,
    // The conversation is gone, as a read now reports.
    vanish: async () => {
      missing = true;
      await act(async () => {
        await client.refresh();
      });
      expect(client.getSnapshot().conversationUnavailable).toBe(true);
    },
    // The conversation reads again, as after Reload.
    reload: async () => {
      missing = false;
      await act(async () => {
        await client.refresh();
      });
      expect(client.getSnapshot().conversationUnavailable).toBe(false);
    },
  };
}
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
const runButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Run" });
const describedBy = (button: HTMLElement) =>
  (button.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

describe("saved requests while the conversation is gone", () => {
  it.each(["on the first read", "after a read"])(
    "a saved request cannot run while the conversation is missing (%s)",
    async (when) => {
      const h = await flowChat({
        load: null,
        gone: when === "on the first read",
      });
      if (when === "after a read") await h.vanish();
      await screen.findByRole("alert");
      expect(screen.getByRole("alert").textContent).toMatch(unavailableText);
      expect((h.row as HTMLButtonElement).disabled).toBe(false);
      expect(h.row.getAttribute("aria-disabled")).toBe("true");
      expect(describedBy(h.row)).toBe(english["chat.conversationUnavailable"]);
      fireEvent.click(h.row);
      fireEvent.keyDown(h.row, { key: "Enter" });
      fireEvent.keyDown(h.row, { key: " " });
      await settle();
      expect(h.run).not.toHaveBeenCalled();
    },
  );
  it("an open parameter form cannot run once the conversation is missing", async () => {
    const h = await flowChat();
    fireEvent.click(h.row);
    const dialog = await screen.findByRole("dialog", { name: "Rename" });
    const title = await within(dialog).findByRole("textbox", {
      name: "Title (required)",
    });
    fireEvent.change(title, { target: { value: "New" } });
    expect(runButton(dialog).getAttribute("aria-disabled")).toBeNull();
    await h.vanish();
    const run = runButton(dialog);
    expect(run.getAttribute("aria-disabled")).toBe("true");
    expect(describedBy(run)).toMatch(unavailableText);
    fireEvent.click(run);
    fireEvent.submit(title.closest("form")!);
    await settle();
    expect(h.run).not.toHaveBeenCalled();
    // Unavailable wins over a missing required field.
    fireEvent.change(title, { target: { value: "" } });
    expect(describedBy(runButton(dialog))).toMatch(unavailableText);
    expect(describedBy(runButton(dialog))).not.toContain(
      blockEnglish["chat.block.runMissing"],
    );
    fireEvent.change(title, { target: { value: "New" } });
    await h.reload();
    expect(runButton(dialog).getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(runButton(dialog));
    await settle();
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });
  it("a parameterless saved request does not run when the conversation turns missing while its document loads", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const h = await flowChat({
      load: async () => {
        await held;
        return flowDocument([]);
      },
    });
    fireEvent.click(h.row);
    const dialog = await screen.findByRole("dialog", { name: "Rename" });
    await h.vanish();
    await act(async () => release());
    await settle();
    expect(h.run).not.toHaveBeenCalled();
    const run = runButton(dialog);
    expect(run.getAttribute("aria-disabled")).toBe("true");
    expect(describedBy(run)).toMatch(unavailableText);
    await h.reload();
    fireEvent.click(runButton(dialog));
    await settle();
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });
  it.each(["click", "Enter", "Space"])(
    "a drawer whose load failed keeps Retry inert on %s while the conversation is missing, and works after Reload",
    async (activation) => {
      const user = userEvent.setup();
      const load = vi
        .fn<NonNullable<FlowSource["load"]>>()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValue(flowDocument([]));
      const h = await flowChat({ load });
      fireEvent.click(h.row);
      const dialog = await screen.findByRole("dialog", { name: "Rename" });
      const alert = await within(dialog).findByRole("alert");
      const retry = within(alert).getByRole("button", { name: "Retry" });
      const press = async () => {
        retry.focus();
        expect(document.activeElement).toBe(retry);
        if (activation === "click") await user.click(retry);
        else await user.keyboard(activation === "Enter" ? "{Enter}" : " ");
      };
      await h.vanish();
      const reason = within(dialog).getByText(unavailableText);
      expect(
        reason.closest(".wp-sr, .wp-sr-only, [hidden], [aria-hidden='true']"),
      ).toBeNull();
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect((retry as HTMLButtonElement).disabled).toBe(false);
      expect(retry.tabIndex).toBe(0);
      expect(describedBy(retry)).toBe(english["chat.conversationUnavailable"]);
      await press();
      await settle();
      expect(load).toHaveBeenCalledTimes(1);
      expect(h.run).not.toHaveBeenCalled();
      await h.reload();
      expect(retry.getAttribute("aria-disabled")).toBeNull();
      expect(retry.getAttribute("aria-describedby")).toBeNull();
      expect(within(dialog).queryByText(unavailableText)).toBeNull();
      await press();
      await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(h.run).toHaveBeenCalledTimes(1));
      h.client.dispose();
    },
  );
  it("pressing a saved request while the conversation is missing keeps a failed run's Retry", async () => {
    // A host's button that presses even when it is marked disabled.
    const pressing: Partial<PrimitiveComponents> = {
      button: ({ children, onPress, label }) => (
        <button type="button" aria-label={label} onClick={() => onPress?.()}>
          {children}
        </button>
      ),
    };
    const h = await flowChat({
      load: null,
      primitives: pressing,
      run: vi
        .fn<NonNullable<FlowSource["run"]>>()
        .mockRejectedValueOnce(new Error("busy"))
        .mockResolvedValue({ conversationId: "conversation-a" }),
    });
    fireEvent.click(h.row);
    const nav = screen.getByRole("navigation", { name: "Saved requests" });
    await within(nav).findByRole("alert");
    await h.vanish();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await settle();
    expect(h.run).toHaveBeenCalledTimes(1);
    await h.reload();
    expect(within(nav).getByRole("button", { name: "Retry" })).toBeTruthy();
  });
  it("a failed run's Retry is withheld while the conversation is missing and returns after Reload", async () => {
    const h = await flowChat({
      load: async () => flowDocument([]),
      run: vi
        .fn<NonNullable<FlowSource["run"]>>()
        .mockRejectedValueOnce(new Error("busy"))
        .mockResolvedValue({ conversationId: "conversation-a" }),
    });
    fireEvent.click(h.row);
    const nav = screen.getByRole("navigation", { name: "Saved requests" });
    await within(nav).findByRole("alert");
    expect(within(nav).getByRole("button", { name: "Retry" })).toBeTruthy();
    await h.vanish();
    expect(within(nav).queryByRole("button", { name: "Retry" })).toBeNull();
    await h.reload();
    fireEvent.click(within(nav).getByRole("button", { name: "Retry" }));
    await settle();
    expect(h.run).toHaveBeenCalledTimes(2);
    h.client.dispose();
  });
});

const message = (id: string, createdAt: number) => ({
  id,
  role: "user" as const,
  content: `Body ${id}`,
  blocks: [],
  createdAt,
});
describe("a conversation that was read and then went missing", () => {
  it.each(["whole read", "paged read"])(
    "a missing conversation leaves no message, card, reply control or history (%s)",
    async (kind) => {
      // Message text is drawn once the Markdown renderer has loaded.
      await import("../../src/react/markdown");
      let gone = false;
      const base = config();
      const paged = kind === "paged read";
      const read = async (id: string): Promise<Conversation> => {
        if (gone) throw new ConversationReadError(id, 404);
        return { ...empty(id), messages: [message("latest", 2)] };
      };
      const readPage = vi.fn(async (id: string) => {
        if (gone) throw new ConversationReadError(id, 404);
        return {
          conversation: { ...empty(id), messages: [message("latest", 2)] },
          snapshotId: "snapshot",
          outline: ["old", "latest"].map((name) => ({
            id: name,
            role: "user" as const,
            text: `Body ${name}`,
            revision: "1",
          })),
          olderCursor: "older",
          heldClientMessageIds: [],
        };
      });
      const client = createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          read,
          ...(paged && { readPage }),
        },
      });
      const view = render(<WaypointChat client={client} />);
      await screen.findByText("Body latest");
      if (paged) {
        expect(screen.getByRole("button", { name: english["chat.outline"] }));
        expect(screen.getByRole("button", { name: "Load older messages" }));
      }
      gone = true;
      await act(async () => {
        await client.refresh();
      });
      await screen.findByText(/This conversation is unavailable/);
      expect(screen.queryByText("Body latest")).toBeNull();
      expect(view.container.querySelector("article")).toBeNull();
      expect(
        screen.queryByRole("button", { name: english["chat.outline"] }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Load older messages" }),
      ).toBeNull();
      expect(client.getSnapshot().history).toBeUndefined();
      const reads = readPage.mock.calls.length;
      fireEvent.keyDown(view.container, { key: "PageUp" });
      expect(await client.loadOlder()).toBe(false);
      expect(readPage).toHaveBeenCalledTimes(reads);
      client.dispose();
    },
  );
});

// A failed send, then a read that says the conversation is gone.
async function failedSendThenGone(
  options: { attachments?: AttachmentPort } = {},
) {
  let missing = false;
  const base = config();
  const send = vi.fn(async () => {
    throw { code: "retryable", id: "send" };
  });
  const client = createWaypointClient({
    ...base,
    ...options,
    transport: {
      ...base.transport,
      read: async (id) => {
        if (missing) throw new ConversationReadError(id, 404);
        return empty(id);
      },
      send,
    },
  });
  await client.ready;
  await client.setDraft("Queued text");
  await client.send();
  await flush();
  const view = render(<WaypointChat client={client} />);
  await screen.findByRole("button", { name: "Withdraw" });
  missing = true;
  await act(async () => {
    await client.refresh();
  });
  await screen.findByText(unavailableText);
  expect(send).toHaveBeenCalledTimes(1);
  return { client, send, view };
}

describe("the local controls of a gone conversation", () => {
  it("the file picker is disabled while the conversation is missing", async () => {
    const attachments: AttachmentPort = {
      upload: async () => ({ id: "file-a" }),
    };
    const base = config();
    const client = createWaypointClient({
      ...base,
      attachments,
      transport: {
        ...base.transport,
        read: async (id) => {
          throw new ConversationReadError(id, 404);
        },
      },
    });
    render(<WaypointChat client={client} />);
    await screen.findByText(unavailableText);
    // The picker is a lazy chunk of its own.
    const pick = await screen.findByRole("button", { name: "Attach files" });
    expect((pick as HTMLButtonElement).disabled).toBe(true);
    client.dispose();
  });
  it("Withdraw takes back a failed message while the conversation is missing, sending nothing", async () => {
    const h = await failedSendThenGone();
    const withdraw = screen.getByRole("button", {
      name: "Withdraw",
    }) as HTMLButtonElement;
    expect(withdraw.disabled).toBe(false);
    fireEvent.click(withdraw);
    const restored = await screen.findByRole("region", {
      name: "Withdrawn messages",
    });
    expect(within(restored).getByText("Queued text")).toBeTruthy();
    const edit = within(restored).getByRole("button", {
      name: "Edit",
    }) as HTMLButtonElement;
    const discard = within(restored).getByRole("button", {
      name: "Discard",
    }) as HTMLButtonElement;
    expect(edit.disabled).toBe(false);
    expect(discard.disabled).toBe(false);
    expect(h.client.getSnapshot().pending).toEqual([]);
    fireEvent.click(discard);
    await waitFor(() => expect(h.client.getSnapshot().restored).toEqual([]));
    expect(h.send).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });
  it("Dismiss removes a failed message while the conversation is missing, sending nothing", async () => {
    const h = await failedSendThenGone();
    const dismiss = screen.getByRole("button", {
      name: "Dismiss",
    }) as HTMLButtonElement;
    expect(dismiss.disabled).toBe(false);
    fireEvent.click(dismiss);
    await waitFor(() => expect(h.client.getSnapshot().pending).toEqual([]));
    expect(
      h.view.container.querySelector("article[data-pending-id]"),
    ).toBeNull();
    expect(h.send).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });
});
