// A chat whose messages have set heights, for the transcript's position in
// a real browser. A message's content is "<height>" or "<height>:nested"
// (a nested scrollable region); the page exposes `fixture.show(contents,
// ids?)`, ids defaulting to m1, m2, … by position.
//
// send=1: a conversation with one earlier reply, whose host answers with
// client-message-ids. `fixture.send(text)` sends; the host holds the send
// and the read after it until `fixture.releaseSend()` and
// `fixture.releaseRead()`, stores the sent message with its id (or, given
// `fixture.releaseSend(problem)`, refuses it with that problem), and
// `fixture.frame(frame)` streams a frame. `fixture.report(fields)` adds
// conversation fields (a replyStatus, say) to every read and reads again.
// stored=<text>&status=<replyStatus>: the host already holds a message
// with that text, sent before this visit, and reads report that status.
import { createRoot } from "react-dom/client";
import { createRef } from "react";
import {
  ConversationReadError,
  createWaypointClient,
  type Conversation,
  type ConversationPage,
  type ConversationPageInput,
  type Frame,
  type Message,
  type TransportEvent,
} from "../../src/index";
import {
  WaypointChat,
  type WaypointChatHandle,
  type MessageNavigationOptions,
} from "../../src/react/index";
import { createTestPlatform } from "../../src/testing/transport";
import { antdSkin } from "../../src/skin-antd/index";
import "../../src/react/styles.css";

const params = new URLSearchParams(location.search);
const PAGE_SIZE: number = Number(params.get("pageSize") ?? 5);
const pageSnapshots = new Map<string, Conversation>();
let releasePage: (() => void) | undefined;
const sending = params.has("send");
let contents: string[] = sending
  ? ["Earlier reply"]
  : Array.from({ length: Number(params.get("rows") ?? 10) }, (_, index) =>
      params.has("unequal") ? String(70 + ((index * 73) % 180)) : "100",
    );
// What a send=1 host has stored of the messages it was sent.
const sent: Message[] = params.has("stored")
  ? [
      {
        id: "u-stored",
        role: "user",
        content: params.get("stored")!,
        createdAt: 100,
        blocks: [],
        clientMessageId: "before-this-visit",
      },
    ]
  : [];
let releaseSend: ((problem?: unknown) => void) | undefined;
let releaseRead: (() => void) | undefined;
let holdRead = false;
let listener: (event: TransportEvent) => void = () => {};
let sequence = 0;
let ids: string[] | undefined;
let reported: Partial<Conversation> = params.has("status")
  ? { replyStatus: params.get("status") as Conversation["replyStatus"] }
  : {};
// last=<status>: the last reply's status (writing, completed, stopped,
// failed); every other reply is completed.
const lastStatus = params.get("last");
const conversation = (): Conversation => ({
  protocol: "1.0",
  id: "transcript",
  title: "Transcript",
  messages: [
    ...contents.map((content, index): Message => ({
      id: ids?.[index] ?? `m${index + 1}`,
      role: "assistant",
      content,
      createdAt: index,
      blocks: [],
      status:
        lastStatus && index === contents.length - 1
          ? (lastStatus as Message["status"])
          : "completed",
    })),
    ...sent,
  ],
  ...reported,
});
let readFailure: ConversationReadError | undefined;
let failedReads = 0;
let failedRenewals = 0;
const client = createWaypointClient({
  accountId: "transcript-account",
  conversationId: "transcript",
  platform: createTestPlatform(),
  transport: {
    negotiate: async () => {
      if (readFailure?.problem?.code === "agreement-expired") {
        failedRenewals++;
        throw { code: "sign-in" };
      }
      return {
        protocol: "1.0",
        capabilities: sending ? ["client-message-ids"] : [],
        ...(params.has("bound") && { agreementId: "bound" }),
      };
    },
    read: async () => {
      if (readFailure) {
        failedReads++;
        throw readFailure;
      }
      if (holdRead) {
        holdRead = false;
        await new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
      }
      return conversation();
    },
    ...(params.has("paged")
      ? {
          readPage: async (
            _id: string,
            input: ConversationPageInput,
          ): Promise<ConversationPage> => {
            const current = conversation();
            const currentId = JSON.stringify(current.messages);
            pageSnapshots.set(currentId, current);
            const snapshotId = input.snapshotId ?? currentId;
            const snapshot = pageSnapshots.get(snapshotId);
            if (!snapshot) return { stale: true };
            let end = snapshot.messages.length;
            if (input.cursor) {
              if (!/^before:(0|[1-9]\d*)$/.test(input.cursor))
                return { stale: true };
              end = Number(input.cursor.slice("before:".length));
              if (!Number.isSafeInteger(end) || end > snapshot.messages.length)
                return { stale: true };
            } else if (input.aroundMessageId) {
              const index = snapshot.messages.findIndex(
                (message) => message.id === input.aroundMessageId,
              );
              if (index < 0) return { stale: true };
              end = Math.min(
                snapshot.messages.length,
                (Math.floor(index / PAGE_SIZE) + 1) * PAGE_SIZE,
              );
            }
            if (input.cursor && params.has("holdPages"))
              await new Promise<void>((resolve) => {
                releasePage = resolve;
              });
            const start = Math.max(0, end - PAGE_SIZE);
            return {
              conversation: {
                ...snapshot,
                messages: snapshot.messages.slice(start, end),
              },
              snapshotId,
              olderCursor: start ? `before:${start}` : null,
              heldClientMessageIds: [],
              outline: snapshot.messages.map((message) => ({
                id: message.id,
                role: message.role,
                revision: JSON.stringify(message),
                text: message.content,
              })),
            };
          },
        }
      : {}),
    subscribe: (_id: string, value: (event: TransportEvent) => void) => {
      listener = value;
      return () => {};
    },
    send: async (reply: {
      kind: string;
      content?: string;
      clientMessageId?: string;
    }) => {
      if (!sending || reply.kind !== "message") throw new Error("Not used");
      holdRead = true;
      const problem = await new Promise<unknown>((resolve) => {
        releaseSend = resolve;
      });
      if (problem !== undefined) {
        holdRead = false;
        throw problem;
      }
      sent.push({
        id: `u${sent.length + 1}`,
        role: "user",
        content: reply.content ?? "",
        createdAt: 100 + sent.length,
        blocks: [],
        clientMessageId: reply.clientMessageId,
      });
      return { id: `reply-${sent.length}` };
    },
  } as never,
});
await client.ready;
function Sized({ text }: { text: string }) {
  const [height, nested] = text.split(":");
  return nested ? (
    <div
      data-nested=""
      style={{ height: Number(height), overflow: "auto", margin: 0 }}
    >
      <div style={{ height: Number(height) * 4 }}>nested</div>
    </div>
  ) : (
    <div data-sized="" style={{ height: Number(height), margin: 0 }}>
      {params.has("navigation") ? (
        <button
          data-message-control=""
          style={{ marginBlockStart: Math.max(0, Number(height) - 30) }}
        >
          Read details
        </button>
      ) : null}
    </div>
  );
}
const skin = params.get("skin");
const scheme = params.get("scheme") === "dark" ? "dark" : "light";
const pageLayout = params.get("layout") === "page";
const chat = createRef<WaypointChatHandle>();
const navigate = async (
  messageId: string,
  options?: MessageNavigationOptions,
) => {
  const result = await chat.current!.navigateToMessage(
    { version: 1, conversationId: "transcript", messageId },
    options,
  );
  const output =
    document.querySelector<HTMLOutputElement>("#navigation-result");
  if (output) output.value = JSON.stringify(result);
  return result;
};
createRoot(document.getElementById("root")!).render(
  <>
    {params.has("navigation") ? (
      <div>
        <input aria-label="Host field" />
        <button
          id="host-navigation"
          onClick={() => void navigate("m2", { focus: "message" })}
        >
          Show message
        </button>
        <output id="navigation-result" />
      </div>
    ) : null}
    <WaypointChat
      ref={chat}
      client={client}
      renderers={params.has("prose") ? undefined : { markdown: Sized }}
      layout={pageLayout ? "page" : "panel"}
      dir={params.get("dir") === "rtl" ? "rtl" : "ltr"}
      colorScheme={scheme}
      // indicator=none: a host slot that removes the writing marker.
      slots={
        params.get("indicator") === "none"
          ? { writingIndicator: () => null }
          : undefined
      }
      // waypoint's own tokens on the antd skin (a theme prop wins over the
      // host's antd theme), unless the page asks for the host's (host=1).
      {...(skin === "antd"
        ? { ...antdSkin, ...(params.get("host") ? {} : { theme: {} }) }
        : {})}
    />
  </>,
);
Object.assign(window, {
  fixture: {
    navigate,
    loadOlder: () => client.loadOlder(),
    releasePages() {
      releasePage?.();
      releasePage = undefined;
    },
    async send(text: string) {
      await client.setDraft(text);
      void client.send();
    },
    releaseSend(problem?: unknown) {
      releaseSend?.(problem);
      releaseSend = undefined;
    },
    releaseRead() {
      releaseRead?.();
      releaseRead = undefined;
    },
    expireAgreement() {
      readFailure = new ConversationReadError(
        client.getSnapshot().conversationId,
        409,
        { protocol: "1.0", code: "agreement-expired", id: "agreement" },
      );
      listener({ type: "status", status: "reconnecting" });
    },
    signedIn() {
      readFailure = undefined;
    },
    failRetry(status: number) {
      readFailure = new ConversationReadError(
        client.getSnapshot().conversationId,
        status,
      );
      client.report({ code: "unavailable", id: "conversation-read" });
    },
    failedReads: () => failedReads,
    failedRenewals: () => failedRenewals,
    held: () => ({ send: !!releaseSend, read: !!releaseRead }),
    frame(value: Record<string, unknown>) {
      listener({
        type: "frame",
        frame: { protocol: "1.0", sequence: ++sequence, ...value } as Frame,
      });
    },
    async report(fields: Partial<Conversation>) {
      reported = fields;
      await client.refresh();
    },
    async show(next: string[], nextIds?: string[]) {
      contents = next;
      ids = nextIds;
      await client.refresh();
    },
  },
});
