// A partly written, overdue reply under an agreement the test can have the
// host refuse; the renewal then waits. Query parameter: skin.
import { createRoot } from "react-dom/client";
import {
  ConversationReadError,
  createWaypointClient,
  type ReplyRecoveryInput,
} from "../../src/core/client";
import type { Conversation, Message } from "../../src/protocol/generated";
import { createTestPlatform } from "../../src/testing/transport";
import { WaypointChat } from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd/index";
import "../../src/react/styles.css";

const antd = new URLSearchParams(location.search).get("skin") === "antd";
let refused = false;
let negotiations = 0;
let regenerated = 0;
let sent = 0;
const requestedRecovery = new URLSearchParams(location.search).get("recovery");
const recovery =
  requestedRecovery === "resend" || requestedRecovery === "regenerate"
    ? requestedRecovery
    : undefined;
let recovered = false;
const recoveries: { kind: ReplyRecoveryInput["kind"]; messageId: string }[] =
  [];
const client = createWaypointClient({
  accountId: "reply-stop",
  conversationId: "conversation",
  platform: createTestPlatform(),
  replies: {
    recover: async (input) => {
      recoveries.push({ kind: input.kind, messageId: input.messageId });
      recovered = true;
    },
  },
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
    read: async (id): Promise<Conversation> => {
      if (recovery) {
        const messages: Message[] = [
          {
            id: "user",
            role: "user",
            content: "Question",
            blocks: [],
            createdAt: 0,
          },
        ];
        if (recovery === "regenerate" || recovered)
          messages.push({
            id: "reply",
            role: "assistant",
            content: recovered ? "Recovered reply" : "Partial answer",
            status: recovered ? "completed" : "failed",
            blocks: [],
            createdAt: 1,
            versionIndex: recovered && recovery === "regenerate" ? 2 : 1,
            versionCount: recovered && recovery === "regenerate" ? 2 : 1,
          });
        return {
          protocol: "1.0",
          id,
          title: "Chat",
          messages,
          replyStatus: recovered ? "complete" : "failed",
          replyFailure: recovered
            ? null
            : {
                id: "failure",
                recovery: {
                  kind: recovery,
                  messageId: recovery === "regenerate" ? "reply" : "user",
                },
              },
        };
      }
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
  <>
    {recovery ? (
      <button id="keyboard-start">Start keyboard navigation</button>
    ) : null}
    <WaypointChat client={client} {...(antd && antdSkin)} />
  </>,
);
declare global {
  interface Window {
    replyStopFixture: {
      refuse(): void;
      settled(): Promise<{ regenerated: number; sent: number }>;
      recoveries(): readonly {
        kind: ReplyRecoveryInput["kind"];
        messageId: string;
      }[];
    };
  }
}
window.replyStopFixture = {
  recoveries: () => recoveries,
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
