// A partly written, overdue reply under an agreement the test can have the
// host refuse; the renewal then waits. Query parameter: skin.
import { createRoot } from "react-dom/client";
import {
  ConversationReadError,
  createWaypointClient,
} from "../../src/core/client";
import { createTestPlatform } from "../../src/testing/transport";
import { WaypointChat } from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd/index";
import "../../src/react/styles.css";

const antd = new URLSearchParams(location.search).get("skin") === "antd";
let refused = false;
let negotiations = 0;
let regenerated = 0;
let sent = 0;
const client = createWaypointClient({
  accountId: "reply-stop",
  conversationId: "conversation",
  platform: createTestPlatform(),
  versions: {
    regenerate: async () => {
      regenerated++;
    },
    edit: async () => {},
    select: async () => {},
  },
  transport: {
    negotiate: async () => {
      if (negotiations++) await new Promise<never>(() => {});
      return {
        protocol: "1.0",
        capabilities: ["reply-stop", "message-versions"],
        agreementId: "binding",
      };
    },
    read: async (id) => {
      if (refused)
        throw new ConversationReadError(id, 409, {
          code: "agreement-expired",
          id: "agreement",
        });
      return {
        protocol: "1.0",
        id,
        title: "Chat",
        replyOverdueAt: 50,
        replyOverdueFor: "reply",
        replyOverdueVersion: 1,
        messages: [
          { id: "user", role: "user", content: "Hi", blocks: [], createdAt: 0 },
          {
            id: "reply",
            role: "assistant",
            content: "Partial",
            blocks: [],
            createdAt: 1,
            status: "writing",
            versionIndex: 1,
          },
        ],
      };
    },
    send: async (reply) => {
      sent++;
      return { id: reply.clientReplyId };
    },
    subscribe: () => () => {},
  },
});
await client.ready;
createRoot(document.getElementById("root")!).render(
  <WaypointChat client={client} {...(antd && antdSkin)} />,
);
declare global {
  interface Window {
    replyStopFixture: {
      refuse(): void;
      settled(): Promise<{ regenerated: number; sent: number }>;
    };
  }
}
window.replyStopFixture = {
  refuse() {
    refused = true;
    void client.refresh();
  },
  // What was asked for, once the code every request waits for has run.
  async settled() {
    await import("../../src/core/on-demand");
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { regenerated, sent };
  },
};
