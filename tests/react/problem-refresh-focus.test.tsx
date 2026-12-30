// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfigProvider } from "antd";
import { StrictMode, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import { WaypointChat } from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd";
import { config, createManualClock, deferred, flush } from "../support/client";

const clients: WaypointClient[] = [];
afterEach(async () => {
  cleanup();
  for (const client of clients.splice(0)) client.dispose();
  await vi.dynamicImportSettled();
});
const alert = () => document.querySelector<HTMLElement>('main [role="alert"]')!;

it.each([
  ["default", "retry"],
  ["antd", "retry"],
  ["default", "reload"],
  ["default", "plan-busy"],
  ["default", "plan-stopped"],
  ["default", "transcript"],
  ["default", "inert"],
  ["default", "outside"],
  ["default", "blurred"],
  ["default", "interrupted"],
  ["default", "host-action"],
  ["default", "host-reload"],
  ["default", "success"],
] as const)("Refresh focus (%s / %s)", async (skin, destination) => {
  const base = config();
  const read = deferred<Awaited<ReturnType<typeof base.transport.read>>>();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: vi
        .fn(base.transport.read)
        .mockImplementationOnce(base.transport.read)
        .mockReturnValueOnce(read.promise),
    },
  });
  clients.push(client);
  await client.ready;
  const startsWithPlan =
    destination === "plan-busy" || destination === "plan-stopped";
  client.report(
    destination === "plan-busy"
      ? { code: "refused", id: "active-plan" }
      : destination === "plan-stopped"
        ? { code: "stopped", id: "plan-stopped-here" }
        : { code: "replaced", id: "notice" },
  );
  const skinProps = skin === "antd" ? antdSkin : {};
  const customAlert =
    destination === "host-action" || destination === "host-reload";
  const discard = vi.fn();
  const hostAction = "Read conversation again";
  const sentence = "This conversation could not be loaded.";
  render(
    <ConfigProvider theme={{ token: { colorBorder: "#767676" } }}>
      <button>Outside</button>
      <WaypointChat
        client={client}
        {...skinProps}
        problemText={
          customAlert
            ? (problem) => ({
                text:
                  problem.code === "replaced"
                    ? "Conversation changed."
                    : sentence,
                action: (
                  <>
                    <button type="button" onClick={discard}>
                      Discard draft
                    </button>
                    <button type="button" onClick={() => void client.refresh()}>
                      {hostAction}
                    </button>
                  </>
                ),
              })
            : undefined
        }
        slots={
          destination === "transcript" ? { composer: () => null } : undefined
        }
      />
    </ConfigProvider>,
  );
  const refresh = within(alert()).getByRole("button", {
    name: startsWithPlan
      ? "Reload conversation"
      : customAlert
        ? hostAction
        : "Refresh",
  });
  const outside = screen.getByRole("button", { name: "Outside" });
  const announcements: Node[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node.textContent?.includes(sentence)) announcements.push(node);
  });
  observer.observe(alert(), { childList: true });
  try {
    if (destination === "inert") alert().setAttribute("inert", "");
    refresh.focus();
    await userEvent.setup().keyboard("{Enter}");
    if (!customAlert) expect(refresh.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(refresh);
    if (destination === "outside") outside.focus();
    if (destination === "blurred") {
      refresh.blur();
      await act(flush);
    }
    if (destination === "interrupted") {
      act(() => client.report({ code: "unavailable", id: "stream" }));
      const interim = within(alert()).getByRole("button", { name: "Retry" });
      expect(refresh.isConnected).toBe(false);
      expect(interim.getAttribute("aria-busy")).toBe("true");
      expect(document.activeElement).toBe(alert());
    }
    await act(async () => {
      if (destination === "success")
        read.resolve(
          await base.transport.read(client.getSnapshot().conversationId),
        );
      else if (destination === "reload" || destination === "host-reload")
        read.reject(
          new ConversationReadError(client.getSnapshot().conversationId, 404),
        );
      else read.reject(new Error("offline"));
    });
    if (destination === "success") {
      expect(refresh.getAttribute("aria-busy")).toBeNull();
      expect(document.activeElement).toBe(refresh);
      expect(announcements).toHaveLength(0);
      return;
    }
    expect(refresh.isConnected).toBe(false);
    const unavailable =
      destination === "reload" || destination === "host-reload";
    if (unavailable) {
      expect(
        within(alert()).getByRole("button", { name: "Reload conversation" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("textbox", { name: "Message" }).matches(":disabled"),
      ).toBe(true);
    } else {
      expect(within(alert()).getByText(sentence)).toBeTruthy();
      expect(announcements).toHaveLength(1);
    }
    const expected =
      destination === "outside"
        ? outside
        : destination === "blurred" || destination === "inert"
          ? document.body
          : unavailable
            ? screen.getByRole("region", { name: "Messages" })
            : alert();
    expect(document.activeElement).toBe(expected);
    expect(discard).not.toHaveBeenCalled();
  } finally {
    observer.disconnect();
  }
});

async function failedRefresh() {
  const base = config();
  const read = vi.fn(base.transport.read);
  const send = vi.fn(base.transport.send);
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, read, send },
  });
  clients.push(client);
  await client.ready;
  read.mockRejectedValueOnce(new Error("offline"));
  await client.refresh();
  return { client, read, send };
}

it.each([
  ["Enter", "held"],
  ["Enter", "pressed again"],
  ["Mod+Enter", "held"],
  ["Mod+Enter", "pressed again"],
  ["Space", "held"],
] as const)(
  "preserves the draft after a failed Retry (%s / %s)",
  async (key, gesture) => {
    const { client, read, send } = await failedRefresh();
    const draft = "Draft";
    await client.setDraft(draft);
    read.mockRejectedValueOnce(new Error("offline"));
    const space = key === "Space";
    render(
      <WaypointChat
        client={client}
        shortcuts={key === "Mod+Enter" ? { send: key } : undefined}
        problemText={
          space
            ? () => ({
                text: "Offline",
                action: (
                  <span
                    role="button"
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.key === " ") void client.refresh();
                    }}
                  >
                    Retry
                  </span>
                ),
              })
            : undefined
        }
      />,
    );
    const retry = within(alert()).getByRole("button", { name: "Retry" });
    const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message",
    });
    const before = read.mock.calls.length;
    const user = userEvent.setup();
    retry.focus();
    const code = space ? "Space" : "Enter";
    await user.keyboard(gesture === "held" ? `[${code}>2/]` : "{Enter}{Enter}");
    await act(flush);
    expect(retry.isConnected).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(field.value).toBe(draft);
    expect(read).toHaveBeenCalledTimes(before + 1);
    expect(document.activeElement).toBe(alert());
  },
);

it("returns to the composer when Retry clears a failed refresh", async () => {
  const { client } = await failedRefresh();
  render(<WaypointChat client={client} />);
  const retry = within(alert()).getByRole("button", { name: "Retry" });
  retry.focus();
  await userEvent.setup().keyboard("{Enter}");
  await act(flush);
  expect(client.getSnapshot().problem).toBeNull();
  expect(retry.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Message" }),
  );
});

it.each(["alert", "outside"])(
  "keeps focus in place when a later read clears the alert (%s)",
  async (target) => {
    const { client, read } = await failedRefresh();
    render(
      <>
        <button>Outside</button>
        <WaypointChat client={client} />
      </>,
    );
    read.mockRejectedValueOnce(new Error("offline"));
    const retry = within(alert()).getByRole("button", { name: "Retry" });
    retry.focus();
    await userEvent.setup().keyboard("{Enter}");
    await act(flush);
    expect(document.activeElement).toBe(alert());
    const outside = screen.getByRole("button", { name: "Outside" });
    if (target === "outside") outside.focus();
    await act(async () => {
      await client.refresh();
    });
    expect(alert().children).toHaveLength(0);
    expect(document.activeElement).toBe(
      target === "outside" ? outside : alert(),
    );
  },
);

it("preserves the draft on Enter after automatic startup recovery", async () => {
  const { clock, advance } = createManualClock();
  const base = config();
  const negotiate = vi
    .fn(base.transport.negotiate)
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline"));
  const send = vi.fn(base.transport.send);
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock },
    transport: { ...base.transport, negotiate, send },
  });
  clients.push(client);
  await client.ready;
  const draft = "Draft";
  await client.setDraft(draft);
  render(<WaypointChat client={client} />);
  const user = userEvent.setup();
  const retry = () => within(alert()).getByRole("button", { name: "Retry" });
  const original = retry();
  original.focus();
  await user.keyboard("{Enter}");
  await act(flush);
  expect(negotiate).toHaveBeenCalledTimes(2);
  expect(original.isConnected).toBe(false);
  expect(retry()).toBeTruthy();
  expect(document.activeElement).toBe(alert());

  await act(() => advance(2_000));
  expect(negotiate).toHaveBeenCalledTimes(3);
  expect(client.getSnapshot().problem).toBeNull();
  expect(alert().children).toHaveLength(0);
  await user.keyboard("{Enter}");
  await act(flush);
  expect(send).not.toHaveBeenCalled();
  expect(client.getSnapshot().draft).toBe(draft);
  expect(document.activeElement).toBe(alert());
});

it.each(["sign-in", "rate-limited"] as const)(
  "stays in its own chat when a %s problem replaces the button",
  async (code) => {
    const first = createWaypointClient(config());
    const second = createWaypointClient(
      config({ conversationId: "conversation-b" }),
    );
    clients.push(first, second);
    await Promise.all([first.ready, second.ready]);
    first.report({ code: "unavailable", id: "notice" });
    second.report({ code: "replaced", id: "notice" });
    render(
      <>
        <section aria-label="First chat">
          <WaypointChat client={first} />
        </section>
        <section aria-label="Second chat">
          <WaypointChat client={second} />
        </section>
      </>,
    );
    const firstChat = within(
      screen.getByRole("region", { name: "First chat" }),
    );
    const secondChat = within(
      screen.getByRole("region", { name: "Second chat" }),
    );
    const sibling = firstChat.getByRole("button", { name: "Retry" });
    const ownAlert = within(secondChat.getByRole("alert"));
    const original = ownAlert.getByRole("button", { name: "Refresh" });
    original.focus();
    act(() => second.report({ code, id: "session", retryAfter: 60_000 }));
    expect(original.isConnected).toBe(false);
    expect(sibling.isConnected).toBe(true);
    const waiting = ownAlert.queryByRole("button", { name: "Retry" });
    expect(waiting?.getAttribute("aria-disabled")).toBe(
      code === "sign-in" ? undefined : "true",
    );
    expect(document.activeElement).toBe(secondChat.getByRole("alert"));
  },
);

it("keeps the client replacement handoff to the composer", async () => {
  const client = createWaypointClient(config());
  const replacement = createWaypointClient(config());
  clients.push(client, replacement);
  await Promise.all([client.ready, replacement.ready]);
  client.report({ code: "replaced", id: "notice" });
  replacement.report({ code: "sign-in", id: "session" });
  replacement.report({ code: "unavailable", id: "notice" });
  const { rerender } = render(<WaypointChat client={client} />);
  const region = alert();
  const original = within(region).getByRole("button", { name: "Refresh" });
  original.focus();
  rerender(<WaypointChat client={replacement} />);
  expect(original.isConnected).toBe(false);
  expect(within(alert()).getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Message" }),
  );
});

it("keeps the conversation switch handoff to the composer", async () => {
  const client = createWaypointClient(config());
  clients.push(client);
  await client.ready;
  client.report({ code: "replaced", id: "notice" });
  render(<WaypointChat client={client} />);
  const original = within(alert()).getByRole("button", { name: "Refresh" });
  original.focus();
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  expect(client.getSnapshot().conversationId).toBe("conversation-b");
  expect(original.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Message" }),
  );
});

it("leaves focus alone when a host action hides itself before a draft update", async () => {
  const client = createWaypointClient(config());
  clients.push(client);
  await client.ready;
  client.report({ code: "unavailable", id: "notice" });
  function HideAction() {
    const [visible, setVisible] = useState(true);
    return visible ? (
      <button type="button" onClick={() => setVisible(false)}>
        Hide
      </button>
    ) : null;
  }
  render(
    <WaypointChat
      client={client}
      problemText={() => ({ text: "Offline", action: <HideAction /> })}
    />,
  );
  const hide = within(alert()).getByRole("button", { name: "Hide" });
  hide.focus();
  await userEvent.setup().keyboard("{Enter}");
  expect(hide.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.body);
  await act(async () => {
    await client.setDraft("Draft");
  });
  expect(
    (screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement)
      .value,
  ).toBe("Draft");
  expect(document.activeElement).toBe(document.body);
});

const unavailable = async () => {
  const base = config();
  const read = vi.fn(base.transport.read);
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, read },
  });
  clients.push(client);
  await client.ready;
  read.mockRejectedValueOnce(
    new ConversationReadError(client.getSnapshot().conversationId, 404),
  );
  await client.refresh();
  expect(client.getSnapshot().conversationUnavailable).toBe(true);
  return client;
};

it.each([
  ["default", {}],
  ["antd", antdSkin],
] as const)(
  "keeps the draft on a second Enter after Reload conversation succeeds (%s)",
  async (_skin, skinProps) => {
    const client = await unavailable();
    render(
      <ConfigProvider theme={{ token: { colorBorder: "#767676" } }}>
        <StrictMode>
          <WaypointChat client={client} {...skinProps} />
        </StrictMode>
      </ConfigProvider>,
    );
    const reload = within(alert()).getByRole("button", {
      name: "Reload conversation",
    });
    await act(async () => {
      await client.setDraft("Unsent draft");
    });
    reload.focus();
    const user = userEvent.setup();
    await user.keyboard("{Enter}");
    await act(flush);
    expect(client.getSnapshot().conversationUnavailable).toBe(false);
    expect(reload.isConnected).toBe(false);
    await user.keyboard("{Enter}");
    await act(flush);
    expect(client.getSnapshot().draft).toBe("Unsent draft");
  },
);
