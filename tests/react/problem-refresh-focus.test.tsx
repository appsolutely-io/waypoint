// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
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
  ["default", "host-button"],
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
  const customAlert = destination === "host-action";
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
                  <button type="button" onClick={() => void client.refresh()}>
                    {hostAction}
                  </button>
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
      else if (destination === "reload")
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
    if (destination === "reload") {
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
      customAlert ||
      startsWithPlan
        ? within(alert()).getByRole("button", {
            name: customAlert ? hostAction : "Retry",
          })
        : {
            composer: () => screen.getByRole("textbox", { name: "Message" }),
            transcript: () => screen.getByRole("region", { name: "Messages" }),
            outside: () => outside,
            blurred: () => document.body,
            disabled: () => screen.getByRole("textbox", { name: "Message" }),
          }[destination]();
    expect(document.activeElement).toBe(expected);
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
  "uses its own composer when the %s alert has no usable recovery button",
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
    if (code === "sign-in") expect(ownAlert.queryByRole("button")).toBeNull();
    else
      expect(
        ownAlert
          .getByRole("button", { name: "Retry" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    expect(document.activeElement).toBe(
      secondChat.getByRole("textbox", { name: "Message" }),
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
