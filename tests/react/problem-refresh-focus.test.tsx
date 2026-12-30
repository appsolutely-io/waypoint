// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfigProvider } from "antd";
import { afterEach, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import { WaypointChat, type ButtonProps } from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd";
import { config, deferred, flush } from "../support/client";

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
  ["default", "composer"],
  ["default", "transcript"],
  ["default", "outside"],
  ["default", "blurred"],
  ["default", "interrupted"],
  ["default", "host-action"],
  ["default", "host-reload"],
  ["default", "host-button"],
  ["default", "role-button"],
  ["default", "disabled"],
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
  const hidesRetry = destination === "composer" || destination === "transcript";
  const button = ({ children, onPress, ...attributes }: ButtonProps) => {
    if (hidesRetry && children === "Retry") return null;
    if (destination === "host-button") delete attributes["data-action"];
    if (destination === "role-button")
      return (
        <span
          role="button"
          tabIndex={0}
          onKeyDown={(event) => event.key === "Enter" && onPress?.()}
          {...attributes}
        >
          {children}
        </span>
      );
    return (
      <button
        type="button"
        onClick={onPress}
        {...attributes}
        disabled={destination === "disabled" && children === "Retry"}
      >
        {children}
      </button>
    );
  };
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
        {...((hidesRetry ||
          destination === "host-button" ||
          destination === "role-button" ||
          destination === "disabled") && {
          primitives: { button },
        })}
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
      expect(document.activeElement).toBe(interim);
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
    if (destination === "reload" || destination === "host-reload") {
      expect(document.activeElement).toBe(
        within(alert()).getByRole("button", { name: "Reload conversation" }),
      );
      return;
    }
    expect(within(alert()).getByText(sentence)).toBeTruthy();
    expect(announcements).toHaveLength(1);
    const expected =
      destination === "retry" ||
      destination === "interrupted" ||
      destination === "host-button" ||
      destination === "role-button" ||
      startsWithPlan
        ? within(alert()).getByRole("button", { name: "Retry" })
        : {
            "host-action": () =>
              screen.getByRole("textbox", { name: "Message" }),
            composer: () => screen.getByRole("textbox", { name: "Message" }),
            transcript: () => screen.getByRole("region", { name: "Messages" }),
            outside: () => outside,
            blurred: () => document.body,
            disabled: () => screen.getByRole("textbox", { name: "Message" }),
          }[destination]();
    expect(document.activeElement).toBe(expected);
    expect(discard).not.toHaveBeenCalled();
  } finally {
    observer.disconnect();
  }
});

it("focuses the next Retry when negotiation fails again", async () => {
  const base = config();
  const negotiate = vi.fn(async () => {
    throw new Error("offline");
  });
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, negotiate },
  });
  clients.push(client);
  await client.ready;
  render(<WaypointChat client={client} />);
  const retry = () => within(alert()).getByRole("button", { name: "Retry" });
  const original = retry();
  original.focus();
  await userEvent.setup().keyboard("{Enter}");
  expect(negotiate).toHaveBeenCalledTimes(2);
  expect(original.isConnected).toBe(false);
  expect(document.activeElement).toBe(retry());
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
    expect(document.activeElement).toBe(
      waiting ?? secondChat.getByRole("textbox", { name: "Message" }),
    );
  },
);

it("does not hand the alert's focus to a replacement client", async () => {
  const client = createWaypointClient(config());
  const replacement = createWaypointClient(config());
  clients.push(client, replacement);
  await Promise.all([client.ready, replacement.ready]);
  client.report({ code: "replaced", id: "notice" });
  replacement.report({ code: "sign-in", id: "session" });
  replacement.report({ code: "unavailable", id: "notice" });
  const slots = { composer: () => null, transcript: () => null };
  const { rerender } = render(<WaypointChat client={client} slots={slots} />);
  const region = alert();
  region.style.display = "contents";
  // jsdom does not measure the alert's box. Its button is still focusable.
  region.checkVisibility = () => false;
  const original = within(region).getByRole("button", { name: "Refresh" });
  original.focus();
  rerender(<WaypointChat client={replacement} slots={slots} />);
  expect(original.isConnected).toBe(false);
  expect(within(alert()).getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(document.activeElement).toBe(document.body);
});

it("never hands focus to another action of the same host text", async () => {
  const client = createWaypointClient(config());
  clients.push(client);
  await client.ready;
  client.report({ code: "unavailable", id: "first" });
  render(
    <WaypointChat
      client={client}
      problemText={() => ({
        text: "Something went wrong.",
        action: (
          <>
            <button type="button">Discard draft</button>
            <button type="button">Try again</button>
          </>
        ),
      })}
    />,
  );
  const again = within(alert()).getByRole("button", { name: "Try again" });
  again.focus();
  expect(fireEvent.keyDown(again, { key: "Enter", repeat: true })).toBe(true);
  act(() => client.report({ code: "unavailable", id: "second" }));
  expect(again.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Message" }),
  );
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
  "hands focus to the composer once Reload conversation succeeds (%s)",
  async (_skin, skinProps) => {
    const client = await unavailable();
    render(
      <ConfigProvider theme={{ token: { colorBorder: "#767676" } }}>
        <WaypointChat client={client} {...skinProps} />
      </ConfigProvider>,
    );
    const reload = within(alert()).getByRole("button", {
      name: "Reload conversation",
    });
    reload.focus();
    await userEvent.setup().keyboard("{Enter}");
    await act(flush);
    expect(client.getSnapshot().conversationUnavailable).toBe(false);
    expect(reload.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Message" }),
    );
  },
);

it("passes over an own button that cannot take focus", async () => {
  const client = await unavailable();
  client.report({ code: "replaced", id: "notice" });
  render(
    <WaypointChat
      client={client}
      primitives={{
        button: ({ children, onPress, ...attributes }: ButtonProps) => (
          <button
            type="button"
            onClick={onPress}
            {...attributes}
            disabled={children === "Reload conversation"}
          >
            {children}
          </button>
        ),
      }}
    />,
  );
  const refresh = within(alert()).getByRole("button", { name: "Refresh" });
  refresh.focus();
  act(() => client.report({ code: "unavailable", id: "stream" }));
  expect(refresh.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    within(alert()).getByRole("button", { name: "Retry" }),
  );
});

it("ignores only a held Enter key on the alert's own button", async () => {
  const client = createWaypointClient(config());
  clients.push(client);
  await client.ready;
  client.report({ code: "unavailable", id: "notice" });
  render(<WaypointChat client={client} />);
  const retry = within(alert()).getByRole("button", { name: "Retry" });
  // `false`: the browser does not press the button for this event.
  expect(fireEvent.keyDown(retry, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(retry, { key: "Enter" })).toBe(true);
  expect(fireEvent.keyDown(retry, { key: "Tab", repeat: true })).toBe(true);
});
