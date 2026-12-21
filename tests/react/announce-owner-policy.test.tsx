// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import {
  createMemoryStorage,
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import { config } from "../support/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  WaypointChat,
  WaypointProvider,
  type WaypointChatProps,
  type PartPending,
  type PartProps,
} from "../../src/react";
import type {
  Conversation,
  Message,
  ReplyFailure,
} from "../../src/protocol/generated";
import { ANNOUNCEMENT_BATCH_MS } from "../../src/react/announcements";
import { createFormatter } from "../../src/react/i18n";
import { antdPrimitives } from "../../src/skin-antd";
import {
  assistant,
  awaitedHost,
  user,
  type AwaitedHost,
} from "../support/awaited";

const hosts: AwaitedHost[] = [];
const observers: MutationObserver[] = [];
const pendingClients: WaypointClient[] = [];
const draftNotice =
  "Conversation switched. Your earlier input stays in the previous conversation.";
const failureWords = "The host could not finish this reply.";
const failure: ReplyFailure = {
  id: "failure",
  forMessageId: "reply",
  reason: { code: "availability", qualifier: "temporary" },
  recovery: { kind: "resend", messageId: "question" },
};

beforeAll(async () => {
  await import("../../src/react/markdown");
  await import("../../src/react/reply-controls");
  await import("../../src/core/on-demand");
});
afterEach(() => {
  cleanup();
  for (const observer of observers.splice(0)) observer.disconnect();
  for (const host of hosts.splice(0)) host.client.dispose();
  for (const client of pendingClients.splice(0)) client.dispose();
  vi.useRealTimers();
});

async function make(
  messages: Message[] = [],
  conversationId = "conversation-a",
) {
  const host = awaitedHost({ messages, config: { conversationId } });
  hosts.push(host);
  await host.ready();
  return host;
}
const advance = (ms = ANNOUNCEMENT_BATCH_MS + 100) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const refresh = (host: AwaitedHost, value: Partial<Conversation>) =>
  act(async () => {
    host.set(value);
    await host.client.refresh();
  });
const liveSelector =
  '[role="status"], [role="alert"], [role="log"], [aria-live="polite"], [aria-live="assertive"]';
function expectNotLive(element: Element) {
  expect(element.closest(liveSelector)).toBeNull();
}

for (const [skinName, primitives] of [
  ["neutral", undefined],
  ["antd", antdPrimitives],
] as const)
  describe(`announcement ownership (${skinName})`, () => {
    async function show(
      options: Omit<WaypointChatProps, "client"> = {
        assistantAnnouncements: "host",
      },
      messages: Message[] = [],
      inherited = false,
      chatProps: Omit<WaypointChatProps, "client"> = {},
    ) {
      let host = await make(messages);
      let props = options;
      let hostText = "";
      const tree = () => (
        <StrictMode>
          {inherited ? (
            <WaypointProvider
              client={host.client}
              primitives={primitives}
              {...props}
            >
              <WaypointChat {...chatProps} />
            </WaypointProvider>
          ) : (
            <WaypointChat
              client={host.client}
              primitives={primitives}
              {...props}
            />
          )}
          <div role="status" data-host-outcome="">
            {hostText}
          </div>
        </StrictMode>
      );
      const view = render(tree());
      const region = view.container.querySelector<HTMLElement>(
        "[data-announcements]",
      )!;
      const emissions: string[] = [];
      const observer = new MutationObserver(() => {
        if (region.textContent) emissions.push(region.textContent);
      });
      observer.observe(region, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      observers.push(observer);
      vi.useFakeTimers();
      return {
        host,
        view,
        region,
        emissions,
        rerender(next: object) {
          props = next;
          view.rerender(tree());
        },
        replace(next: AwaitedHost, words = "") {
          host = next;
          hostText = words;
          view.rerender(tree());
        },
        async receive(...messages: Message[]) {
          await act(async () => {
            host.push(...messages);
            await host.client.refresh();
          });
        },
        async finish(
          status: "completed" | "failed" = "completed",
          id = "reply",
          text = "Answer",
        ) {
          await act(async () => {
            host.frame({
              type: "message.start",
              messageId: id,
              role: "assistant",
            });
            host.frame({ type: "text.delta", messageId: id, text });
            host.push(assistant(id, text, status));
            host.frame({ type: "message.end", messageId: id, status });
          });
          expect(
            host
              .snapshot()
              .conversation?.messages.some((message) => message.id === id),
          ).toBe(true);
        },
      };
    }

    it.each([{}, { assistantAnnouncements: "stock" }] as const)(
      "keeps stock delivery for %j",
      async (options) => {
        const h = await show(options);
        await h.finish();
        await advance();
        expect(h.emissions).toEqual(["New reply: ⁨Answer⁩"]);
        expect(h.region.getAttribute("aria-relevant")).toBe("additions text");
      },
    );

    it.each([
      ["chat host only", undefined, "host", "stock"],
      ["chat stock only", undefined, "stock", "stock"],
      ["provider host only", "host", undefined, "host"],
      ["provider stock only", "stock", undefined, "stock"],
      ["provider host, chat stock", "host", "stock", "host"],
      ["provider stock, chat host", "stock", "host", "stock"],
    ] as const)(
      "uses inherited announcement ownership for %s",
      async (_placement, providerOwner, chatOwner, expectedOwner) => {
        const h = await show(
          { assistantAnnouncements: providerOwner },
          [],
          true,
          { assistantAnnouncements: chatOwner },
        );
        await h.finish();
        await advance();
        expect(h.emissions).toEqual(
          expectedOwner === "stock" ? ["New reply: ⁨Answer⁩"] : [],
        );
        expect(h.region.textContent).toBe(
          expectedOwner === "stock" ? "New reply: ⁨Answer⁩" : "",
        );
        expect(h.view.getByText("Answer")).toBeTruthy();
      },
    );

    it.each([
      ["chat only", false, true, false],
      ["provider only", true, false, false],
      ["both", true, true, false],
      ["provider fallback, chat override", true, true, true],
    ] as const)(
      "uses inherited pending wording for %s",
      async (_placement, onProvider, onChat, fallback) => {
        const client = await pendingState("sending");
        const providerText = vi.fn((pending: PartPending) =>
          fallback ? undefined : `Provider ${pending.status}`,
        );
        const chatText = vi.fn(
          (pending: PartPending) => `Chat ${pending.status}`,
        );
        const view = render(
          <StrictMode>
            <WaypointProvider
              client={client}
              primitives={primitives}
              {...(onProvider && { pendingStatusText: providerText })}
            >
              <WaypointChat {...(onChat && { pendingStatusText: chatText })} />
            </WaypointProvider>
          </StrictMode>,
        );
        const status = () =>
          view.container.querySelector<HTMLElement>("[data-pending-status]")!;
        await waitFor(() =>
          expect(status()?.dataset.pendingStatus).toBe("sending"),
        );
        expect(status().textContent).toBe(
          onProvider && !fallback
            ? "Provider sending"
            : stockFormat("chat.pendingSending"),
        );
        expect(chatText).not.toHaveBeenCalled();
        if (onProvider)
          expect(providerText).toHaveBeenCalledWith(
            expect.objectContaining({ status: "sending" }),
          );
        else expect(providerText).not.toHaveBeenCalled();
        expectNotLive(status());
      },
    );

    it("assistant_host_no_publish_completion", async () => {
      const h = await show();
      await h.finish();
      await advance();
      expect(h.emissions).toEqual([]);
      expect(h.region.textContent).toBe("");
      expect(h.view.getByText("Answer")).toBeTruthy();
    });

    it("assistant_host_no_publish_failure", async () => {
      const h = await show();
      await h.finish("failed");
      await advance();
      expect(h.emissions).toEqual([]);
      expect(h.region.textContent).toBe("");
    });

    it("assistant_host_no_publish_failure_text_change", async () => {
      const h = await show(
        {
          assistantAnnouncements: "host",
          replyFailureText: (value: ReplyFailure) => ({
            text: value.reason?.code ?? "Failed",
          }),
        },
        [
          user("question", "Question"),
          assistant("reply", "Partial", "writing"),
        ],
      );
      await refresh(h.host, { replyStatus: "failed", replyFailure: failure });
      await advance();
      expect(
        h.view.container.querySelector("[data-reply-failure]")?.textContent,
      ).toBe("availability");
      await refresh(h.host, {
        replyFailure: { ...failure, reason: { code: "limit" } },
      });
      await advance();
      expect(
        h.view.container.querySelector("[data-reply-failure]")?.textContent,
      ).toBe("limit");
      expect(h.emissions).toEqual([]);
      h.rerender({
        assistantAnnouncements: "stock",
        replyFailureText: (value: ReplyFailure) => ({
          text: value.reason?.code ?? "Failed",
        }),
      });
      await refresh(h.host, {});
      await advance();
      expect(h.emissions).toEqual([]);
    });

    it("assistant_host_no_publish_batch", async () => {
      const h = await show();
      await h.receive(
        assistant("one", "First", "completed"),
        assistant("two", "Second", "completed"),
        assistant("three", "Partial", "failed"),
      );
      await advance();
      expect(h.host.snapshot().conversation?.messages).toHaveLength(3);
      expect(h.emissions).toEqual([]);
    });

    it("assistant_host_no_publish_repeat", async () => {
      const h = await show();
      await h.finish("completed", "one", "Identical");
      await advance();
      await h.finish("completed", "two", "Identical");
      await advance();
      expect(
        h.host
          .snapshot()
          .conversation?.messages.filter(
            (message) => message.content === "Identical",
          ),
      ).toHaveLength(2);
      expect(h.emissions).toEqual([]);
    });

    it("assistant_host_notice_only_stock_notice", async () => {
      const second = await make([], "second");
      const h = await show();
      await act(async () => {
        await h.host.client.setDraft("Keep my input");
      });
      h.replace(second);
      await advance();
      expect(h.emissions).toEqual([draftNotice]);
      expect(h.host.client.getSnapshot().draft).toBe("Keep my input");
    });

    it("assistant_host_notice_with_outcome_split", async () => {
      const second = await make([], "second");
      const h = await show();
      h.region.setAttribute("inert", "");
      await act(async () => {
        await h.host.client.setDraft("Keep my input");
      });
      h.replace(second, "Host completed the answer.");
      await h.finish();
      await advance();
      expect(h.emissions).toEqual([]);
      h.region.removeAttribute("inert");
      await advance();
      expect(h.emissions).toEqual([draftNotice]);
      expect(
        h.view.container.querySelector("[data-host-outcome]")?.textContent,
      ).toBe("Host completed the answer.");
    });

    it("assistant_announcements_switch_to_host_no_replay", async () => {
      const h = await show({ assistantAnnouncements: "stock" });
      await h.finish("completed", "one", "First");
      await advance();
      expect(h.emissions).toEqual(["New reply: ⁨First⁩"]);
      h.rerender({ assistantAnnouncements: "host" });
      await refresh(h.host, {});
      await advance();
      expect(h.emissions).toEqual(["New reply: ⁨First⁩"]);
      await h.finish("completed", "two", "Second");
      await advance();
      expect(h.emissions).toEqual(["New reply: ⁨First⁩"]);
      expect(h.region.textContent).toBe("");
    });

    it("assistant_announcements_switch_to_stock_no_replay", async () => {
      const h = await show();
      await h.finish("completed", "one", "First");
      await advance();
      h.rerender({ assistantAnnouncements: "stock" });
      await refresh(h.host, {});
      await advance();
      expect(h.emissions).toEqual([]);
      await h.finish("completed", "two", "Second");
      await advance();
      expect(h.emissions).toEqual(["New reply: ⁨Second⁩"]);
    });

    it("assistant_host_inert_hold_unchanged", async () => {
      const h = await show({ assistantAnnouncements: "stock" }, [], true);
      h.region.setAttribute("inert", "");
      await h.finish();
      await advance();
      h.rerender({ assistantAnnouncements: "host" });
      h.region.removeAttribute("inert");
      await advance();
      expect(h.emissions).toEqual([]);
      h.rerender({ assistantAnnouncements: "stock" });
      await refresh(h.host, {});
      await advance();
      expect(h.emissions).toEqual([]);
      await h.finish("completed", "another", "After hold");
      await advance();
      expect(h.emissions).toEqual(["New reply: ⁨After hold⁩"]);
    });

    it.each(["host", "stock"])(
      "reads %s policy at the delivery frame",
      async (policy) => {
        const h = await show({
          assistantAnnouncements: policy === "host" ? "stock" : "host",
        });
        await h.finish();
        await advance(ANNOUNCEMENT_BATCH_MS);
        h.rerender({ assistantAnnouncements: policy });
        await advance(100);
        expect(h.emissions).toEqual(
          policy === "host" ? [] : ["New reply: ⁨Answer⁩"],
        );
      },
    );

    it("assistant_host_stock_reply_row_unanchored_failure_not_live", async () => {
      const options = { replyFailureText: () => ({ text: failureWords }) };
      const h = await show({ ...options, assistantAnnouncements: "stock" }, [
        user("question", "Question"),
      ]);
      await refresh(h.host, { replyStatus: "failed", replyFailure: failure });
      const words = h.view.getByText(failureWords);
      expect(words.closest('[role="status"]')).not.toBeNull();
      const row = h.view.container.querySelector('[data-part="replyRow"]')!;
      const controls = () =>
        within(row as HTMLElement)
          .queryAllByRole("button")
          .map((button) => button.textContent);
      const stockControls = controls();
      expect(row.querySelector("[data-reply-recovery]")).not.toBeNull();
      h.rerender({ ...options, assistantAnnouncements: "host" });
      expectNotLive(h.view.container.querySelector("[data-reply-failure]")!);
      expect(controls()).toEqual(stockControls);
      await refresh(h.host, {
        replyFailure: { ...failure, reason: { code: "limit" } },
      });
      h.rerender({
        assistantAnnouncements: "host",
        replyFailureText: () => ({ text: "Allowance reached." }),
      });
      expectNotLive(h.view.getByText("Allowance reached."));
      expect(controls()).toEqual(stockControls);
    });

    it("assistant_host_replaced_reply_row_unanchored_failure_not_live", async () => {
      const h = await show(
        {
          assistantAnnouncements: "host",
          slots: { replyRow: () => <p>Host recovery controls</p> },
          replyFailureText: () => ({ text: failureWords }),
        },
        [user("question", "Question")],
      );
      await refresh(h.host, { replyStatus: "failed", replyFailure: failure });
      await advance();
      expect(h.view.getByText("Host recovery controls")).toBeTruthy();
      expect(h.view.queryByText(failureWords)).toBeNull();
      expect(h.emissions).toEqual([]);
    });

    it.each(["assistant", "user"] as const)(
      "assistant_host_anchored_reply_failure_not_live (%s)",
      async (role) => {
        const message =
          role === "assistant"
            ? assistant("reply", "Partial", "writing")
            : user("question", "Question");
        const h = await show(
          {
            assistantAnnouncements: "host",
            replyFailureText: () => ({
              text: failureWords,
              action: <button>Host recovery</button>,
            }),
          },
          [message],
        );
        await refresh(h.host, {
          replyStatus: "failed",
          replyFailure: { ...failure, forMessageId: message.id },
        });
        await advance();
        expectNotLive(h.view.container.querySelector("[data-reply-failure]")!);
        expect(
          h.view.getByRole("button", { name: "Host recovery" }),
        ).toBeTruthy();
        expect(h.emissions).toEqual([]);
      },
    );

    it("assistant_host_reply_row_outcome_only_suppressed", async () => {
      const h = await show(undefined, [user("question", "Question")]);
      const row = () => h.view.container.querySelector("[data-reply-state]")!;
      expect(row().getAttribute("role")).toBe("status");
      expect(row().textContent).toContain("Waiting for a reply");
      await refresh(h.host, { replyStatus: "failed" });
      expect(row().textContent).toContain("Reply failed");
      expectNotLive(row());
      await refresh(h.host, { replyStatus: "unavailable" });
      expectNotLive(row());
      await refresh(h.host, {
        replyStatus: undefined,
        messages: [
          user("question", "Question"),
          assistant("reply", "Partial", "writing"),
        ],
      });
      expect(row().getAttribute("role")).toBe("status");
      expect(row().textContent).toContain("Writing");
    });
  });

async function failedPending(files = false, lost = false) {
  const storage = createMemoryStorage();
  const base = config();
  const options = {
    ...base,
    storage,
    attachments: {
      upload: async () => {
        throw new Error("Upload offline");
      },
    },
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "retryable", id: "send" };
      },
    },
  };
  let client = createWaypointClient(options);
  pendingClients.push(client);
  await client.ready;
  await client.setDraft("Pending question");
  await client.send(
    files
      ? [
          {
            name: "report.txt",
            mediaType: "text/plain",
            data: new Uint8Array([1, 2, 3]),
          },
        ]
      : undefined,
  );
  await waitFor(() =>
    expect(client.getSnapshot().pending[0]?.failure).toBeTruthy(),
  );
  if (lost) {
    client.dispose();
    client = createWaypointClient(options);
    pendingClients.push(client);
    await client.ready;
    await client.retry(client.getSnapshot().pending[0]!.id);
    await waitFor(() =>
      expect(client.getSnapshot().pending[0]?.attachmentsUnavailable).toBe(
        true,
      ),
    );
  }
  expect(client.getSnapshot().pending[0]?.failure).toBeTruthy();
  return client;
}

function pendingView(client: WaypointClient) {
  let controls: { pending: PartPending; describedBy?: string } | undefined;
  let bubble: PartPending | undefined;
  const view = render(
    <WaypointChat
      client={client}
      slots={{
        bubble: (props: PartProps<"bubble">) => {
          if (props.data && "pending" in props.data)
            bubble = props.data.pending;
          return <>{props.children}</>;
        },
        failedSendControls: (props: PartProps<"failedSendControls">) => {
          controls = props.data;
          return (
            <>
              {props.children}
              <button aria-describedby={controls?.describedBy}>
                Custom retry
              </button>
            </>
          );
        },
      }}
    />,
  );
  const row = view.container.querySelector<HTMLElement>(
    '[data-role="pending"]',
  )!;
  expect(row).not.toBeNull();
  return { ...view, row, controls: () => controls!, bubble: () => bubble! };
}

describe("pending part data", () => {
  it("part_pending_attachments_unavailable", async () => {
    const ordinary = pendingView(await failedPending());
    expect(ordinary.bubble()).not.toHaveProperty("attachmentsUnavailable");
    expect(ordinary.controls().pending).not.toHaveProperty(
      "attachmentsUnavailable",
    );
    ordinary.unmount();
    const lost = pendingView(await failedPending(true, true));
    expect(lost.bubble()).toHaveProperty("attachmentsUnavailable", true);
    expect(lost.controls().pending).toHaveProperty(
      "attachmentsUnavailable",
      true,
    );
    expect(
      within(lost.row).queryByRole("button", { name: "Retry" }),
    ).toBeNull();
  });

  for (const [name, files] of [
    ["failed_send_controls_described_by_matches_stock_no_unstored", false],
    ["failed_send_controls_described_by_matches_stock_with_unstored", true],
  ] as const)
    it(name, async () => {
      const h = pendingView(await failedPending(files));
      const status = h.row.querySelector<HTMLElement>("[data-pending-status]")!;
      const expected = files ? `${status.id} ${status.id}-files` : status.id;
      expect(h.controls().describedBy).toBe(expected);
      expect(h.controls().pending).toEqual(h.bubble());
      const buttons = within(h.row).getAllByRole("button");
      expect(buttons.map((button) => button.textContent)).toEqual([
        "Retry",
        "Withdraw",
        "Dismiss",
        "Custom retry",
      ]);
      for (const button of buttons)
        expect(button.getAttribute("aria-describedby")).toBe(expected);
      for (const id of expected.split(" "))
        expect(document.getElementById(id)).not.toBeNull();
    });
});

const pendingStatusKeys = {
  sending: "chat.pendingSending",
  uploading: "chat.pendingUploading",
  failed: "chat.pendingFailed",
  sent: "chat.pendingSent",
} as const;
const pendingStatuses = ["sending", "uploading", "failed", "sent"] as const;
type PendingStatusOptions = Omit<WaypointChatProps, "client">;
const stockFormat = createFormatter("en");

async function pendingState(status: PartPending["status"]) {
  if (status === "failed") return failedPending();
  const host = awaitedHost({
    store: false,
    ...(status === "uploading" && {
      config: {
        attachments: {
          upload: async () => new Promise<{ id: string }>(() => {}),
        },
      },
    }),
  });
  hosts.push(host);
  await host.ready();
  if (status === "sending") host.holdSends();
  await host.client.setDraft("Pending question");
  await host.client.send(
    status === "uploading"
      ? [
          {
            name: "report.txt",
            mediaType: "text/plain",
            data: new Uint8Array([1]),
          },
        ]
      : undefined,
  );
  return host.client;
}

function statusView(
  client: WaypointClient,
  initial: PendingStatusOptions = {},
) {
  let options = initial;
  const tree = () => <WaypointChat client={client} {...options} />;
  const view = render(tree());
  const status = () =>
    view.container.querySelector<HTMLElement>("[data-pending-status]")!;
  const row = () =>
    status().closest<HTMLElement>('article[data-role="pending"]')!;
  return {
    ...view,
    status,
    row,
    setOptions(next: PendingStatusOptions) {
      options = next;
      view.rerender(tree());
    },
  };
}

describe("pending status wording", () => {
  it.each(["stock", "host"] as const)(
    "pending_status_independent_of_announcement_callback (%s)",
    async (ownership) => {
      const host = await make();
      host.script(() => ({ code: "retryable", id: "pending" }));
      await host.send("Pending question");
      const seen: PartPending[] = [];
      const h = statusView(host.client, {
        assistantAnnouncements: ownership,
        pendingStatusText: (pending: PartPending) => {
          seen.push(pending);
          return "Host pending status";
        },
      });
      await waitFor(() =>
        expect(h.status()?.dataset.pendingStatus).toBe("failed"),
      );
      expect(h.status().textContent).toBe("Host pending status");
      expect(seen.at(-1)?.failure?.code).toBe("retryable");
      vi.useFakeTimers();
      await act(async () => {
        host.frame({
          type: "message.start",
          messageId: "outcome",
          role: "assistant",
        });
        host.push(assistant("outcome", "Outcome", "completed"));
        host.frame({
          type: "message.end",
          messageId: "outcome",
          status: "completed",
        });
      });
      await advance();
      const announcements = h.container.querySelector("[data-announcements]")!;
      expect(announcements.textContent).toBe(
        ownership === "stock" ? "New reply: ⁨Outcome⁩" : "",
      );
      expect(h.status().textContent).toBe("Host pending status");
      expectNotLive(h.status());
    },
  );

  it.each(pendingStatuses)(
    "pending_status_undefined_keeps_format_and_describedby (%s)",
    async (status) => {
      const client = await pendingState(status);
      const format: WaypointChatProps["format"] = (key, values) =>
        key === pendingStatusKeys[status]
          ? `Formatted ${key}`
          : stockFormat(key, values);
      const h = statusView(client, { format });
      await waitFor(() =>
        expect(h.status()?.dataset.pendingStatus).toBe(status),
      );
      const element = h.status();
      const id = element.id;
      const descriptions = [...h.row().querySelectorAll("button")].map(
        (button) => button.getAttribute("aria-describedby"),
      );
      const seen: PartPending[] = [];
      h.setOptions({
        format,
        pendingStatusText: (pending: PartPending) => {
          seen.push(pending);
          return undefined;
        },
      });
      expect(h.status()).toBe(element);
      expect(element.id).toBe(id);
      expect(element.textContent).toBe(
        `Formatted ${pendingStatusKeys[status]}`,
      );
      expect(seen.at(-1)?.status).toBe(status);
      expect(
        [...h.row().querySelectorAll("button")].map((button) =>
          button.getAttribute("aria-describedby"),
        ),
      ).toEqual(descriptions);
      expectNotLive(element);
    },
  );

  it("pending_status_string_on_attachments_lost", async () => {
    const h = statusView(await failedPending(true, true));
    const element = h.status();
    const id = element.id;
    const files = h.row().querySelector(".wp-attachment-line")!;
    expect(files.textContent).toContain("report.txt");
    const fileWords = files.textContent;
    const seen: PartPending[] = [];
    h.setOptions({
      pendingStatusText: (pending: PartPending) => {
        seen.push(pending);
        return pending.attachmentsUnavailable
          ? "  Select the files again.  "
          : undefined;
      },
    });
    expect(h.status()).toBe(element);
    expect(element.id).toBe(id);
    expect(element.textContent).toBe("  Select the files again.  ");
    expect(h.row().querySelector(".wp-attachment-line")).toBe(files);
    expect(files.textContent).toBe(fileWords);
    expect(seen.at(-1)?.attachmentsUnavailable).toBe(true);
    expectNotLive(element);
  });

  it.each([false, true])(
    "pending_controls_unchanged_by_status_text (files=%s)",
    async (files) => {
      const h = statusView(await failedPending(files));
      const element = h.status();
      const buttons = () => [...h.row().querySelectorAll("button")];
      const before = buttons().map((button) => ({
        name: button.textContent,
        describedBy: button.getAttribute("aria-describedby"),
        disabled: button.disabled,
      }));
      expect(before.map((button) => button.name)).toEqual([
        "Retry",
        "Withdraw",
        "Dismiss",
      ]);
      h.setOptions({ pendingStatusText: () => "Host wording" });
      expect(h.status()).toBe(element);
      expect(
        buttons().map((button) => ({
          name: button.textContent,
          describedBy: button.getAttribute("aria-describedby"),
          disabled: button.disabled,
        })),
      ).toEqual(before);
      for (const button of buttons())
        for (const id of button.getAttribute("aria-describedby")!.split(" "))
          expect(document.getElementById(id)).not.toBeNull();
    },
  );

  it.each([false, true])(
    "pending_status_string_keeps_alert (lost=%s)",
    async (lost) => {
      const h = statusView(await failedPending(lost, lost));
      const selector = lost ? ".wp-attachment-line" : '[role="alert"]';
      await waitFor(() =>
        expect(h.row().querySelector(selector)).not.toBeNull(),
      );
      const alert = h.row().querySelector(selector)!;
      const liveRole = alert.getAttribute("role");
      expect(liveRole).toBe(lost ? null : "alert");
      const words = alert.textContent;
      const details = h.row().querySelector("[data-problem-details]")!;
      expect(words?.length).toBeGreaterThan(0);
      h.setOptions({ pendingStatusText: () => "Host pending sentence" });
      expect(h.status().textContent).toBe("Host pending sentence");
      expect(h.row().querySelector(selector)).toBe(alert);
      expect(alert.getAttribute("role")).toBe(liveRole);
      expect(alert.textContent).toBe(words);
      expect(h.row().querySelector("[data-problem-details]")).toBe(details);
      expectNotLive(h.status());
    },
  );

  it.each(
    pendingStatuses.flatMap((status) =>
      ["", " \t\n "].map((text) => ({ status, text })),
    ),
  )(
    "pending_status_empty_string_keeps_format ($status, $text)",
    async ({ status, text }) => {
      const h = statusView(await pendingState(status));
      await waitFor(() =>
        expect(h.status()?.dataset.pendingStatus).toBe(status),
      );
      const element = h.status();
      const words = element.textContent;
      const id = element.id;
      h.setOptions({ pendingStatusText: () => text });
      expect(h.status()).toBe(element);
      expect(element.id).toBe(id);
      expect(element.textContent).toBe(words);
      expect(words?.length).toBeGreaterThan(0);
      expectNotLive(element);
    },
  );
});
