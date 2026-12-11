// @vitest-environment jsdom
// What the transcript says while a conversation is loading, empty, holding
// only a message that waits to send, not readable, or gone.
import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { WaypointChat } from "../../src/react/index";
import { english } from "../../src/react/i18n";
import {
  ConversationReadError,
  createWaypointClient,
  type ClientConfig,
  type WaypointClient,
} from "../../src/core/client";
import type { Conversation } from "../../src/protocol/generated";
import { config, flush } from "../support/client";

afterEach(cleanup);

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
    expect((shown as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(shown);
    expect(client.getSnapshot().draft).toBe("");
    client.dispose();
  });
});
