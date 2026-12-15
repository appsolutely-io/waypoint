// @vitest-environment jsdom
import { StrictMode, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { WaypointChat, WaypointProvider } from "../../src/react/index";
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
