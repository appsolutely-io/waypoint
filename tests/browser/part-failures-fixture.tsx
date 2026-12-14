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
      capabilities: ["widgets", "reply-stop"],
    }),
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Parts",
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
        message("last", "The last reply", {
          status: writing ? "writing" : "completed",
        }),
      ],
    }),
    send: async (reply) => {
      if (reply.kind === "stop") stops++;
      return { id: reply.clientReplyId };
    },
    subscribe: () => () => {},
  },
});
await client.ready;
createRoot(document.getElementById("root")!).render(
  <WaypointChat
    client={client}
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
