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
import { config, deferred } from "../support/client";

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
  const button = ({ children, onPress, ...attributes }: ButtonProps) =>
    children === "Retry" ? null : (
      <button type="button" onClick={onPress} {...attributes}>
        {children}
      </button>
    );
  render(
    <ConfigProvider theme={{ token: { colorBorder: "#767676" } }}>
      <button>Outside</button>
      <WaypointChat
        client={client}
        {...skinProps}
        {...(hidesRetry && { primitives: { button } })}
        slots={
          destination === "transcript" ? { composer: () => null } : undefined
        }
      />
    </ConfigProvider>,
  );
  const refresh = within(alert()).getByRole("button", {
    name: startsWithPlan ? "Reload conversation" : "Refresh",
  });
  const outside = screen.getByRole("button", { name: "Outside" });
  const sentence = "This conversation could not be loaded.";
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
    expect(refresh.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(refresh);
    if (destination === "outside") outside.focus();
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
      destination === "retry" || startsWithPlan
        ? within(alert()).getByRole("button", { name: "Retry" })
        : {
            composer: () => screen.getByRole("textbox", { name: "Message" }),
            transcript: () => screen.getByRole("region", { name: "Messages" }),
            outside: () => outside,
          }[destination]();
    expect(document.activeElement).toBe(expected);
  } finally {
    observer.disconnect();
  }
});
