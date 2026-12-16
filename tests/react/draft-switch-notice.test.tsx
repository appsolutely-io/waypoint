// @vitest-environment jsdom
import { StrictMode } from "react";
import { ConfigProvider } from "antd";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WaypointChat, WaypointProvider } from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd/index";
import {
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import type { Message } from "../../src/protocol/generated";
import { ANNOUNCEMENT_BATCH_MS } from "../../src/react/announcements";
import { assistant } from "../support/awaited";
import { config } from "../support/client";

const notice =
  "Conversation switched. Your earlier input stays in the previous conversation.";
const clients: WaypointClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.dispose();
});

type SendStage = "before" | "transport";
function make(id: string, held = false, holdSend?: SendStage) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let sendStage: SendStage | undefined;
  let sent = false;
  let messages: Message[] = [];
  const base = config({ conversationId: id });
  const client = createWaypointClient({
    ...base,
    beforeSend: async () => {
      sendStage = "before";
      if (holdSend === "before") await gate;
    },
    transport: {
      ...base.transport,
      read: async (conversationId) => {
        if (held) await gate;
        return {
          protocol: "1.0",
          id: conversationId,
          title: conversationId,
          messages,
        };
      },
      send: async (reply) => {
        sendStage = "transport";
        if (holdSend === "transport") await gate;
        sent = true;
        return { id: reply.clientReplyId };
      },
    },
  });
  clients.push(client);
  return {
    client,
    release,
    sendStage: () => sendStage,
    sent: () => sent,
    receiveReply: async () => {
      messages = [assistant("reply", "Reply retained", "completed")];
      await act(async () => {
        await client.refresh();
      });
    },
  };
}

const settle = (ms = 50) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

for (const [skinName, skin] of [
  ["neutral", {}],
  ["antd", antdSkin],
] as const)
  for (const strict of [false, true])
    for (const inherited of [false, true])
      describe(`${skinName}, StrictMode=${strict}, inherited=${inherited}`, () => {
        async function show(locale = "en", first = make("first")) {
          await first.client.ready;
          const tree = (client: WaypointClient) => {
            const chat = inherited ? (
              <WaypointProvider client={client} {...skin} locale={locale}>
                <WaypointChat />
              </WaypointProvider>
            ) : (
              <WaypointChat client={client} {...skin} locale={locale} />
            );
            const content =
              skinName === "antd" ? (
                <ConfigProvider theme={{ token: { colorBorder: "#767676" } }}>
                  {chat}
                </ConfigProvider>
              ) : (
                chat
              );
            return strict ? <StrictMode>{content}</StrictMode> : content;
          };
          const view = render(tree(first.client));
          const region = view.container.querySelector("[data-announcements]")!;
          const emissions: string[] = [];
          const observer = new MutationObserver(() => {
            const text = region.textContent;
            if (text) emissions.push(text);
          });
          observer.observe(region, {
            childList: true,
            characterData: true,
            subtree: true,
          });
          const field = view.getByRole("textbox", {
            name: locale === "en" ? "Message" : "消息",
          });
          return {
            ...first,
            view,
            region,
            field,
            emissions,
            replace: (client: WaypointClient) => view.rerender(tree(client)),
            type: (value: string) =>
              fireEvent.change(field, { target: { value } }),
          };
        }

        it("announces typed input once through the existing status without moving focus", async () => {
          const h = await show();
          h.type("Unsent words");
          h.field.focus();
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          expect(h.emissions).toEqual([notice]);
          expect(
            h.view.container.querySelectorAll("[data-announcements]"),
          ).toHaveLength(1);
          expect(h.view.container.querySelector("[data-announcements]")).toBe(
            h.region,
          );
          expect(h.region.getAttribute("role")).toBe("status");
          expect(h.field).toHaveProperty("value", "");
          expect(document.activeElement).toBe(h.field);
          expect(h.client.getSnapshot().draft).toBe("Unsent words");
          h.replace(next.client);
          await settle();
          expect(h.emissions).toEqual([notice]);
        });

        it("keeps replacements without a draft silent", async () => {
          const h = await show();
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          expect(h.emissions).toEqual([]);
        });

        it("reads the draft at replacement after the user clears it", async () => {
          const h = await show();
          h.type("Cleared words");
          h.type("");
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          expect(h.emissions).toEqual([]);
        });

        it("announces while the replacement read is held and never repeats on readiness", async () => {
          const h = await show();
          h.type("Waiting words");
          const next = make("next", true);
          h.replace(next.client);
          await settle();
          expect(next.client.getSnapshot().conversation).toBeNull();
          expect(h.emissions).toEqual([notice]);
          await act(async () => {
            next.release();
            await next.client.ready;
          });
          await settle();
          expect(h.emissions).toEqual([notice]);
        });

        it("does not announce a retired client's later draft on another replacement", async () => {
          const h = await show();
          const next = make("next");
          const last = make("last");
          await Promise.all([next.client.ready, last.client.ready]);
          h.replace(next.client);
          await act(async () => {
            await h.client.setDraft("Late old words");
          });
          h.replace(last.client);
          await settle();
          expect(h.emissions).toEqual([]);
          expect(last.client.getSnapshot().draft).toBe("");
        });

        it("cancels a superseded notice and does not revive it when its read finishes", async () => {
          const h = await show();
          h.type("Original words");
          const next = make("next", true);
          const last = make("last");
          await last.client.ready;
          h.replace(next.client);
          h.replace(last.client);
          await act(async () => {
            next.release();
            await next.client.ready;
          });
          await settle();
          expect(h.emissions).toEqual([]);
        });

        it("announces each replacement with input even when the same client returns", async () => {
          const h = await show();
          h.type("First words");
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          fireEvent.change(h.field, { target: { value: "Second words" } });
          h.replace(h.client);
          await settle();
          expect(h.emissions).toEqual([notice, notice]);
          expect(h.field).toHaveProperty("value", "First words");
          expect(next.client.getSnapshot().draft).toBe("Second words");
        });

        it("keeps whitespace-only input silent without changing the stored draft", async () => {
          const h = await show();
          h.type(" \n ");
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          expect(h.emissions).toEqual([]);
          expect(h.client.getSnapshot().draft).toBe(" \n ");
        });

        it("waits for the existing status region to stop being inert", async () => {
          const h = await show();
          h.type("Earlier words");
          h.region.setAttribute("inert", "");
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          expect(h.emissions).toEqual([]);
          h.region.removeAttribute("inert");
          await settle();
          expect(h.emissions).toEqual([notice]);
        });

        it("announces only the current replacement when a loading client also has input", async () => {
          const h = await show();
          h.type("First words");
          const next = make("next", true);
          const last = make("last");
          await last.client.ready;
          h.replace(next.client);
          fireEvent.change(h.field, { target: { value: "Loading words" } });
          h.replace(last.client);
          await settle();
          expect(h.emissions).toEqual([notice]);
          await act(async () => {
            next.release();
            await next.client.ready;
          });
          await settle();
          expect(h.emissions).toEqual([notice]);
          expect(next.client.getSnapshot().draft).toBe("Loading words");
        });

        it.each<SendStage>(["before", "transport"])(
          "announces only a retained draft when replacement happens during %s sending",
          async (stage) => {
            const h = await show("en", make("first", false, stage));
            h.type("Pending input");
            fireEvent.click(h.view.getByRole("button", { name: "Send" }));
            await waitFor(() => expect(h.sendStage()).toBe(stage));
            const draft = stage === "before" ? "Pending input" : "";
            expect(h.client.getSnapshot().draft).toBe(draft);
            expect(h.client.getSnapshot().sending).toBe(true);
            const next = make("next");
            await next.client.ready;
            h.replace(next.client);
            await settle();
            const expected = stage === "before" ? [notice] : [];
            expect(h.emissions).toEqual(expected);
            expect(h.client.getSnapshot().draft).toBe(draft);
            await act(async () => h.release());
            await waitFor(() => expect(h.sent()).toBe(true));
            await settle();
            expect(h.emissions).toEqual(expected);
            expect(next.client.getSnapshot().draft).toBe("");
          },
        );

        it("delivers an inert draft notice and a new completed reply together once", async () => {
          const h = await show();
          h.type("Retained input");
          h.region.setAttribute("inert", "");
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          await next.receiveReply();
          await waitFor(() =>
            expect(h.view.queryByText("Reply retained")).not.toBeNull(),
          );
          expect(
            next.client.getSnapshot().conversation?.messages[0],
          ).toMatchObject({
            role: "assistant",
            status: "completed",
            content: "Reply retained",
          });
          await settle(ANNOUNCEMENT_BATCH_MS + 50);
          expect(h.emissions).toEqual([]);
          h.region.removeAttribute("inert");
          await settle();
          expect(h.emissions).toEqual([
            `${notice} New reply: ⁨Reply retained⁩`,
          ]);
          await settle(ANNOUNCEMENT_BATCH_MS + 50);
          expect(h.emissions).toHaveLength(1);
        });

        it("keeps a draft present on the first mount silent", async () => {
          const first = make("first");
          await first.client.ready;
          await first.client.setDraft("Initial input");
          const h = await show("en", first);
          await settle();
          expect(h.field).toHaveProperty("value", "Initial input");
          expect(h.region.textContent).toBe("");
          expect(h.emissions).toEqual([]);
        });

        it("does not announce a draft held only by the new client", async () => {
          const h = await show();
          const next = make("next");
          await next.client.ready;
          await next.client.setDraft("New client input");
          expect(h.client.getSnapshot().draft).toBe("");
          h.replace(next.client);
          await settle();
          expect(h.field).toHaveProperty("value", "New client input");
          expect(h.emissions).toEqual([]);
        });

        it("does not announce a disposed previous client's draft", async () => {
          const h = await show();
          h.type("Disposed input");
          act(() => h.client.dispose());
          expect(h.client.getSnapshot().draft).toBe("Disposed input");
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          expect(h.emissions).toEqual([]);
        });

        it.each(["frame", "inert"])(
          "cancels a replacement disposed before %s delivery",
          async (delivery) => {
            const h = await show();
            h.type("Retained input");
            if (delivery === "inert") h.region.setAttribute("inert", "");
            const next = make("next");
            await next.client.ready;
            h.replace(next.client);
            if (delivery === "inert") await settle();
            expect(h.emissions).toEqual([]);
            act(() => next.client.dispose());
            h.region.removeAttribute("inert");
            await settle();
            expect(h.emissions).toEqual([]);
          },
        );

        it("uses the shipped Simplified Chinese notice", async () => {
          const h = await show("zh-CN");
          h.type("Earlier words");
          const next = make("next");
          await next.client.ready;
          h.replace(next.client);
          await settle();
          expect(h.emissions).toEqual(["已切换对话，之前的输入留在原对话里。"]);
        });
      });
