import { StrictMode, useRef, useState } from "react";
import { pendingHandoffs, useHandoff } from "../../src/react/focus";
import { presentationRecord } from "../support/plan-presentation";
import { ModalDrawer, useDrawerFocus } from "../../src/react/chat-focus";
import {
  defaults,
  TranscriptOutline,
  type InputProps,
} from "../../src/react/ui";
import { createRoot } from "react-dom/client";
import { createPortal, flushSync } from "react-dom";
import type { DrawerProps } from "../../src/react/ui";
import {
  createWaypointClient,
  ConversationReadError,
  type TransportEvent,
} from "../../src/core/client";
import type { Conversation, Message } from "../../src/protocol/generated";
import type {
  ConversationSource,
  ConversationSummary,
} from "../../src/core/form-fill";
import { createTestPlatform } from "../../src/testing/transport";
import { antdSkin } from "../../src/skin-antd/index";
import {
  WaypointChat,
  WaypointProvider,
  ConversationRail,
} from "../../src/react/index";
import "../../src/react/markdown";
import "../../src/react/message-actions";
import "../../src/react/blocks";
import "../../src/react/styles.css";

const kind = new URLSearchParams(location.search).get("kind");
const composerMode = new URLSearchParams(location.search).get("composer");
const walkPlan = new URLSearchParams(location.search).get("surface") === "plan";
const outlineCount =
  new URLSearchParams(location.search).get("messages") === "40" ? 40 : 2;
const skin: Partial<typeof antdSkin> =
  new URLSearchParams(location.search).get("skin") === "antd" ? antdSkin : {};
let cardAnswered = false;
let cardAnswers = 0;
const intents: string[] = [];
let selectedVersion = 2;
const versionSelections: number[] = [];
let releaseNavigation: (() => void) | undefined;
type Replacement = "loaded" | "loading" | "failed";
const releases = new Map<string, () => void>();
let finishEdit: (() => void) | undefined;
let earlierReads = 0;
let recoveryStage: "writing" | "failed" | "completed" = "writing";
const recoverySequence = kind === "recovery-sequence";
let replyListener: ((event: TransportEvent) => void) | undefined;
function make(label: string, held = false, failed = false) {
  return createWaypointClient({
    accountId: label,
    conversationId: "same",
    platform: createTestPlatform(),
    versions: {
      edit: async () => {
        if (kind === "late" && label === "Earlier")
          await new Promise<void>((resolve) => {
            finishEdit = resolve;
          });
      },
      regenerate: async () => {},
      select: async ({ index }) => {
        if (kind === "version-endpoints" && label === "Earlier") {
          versionSelections.push(index);
          selectedVersion = index;
        }
      },
    },
    replies: { recover: async () => {} },
    attachments: { upload: async () => ({ id: "attachment" }) },
    transport: {
      negotiate: async () => ({
        protocol: "1.0",
        capabilities:
          kind === "confirmation" || walkPlan
            ? ["plans"]
            : kind === "reply-focus" || recoverySequence
              ? ["reply-stop"]
              : [],
        // Stop is offered only under an agreement.
        ...((kind === "reply-focus" || recoverySequence) && {
          agreementId: "binding",
        }),
      }),
      read: async (id): Promise<Conversation> => {
        if (label === "Earlier") earlierReads++;
        if (
          kind === "stale-navigation" &&
          label === "Earlier" &&
          id === "another"
        )
          await new Promise<void>((resolve) => {
            releaseNavigation = resolve;
          });
        if (held)
          await new Promise<void>((resolve) => releases.set(label, resolve));
        if (failed) throw new ConversationReadError(id, 404);
        const messages: Message[] = [
          {
            id: "user",
            role: "user",
            content: label + " message",
            blocks: [],
            createdAt: 1,
          },
          {
            id: "reply",
            role: "assistant",
            ...(recoverySequence && { status: recoveryStage }),
            ...((kind === "visit-walk" || kind === "version-endpoints") && {
              versionIndex: selectedVersion,
              versionCount: 3,
            }),
            content: "A [reference](https://example.test/).",
            createdAt: 2,
            blocks: [
              {
                id: "field",
                type: "form",
                fallback: "Form",
                answered: kind === "card-focus" && cardAnswered,
                body: {
                  fields: [{ name: "name", label: "Name", value: label }],
                },
              },
            ],
          },
        ];
        if (kind === "backlog")
          for (let index = 0; index < 45; index++)
            messages.push({
              id: `history-${index}`,
              role: "assistant",
              content: `${label} history ${index} ${"Long content ".repeat(80)}`,
              blocks: [],
              createdAt: index + 3,
            });
        if (kind === "outline")
          for (let index = messages.length; index < outlineCount; index++)
            messages.push({
              id: `history-${index}`,
              role: "assistant",
              content: `${label} history ${index + 1}`,
              blocks: [],
              createdAt: index + 1,
            });
        return {
          protocol: "1.0",
          id,
          title: label + " conversation",
          ...(recoverySequence && {
            replyStatus:
              recoveryStage === "failed"
                ? "failed"
                : recoveryStage === "completed"
                  ? "complete"
                  : undefined,
            replyFailure:
              recoveryStage === "failed"
                ? {
                    id: "failure",
                    forMessageId: "reply",
                    recovery: { kind: "regenerate", messageId: "reply" },
                  }
                : null,
          }),
          messages:
            (kind === "navigation" && id !== "same") ||
            (kind === "empty-replacement" && label !== "Earlier")
              ? []
              : messages,
        };
      },
      send: async (reply) => {
        intents.push(reply.kind === "confirm" ? reply.planId : reply.kind);
        if (kind === "card-focus") {
          cardAnswered = true;
          cardAnswers++;
        }
        return { id: reply.clientReplyId };
      },
      subscribe: (_id, on) => {
        if ((kind === "reply-focus" || recoverySequence) && label === "Earlier")
          replyListener = on;
        return () => {};
      },
    },
  });
}
const first = make("Earlier");
const loaded = make("Current");
const loading = make("Waiting", true);
const failed = make("Unavailable", true, true);
await Promise.all([first.ready, loaded.ready]);
const clients = { loaded, loading, failed };
const confirmation = presentationRecord();
confirmation.id = "open-record";
confirmation.plan.id = confirmation.id;
confirmation.confirmation!.planId = confirmation.id;
confirmation.confirmation!.conversationId = "same";
if (kind === "confirmation" || walkPlan) first.setPlan(confirmation);
if (walkPlan) loaded.setPlan(confirmation);
function rows(label: string): ConversationSummary[] {
  return [
    {
      id: "same",
      title: label + " first",
      subject: {
        key: label,
        resource: "items",
        label: label + " topic",
        state: "bound",
        route: "/",
      },
    },
    { id: "another", title: label + " second" },
  ];
}
const oldRows = rows("Earlier");
const currentRows = rows("Current");
if (kind === "nearest") currentRows[0]!.subject!.route = "";
if (kind === "reordered") currentRows.reverse();
const create = async (): Promise<Conversation> => {
  throw new Error("Creation unavailable");
};
const oldSource: ConversationSource = {
  list: async () => {
    if (kind === "visit-walk") throw new Error("List unavailable");
    return oldRows;
  },
  create,
};
const newSource: ConversationSource = { list: async () => currentRows, create };
let releaseSource: (() => void) | undefined;
const waitingSource: ConversationSource = {
  create,
  list: () =>
    new Promise<ConversationSummary[]>((resolve) => {
      releaseSource = () => resolve(currentRows);
    }),
};
const failedSource: ConversationSource = {
  create,
  list: async () => {
    throw new Error("List unavailable");
  },
};
let outlineBroken = true;
function OutlineInput(props: InputProps) {
  if (outlineBroken && props.type === "search")
    throw new Error("Outline field unavailable");
  return <defaults.input {...props} />;
}
function PortalDrawer(props: DrawerProps) {
  return createPortal(<defaults.drawer {...props} />, document.body);
}
function DialogWidget() {
  const [open, setOpen] = useState(false);
  const focus = useDrawerFocus("details");
  return (
    <>
      <button onClick={() => setOpen(true)}>Open details</button>
      <ModalDrawer
        as={kind === "portal" ? PortalDrawer : defaults.drawer}
        open={open}
        label="Details"
        onClose={() => setOpen(false)}
        {...focus}
      >
        <button>Dialog action</button>
      </ModalDrawer>
    </>
  );
}
let changeHandoff: (state: "removed" | "target") => void;
let showHandoff: (shown: ReturnType<typeof Boolean>) => void;
function WaitingRegion() {
  const [state, setState] = useState("initial");
  const target = useRef<HTMLButtonElement>(null);
  const handoff = useHandoff(() => [target.current]);
  changeHandoff = (next) => flushSync(() => setState(next));
  return (
    <div onFocus={handoff}>
      {state === "initial" ? <button>Temporary control</button> : null}
      {state === "target" ? <button ref={target}>Later target</button> : null}
    </div>
  );
}
let atomicSnapshot: ReturnType<typeof first.getSnapshot> | undefined;
const atomicListeners = new Set<() => void>();
const visitClient = {
  ...first,
  getSnapshot: () => atomicSnapshot ?? first.getSnapshot(),
  subscribe: (listener: () => void) => {
    atomicListeners.add(listener);
    const stop = first.subscribe(listener);
    return () => {
      atomicListeners.delete(listener);
      stop();
    };
  },
};
let restoreClient: () => void;
let swap: (state: Replacement) => void;
let swapSource: (state: Replacement) => void;
function App() {
  const [client, setClient] = useState(
    kind === "visit-walk" ? visitClient : first,
  );
  const [source, setSource] = useState(oldSource);
  const [handoffShown, setHandoffShown] = useState(true);
  showHandoff = (shown) => flushSync(() => setHandoffShown(shown));
  restoreClient = () => flushSync(() => setClient(first));
  swap = (state) => flushSync(() => setClient(clients[state]));
  swapSource = (state) =>
    flushSync(() =>
      setSource(
        state === "loaded"
          ? newSource
          : state === "loading"
            ? waitingSource
            : failedSource,
      ),
    );
  const left = (
    <div
      data-testid="left"
      style={{
        width: kind === "drawer" ? 350 : kind === "outline" ? "100%" : 900,
      }}
    >
      {kind === "outline-initial" ? (
        <WaypointProvider client={client}>
          <TranscriptOutline
            messages={[]}
            excerpts={[]}
            anchor={(id) => id}
            open
            onToggle={() => {}}
            onNavigate={() => {}}
            query=""
            onQuery={() => {}}
            owner="initial"
            visibilityUnknown={false}
            markdownPending={false}
            visibleOf={() => ""}
            requestMarkdown={() => {}}
          />
        </WaypointProvider>
      ) : kind === "standalone" ? (
        <WaypointProvider client={client}>
          <ConversationRail conversations={[]} source={source} />
        </WaypointProvider>
      ) : (
        <WaypointChat
          {...skin}
          client={client}
          shortcuts={
            new URLSearchParams(location.search).has("modSend")
              ? { send: "Mod+Enter" }
              : undefined
          }
          primitives={
            kind === "outline-throws"
              ? { input: OutlineInput }
              : skin.primitives
          }
          colorScheme={
            new URLSearchParams(location.search).get("scheme") === "dark"
              ? "dark"
              : "light"
          }
          widgets={
            kind === "dialog" || kind === "portal"
              ? [{ type: "form", render: DialogWidget }]
              : undefined
          }
          slots={
            kind === "no-composer" || composerMode === "absent"
              ? { composer: () => null }
              : composerMode === "hidden"
                ? { composer: ({ children }) => <div hidden>{children}</div> }
                : composerMode === "disabled"
                  ? {
                      composer: ({ children }) => (
                        <fieldset disabled>{children}</fieldset>
                      ),
                    }
                  : undefined
          }
          conversationSource={kind === "visit-walk" ? source : undefined}
          conversations={client === first ? oldRows : currentRows}
        />
      )}
      <button data-testid="after-list">After list</button>
      {kind === "waiting" && handoffShown ? <WaitingRegion /> : null}
    </div>
  );
  return (
    <>
      <button data-testid="outside">Outside</button>
      {kind === "nested" ? <WaypointChat client={loaded} quota={left} /> : left}
      {kind === "dual" ? (
        <div data-testid="right">
          <WaypointChat client={first} conversations={oldRows} />
        </div>
      ) : null}
    </>
  );
}
const host = document.getElementById("root")!;
const mount = kind === "shadow" ? host.attachShadow({ mode: "open" }) : host;
const root = createRoot(mount);
root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
declare global {
  interface Window {
    replacementFixture: {
      restore(): void;
      releaseNavigation(): void;
      swap(state: Replacement): void;
      source(state: Replacement): void;
      release(): Promise<void>;
      editPending(): ReturnType<typeof Boolean>;
      finishEdit(): void;
      readCount(): number;
      cardAnswers(): number;
      versionSelections(): readonly number[];
      recovery(stage: "failed" | "completed"): Promise<void>;
      startReply(): void;
      atomicVisit(): void;
      revisit(): Promise<unknown>;
      switchConversation(): Promise<unknown>;
      replacePlan(): void;
      planKeys(): { draft: string; intents: string[] };
      removeConfirmation(): void;
      handoff(state: "removed" | "target" | "unmounted"): void;
      pending(): number;
      unmount(): void;
      repairOutline(): void;
    };
  }
}
window.replacementFixture = {
  restore: () => restoreClient(),
  releaseNavigation: () => releaseNavigation?.(),
  swap: (state) => swap(state),
  source: (state) => swapSource(state),
  editPending: () => finishEdit !== undefined,
  finishEdit: () => finishEdit?.(),
  readCount: () => earlierReads,
  cardAnswers: () => cardAnswers,
  versionSelections: () => versionSelections,
  async release() {
    for (const release of releases.values()) release();
    releases.clear();
    releaseSource?.();
    await Promise.all([loading.ready, failed.ready]);
  },
  async recovery(stage) {
    recoveryStage = stage;
    await first.refresh();
  },
  startReply: () => {
    if (!replyListener) throw new Error("Reply stream is not subscribed");
    replyListener({
      type: "frame",
      frame: {
        protocol: "1.0",
        sequence: 1,
        type: "message.start",
        messageId: "stream",
        role: "assistant",
      },
    });
  },
  atomicVisit: () => {
    const shown = visitClient.getSnapshot();
    atomicSnapshot = {
      ...shown,
      pendingRestoration: {
        ...shown.pendingRestoration,
        ids: shown.pendingRestoration?.ids ?? [],
        visit: (shown.pendingRestoration?.visit ?? 0) + 1,
      },
    };
    flushSync(() => {
      for (const notify of atomicListeners) notify();
    });
  },
  revisit: () => first.switchConversation("same"),
  switchConversation: () => first.switchConversation("another"),
  planKeys: () => ({ draft: first.getSnapshot().draft, intents }),
  replacePlan() {
    const next = structuredClone(confirmation);
    next.id = next.plan.id = next.confirmation!.planId = "another-plan";
    next.confirmation!.token = "another-review";
    next.confirmation!.actionLabel = "Apply replacement";
    first.setPlan(next);
  },
  removeConfirmation: () =>
    first.setPlan({ ...confirmation, confirmation: undefined }),
  handoff: (state) =>
    state === "unmounted" ? showHandoff(false) : changeHandoff(state),
  pending: () => pendingHandoffs(document),
  unmount: () => root.unmount(),
  repairOutline: () => {
    outlineBroken = false;
  },
};
