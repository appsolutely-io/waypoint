// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, type ReactNode } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { FormFillPopup } from "../../src/react/form-fill";
import { MODAL_SELECTOR } from "../../src/react/dialog-selectors";
import { createFormSession } from "../../src/core/form-session";
import {
  createWaypointClient,
  type WaypointClient,
  type TransportEvent,
} from "../../src/core/client";
import { config } from "../support/client";
import type {
  Conversation,
  Frame,
  Message,
} from "../../src/protocol/generated";
import { ANNOUNCEMENT_BATCH_MS } from "../../src/react/announcements";
import { ConfigProvider } from "antd";
import {
  WaypointChat,
  WaypointProvider,
  lightTheme,
} from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd/index";
import { assistant, awaitedHost, flush, user } from "../support/awaited";

const opened: ReturnType<typeof awaitedHost>[] = [];
afterEach(() => {
  cleanup();
  for (const host of opened.splice(0)) host.client.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const client of formClients.splice(0)) client.dispose();
});
const PRIMARY = "#722ed1";
// antd 5.0.0 reads element.ref even with a fixed skin under React 19.
const REF_WARNING =
  "Accessing element.ref was removed in React 19. ref is now a regular prop. It will be removed from the JSX Element type in a future release.";

// The reveal runs on the product's own animation frames and hold timeout;
// fake time reaches the same condition without real waiting.
const REVEAL_TIMERS: (
  | "setTimeout"
  | "clearTimeout"
  | "requestAnimationFrame"
  | "cancelAnimationFrame"
)[] = [
  "setTimeout",
  "clearTimeout",
  "requestAnimationFrame",
  "cancelAnimationFrame",
];
const FRAME_STEP_MS = 100;
// Each skin switch restarts the reveal from the first word; the real-time
// wait had a one-second grace per switch, so ten seconds leaves ample margin.
const SWITCH_TURNS = 100;
// Each act commits one frame's state update, which schedules the next
// frame; a single act around the whole loop would starve the reveal.
async function revealUntil(shown: () => boolean, turns: number): Promise<void> {
  for (let turn = 0; turn < turns && !shown(); turn++)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FRAME_STEP_MS);
    });
}

for (const strict of [false, true])
  for (const direct of [false, true])
    for (const startsAntd of [false, true])
      it(`${direct ? "WaypointProvider" : "WaypointChat"} switches ${startsAntd ? "antd to default to antd" : "default to antd to default"}, StrictMode=${strict}, preserving the stream and draft`, async () => {
        const errors = vi.spyOn(console, "error");
        const host = awaitedHost({
          messages: [user("u", "Question"), assistant("a", "Received text")],
        });
        opened.push(host);
        await host.ready();
        host.frame({
          type: "message.start",
          messageId: "live",
          role: "assistant",
        });
        host.frame({
          type: "text.delta",
          messageId: "live",
          text: "Still writing ",
        });
        await host.client.setDraft("Unsent draft");
        const tree = (antd: boolean) => {
          const skin = antd ? antdSkin : {};
          const chat: ReactNode = direct ? (
            <WaypointProvider client={host.client} {...skin}>
              <WaypointChat />
            </WaypointProvider>
          ) : (
            <WaypointChat client={host.client} {...skin} />
          );
          const content = (
            <ConfigProvider theme={{ token: { colorPrimary: PRIMARY } }}>
              {chat}
            </ConfigProvider>
          );
          return strict ? <StrictMode>{content}</StrictMode> : content;
        };
        const view = render(tree(startsAntd));
        await waitFor(() => expect(view.queryByRole("textbox")).not.toBeNull());
        // Fake time drives only the reveal loop below; the mount wait above
        // needs real timers to settle.
        vi.useFakeTimers({ toFake: REVEAL_TIMERS });
        const before = {
          reads: host.log.reads,
          sends: host.log.sends.length,
          offers: host.log.offers.length,
        };
        let text = "Still writing ";
        for (const antd of [!startsAntd, startsAntd, !startsAntd]) {
          expect(
            () => view.rerender(tree(antd)),
            "changing the skin must not crash",
          ).not.toThrow();
          await act(async () => {
            host.frame({
              type: "text.delta",
              messageId: "live",
              text: "more ",
            });
            await flush();
          });
          text += "more ";
          const liveText = () =>
            view.container.querySelector('[data-message-id="live"]')
              ?.textContent;
          await revealUntil(
            () => liveText()?.includes(text.trim()) ?? false,
            SWITCH_TURNS,
          );
          const field = view.getByRole("textbox") as HTMLTextAreaElement;
          expect(field.value).toBe("Unsent draft");
          expect(field.classList.contains("ant-input")).toBe(antd);
          expect(
            view.container.querySelector('[data-message-id="a"]')?.textContent,
          ).toContain("Received text");
          expect(liveText()).toContain(text.trim());
          const state = host.client.getSnapshot();
          expect(state.conversationId).toBe("conversation-a");
          expect(state.draft).toBe("Unsent draft");
          expect(
            state.conversation?.messages.find(
              (message) => message.id === "live",
            ),
          ).toMatchObject({ content: text, status: "writing" });
          expect({
            reads: host.log.reads,
            sends: host.log.sends.length,
            offers: host.log.offers.length,
          }).toEqual(before);
        }
        expect(
          errors.mock.calls.filter(([message]) => message !== REF_WARNING),
        ).toEqual([]);
      });

for (const strict of [false, true])
  for (const direct of [false, true])
    for (const startsAntd of [false, true])
      it(`a refused send stays quiet across ${startsAntd ? "antd to default to antd" : "default to antd to default"}, direct=${direct}, StrictMode=${strict}`, async () => {
        const host = awaitedHost();
        opened.push(host);
        await host.ready();
        const tree = (antd: boolean) => {
          const skin = antd ? antdSkin : {};
          const chat = direct ? (
            <WaypointProvider client={host.client} {...skin}>
              <WaypointChat />
            </WaypointProvider>
          ) : (
            <WaypointChat client={host.client} {...skin} />
          );
          return strict ? <StrictMode>{chat}</StrictMode> : chat;
        };
        const view = render(tree(startsAntd));
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        const alerts = new Set<Element>();
        const observer = new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes)
              if (node instanceof Element)
                for (const alert of [
                  node,
                  ...node.querySelectorAll('[role="alert"]'),
                ])
                  if (
                    alert.matches('[role="alert"]') &&
                    alert.closest('article[data-role="pending"]')
                  )
                    alerts.add(alert);
        });
        observer.observe(view.container, { childList: true, subtree: true });
        const refuse = async (content: string) => {
          host.script(() => ({ code: "refused" }));
          await act(async () => {
            await host.client.setDraft(content);
            await host.client.send();
            await flush();
          });
          await waitFor(() =>
            expect(host.client.getSnapshot().sending).toBe(false),
          );
        };
        try {
          await refuse("First request");
          const first = await waitFor(() => {
            const alert = view.container.querySelector(
              'article[data-role="pending"] [role="alert"]',
            );
            expect(alert).not.toBeNull();
            return alert!;
          });
          const text = first.textContent;
          expect(text).toBeTruthy();
          await waitFor(() => expect(alerts.size).toBe(1));
          const reads = host.log.reads;
          for (const antd of [!startsAntd, startsAntd]) {
            view.rerender(tree(antd));
            await act(async () => {
              await flush();
            });
            const row = view.container.querySelector(
              'article[data-role="pending"]',
            )!;
            expect(row.textContent).toContain(text);
            expect(
              row.querySelector('[role="alert"]'),
              "an old failure must not acquire a new alert after switching skins",
            ).toBeNull();
            expect(alerts.size).toBe(1);
          }
          expect(host.log.reads).toBe(reads);
          expect(host.log.sends).toHaveLength(1);
          await refuse("Second request");
          await waitFor(() => expect(alerts.size).toBe(2));
          const rows = view.container.querySelectorAll(
            'article[data-role="pending"]',
          );
          expect(rows).toHaveLength(2);
          expect(rows[0]!.querySelector('[role="alert"]')).toBeNull();
          expect(rows[1]!.querySelector('[role="alert"]')?.textContent).toBe(
            text,
          );
          expect(host.log.sends).toHaveLength(2);
        } finally {
          observer.disconnect();
        }
      });

for (const strict of [false, true])
  for (const direct of [false, true])
    for (const antd of [false, true])
      it(`a fixed ${antd ? "antd" : "default"} skin ignores caller configuration as theme data, direct=${direct}, StrictMode=${strict}`, async () => {
        const errors = vi.spyOn(console, "error");
        const host = awaitedHost({ messages: [assistant("a", "Kept answer")] });
        opened.push(host);
        await host.ready();
        await host.client.setDraft("Kept draft");
        const tree = () => {
          const configuration = {
            client: host.client,
            host: { url: "https://example.test" },
            hostTokens: { scheme: "dark", tokens: { accent: "#000000" } },
            options: { colorScheme: "dark" },
            props: { children: null },
            tokenSource: "caller",
          };
          const skin = antd ? antdSkin : {};
          const chat = direct ? (
            <WaypointProvider {...configuration} {...skin}>
              <WaypointChat />
            </WaypointProvider>
          ) : (
            <WaypointChat {...configuration} {...skin} />
          );
          const content = (
            <ConfigProvider theme={{ token: { colorPrimary: PRIMARY } }}>
              {chat}
            </ConfigProvider>
          );
          return strict ? <StrictMode>{content}</StrictMode> : content;
        };
        const view = render(tree());
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        const field = view.getByRole("textbox");
        const chat = view.container.querySelector<HTMLElement>(".waypoint")!;
        const before = { reads: host.log.reads, sends: host.log.sends.length };
        for (let count = 0; count < 2; count++) {
          expect(
            () => view.rerender(tree()),
            "caller configuration must not be interpreted as theme tokens",
          ).not.toThrow();
          expect(view.getByRole("textbox")).toBe(field);
          expect((field as HTMLTextAreaElement).value).toBe("Kept draft");
          expect(view.container.querySelector(".waypoint")).toBe(chat);
          expect(chat.getAttribute("data-color-scheme")).toBe("light");
          expect(chat.style.getPropertyValue("--wp-accent")).toBe(
            antd ? PRIMARY : lightTheme.accent,
          );
          expect(
            view.container.querySelector('[data-message-id="a"]')?.textContent,
          ).toContain("Kept answer");
          expect({
            reads: host.log.reads,
            sends: host.log.sends.length,
          }).toEqual(before);
        }
        expect(
          errors.mock.calls.filter(([message]) => message !== REF_WARNING),
        ).toEqual([]);
      });

const formClients: WaypointClient[] = [];
const triggers = ["skin", "wrapper", "key", "none"] as const;
type Trigger = (typeof triggers)[number];
const Wrapper = ({ children }: { children?: ReactNode }) => (
  <div>{children}</div>
);
function controls(
  client: WaypointClient,
  trigger: Trigger,
  step: number,
  strict: boolean,
  children: ReactNode = <WaypointChat />,
) {
  const changed = step % 2 === 1;
  const skin = trigger === "skin" && changed ? antdSkin : {};
  const tree = (
    <WaypointProvider
      client={client}
      {...skin}
      {...(trigger === "wrapper"
        ? { wrapper: changed ? Wrapper : undefined }
        : {})}
    >
      <section key={trigger === "key" ? step : "stable"}>{children}</section>
    </WaypointProvider>
  );
  return strict ? <StrictMode>{tree}</StrictMode> : tree;
}
const batch = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_BATCH_MS + 50);
  });
async function announcementChat(
  strict: boolean,
  trigger: Trigger,
  messages: Message[] = [assistant("history", "Old answer")],
) {
  const host = awaitedHost({ messages });
  opened.push(host);
  await host.ready();
  const view = render(controls(host.client, trigger, 0, strict));
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const region = () => view.container.querySelector("[data-announcements]")!;
  const emissions: string[] = [];
  const observe = () => {
    const element = region();
    const observer = new MutationObserver(() => {
      if (element.textContent) emissions.push(element.textContent);
    });
    observer.observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return observer;
  };
  let observer = observe();
  let step = 0;
  const remount = async () => {
    const before = region();
    observer.disconnect();
    await act(async () => {
      view.rerender(controls(host.client, trigger, ++step, strict));
    });
    expect(region() === before).toBe(trigger === "none");
    if (trigger !== "none") expect(region().textContent).toBe("");
    observer = observe();
  };
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  const frame = async (value: Parameters<typeof host.frame>[0]) => {
    await act(async () => {
      if (value.type === "message.end") {
        host.set({
          messages: host.client
            .getSnapshot()
            .conversation!.messages.map((message) =>
              message.id === value.messageId
                ? { ...message, status: value.status as "completed" }
                : message,
            ),
        });
      }
      host.frame(value);
      await vi.dynamicImportSettled();
      await flush();
    });
    if (value.type === "message.end")
      expect(
        host.client
          .getSnapshot()
          .conversation?.messages.find(
            (message) => message.id === value.messageId,
          )?.status,
      ).toBe(value.status);
  };
  return {
    host,
    view,
    region,
    emissions,
    remount,
    frame,
    disconnect: () => observer.disconnect(),
  };
}

for (const strict of [false, true]) {
  for (const trigger of triggers) {
    it(`announces a running reply once across ${trigger} remounts, StrictMode=${strict}`, async () => {
      const h = await announcementChat(strict, trigger);
      try {
        await h.frame({
          type: "message.start",
          messageId: "live",
          role: "assistant",
        });
        await h.frame({
          type: "text.delta",
          messageId: "live",
          text: "Finished answer",
        });
        await h.remount();
        await h.frame({
          type: "message.end",
          messageId: "live",
          status: "completed",
        });
        await batch();
        expect(
          h.emissions,
          "running reply completion survives controls remount",
        ).toEqual(["New reply: ⁨Finished answer⁩"]);
        await h.remount();
        await batch();
        expect(h.emissions, "completed history must stay silent").toHaveLength(
          1,
        );
      } finally {
        h.disconnect();
      }
    });
    it(`a reply writing on load stays silent at ${trigger} remount and ends once, StrictMode=${strict}`, async () => {
      const h = await announcementChat(strict, trigger, [
        { ...assistant("live", "Loaded answer"), status: "writing" },
      ]);
      try {
        await batch();
        expect(h.emissions).toEqual([]);
        await h.remount();
        await batch();
        expect(h.emissions).toEqual([]);
        await h.frame({
          type: "message.end",
          messageId: "live",
          status: "completed",
        });
        await batch();
        expect(h.emissions).toEqual(["New reply: ⁨Loaded answer⁩"]);
        await h.remount();
        await batch();
        expect(h.emissions).toEqual(["New reply: ⁨Loaded answer⁩"]);
      } finally {
        h.disconnect();
      }
    });
    for (const checkpoint of [400, ANNOUNCEMENT_BATCH_MS])
      it(`delivers a queued announcement once across ${trigger} remounts at ${checkpoint}ms, StrictMode=${strict}`, async () => {
        const h = await announcementChat(strict, trigger);
        try {
          await h.frame({
            type: "message.start",
            messageId: "live",
            role: "assistant",
          });
          await h.frame({
            type: "text.delta",
            messageId: "live",
            text: "Queued answer",
          });
          await h.frame({
            type: "message.end",
            messageId: "live",
            status: "completed",
          });
          await act(async () => {
            await vi.advanceTimersByTimeAsync(checkpoint);
          });
          await h.remount();
          await batch();
          expect(
            h.emissions,
            "queued announcement survives controls remount",
          ).toEqual(["New reply: ⁨Queued answer⁩"]);
          await h.remount();
          await batch();
          expect(h.emissions).toHaveLength(1);
        } finally {
          h.disconnect();
        }
      });
    it(`accepts a pending form answer after ${trigger} remounts, StrictMode=${strict}`, async () => {
      const h = await formPopup(strict, trigger);
      await h.generate();
      for (const step of [1, 2]) {
        await h.show(step);
        expect(
          h.session.getSnapshot().pending,
          "form generation survives controls remount",
        ).toBe(true);
      }
      await h.answer();
      expect(
        h.session.getSnapshot().fields.title?.value,
        "matching answer reaches the reopened popup",
      ).toBe("Generated title");
      expect(h.session.getSnapshot().pending).toBe(false);
      expect(
        (h.view.getByRole("textbox", { name: "Title" }) as HTMLInputElement)
          .value,
      ).toBe("Generated title");
      expect(h.send).toHaveBeenCalledOnce();
    });
  }
  for (const trigger of triggers) {
    for (const action of ["Retry", "Generate draft"])
      it(`${action} recovers a failed form request across ${trigger} remounts, StrictMode=${strict}`, async () => {
        // Retained antd sheets make jsdom's role queries spend time matching unrelated styles.
        const styles = [
          ...document.head.querySelectorAll("style[data-css-hash]"),
        ].map((style) => ({ style, css: style.textContent }));
        onTestFinished(() => {
          for (const { style, css } of styles) style.textContent = css;
        });
        for (const { style } of styles) style.textContent = "";
        const h = await formPopup(strict, trigger);
        // The popup is the only modal; scoping to it keeps the name queries
        // off the chat tree without losing the role-and-name check.
        const popup = () =>
          within(
            h.view.container.querySelector(MODAL_SELECTOR)! as HTMLElement,
          );
        fireEvent.change(popup().getByRole("textbox", { name: "Message" }), {
          target: { value: "Use this material" },
        });
        fireEvent.change(
          popup().getByRole("textbox", { name: "Reference links" }),
          { target: { value: "https://example.test/reference" } },
        );
        h.send.mockRejectedValueOnce(new Error("Send failed"));
        await h.generate();
        // Wait for the inline alert cheaply, then let one scoped role query
        // judge it: that rejects an alert hidden from the accessibility
        // tree, which the attribute selector alone would accept.
        await waitFor(() =>
          expect(
            h.view.container.querySelector('[role="alert"]'),
          ).not.toBeNull(),
        );
        expect(within(h.view.container).queryByRole("alert")).not.toBeNull();
        const first = structuredClone(h.send.mock.calls[0]);
        for (const step of [1, 2]) await h.show(step);
        const button = popup().queryByRole("button", { name: action });
        expect(
          button,
          "failed request retains its recovery action",
        ).not.toBeNull();
        expect(
          button!.getAttribute("aria-disabled"),
          "recovery action is enabled",
        ).not.toBe("true");
        await act(async () => {
          fireEvent.click(button!);
        });
        expect(
          h.send,
          "one recovery press sends exactly one request",
        ).toHaveBeenCalledTimes(2);
        expect(
          h.send.mock.calls[1],
          "recovery retains request identity and material",
        ).toEqual(first);
        expect(h.session.getSnapshot().pending).toBe(true);
        await h.answer();
        expect(h.session.getSnapshot().fields.title?.value).toBe(
          "Generated title",
        );
      });
    it(`settles a generation send across ${trigger} remounts, StrictMode=${strict}`, async () => {
      const h = await formPopup(strict, trigger);
      let accept!: (value: { id: string }) => void;
      h.send.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            accept = resolve;
          }),
      );
      await h.generate();
      const status = () => document.querySelector(".wp-form-status")!;
      expect(status().textContent).toBe("Sending");
      await h.show(1);
      expect(
        status().textContent,
        "replacement popup restores in-flight status",
      ).toBe("Sending");
      await act(async () => {
        accept({ id: "sent" });
        await flush();
      });
      expect(
        status().textContent,
        "send settlement reaches the replacement popup",
      ).toBe("Generating draft…");
      await h.answer();
      expect(status().textContent).toBe("Draft ready");
      expect(h.send).toHaveBeenCalledOnce();
    });
    it(`restores accepted generation status across ${trigger} remounts, StrictMode=${strict}`, async () => {
      const h = await formPopup(strict, trigger);
      await h.generate();
      const status = () => document.querySelector(".wp-form-status")!;
      await waitFor(() =>
        expect(status().textContent).toBe("Generating draft…"),
      );
      for (const step of [1, 2]) {
        await h.show(step);
        expect(
          status().textContent,
          "replacement popup restores pending status",
        ).toBe("Generating draft…");
      }
      const completions: string[] = [];
      const observer = new MutationObserver(() => {
        const text = status()?.textContent;
        if (text?.startsWith("Draft ready")) completions.push(text);
      });
      observer.observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      try {
        await h.answer();
        expect(
          completions,
          "replacement popup announces its own completion once",
        ).toHaveLength(1);
        if (trigger !== "none") {
          await h.show(3);
          expect(
            status().textContent,
            "completed status is not replayed on remount",
          ).toBe("");
        }
        expect(completions).toHaveLength(1);
      } finally {
        observer.disconnect();
      }
    });
  }
  it(`each chat announces independently after a sibling is removed, StrictMode=${strict}`, async () => {
    const host = awaitedHost();
    opened.push(host);
    await host.ready();
    const tree = (second: boolean) =>
      controls(
        host.client,
        "none",
        0,
        strict,
        <>
          <WaypointChat key="first" />
          {second && <WaypointChat key="second" />}
        </>,
      );
    const view = render(tree(true));
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const regions = () => [
      ...view.container.querySelectorAll("[data-announcements]"),
    ];
    const emissions = [[], []] as string[][];
    const observers = regions().map((region, index) => {
      const observer = new MutationObserver(() => {
        if (region.textContent) emissions[index]!.push(region.textContent);
      });
      observer.observe(region, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      return observer;
    });
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
    const complete = async (id: string) => {
      await act(async () => {
        host.frame({ type: "message.start", messageId: id, role: "assistant" });
        host.frame({ type: "text.delta", messageId: id, text: id });
        host.set({
          messages: [
            ...host.client
              .getSnapshot()
              .conversation!.messages.filter((message) => message.id !== id),
            assistant(id, id),
          ],
        });
        host.frame({ type: "message.end", messageId: id, status: "completed" });
        await flush();
      });
      await batch();
    };
    try {
      await complete("First answer");
      expect(
        emissions,
        "both mounted chats receive their own announcement",
      ).toEqual([["New reply: ⁨First answer⁩"], ["New reply: ⁨First answer⁩"]]);
      view.rerender(tree(false));
      expect(regions()).toHaveLength(1);
      await complete("Second answer");
      expect(
        emissions[0],
        "removing a sibling preserves the surviving publisher",
      ).toEqual(["New reply: ⁨First answer⁩", "New reply: ⁨Second answer⁩"]);
      await batch();
      expect(emissions[0]).toHaveLength(2);
    } finally {
      for (const observer of observers) observer.disconnect();
    }
  });
  for (const trigger of ["skin", "wrapper", "key"] as const)
    for (const identified of [false, true])
      it(`never borrows a removed sibling's announcement history across ${trigger} remounts, identified=${identified}, StrictMode=${strict}`, async () => {
        const host = awaitedHost();
        opened.push(host);
        await host.ready();
        const tree = (first: boolean, step: number) =>
          controls(
            host.client,
            trigger,
            step,
            strict,
            <>
              {first && (
                <div key="first" data-chat="first">
                  <WaypointChat
                    instanceKey={identified ? "first" : undefined}
                  />
                </div>
              )}
              <div key="survivor" data-chat="survivor">
                <WaypointChat
                  instanceKey={identified ? "survivor" : undefined}
                />
              </div>
            </>,
          );
        const view = render(tree(true, 0));
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        const emissions: string[] = [];
        const last = new WeakMap<Element, string>();
        const observer = new MutationObserver(() => {
          for (const region of view.container.querySelectorAll(
            '[data-chat="survivor"] [data-announcements]',
          )) {
            const text = region.textContent ?? "";
            if (text && text !== last.get(region)) emissions.push(text);
            last.set(region, text);
          }
        });
        observer.observe(view.container, {
          childList: true,
          characterData: true,
          subtree: true,
        });
        vi.useFakeTimers({
          toFake: [
            "setTimeout",
            "clearTimeout",
            "requestAnimationFrame",
            "cancelAnimationFrame",
          ],
        });
        try {
          view.rerender(tree(false, 0));
          await act(async () => {
            host.frame({
              type: "message.start",
              messageId: "new",
              role: "assistant",
            });
            host.frame({
              type: "text.delta",
              messageId: "new",
              text: "Surviving answer",
            });
            host.set({ messages: [assistant("new", "Surviving answer")] });
            host.frame({
              type: "message.end",
              messageId: "new",
              status: "completed",
            });
            await flush();
          });
          await batch();
          expect(emissions).toEqual(["New reply: ⁨Surviving answer⁩"]);
          for (const step of [1, 2]) {
            await act(async () => {
              view.rerender(tree(false, step));
            });
            await batch();
            expect(
              emissions,
              "the surviving chat must not replay a sibling's retained history",
            ).toEqual(["New reply: ⁨Surviving answer⁩"]);
          }
        } finally {
          observer.disconnect();
        }
      });
  for (const trigger of ["skin", "wrapper", "key"] as const)
    for (const queued of [false, true])
      it(`keeps identified chats' ${queued ? "queued" : "streaming"} announcements when remounted in reverse order across ${trigger}, StrictMode=${strict}`, async () => {
        const host = awaitedHost();
        opened.push(host);
        await host.ready();
        const tree = (step: number, second = true) =>
          controls(
            host.client,
            trigger,
            step,
            strict,
            (second
              ? step
                ? ["second", "first"]
                : ["first", "second"]
              : ["first"]
            ).map((id) => (
              <div key={id} data-chat={id}>
                <WaypointChat instanceKey={id} />
              </div>
            )),
          );
        const view = render(tree(0, false));
        await act(async () => {
          await vi.dynamicImportSettled();
        });
        vi.useFakeTimers({
          toFake: [
            "setTimeout",
            "clearTimeout",
            "requestAnimationFrame",
            "cancelAnimationFrame",
          ],
        });
        await act(async () => {
          host.frame({
            type: "message.start",
            messageId: "identified",
            role: "assistant",
          });
          host.frame({
            type: "text.delta",
            messageId: "identified",
            text: "Identified answer",
          });
          if (queued) {
            host.set({
              messages: [assistant("identified", "Identified answer")],
            });
            host.frame({
              type: "message.end",
              messageId: "identified",
              status: "completed",
            });
          }
          await flush();
        });
        await act(async () => {
          view.rerender(tree(0));
          await flush();
        });
        await act(async () => {
          view.rerender(tree(1));
          await flush();
        });
        if (!queued)
          await act(async () => {
            host.set({
              messages: [assistant("identified", "Identified answer")],
            });
            host.frame({
              type: "message.end",
              messageId: "identified",
              status: "completed",
            });
            await flush();
          });
        await batch();
        for (const id of ["first", "second"])
          expect(
            view.container.querySelector(
              `[data-chat="${id}"] [data-announcements]`,
            )?.textContent,
            `${id} retains its own unfinished announcement`,
          ).toBe(id === "first" ? "New reply: ⁨Identified answer⁩" : "");
      });
  for (const trigger of ["skin", "wrapper", "key"] as const)
    it(`keeps identified popup work with its owner after reversed ${trigger} remounts, StrictMode=${strict}`, async () => {
      const host = await formPopupClient();
      const session = createFormSession({
        fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
        ids: () => "owned-fill",
      });
      const tree = (step: number, second: boolean) =>
        controls(
          host.client,
          trigger,
          step,
          strict,
          (second
            ? step
              ? ["second", "first"]
              : ["first", "second"]
            : ["first"]
          ).map((id) => (
            <div key={id} data-popup={id}>
              <FormFillPopup
                instanceKey={id}
                session={session}
                open
                onClose={() => {}}
              />
            </div>
          )),
        );
      const view = render(tree(0, false));
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      fireEvent.click(view.getByRole("button", { name: "Generate draft" }));
      await waitFor(() => expect(host.send).toHaveBeenCalledOnce());
      await waitFor(() =>
        expect(view.getByText("Generating draft…")).toBeTruthy(),
      );
      await act(async () => {
        view.rerender(tree(0, true));
        await vi.dynamicImportSettled();
      });
      await act(async () => {
        view.rerender(tree(1, true));
        await vi.dynamicImportSettled();
      });
      const first = view.container.querySelector('[data-popup="first"]');
      const second = view.container.querySelector('[data-popup="second"]');
      expect(
        first?.textContent,
        "the generating popup retains its own status",
      ).toContain("Generating draft…");
      expect(
        second?.textContent,
        "another popup cannot inherit that generation",
      ).not.toContain("Generating draft…");
      expect(session.getSnapshot().pending).toBe(true);
      expect(host.send).toHaveBeenCalledOnce();
    });
  for (const trigger of ["skin", "wrapper", "key"] as const)
    for (const persisted of [false, true])
      it(`checks ${persisted ? "authoritative" : "frame-only"} answers injected during ${trigger} cleanup, StrictMode=${strict}`, async () => {
        let armed = false;
        let requestAtCleanup: string | undefined;
        const h = await formPopup(strict, trigger, () => {
          if (!armed) return;
          armed = false;
          requestAtCleanup = h.session.getSnapshot().request;
          const block = {
            type: "form.fill" as const,
            id: "fill",
            fallback: "Draft",
            body: h.body(),
          };
          if (persisted)
            h.set({
              ...h.get(),
              messages: [
                { ...assistant("boundary-answer", "Draft"), blocks: [block] },
              ],
            });
          h.frame({
            type: "message.start",
            messageId: "boundary-answer",
            role: "assistant",
          });
          h.frame({ type: "block", messageId: "boundary-answer", block });
          h.frame({
            type: "message.end",
            messageId: "boundary-answer",
            status: "completed",
          });
        });
        await h.generate();
        vi.useFakeTimers({
          toFake: [
            "setTimeout",
            "clearTimeout",
            "requestAnimationFrame",
            "cancelAnimationFrame",
          ],
        });
        armed = true;
        await h.show(1);
        await act(async () => {
          await vi.dynamicImportSettled();
          await flush();
          await vi.advanceTimersByTimeAsync(1100);
          await vi.dynamicImportSettled();
          await flush();
        });
        expect(requestAtCleanup).toBe("fill-request");
        const hasAnswer = h.client
          .getSnapshot()
          .conversation?.messages.some((message) =>
            message.blocks.some((block) => block.type === "form.fill"),
          );
        expect(
          hasAnswer,
          "the client reconciles frames with its authoritative read",
        ).toBe(persisted);
        expect(h.session.getSnapshot().fields.title?.value).toBe(
          persisted ? "Generated title" : "",
        );
        expect(h.session.getSnapshot().pending).toBe(!persisted);
      });
  it(`a new client resets queued and streaming announcements, StrictMode=${strict}`, async () => {
    const h = await announcementChat(strict, "key");
    const next = awaitedHost({
      messages: [assistant("live", "Other history")],
    });
    opened.push(next);
    try {
      await act(async () => {
        await next.ready();
      });
      await h.frame({
        type: "message.start",
        messageId: "live",
        role: "assistant",
      });
      await h.frame({
        type: "message.end",
        messageId: "live",
        status: "completed",
      });
      await act(async () => {
        h.view.rerender(controls(next.client, "key", 1, strict));
      });
      await batch();
      expect(h.region().textContent).toBe("");
      expect(h.emissions).toEqual([]);
    } finally {
      h.disconnect();
    }
  });
  it(`provider unmount clears announcement timers, StrictMode=${strict}`, async () => {
    const h = await announcementChat(strict, "none");
    try {
      await h.frame({
        type: "message.start",
        messageId: "live",
        role: "assistant",
      });
      await h.frame({
        type: "message.end",
        messageId: "live",
        status: "completed",
      });
      // The skin's ResizeObserver throttle is independent of the announcement.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ANNOUNCEMENT_BATCH_MS - 1);
      });
      expect(h.emissions).toEqual([]);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      h.view.unmount();
      expect(
        vi.getTimerCount(),
        "no announcement timer outlives its provider",
      ).toBe(0);
      await batch();
      expect(h.emissions).toEqual([]);
    } finally {
      h.disconnect();
    }
  });
  for (const ending of ["close", "remove", "provider", "client"] as const)
    it(`${ending} retires pending popup generation, StrictMode=${strict}`, async () => {
      const h = await formPopup(strict, "key");
      await h.generate();
      if (ending === "provider") h.view.unmount();
      else if (ending === "remove") await h.show(1, false, false);
      else if (ending === "close") await h.show(0, false);
      else {
        const next = await formPopupClient();
        await h.show(1, true, true, next);
      }
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        h.session.getSnapshot().pending,
        "ended popup must cancel its pending fill",
      ).toBe(false);
      expect(h.session.receive(h.body())).toBe(false);
      expect(h.session.getSnapshot().fields.title?.value).toBe("");
    });
}
async function formPopupClient() {
  const cfg = config();
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  let conversation: Conversation = {
    protocol: "1.1",
    id: "conversation-a",
    title: "Form",
    mode: "form-fill",
    subject: {
      key: "draft",
      resource: "items",
      label: "Item",
      route: "/items/new",
      state: "pending",
    },
    messages: [],
  };
  cfg.transport.read = async () => structuredClone(conversation);
  const send = vi.fn(async () => ({ id: "sent" }));
  cfg.transport.send = send;
  let deliver: (event: TransportEvent) => void = () => {};
  let sequence = 0;
  cfg.transport.subscribe = (_id, listener) => {
    deliver = listener;
    return () => {
      deliver = () => {};
    };
  };
  const client = createWaypointClient(cfg);
  formClients.push(client);
  await client.ready;
  return {
    client,
    send,
    set: (value: Conversation) => {
      conversation = value;
    },
    get: () => conversation,
    frame: (value: Parameters<ReturnType<typeof awaitedHost>["frame"]>[0]) =>
      deliver({
        type: "frame",
        frame: { protocol: "1.1", sequence: ++sequence, ...value } as Frame,
      }),
  };
}
function OnPopupUnmount({ leave }: { leave(): void }) {
  useLayoutEffect(() => () => leave(), [leave]);
  return null;
}
async function formPopup(
  strict: boolean,
  trigger: Trigger,
  leave?: () => void,
) {
  const host = await formPopupClient();
  const session = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: () => "fill-request",
  });
  const { FormFillFields } = await import("../../src/react/form-fill");
  const children = (open: boolean, present: boolean) => (
    <>
      {leave && <OnPopupUnmount leave={leave} />}
      <FormFillFields session={session} onRegenerate={() => {}} />
      {present && (
        <FormFillPopup session={session} open={open} onClose={() => {}} />
      )}
    </>
  );
  const view = render(
    controls(host.client, trigger, 0, strict, children(true, true)),
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const body = () => ({
    requestId: "fill-request",
    values: {
      title: {
        value: "Generated title",
        validation: { status: "valid", messages: [] },
      },
    },
  });
  return {
    ...host,
    session,
    view,
    body,
    generate: async () => {
      fireEvent.click(view.getByRole("button", { name: "Generate draft" }));
      await waitFor(() => expect(host.send).toHaveBeenCalledOnce());
      expect(session.getSnapshot().pending).toBe(true);
    },
    show: async (step: number, open = true, present = true, next = host) => {
      await act(async () => {
        view.rerender(
          controls(next.client, trigger, step, strict, children(open, present)),
        );
      });
    },
    answer: async () => {
      host.set({
        ...host.get(),
        messages: [
          {
            ...assistant("answer", "Draft"),
            blocks: [
              {
                type: "form.fill",
                id: "fill",
                fallback: "Draft",
                body: body(),
              },
            ],
          },
        ],
      });
      await act(async () => {
        await host.client.refresh();
      });
    },
  };
}
