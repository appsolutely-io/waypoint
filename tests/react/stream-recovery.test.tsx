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
import { createPortal } from "react-dom";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type TransportEvent,
} from "../../src/core/client";
import { WaypointChat } from "../../src/react/index";
import { config, createManualClock, deferred, flush } from "../support/client";

const notice = "Live updates have stopped. Retry to reconnect.";
const refused = "The site refused this request.";
const signIn = "Sign in again to continue.";
const retry = () => screen.getByRole("button", { name: "Retry" });
const message = () => screen.getByRole("textbox", { name: "Message" });
const alert = () => document.querySelector<HTMLElement>('main [role="alert"]')!;

async function chat(stop: "stream" | "agreement" | "exhaustion" = "stream") {
  const time = createManualClock();
  const base = config();
  let status!: (event: TransportEvent) => void;
  const negotiate = vi.fn(async () => ({
    protocol: "1.0",
    capabilities: [],
    agreementId: "bound",
  }));
  const read = vi.fn(base.transport.read);
  const send = vi.fn(base.transport.send);
  const subscribe = vi.fn<typeof base.transport.subscribe>((_id, listener) => {
    status = listener;
    return () => {};
  });
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: time.clock },
    transport: { ...base.transport, negotiate, read, subscribe, send },
  });
  onTestFinished(() => {
    cleanup();
    client.dispose();
  });
  await client.ready;
  const id = client.getSnapshot().conversationId;
  const lose = async () => {
    if (stop === "agreement") {
      read.mockRejectedValueOnce(
        new ConversationReadError(id, 409, {
          protocol: "1.0",
          code: "agreement-expired",
          id: "agreement",
        }),
      );
      negotiate.mockRejectedValueOnce({ code: "sign-in" });
      await client.refresh();
    } else {
      if (stop === "exhaustion") {
        for (let i = 0; i < 5; i++)
          read.mockRejectedValueOnce(new ConversationReadError(id, 503));
      } else read.mockRejectedValueOnce(new ConversationReadError(id, 401));
      status({ type: "status", status: "reconnecting" });
      await time.advance(stop === "exhaustion" ? 7750 : 250);
    }
    await flush();
    expect(client.getSnapshot().streamUnavailable).toBe(true);
  };
  return { client, time, subscribe, negotiate, read, lose, id, send };
}

it.each(["stream", "agreement"] as const)(
  "offers a single quiet Retry beside %s sign-in and recovers on Enter",
  async (stop) => {
    const { client, lose, time, subscribe, negotiate, read } = await chat(stop);
    render(<WaypointChat client={client} />);
    message().focus();
    await act(lose);
    expect(document.activeElement).toBe(message());
    expect(within(alert()).getByText(signIn)).toBeDefined();
    const text = screen.getByText(notice);
    const button = retry();
    const live = '[role="alert"], [role="status"], [role="log"], [aria-live]';
    expect(text.closest(live)).toBeNull();
    expect(button.closest(live)).toBeNull();
    expect(text.contains(button)).toBe(true);
    const held = deferred<void>();
    read.mockImplementationOnce(async (id) => {
      await held.promise;
      return config().transport.read(id);
    });
    button.focus();
    await userEvent.setup().keyboard("{Enter}");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(negotiate).toHaveBeenCalledTimes(stop === "stream" ? 1 : 3);
    expect(subscribe).toHaveBeenCalledTimes(stop === "stream" ? 1 : 2);
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => {
      held.resolve();
      await time.advance(0);
    });
    expect(screen.queryByText(notice)).toBeNull();
    expect(document.activeElement).toBe(message());
    if (stop === "stream") {
      expect(within(alert()).getByText(signIn)).toBeDefined();
      expect(subscribe).toHaveBeenCalledOnce();
      await act(() => time.advance(250));
    }
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(alert().textContent).toBe("");
  },
);

it("releases Retry after a synchronous refresh error", async () => {
  const { client, lose, read, subscribe } = await chat("exhaustion");
  await lose();
  client.report({ code: "retryable", id: "host" });
  render(<WaypointChat client={client} />);

  const error = new Error("subscription setup failed");
  const reported = vi.fn((event: ErrorEvent) => {
    if (event.error === error) event.preventDefault();
  });
  window.addEventListener("error", reported);
  onTestFinished(() => window.removeEventListener("error", reported));
  subscribe.mockImplementationOnce((_id, listener) => {
    listener({ type: "status", status: "connecting" });
    throw error;
  });
  const before = read.mock.calls.length;
  fireEvent.click(retry());
  expect(reported).toHaveBeenCalledOnce();
  expect(reported.mock.calls[0]![0].error).toBe(error);
  expect(read).toHaveBeenCalledTimes(before);
  expect(retry().getAttribute("aria-busy")).toBeNull();
  expect(retry().getAttribute("aria-disabled")).toBeNull();

  await act(async () => {
    fireEvent.click(retry());
    await flush();
  });
  expect(read).toHaveBeenCalledTimes(before + 1);
});

it("returns to Message after a second Retry without leaving the notice", async () => {
  const { client, lose, negotiate } = await chat("agreement");
  await lose();
  render(<WaypointChat client={client} />);
  const user = userEvent.setup();
  const button = retry();
  button.focus();
  negotiate.mockRejectedValueOnce({ code: "sign-in" });
  await user.keyboard("{Enter}");
  await act(flush);
  expect(negotiate).toHaveBeenCalledTimes(3);
  expect(within(alert()).getByText(signIn)).toBeDefined();
  expect(document.activeElement).toBe(button);
  await user.keyboard("{Enter}");
  await act(flush);
  expect(screen.queryByText(notice)).toBeNull();
  expect(document.activeElement).toBe(message());
  await user.keyboard("Hello");
  expect(screen.getByDisplayValue("Hello")).toBe(message());
});

it("returns to Message after a refusal arrives while Retry has focus", async () => {
  const { client, lose, time } = await chat();
  await lose();
  render(<WaypointChat client={client} />);
  const button = retry();
  button.focus();
  act(() => client.report({ code: "refused", id: "host" }));
  const refusal = within(alert()).getByText(refused);
  expect(document.activeElement).toBe(button);
  await userEvent.setup().keyboard("{Enter}");
  await act(() => time.advance(250));
  expect(screen.queryByText(notice)).toBeNull();
  expect(refusal.isConnected).toBe(true);
  expect(document.activeElement).toBe(message());
});

it.each(["stream", "agreement", "exhaustion"] as const)(
  "returns to Message when an older refusal stays after %s recovery",
  async (stop) => {
    const { client, lose, time, subscribe } = await chat(stop);
    await lose();
    client.report({ code: "refused", id: "host" });
    render(<WaypointChat client={client} />);
    const refusal = within(alert()).getByText(refused);
    expect(screen.getByText(notice)).toBeDefined();
    retry().focus();
    await userEvent.setup().keyboard("{Enter}");
    await act(() => time.advance(250));
    expect(screen.queryByText(notice)).toBeNull();
    expect(refusal.isConnected).toBe(true);
    expect(document.activeElement).toBe(message());
    expect(subscribe).toHaveBeenCalledTimes(2);
  },
);

it("keeps a standalone localized Retry after Send clears the renewal problem", async () => {
  const { client, lose, subscribe } = await chat("agreement");
  await lose();
  await client.setDraft("Hello");
  await client.send();
  await flush();
  expect(client.getSnapshot().problem).toBeNull();
  render(<WaypointChat client={client} locale="zh-Hans" />);
  expect(alert().textContent).toBe("");
  const text = screen.getByText("实时更新已停止。请重试以重新连接。");
  const button = screen.getByRole("button", { name: "重试" });
  expect(text.contains(button)).toBe(true);
  button.focus();
  await userEvent.setup().keyboard("{Enter}");
  await act(flush);
  expect(text.isConnected).toBe(false);
  expect(subscribe).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "消息" }),
  );
});

it("focuses the alert when withdrawal moves a failed send out of its row", async () => {
  const { client, lose, send } = await chat("agreement");
  await lose();
  await client.setDraft("Hello");
  render(<WaypointChat client={client} />);
  const conversationAlert = alert();
  expect(within(conversationAlert).getByText(signIn)).toBeDefined();
  const button = retry();
  button.focus();
  send.mockRejectedValueOnce({ code: "retryable" });
  await act(async () => {
    await client.send();
    await flush();
  });
  const row = document.querySelector<HTMLElement>("[data-pending-id]")!;
  expect(within(row).getByRole("button", { name: "Retry" })).toBeDefined();
  expect(conversationAlert.textContent).toBe("");
  expect(document.activeElement).toBe(button);
  await act(() => client.withdraw(client.getSnapshot().pending[0]!.id));
  expect(row.isConnected).toBe(false);
  expect(screen.queryByText(notice)).toBeNull();
  expect(
    within(conversationAlert).getByRole("button", { name: "Retry" }),
  ).toBeDefined();
  expect(document.activeElement).toBe(conversationAlert);
});

it("keeps message Retry independent of the reconnect action", async () => {
  const { client, lose, send } = await chat("agreement");
  await lose();
  await client.setDraft("Hello");
  send.mockRejectedValueOnce({ code: "retryable" });
  await client.send();
  await flush();
  render(<WaypointChat client={client} />);
  expect(screen.getByText(notice)).toBeDefined();
  const row = document.querySelector<HTMLElement>("[data-pending-id]")!;
  const resend = within(row).getByRole("button", { name: "Retry" });
  expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(2);
  await act(async () => {
    fireEvent.click(resend);
    await flush();
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(screen.getByText(notice)).toBeDefined();
});

it("shares a pending reconnect with the replacement alert", async () => {
  const { client, lose, read } = await chat();
  await lose();
  const pending = deferred<void>();
  read.mockImplementationOnce(async (id) => {
    await pending.promise;
    return config().transport.read(id);
  });
  render(<WaypointChat client={client} slots={{ composer: () => null }} />);
  const button = retry();
  button.focus();
  await userEvent.setup().keyboard("{Enter}");
  act(() => client.report({ code: "retryable", id: "host" }));
  expect(
    within(alert())
      .getByRole("button", { name: "Retry" })
      .getAttribute("aria-busy"),
  ).toBe("true");
  expect(document.activeElement).toBe(alert());
  await act(async () => {
    pending.resolve();
    await flush();
  });
  expect(retry().getAttribute("aria-busy")).toBeNull();
});

it("falls back to the transcript when the reconnect control goes without a composer", async () => {
  const { client, lose } = await chat();
  await lose();
  render(<WaypointChat client={client} slots={{ composer: () => null }} />);
  retry().focus();
  await userEvent.setup().keyboard("{Enter}");
  await act(flush);
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "Messages" }),
  );
});

it.each(["retryable", "replaced", "rate-limited"] as const)(
  "leaves the alert's own %s action alone",
  async (code) => {
    const { client, lose } = await chat();
    await lose();
    client.report({ code, id: "host", retryAfter: 60000 });
    render(<WaypointChat client={client} />);
    const button = within(alert()).getByRole("button", {
      name: code === "replaced" ? "Refresh" : "Retry",
    });
    if (code === "rate-limited")
      expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText(notice)).toBeNull();
  },
);

it("yields to Reload even after a late missing read and another refusal", async () => {
  const { client, lose, read, id } = await chat();
  await lose();
  read.mockRejectedValueOnce(new ConversationReadError(id, 404));
  await client.refresh();
  client.report({ code: "refused", id: "host" });
  expect(client.getSnapshot().streamUnavailable).toBe(true);
  render(<WaypointChat client={client} />);
  expect(
    within(alert()).getByRole("button", { name: "Reload conversation" }),
  ).toBeDefined();
  expect(screen.queryByText(notice)).toBeNull();
});

it("gives the host control only while a conversation problem is shown", async () => {
  const { client, lose } = await chat("agreement");
  await lose();
  const view = render(
    <WaypointChat client={client} problemText={() => undefined} />,
  );
  expect(within(alert()).getByText(signIn)).toBeDefined();
  expect(screen.queryByText(notice)).toBeNull();
  view.rerender(
    <WaypointChat client={client} problemText={() => ({ text: "Offline" })} />,
  );
  expect(within(alert()).getByText("Offline")).toBeDefined();
  expect(screen.queryByText(notice)).toBeNull();
  view.rerender(
    <WaypointChat
      client={client}
      problemText={() => ({
        text: "Offline",
        action: <button>Restore</button>,
      })}
    />,
  );
  expect(
    within(alert()).getByRole("button", { name: "Restore" }),
  ).toBeDefined();
  expect(screen.queryByText(notice)).toBeNull();
  await act(async () => {
    await client.setDraft("Hello");
    await client.send();
    await flush();
  });
  expect(screen.getByText(notice)).toBeDefined();
  expect(retry()).toBeDefined();
});

it("never shows reconnect Retry during a normal probe or an unmarked sign-in", async () => {
  const { client, time, subscribe } = await chat();
  client.report({ code: "sign-in", id: "host" });
  render(<WaypointChat client={client} />);
  expect(within(alert()).getByText(signIn)).toBeDefined();
  expect(screen.queryByText(notice)).toBeNull();
  const seen: boolean[] = [];
  const stop = client.subscribe(() =>
    seen.push(client.getSnapshot().streamUnavailable),
  );
  await act(async () => {
    subscribe.mock.calls[0]![1]({ type: "status", status: "reconnecting" });
    await time.advance(250);
  });
  stop();
  expect(seen.length).toBeGreaterThan(0);
  expect(seen).not.toContain(true);
  expect(subscribe).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(notice)).toBeNull();
});

it("moves focus to the alert when reconnect Retry fails with a new problem", async () => {
  const { client, lose, read, id } = await chat();
  await lose();
  render(<WaypointChat client={client} />);
  read.mockRejectedValueOnce(new ConversationReadError(id, 503));
  retry().focus();
  await userEvent.setup().keyboard("{Enter}");
  await act(flush);
  expect(within(alert()).getByRole("button", { name: "Retry" })).toBeDefined();
  expect(document.activeElement).toBe(alert());
});

it("does not try to focus Message from a previous visit in an inert chat", async () => {
  const { client, lose } = await chat();
  await lose();
  render(<WaypointChat client={client} />);
  const button = retry();
  button.focus();
  expect(document.activeElement).toBe(button);
  screen.getByRole("main").setAttribute("inert", "");
  const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus");
  onTestFinished(() => {
    focus.mockRestore();
  });
  await act(async () => {
    await client.switchConversation("conversation-b");
  });
  expect(button.isConnected).toBe(false);
  expect(client.getSnapshot().conversationId).toBe("conversation-b");
  expect(focus).not.toHaveBeenCalled();
});

it("leaves focus outside the chat when a host portal action disappears", async () => {
  const { client } = await chat();
  client.report({ code: "refused", id: "first" });
  render(
    <WaypointChat
      client={client}
      problemText={(problem) => ({
        text: problem.id,
        action:
          problem.id === "first"
            ? createPortal(<button>Host action</button>, document.body)
            : null,
      })}
    />,
  );
  const action = screen.getByRole("button", { name: "Host action" });
  action.focus();
  expect(document.activeElement).toBe(action);
  act(() => client.report({ code: "refused", id: "second" }));
  expect(action.isConnected).toBe(false);
  expect(within(alert()).getByText("second")).toBeDefined();
  expect(document.activeElement).toBe(document.body);
});

it.each(["move", "switch"])(
  "respects a focus or visit change before reconnect Retry disappears (%s)",
  async (change) => {
    const { client, lose } = await chat();
    await lose();
    render(
      <>
        <button>Outside</button>
        <WaypointChat client={client} />
      </>,
    );
    const outside = screen.getByRole("button", { name: "Outside" });
    const button = retry();
    button.focus();
    if (change === "move") outside.focus();
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus");
    onTestFinished(() => {
      focus.mockRestore();
    });
    await act(async () => {
      if (change === "switch")
        await client.switchConversation("conversation-b");
      else await client.refresh();
    });
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      change === "move" ? outside : message(),
    );
    expect(focus).toHaveBeenCalledTimes(change === "move" ? 0 : 1);
  },
);
