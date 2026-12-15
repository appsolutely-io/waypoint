// @vitest-environment jsdom
import { StrictMode, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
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
});
const PRIMARY = "#722ed1";
// antd 5.0.0 reads element.ref even with a fixed skin under React 19.
const REF_WARNING =
  "Accessing element.ref was removed in React 19. ref is now a regular prop. It will be removed from the JSX Element type in a future release.";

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
            <ConfigProvider
              theme={{ token: { colorPrimary: PRIMARY, motion: false } }}
            >
              {chat}
            </ConfigProvider>
          );
          return strict ? <StrictMode>{content}</StrictMode> : content;
        };
        const view = render(tree(startsAntd));
        await waitFor(() => expect(view.queryByRole("textbox")).not.toBeNull());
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
          await waitFor(() => {
            const field = view.getByRole("textbox") as HTMLTextAreaElement;
            expect(field.value).toBe("Unsent draft");
            expect(field.classList.contains("ant-input")).toBe(antd);
            expect(
              view.container.querySelector('[data-message-id="a"]')
                ?.textContent,
            ).toContain("Received text");
            expect(
              view.container.querySelector('[data-message-id="live"]')
                ?.textContent,
            ).toContain(text.trim());
          });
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
          const content = (
            <ConfigProvider theme={{ token: { motion: false } }}>
              {chat}
            </ConfigProvider>
          );
          return strict ? <StrictMode>{content}</StrictMode> : content;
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
            <ConfigProvider
              theme={{ token: { colorPrimary: PRIMARY, motion: false } }}
            >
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
