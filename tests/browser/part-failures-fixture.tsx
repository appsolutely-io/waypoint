// A chat that shows every part that loads on its own: actions under each
// message, cards, the file picker and, with ?writing, the controls of the
// reply being written. ?messages=n sets how many messages come before the
// card, ?page bounds the transcript so it scrolls. `fixture.end()` completes the reply, `fixture.stops()` counts the
// times it was stopped.
import { createRoot } from "react-dom/client";
import { createWaypointClient } from "../../src/core/client";
import type { Message } from "../../src/protocol/generated";
import { createTestPlatform } from "../../src/testing";
import { WaypointChat } from "../../src/react";
import "../../src/react/styles.css";

const params = new URLSearchParams(location.search);
let writing = params.has("writing");
let stops = 0;
const blocked = params.has("blocked");
let sent: Message | undefined;
const before = Number(params.get("messages") ?? 2);
const message = (id: string, content: string, extra = {}): Message => ({
  id,
  role: "assistant",
  content,
  blocks: [],
  createdAt: 1,
  status: "completed",
  ...extra,
});
const client = createWaypointClient({
  accountId: "browser",
  conversationId: "parts",
  platform: createTestPlatform(),
  attachments: { upload: async () => ({ id: "file" }) },
  transport: {
    negotiate: async () => ({
      protocol: "1.0",
      agreementId: "binding",
      capabilities: [
        "widgets",
        "reply-stop",
        ...(blocked ? ["client-message-ids"] : []),
      ],
    }),
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Parts",
      ...(blocked
        ? {
            replyStatus: "expected" as const,
            replyExpectedId: "awaited",
            replyOverdueAt: 0,
            replyOverdueFor: "awaited",
          }
        : {}),
      messages: [
        ...Array.from({ length: before }, (_, index) =>
          message(`m${index}`, `Message ${index}`),
        ),
        message("card", "Pick one", {
          blocks: [
            {
              type: "choice",
              id: "choice",
              fallback: "A choice between one and two",
              body: { mode: "single", options: ["One", "Two"] },
            },
          ],
        }),
        sent ??
          message("last", "The last reply", {
            status: writing ? "writing" : "completed",
          }),
      ],
    }),
    send: async (reply) => {
      if (reply.kind === "stop") stops++;
      if (blocked && reply.kind === "message") {
        sent = message("sent", "Question", {
          role: "user",
          clientMessageId: reply.clientMessageId,
        });
        return new Promise<{ id: string }>(() => {});
      }
      return { id: reply.clientReplyId };
    },
    subscribe: () => () => {},
  },
});
await client.ready;
const skin =
  params.get("skin") === "antd"
    ? (await import("../../src/skin-antd/index")).antdSkin
    : {};
if (blocked) {
  await client.setDraft("Question");
  await client.send();
  await client.refresh();
  await client.setDraft("Next question");
}
createRoot(document.getElementById("root")!).render(
  <WaypointChat
    client={client}
    {...skin}
    locale={params.get("locale") ?? "en"}
    layout={params.has("page") ? "page" : "panel"}
  />,
);
Object.assign(window, {
  fixture: {
    stops: () => stops,
    async end() {
      writing = false;
      await client.refresh();
    },
  },
});
