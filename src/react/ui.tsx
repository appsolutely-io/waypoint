import {
  Context,
  context,
  useDrawerCloseLabel,
  useProvider,
  replyInFlight,
} from "./provider-context";
export { context, useColorScheme } from "./provider-context";
export { useRefresh } from "./ui-parts";
import {
  ActionButton,
  useRefresh,
  LoadFailure,
  ChunkFailure,
  Part,
} from "./ui-parts";
import { DIALOG_SELECTOR, MODAL_SELECTOR } from "./dialog-selectors";
import type { ConfirmationRecord, Step } from "../protocol/generated";
import { ConversationRail } from "./conversation-rail";
import type {
  ConversationSource,
  ConversationSummary,
} from "../core/form-fill";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useId,
  useSyncExternalStore,
  Component,
  type ReactNode,
  type ComponentType,
  type CSSProperties,
  type Ref,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type {
  Block,
  Flow,
  Message,
  MessageAttachment,
  Problem,
  ReplyFailure,
  PlanRecord,
  Reply,
} from "../protocol/generated";
import { excerpt } from "./excerpt";
import { ExcerptCache, ShownCache } from "./excerpt-cache";
import { useTranscriptPosition } from "./transcript";
import {
  useMessageNavigation,
  type WaypointChatHandle,
  type NavigationEffects,
} from "./navigation";
import { useClockDeadline } from "./clock";
import { createRetryWait } from "../core/retry-wait";
import { production } from "./production";
import {
  ariaKeyShortcuts,
  matchesShortcut,
  parseShortcut,
  shortcutHint,
  shortcutPlatform,
  type ShortcutPlatform,
  type Shortcut,
} from "./shortcut-keys";
import { useTranscriptWindow } from "./windowing";
import {
  AnnouncementContext,
  createAnnouncementStates,
  stopAnnouncements,
  useAnnouncements,
  useHeldWhileInert,
} from "./announcements";
import { createPopupGenerations, PopupGenerations } from "./form-generation";
import { confirmationOf } from "../core/confirmation";
import { flowTabId } from "../core/flow-tabs";
import { appendComposerText } from "../core/composer-text";
import { messageEdits } from "./message-edits";
import type {
  ReplyState,
  ReplyFailureRecord,
  WaypointClient,
  AttachmentUpload,
  AwaitedReply,
  PendingAttachment,
  PendingSend,
} from "../core/client";
import type { Capability } from "../protocol/index";
import {
  attachmentWellFormed,
  isStoreFailure,
  MAX_ATTACHMENTS,
} from "../core/attachment-shape";
import {
  ChatFocusContext,
  focusFor,
  ownsShortcut,
  ModalDrawer,
  useChatFocus,
  ownerKey,
  useChatFocusRoot,
  useDrawerFocus,
  useRetiredOnSwitch,
} from "./chat-focus";
import {
  composedContains,
  deepActiveElement,
  deepTarget,
  FOCUSABLE,
  focusable,
  moveFocus,
  retireOrigin,
  useHandoff,
} from "./focus";
import {
  lightTheme,
  darkTheme,
  themeProperties,
  type ResolvedTheme,
  type Theme,
} from "../tokens/index";
import {
  catalogueFor,
  createFormatter,
  type FormatMessage,
  type MessageKey,
} from "./i18n";
import { isSafeUrl } from "./urls";
import { usePlanView, type KeepSheet } from "./recovery";
import {
  PeriodContext,
  type Period,
  clientOf,
  shallowEqual,
  useOwnedState,
  useOwnedValue,
  isReplaced,
  usePeriod,
  useWaypointMessage,
  useWaypointSelector,
  useWaypointSnapshot,
} from "./headless";
import { cardReplyId, useBlockReply } from "./block-reply";
import type { PlanLabels } from "./step-name";
export type { PlanLabels } from "./step-name";
export {
  clientOf,
  useWaypointSnapshot,
  useWaypointSelector,
  useWaypointMessage,
};
import type { ActionEntry, ActionId, PlanView, StepStatus } from "./plan-view";
import type { BlockSummary } from "./plan-view";
import type { MarkdownImagePolicy } from "./image-policy";
import { normalizeSender } from "../core/message-sender";
import { SenderAvatar, senderName } from "./sender";
export type { MarkdownImagePolicy } from "./image-policy";
type MarkdownModule = typeof import("./markdown");
import {
  failedAgain,
  lazyChunk,
  notLoaded,
  retryingLoad,
  useChunk,
  type Chunk,
  type ChunkLoad,
} from "./chunks";
import {
  pendingProblem,
  visibleProblem,
  replyRowView,
  type HostBusyStopControl,
  problemAction,
  problemView,
} from "./problem-view";
import { conversationTail } from "../core/reply-recovery";
import { isPlanNotice } from "../core/plan-notice";
// The stock renderer's chunk, shared by every message: loaded once on first
// use, and tried again after a failure when a message body next asks or a
// Retry is pressed.
const markdownChunk = lazyChunk(() => import("./markdown"));
// What the messages of one chat could not show: the bodies whose stock
// rendering failed, and the parts whose code did not load. The chat says so
// once, with one Retry; each body shows its stored text as written until it
// renders.
const RenderFailures = createContext<{
  report(id: string, failed: boolean): void;
  lose(chunk: Chunk<unknown>): void;
  retry: number;
} | null>(null);
// The message a body belongs to, so a chat can tell which messages show
// nothing.
const BodyOf = createContext<string | undefined>(undefined);
// Whether the block is part of a reply still being written.
const InWrittenReply = createContext(false);
// Keeps the parse of the message body below it, for that message's version.
const ParseOf = createContext<
  ((parse: () => ReactNode) => ReactNode) | undefined
>(undefined);
function ReportFailure({ id }: { id: string }) {
  const failures = useContext(RenderFailures);
  useEffect(() => {
    failures?.report(id, true);
    return () => failures?.report(id, false);
  }, [failures, id]);
  return null;
}
/** Tells the chat around it, returned, that a part's code did not load. */
function useLost(
  chunk: Chunk<unknown>,
  load: ChunkLoad<unknown>,
  needed = true,
) {
  const failures = useContext(RenderFailures);
  const lost = needed && notLoaded(load);
  useEffect(() => {
    if (lost) failures?.lose(chunk);
  }, [failures, chunk, lost]);
  return failures;
}
// An id for an element of this component, usable in id references.
const useDomId = (name: string) =>
  `wp${useId().replace(/[^\w-]/g, "")}-${name}`;
// The recovery panel: loaded when a protected plan is shown, and asked for
// again by a Retry after a failure.
const recoveryChunk = lazyChunk(() => import("./recovery-panel"));
const confirmationChunk = lazyChunk(() => import("./confirmation-view"));
// The interactive and structured transcript blocks and the plan's steps,
// loaded when the first is shown (most chats never show one), and asked
// for again by a Retry after a failure.
const blocksChunk = lazyChunk(() => import("./blocks"));
// The controls of the reply being written, loaded when one is first shown.
const replyControlsChunk = lazyChunk(() => import("./reply-controls"));
function ReplyControls(props: {
  client: WaypointClient;
  row: ReplyState;
  expectedReplyStop?: HostBusyStopControl;
  shownInFeed?: boolean;
  busyId?: string;
}) {
  const active =
    props.row !== "none" || props.client.getSnapshot().toolSteps.length > 0;
  const [requested, setRequested] = useState(active);
  const load = useChunk(replyControlsChunk);
  useEffect(() => {
    if (active) {
      setRequested(true);
      replyControlsChunk.request();
    }
  }, [active]);
  const focus = useContext(ChatFocusContext);
  return (
    <PartInPlace
      chunk={replyControlsChunk}
      load={load}
      quiet={!active}
      message="chat.replyControlsUnavailable"
      // Beside Stop, not on it: a second press must not stop the reply.
      targets={(box) => {
        const group = box.querySelector("[data-reply-recovery]");
        return [group?.querySelector("button") && group, focus?.composer()];
      }}
    >
      {requested && load.status === "ready" ? (
        <load.module.ReplyControls
          key={ownerKey(props.client, "")}
          {...props}
        />
      ) : null}
    </PartInPlace>
  );
}
// The default actions under each message, loaded with the first one.
const messageActionsChunk = lazyChunk(() => import("./message-actions"));
function MessageActions(props: { client: WaypointClient; message: Message }) {
  const load = useChunk(messageActionsChunk);
  useEffect(() => messageActionsChunk.request(), []);
  useLost(messageActionsChunk, load);
  return load.status === "ready" ? (
    <load.module.MessageActions {...props} />
  ) : null;
}
// The composer's file picker, loaded when a client that can attach files
// shows its composer.
const composerAttachmentsChunk = lazyChunk(
  () => import("./composer-attachments"),
);
function ComposerAttachments(props: {
  client: WaypointClient;
  files: readonly AttachmentUpload[];
  onFiles(
    update: (files: readonly AttachmentUpload[]) => readonly AttachmentUpload[],
  ): void;
  onReading?(busy: boolean, conversation?: string): void;
  disabled?: boolean;
  pickDisabled?: boolean;
  /** The ids the pick button's description names. */
  describedBy: string;
  /** The id the picker's status region carries. */
  statusId: string;
  /** The id the picker's reason is carried by. */
  reasonId: string;
  /** Why the picker cannot be used, in words. */
  reason?: string;
  /** Whether the host does not take a message of files alone. */
  needsText?: boolean;

  reset?: number;
}) {
  const load = useChunk(composerAttachmentsChunk);
  useEffect(() => composerAttachmentsChunk.request(), []);
  const focus = useContext(ChatFocusContext);
  return (
    <PartInPlace
      chunk={composerAttachmentsChunk}
      load={load}
      message="chat.filePickerUnavailable"
      targets={(box) => [box.querySelector("button"), focus?.composer()]}
    >
      {load.status === "ready" ? (
        <load.module.ComposerAttachments {...props} />
      ) : null}
    </PartInPlace>
  );
}
// The saved requests' panel and parameter drawer, loaded with the tabs.
const flowsChunk = lazyChunk(() => import("./flows-panel"));
function useBlocks() {
  const load = useChunk(blocksChunk);
  useEffect(() => blocksChunk.request(), []);
  return load;
}
// What an answered card says, from the blocks chunk.
function Answered({ block }: { block: Block }) {
  const blocks = useBlocks();
  useLost(blocksChunk, blocks);
  return blocks.status === "ready" ? (
    <blocks.module.Answered block={block} />
  ) : null;
}
// A block from the blocks chunk; its own fallback text if that cannot load.
function ChunkBlock(props: WidgetProps) {
  const { format: t } = context();
  const blocks = useBlocks();
  const inChat = useLost(blocksChunk, blocks);
  const fallback = <p data-wp-owned="">{props.block.fallback}</p>;
  const shown =
    blocks.status === "ready" ? (
      <RenderBoundary resetKey={props.block.id} fallback={fallback}>
        <blocks.module.default {...props} />
      </RenderBoundary>
    ) : notLoaded(blocks) ? (
      fallback
    ) : (
      <p data-wp-owned="">{t("chat.messageLoading")}</p>
    );
  // Outside a chat there is no notice: the card says it itself.
  return inChat ? (
    shown
  ) : (
    <PartInPlace
      chunk={blocksChunk}
      load={blocks}
      targets={(box) => [box.querySelector(FOCUSABLE)]}
    >
      {shown}
    </PartInPlace>
  );
}
export type PartName =
  | "bubble"
  | "composer"
  | "transcript"
  | "replyRow"
  | "stepRow"
  | "planNode"
  | "widgetFrame"
  | "confirmBar"
  | "confirmation"
  | "topBar"
  | "rail"
  | "flowTabs"
  | "quotaStrip"
  | "failedSendControls"
  | "emptyState"
  | "messageActions"
  | "extraPanels"
  | "actionBar"
  | "stepUpPrompt"
  | "fieldAdornment"
  | "recoveryPanel"
  | "stepStatusRow"
  | "recoveryActions"
  | "writingIndicator";
/** A file a message carries, as a part sees it. */
export type PartAttachment = PendingAttachment & Pick<MessageAttachment, "url">;
/** A message as a bubble or its actions see it. */
export interface PartMessage {
  id: string;
  role: Message["role"];
  sender?: Message["sender"];
  status?: Message["status"];
  versionIndex?: number;
  versionCount?: number;
  attachments?: readonly PartAttachment[];
}
/** A message still being sent, sent and not yet read back, or not sent. */
export interface PartPending {
  id: string;
  content: string;
  /** What its row says: the value of its `data-pending-status`. */
  status: "sending" | "uploading" | "failed" | "sent";
  failure: {
    code: Problem["code"];
    id?: string;
    host?: Problem["host"];
  } | null;
  attachments?: readonly PartAttachment[];
  attachmentsUnavailable?: boolean;
}
/** A plan step as its row sees it. */
export type PartStep = Pick<
  Step,
  "id" | "operation" | "resource" | "view" | "tier" | "undo" | "stepUp"
>;
/**
 * The data each part is given, by part name: a copy, field by field, never
 * the host's or the client's own objects. A part with `undefined` is given
 * none; it draws from its children and props alone.
 */
export interface PartDataMap {
  bubble:
    | {
        message: PartMessage & {
          content: string;
          blocks: BlockSummary[];
        };
      }
    | { pending: PartPending }
    /**
     * The reply a sent message waits for, before it starts: `phase` says
     * whether the host announced it, `overdue` whether the reply row says
     * it is taking longer than expected, and `label` is the host's words.
     * The same instance is given `{ message }` once the reply starts.
     */
    | {
        reply: {
          phase: "waiting" | "expected";
          overdue: boolean;
          label?: string;
        };
      };
  widgetFrame: { block: BlockSummary };
  messageActions: { message: PartMessage };
  composer: { sending: boolean };
  failedSendControls: { pending: PartPending; describedBy: string };
  confirmBar: { view: PlanView; actions: ActionEntry[] };
  confirmation: { confirmation: ConfirmationRecord };
  planNode: { view: PlanView };
  stepRow: { step: PartStep };
  stepUpPrompt: { stepUpCount: number };
  recoveryPanel: { view: PlanView };
  stepStatusRow: { step: StepStatus };
  recoveryActions: { actions: ActionEntry[] };
  /** Where the conversation list is drawn: beside the chat, or in the narrow drawer. */
  rail: { placement: "aside" | "drawer" };
  /**
   * The marker in a reply's bubble while it is awaited or being written:
   * `phase` says which, `overdue` whether the reply row says it is taking
   * longer than expected, and `label` is the host's words for an announced
   * reply. The reply row announces the state, so mark a replacement that
   * draws text `aria-hidden`, as the default marker is.
   */
  writingIndicator: {
    phase: "writing" | "waiting" | "expected";
    overdue: boolean;
    label?: string;
  };
}
/** Each part's data, `undefined` for a part that is given none. */
export type PartData = {
  [N in PartName]: N extends keyof PartDataMap ? PartDataMap[N] : undefined;
};
export interface PartProps<N extends PartName = PartName> {
  children?: ReactNode;
  value?: string;
  onChange?: (value: string) => void;
  onPress?: () => void;
  disabled?: boolean;
  /** A guarded part stays focusable and uses describedBy for its reason. */
  "aria-disabled"?: boolean;
  label?: string;
  inputRef?: Ref<HTMLTextAreaElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLTextAreaElement>;
  /** Ids of the text that describes the field (the composer's hints). */
  describedBy?: string;
  /** The part's own data (see `PartData`); absent while there is none. */
  data?: PartData[N];
  /**
   * Given only to the rail, and only in the narrow drawer: call it after
   * your list opened a conversation; it closes the drawer and returns focus
   * to its toggle. Other parts are never given it.
   */
  onChoose?: () => void;
}
export interface InputChangeDetails {
  badInput: boolean;
}
export interface InputProps {
  value: string;
  onChange(value: string, details?: InputChangeDetails): void;
  label: string;
  type?: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  /** Exposed as `aria-required`; the label carries the visible marker. */
  required?: boolean;
}
export interface CheckboxProps {
  checked: boolean;
  onChange(checked: boolean): void;
  label: string;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}
export interface ButtonProps {
  children?: ReactNode;
  onPress?(): void;
  disabled?: boolean;
  label?: string;
  role?: "tab";
  tabIndex?: number;
  "aria-selected"?: boolean;
  // Guarded actions stay focusable and are described, never natively disabled.
  "aria-disabled"?: boolean;
  "aria-describedby"?: string;
  /** The key binding that also presses it (WAI-ARIA `aria-keyshortcuts`). */
  "aria-keyshortcuts"?: string;
  "aria-busy"?: boolean;
  "aria-current"?: "page";
  /** A toggle's state. */
  "aria-pressed"?: boolean;
  id?: string;
  "data-action"?: string;
  /** A disclosure's state and the region it controls. */
  "aria-expanded"?: boolean;
  "aria-controls"?: string;
}
export interface DrawerProps {
  children?: ReactNode;
  open: boolean;
  label: string;
  onClose(): void;
  /** The close button's name, from the chat's formatter. */
  closeLabel?: string;
  /**
   * Called once the open drawer's element exists; the chat decides there
   * whether focus may move into it. A skin never moves focus itself.
   */
  focusInto?(element: HTMLElement): void;
  /**
   * Called as the drawer closes or unmounts, with its element. The skin
   * must unmount the dialog on close rather than keep it connected and
   * hidden, so the guarded removal handoff can restore focus.
   */
  restoreFocus?(element: HTMLElement): void;
}
export interface PrimitiveComponents {
  button: ComponentType<ButtonProps>;
  textarea: ComponentType<PartProps>;
  input: ComponentType<InputProps>;
  datePicker: ComponentType<InputProps>;
  drawer: ComponentType<DrawerProps>;
  /** A labelled checkbox (a boolean form field); the native one if absent. */
  checkbox?: ComponentType<CheckboxProps>;
}
export interface WidgetProps {
  block: Block;
  onReply: (reply: Pick<Reply, "kind"> & Record<string, unknown>) => void;
  disabled: boolean;
}
export interface WidgetRegistration {
  type: string;
  render: ComponentType<WidgetProps>;
}
export interface WaypointProviderProps {
  client: WaypointClient;
  /** Display names for the plan steps' resources and fields. */
  planLabels?: PlanLabels;
  children?: ReactNode;
  parts?: { [N in PartName]?: ComponentType<PartProps<N>> };
  primitives?: Partial<PrimitiveComponents>;
  widgets?: readonly WidgetRegistration[];
  renderers?: { markdown?: ComponentType<{ text: string }> };
  /**
   * Plain text for a message's excerpt (the outline, announcements) when a
   * replaced renderer, bubble or transcript means the chat cannot tell what
   * the message visibly shows. Without it those surfaces name no content.
   * The outline's filter asks once per message object: to change what it
   * finds for a message, pass a new message object.
   */
  messageExcerpt?: (message: Message) => string | undefined;
  markdownImages?: MarkdownImagePolicy;
  extraUrlSchemes?: readonly string[];
  flowTabLabel?: (labelKey: string) => string;
  /**
   * A host's words for a problem. Return `undefined` to keep its stock
   * sentence, including the answered-elsewhere sentence and a confirmation
   * card's reason-specific sentence. `context.answeredElsewhere`: a card
   * answer was refused because the read after it shows the card answered
   * elsewhere (another tab, an earlier page).
   *
   * A Stop the user pressed that the host definitely refuses reaches
   * `problemText` with code `refused` or `agreement-expired` and id
   * `reply-stop-refused`. Before branching on `problem.code` or `problem.host`,
   * test `problem.id === "reply-stop-refused"` and return a Stop sentence or
   * `undefined` to keep the stock one. Also match the exact `refused` /
   * `active-plan`, `stopped` / `plan-stopped-here` and `needs-attention` /
   * `plan-read` pairs first. Providing `problemText` suppresses the stock
   * Refresh and Reload conversation controls everywhere, even when it
   * returns `undefined`. To show either
   * control, return `text` and `action` together. While the
   * confirmation card says that the confirmation changed, it draws no
   * action, not even one returned here.
   * With `problemText`, the host controls the reconnect action only while a conversation Problem is visible and the connection notice follows its own display rules when no conversation Problem is visible.
   */
  problemText?: (
    problem: Problem,
    context?: { answeredElsewhere: boolean },
  ) => { text: string; action?: ReactNode } | undefined;
  expectedReplyStop?: HostBusyStopControl;
  /**
   * Assistant outcome announcement ownership. Set on the provider, or a chat
   * with its own client; a client-less chat uses only its provider's setting.
   */
  assistantAnnouncements?: "stock" | "host";
  /**
   * The pending row's non-live status sentence. Set on the provider, or a chat
   * with its own client; a client-less chat uses only its provider's setting.
   */
  pendingStatusText?: (pending: PartPending) => string | undefined;
  replyFailureText?: (failure: ReplyFailure) => {
    text: string;
    action?: ReactNode;
  };
  format?: FormatMessage;
  locale?: string;
  dir?: "ltr" | "rtl";
  /**
   * Waypoint's tokens over the scheme's base tokens, in place of a host
   * theme's tokens. It is tokens, not a scheme: without `colorScheme`, the
   * scheme is still the host theme's or the system's, so a theme picked
   * for one scheme should come with that `colorScheme`. Its colours are
   * the host's to check, so under any `theme` prop (whatever its value)
   * the user's bubble keeps the surface, with an accent start edge, rather
   * than the accent-tinted fill.
   */
  theme?: Partial<Theme>;
  /**
   * The chat's scheme. Without it: the host theme's scheme (a skin's
   * `useThemeTokens`), else the system's (`prefers-color-scheme`, followed
   * live), else light.
   */
  colorScheme?: "light" | "dark";
  wrapper?: ComponentType<{
    children?: ReactNode;
    colorScheme: "light" | "dark";
    tokens: Theme;
    /**
     * Where the tokens came from: the host's own theme (a skin's
     * `useThemeTokens`), or waypoint's, when a `theme` prop is given
     * (whatever its value) or the skin reads none.
     */
    tokenSource?: "host" | "waypoint";
  }>;
  /**
   * A skin's hook reading the host's own theme. Its tokens are used unless
   * a `theme` prop is given; its scheme is used unless `colorScheme` is,
   * also under a `theme` prop. It may be added or removed. To replace it
   * with a different hook implementation, give the provider a new `key`;
   * a fresh inline function alone does not remount it.
   */
  useThemeTokens?: ThemeTokensHook;
}
/** A skin's hook reading the host's own theme as waypoint tokens. */
export type ThemeTokensHook = () =>
  { tokens: Partial<ResolvedTheme>; scheme: "light" | "dark" } | undefined;
export interface ContextValue extends Omit<WaypointProviderProps, "children"> {
  format: FormatMessage;
  /** The language of the text shown, for the chat's `lang`. */
  lang: string;
  tokens: Theme;
  primitives: PrimitiveComponents;
  /** The provider's period of its client, as `usePeriod()` reads it. */
  period: Period;
}

const LOADING_ANNOUNCEMENT_DELAY = 500;
function createLoadingStatus() {
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queued = false;
  const status: {
    publish?: (shown: boolean) => void;
    register(): () => void;
  } = {
    register() {
      count++;
      schedule();
      return () => {
        count--;
        schedule();
      };
    },
  };
  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (count === 0) {
        clearTimeout(timer);
        timer = undefined;
        status.publish?.(false);
      } else if (timer === undefined) {
        status.publish?.(false);
        timer = setTimeout(
          () => status.publish?.(true),
          LOADING_ANNOUNCEMENT_DELAY,
        );
      }
    });
  }
  return status;
}
const LoadingStatusContext = createContext<ReturnType<
  typeof createLoadingStatus
> | null>(null);
function LoadingParagraph() {
  const { format: t } = context();
  const status = useContext(LoadingStatusContext);
  useLayoutEffect(() => status?.register(), [status]);
  return <p data-wp-owned="">{t("chat.loading")}</p>;
}
function LoadingStatus() {
  const { format: t } = context();
  const status = useContext(LoadingStatusContext)!;
  const [shown, publish] = useState(false);
  useLayoutEffect(() => {
    status.publish = publish;
    return () => {
      status.publish?.(false);
      status.publish = undefined;
    };
  }, [status]);
  return (
    <div
      className="wp-sr"
      role="status"
      aria-relevant="additions text"
      data-loading-status=""
      data-wp-owned=""
    >
      {shown ? t("chat.loading") : ""}
    </div>
  );
}
function Button({
  children,
  onPress,
  disabled,
  label,
  ...attributes
}: ButtonProps) {
  return (
    <button
      type="button"
      onClick={onPress}
      disabled={disabled}
      aria-label={label}
      {...attributes}
      data-wp-owned=""
    >
      {children}
    </button>
  );
}
function Textarea({
  value,
  onChange,
  label,
  inputRef,
  onKeyDown,
  disabled,
  describedBy,
}: PartProps) {
  return (
    <textarea
      ref={inputRef}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
      aria-label={label}
      aria-describedby={describedBy}
      onKeyDown={onKeyDown}
      data-wp-owned=""
    />
  );
}
function Input({
  value,
  onChange,
  label,
  type = "text",
  disabled,
  invalid,
  describedBy,
  required,
}: InputProps) {
  return (
    <label data-wp-owned="">
      {label}
      <input
        type={type}
        value={value}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        aria-required={required || undefined}
        onInput={
          type === "number"
            ? (event) =>
                onChange(event.currentTarget.value, {
                  badInput: event.currentTarget.validity.badInput,
                })
            : undefined
        }
        onChange={(event) => {
          if (type !== "number") onChange(event.target.value);
          else if (event.nativeEvent.type !== "input")
            onChange(event.target.value, {
              badInput: event.target.validity.badInput,
            });
        }}
        data-wp-owned=""
      />
    </label>
  );
}
function Checkbox({
  checked,
  onChange,
  label,
  disabled,
  invalid,
  describedBy,
}: CheckboxProps) {
  return (
    <label className="wp-check" data-wp-owned="">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.checked)}
        data-wp-owned=""
      />
      {label}
    </label>
  );
}
function Drawer({
  children,
  open,
  label,
  onClose,
  closeLabel,
  focusInto,
  restoreFocus,
}: DrawerProps) {
  const closeName = useDrawerCloseLabel(closeLabel);
  const ref = useRef<HTMLDivElement>(null);
  const into = useRef(focusInto);
  const back = useRef(restoreFocus);
  into.current = focusInto;
  back.current = restoreFocus;
  // The chat decides about focus; the drawer only reports its element.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!open || !element) return;
    into.current?.(element);
    return () => back.current?.(element);
  }, [open]);
  const heading = useId();
  return open ? (
    <div
      ref={ref}
      className="wp-drawer"
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={heading}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !e.defaultPrevented &&
          !e.nativeEvent.isComposing &&
          e.nativeEvent.keyCode !== 229
        )
          onClose();
      }}
      data-wp-owned=""
    >
      <div className="wp-drawer-header" data-wp-owned="">
        <h2 id={heading} data-wp-owned="">
          {label}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label={closeName}
          data-wp-owned=""
        >
          <span aria-hidden="true" data-wp-owned="">
            ×
          </span>
        </button>
      </div>
      <div className="wp-drawer-body" data-wp-owned="">
        {children}
      </div>
    </div>
  ) : null;
}
// Exported for the package's own tests only; the package entry does not
// re-export it.
export const defaults: PrimitiveComponents = {
  button: Button,
  textarea: Textarea,
  input: Input,
  checkbox: Checkbox,
  datePicker: (props) => <Input {...props} type="datetime-local" />,
  drawer: Drawer,
};
const DARK = "(prefers-color-scheme: dark)";
// The system's colour scheme, followed while shown; light where it cannot
// be read (no matchMedia, or rendering on a server).
function useSystemScheme(): "light" | "dark" {
  return useSyncExternalStore(
    (changed) => {
      const query = globalThis.matchMedia?.(DARK);
      query?.addEventListener("change", changed);
      return () => query?.removeEventListener("change", changed);
    },
    () => (globalThis.matchMedia?.(DARK).matches ? "dark" : "light"),
    () => "light",
  );
}
// Key by key, and plain objects among the values (a host's inline
// `parts`, `renderers` or `primitives`) key by key too.
function sameProps<T extends object>(a: T, b: T): boolean {
  const plain = (value: unknown): value is object =>
    !!value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype;
  const keys = Object.keys(a) as (keyof T)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => {
      const was = a[key];
      const is = b[key];
      return (
        Object.is(was, is) || (plain(was) && plain(is) && shallowEqual(was, is))
      );
    })
  );
}
// The value given before when it equals this one: by `same`, else key by
// key.
function useStable<T extends object | undefined>(
  value: T,
  same: (a: NonNullable<T>, b: NonNullable<T>) => boolean = shallowEqual,
): T {
  const kept = useRef(value);
  const was = kept.current;
  if (
    was !== value &&
    !(was && value && same(was as NonNullable<T>, value as NonNullable<T>))
  )
    kept.current = value;
  return kept.current;
}
const PendingProblemHistory = createContext<WeakMap<Problem, string> | null>(
  null,
);
export function WaypointProvider(props: WaypointProviderProps) {
  // Skin wrappers can remount the controls, but an old refusal stays quiet.
  const problems = useOwnedValue(
    props.client,
    () => new WeakMap<Problem, string>(),
  );
  const announcements = useOwnedValue(props.client, createAnnouncementStates);
  const generations = useOwnedValue(props.client, createPopupGenerations);
  useEffect(
    () => () => stopAnnouncements(announcements.records),
    [announcements],
  );
  return (
    <PendingProblemHistory.Provider value={problems}>
      <AnnouncementContext.Provider value={announcements}>
        <PopupGenerations.Provider value={generations}>
          {props.useThemeTokens ? (
            <HostThemeProvider
              {...props}
              useThemeTokens={props.useThemeTokens}
            />
          ) : (
            <ThemedProvider options={props} />
          )}
        </PopupGenerations.Provider>
      </AnnouncementContext.Provider>
    </PendingProblemHistory.Provider>
  );
}
function HostThemeProvider(
  props: WaypointProviderProps & { useThemeTokens: ThemeTokensHook },
) {
  return <ThemedProvider options={props} host={props.useThemeTokens()} />;
}
function ThemedProvider({
  options: props,
  host: hostTokens,
}: {
  options: WaypointProviderProps;
  host?: ReturnType<ThemeTokensHook>;
}) {
  // A `theme` prop, whatever its value, makes waypoint's tokens win. So
  // does an explicit scheme the host's theme does not paint: its colours
  // are for the other scheme, so waypoint's own for the requested one.
  // Equal values keep one identity, so a host that renders the provider
  // again with the same props renders nothing below it again.
  const { children, ...given } = props;
  const options = useStable(given, sameProps);
  const host = useStable(
    hostTokens,
    (a, b) => a.scheme === b.scheme && shallowEqual(a.tokens, b.tokens),
  );
  const tokenSource =
    props.theme === undefined &&
    host &&
    (props.colorScheme === undefined || props.colorScheme === host.scheme)
      ? "host"
      : "waypoint";
  // An explicit scheme first, then the host's theme, then the system's.
  const system = useSystemScheme();
  const colorScheme = props.colorScheme ?? host?.scheme ?? system;
  const format = useMemo(
    () => options.format ?? createFormatter(options.locale),
    [options.format, options.locale],
  );
  const period = usePeriod(props.client);
  const value = useMemo<ContextValue>(
    () => ({
      ...options,
      period,
      colorScheme,
      format,
      // The language of the text shown: the host's own when it formats.
      lang: options.format
        ? (options.locale ?? "en")
        : catalogueFor(options.locale).lang,
      tokens: {
        ...(colorScheme === "dark" ? darkTheme : lightTheme),
        ...(tokenSource === "host" ? host!.tokens : options.theme),
      },
      primitives: { ...defaults, ...options.primitives },
    }),
    [options, period, format, colorScheme, tokenSource, host],
  );
  const Wrapper = props.wrapper;
  const content = (
    <PeriodContext.Provider value={period}>
      <Context.Provider value={value}>{children}</Context.Provider>
    </PeriodContext.Provider>
  );
  return Wrapper ? (
    <Wrapper
      colorScheme={colorScheme}
      tokens={value.tokens}
      tokenSource={tokenSource}
    >
      {content}
    </Wrapper>
  ) : (
    content
  );
}
export function useWaypointClient(): WaypointClient {
  return useProvider().client;
}
export function useConversation(client?: WaypointClient) {
  const store = clientOf(client);
  const snapshot = useWaypointSnapshot(client);
  return {
    conversationId: snapshot.conversationId,
    conversation: snapshot.conversation,
    refresh: store!.refresh,
    editMessage: store!.editMessage,
    regenerate: store!.regenerate,
    selectVersion: store!.selectVersion,
    switchConversation: store!.switchConversation,
  };
}
export function useComposer(client?: WaypointClient) {
  const store = clientOf(client);
  const snapshot = useWaypointSelector(
    ({ draft, sending, hints, draftAttachmentsUnavailable }) => ({
      draft,
      sending,
      hints,
      draftAttachmentsUnavailable: !!draftAttachmentsUnavailable,
    }),
    shallowEqual,
    client,
  );
  return {
    draft: snapshot.draft,
    draftAttachmentsUnavailable: snapshot.draftAttachmentsUnavailable,
    sending: snapshot.sending,
    hints: snapshot.hints,
    setDraft: store!.setDraft,
    send: store!.send,
    retry: store!.retry,
    withdraw: store!.withdraw,
    dismiss: store!.dismiss,
  };
}
export function usePlan(client?: WaypointClient) {
  const store = clientOf(client);
  const plan = useWaypointSelector(
    (snapshot) => snapshot.plan,
    Object.is,
    client,
  );
  const { view } = usePlanView(client);
  return {
    plan,
    setPlan: store!.setPlan,
    reply: store!.reply,
    // The same view every renderer reads (status, steps, actions, notices).
    view,
  };
}
export function useFlows(client?: WaypointClient) {
  const store = clientOf(client);
  const snapshot = useWaypointSelector(
    ({ flows, flowTab, flowsLoad }) => ({ flows, flowTab, flowsLoad }),
    shallowEqual,
    client,
  );
  return {
    flows: snapshot.flows,
    tab: snapshot.flowTab,
    // The client's list load (`flowsLoad`); the hook starts none itself.
    status: snapshot.flowsLoad,
    load: store!.loadFlows,
    select: store!.selectFlowTab,
    setFavourite: store!.setFavourite,
    run: store!.runFlow,
  };
}
export type Slots = {
  [N in PartName]?: (props: PartProps<N>) => ReactNode;
};
export const partNames: readonly PartName[] = [
  "bubble",
  "composer",
  "transcript",
  "replyRow",
  "stepRow",
  "planNode",
  "widgetFrame",
  "confirmBar",
  "confirmation",
  "topBar",
  "rail",
  "flowTabs",
  "quotaStrip",
  "failedSendControls",
  "emptyState",
  "messageActions",
  "extraPanels",
  "actionBar",
  "stepUpPrompt",
  "fieldAdornment",
  "recoveryPanel",
  "stepStatusRow",
  "recoveryActions",
  "writingIndicator",
];
/** The one action of a default problem text. */
function ProblemAction({
  problem,
  refresh,
}: {
  problem: Problem;
  refresh: { busy: boolean; press(): void };
}) {
  const { client } = useProvider();
  const clock = client.clock;
  const action = problemAction(problem);
  // Retain the original duration while an invalid clock cannot start it.
  const wait = useMemo(
    () => createRetryWait(clock, problem.retryAfter ?? 0),
    [client, clock, problem],
  );
  const { now } = useClockDeadline(
    clock,
    problem.code === "rate-limited" ? wait : undefined,
    { latchExpiry: false },
  );
  const waitUntil = wait.deadline(now);
  const waiting =
    problem.code === "rate-limited" &&
    (!Number.isFinite(now) || !Number.isFinite(waitUntil) || now < waitUntil);
  if (!action) return null;
  return (
    <ActionButton
      action={{
        id: "status",
        labelKey: isPlanNotice(problem)
          ? "chat.reload"
          : action === "retry"
            ? "chat.retry"
            : "chat.problem.refresh",
        available: !waiting && !refresh.busy,
        busy: refresh.busy,
        ...(waiting && { reasonKey: "chat.problem.rateLimited" as MessageKey }),
      }}
      onPress={refresh.press}
    />
  );
}
// The code and reference, for whoever needs them, outside the alert so it
// says only the plain words.
function ProblemDetails({ problem }: { problem: Problem }) {
  const { format: t } = context();
  if (!t("chat.problem.details")) return null;
  return (
    <details data-problem-details="" data-wp-owned="">
      <summary data-wp-owned="">{t("chat.problem.details")}</summary>
      <p data-wp-owned="">{t("chat.problem.code", { code: problem.code })}</p>
      <p data-wp-owned="">{t("chat.problem.reference", { id: problem.id })}</p>
    </details>
  );
}
/**
 * A part with one place in the chat: where its code did not load, it says so
 * there. When the failure leaves with the focus, the first target takes it.
 */
function PartInPlace({
  chunk,
  load,
  message = "chat.partUnavailable",
  quiet,
  targets,
  children,
}: {
  chunk: Chunk<unknown>;
  load: ChunkLoad<unknown>;
  message?: MessageKey;
  // Nothing needs the part now, so nothing is said.
  quiet?: boolean;
  targets(box: Element): (Element | null | undefined)[];
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const handoff = useHandoff(
    () => targets(box.current!),
    // No target now: a later one must not take the focus.
    () => true,
  );
  return (
    <div ref={box} style={{ display: "contents" }} data-wp-owned="">
      {children}
      {notLoaded(load) && !quiet ? (
        <ChunkFailure chunk={chunk} message={message} onFocus={handoff} />
      ) : null}
    </div>
  );
}
/** The recovery panel of a protected plan (loaded on first use). */
export function RecoveryPanel(props: {
  view: PlanView;
  onPress(id: ActionId | "retry"): void;
  slots?: Slots;
  sheet?: KeepSheet | null;
  hide?: readonly ActionId[];
}) {
  const { client } = context();
  const load = useChunk(recoveryChunk);
  useEffect(() => recoveryChunk.request(), []);
  // A Retry that goes hands focus to the heading of the panel it loaded.
  const box = useRef<HTMLDivElement>(null);
  const handoff = useHandoff(() => [box.current?.querySelector("h3")]);
  const Panel = load.status === "ready" && load.module.default;
  return (
    <div ref={box} tabIndex={-1} data-recovery="" data-wp-owned="">
      {Panel ? (
        <Panel key={ownerKey(client, "")} {...props} />
      ) : notLoaded(load) ? (
        <ChunkFailure chunk={recoveryChunk} onFocus={handoff} />
      ) : (
        <LoadingParagraph />
      )}
    </div>
  );
}
// Part data is mapped field by field, never spread from host objects.
function blockSummary(block: Block): BlockSummary {
  return { id: block.id, type: block.type, answered: Boolean(block.answered) };
}
// The files a message carries, as the protocol allows them: a stored file
// names the id the host gave it, a file that is not stored yet has none.
function attachmentsOf(
  files: readonly PartAttachment[] | undefined,
  stored: boolean,
): readonly PartAttachment[] {
  return Array.isArray(files)
    ? files.filter((file) => attachmentWellFormed(file, stored))
    : [];
}
function pendingSummary(
  pending: {
    id: string;
    content: string;
    failure: Problem | null;
    attachments?: readonly PendingAttachment[];
    attachmentsUnavailable?: boolean;
  },
  status: PartPending["status"],
): PartPending {
  return {
    id: pending.id,
    content: pending.content,
    status,
    ...(pending.attachmentsUnavailable !== undefined && {
      attachmentsUnavailable: pending.attachmentsUnavailable,
    }),
    ...(pending.attachments
      ? {
          attachments: attachmentsOf(pending.attachments, false).map(
            (file) => ({
              ...file,
            }),
          ),
        }
      : {}),
    failure: pending.failure
      ? {
          code: pending.failure.code,
          id: pending.failure.id,
          ...(pending.failure.host !== undefined && {
            host:
              pending.failure.host === null
                ? null
                : { ...pending.failure.host },
          }),
        }
      : null,
  };
}
function PendingProblemText({
  text,
  problem,
  restored,
  children,
  id,
  className,
}: {
  text: string | undefined;
  problem: Problem | null;
  restored: boolean;
  children: ReactNode;
  id?: string;
  className?: string;
}) {
  const history = useContext(PendingProblemHistory);
  const [current, setCurrent] = useState(() => ({
    text,
    live: !restored && !(problem && history?.get(problem) === text),
    revision: 0,
  }));
  if (current.text !== text)
    setCurrent({ text, live: true, revision: current.revision + 1 });
  useLayoutEffect(() => {
    if (problem && text !== undefined) history?.set(problem, text);
  }, [history, problem, text]);
  return text === undefined ? null : (
    <p
      role={current.live ? "alert" : undefined}
      id={id}
      className={className}
      key={`problem-${current.revision}`}
      data-wp-owned=""
    >
      {text}
      {children}
    </p>
  );
}
class RenderBoundary extends Component<
  { resetKey: string; fallback: ReactNode; children?: ReactNode },
  { failedKey?: string }
> {
  state: { failedKey?: string } = {};
  static getDerivedStateFromError() {
    return { failedKey: "" };
  }
  componentDidCatch() {
    this.setState({ failedKey: this.props.resetKey });
  }
  render() {
    const { failedKey } = this.state;
    return failedKey === "" || failedKey === this.props.resetKey
      ? this.props.fallback
      : this.props.children;
  }
}
function StockMarkdown({
  text,
  writing,
  sources,
}: {
  text: string;
  writing?: boolean;
  sources?: Message["sources"];
}) {
  const provider = useProvider();
  const t = provider.format;
  const load = useChunk(markdownChunk);
  // Nothing to render yet is not a failure.
  const failures = useLost(markdownChunk, load, text !== "");
  const own = useId();
  const id = useContext(BodyOf) ?? own;
  const cached = useContext(ParseOf);
  // In a chat the failure is said once for the transcript, and the body
  // keeps its stored text readable, unformatted, unless it is only
  // whitespace; elsewhere the failure is said here.
  const plain = text.trim() ? (
    <div className="wp-markdown" data-markdown-fallback="" data-wp-owned="">
      <p data-wp-owned="">{text}</p>
    </div>
  ) : null;
  // One shape while failed and while a Retry loads, so the text is not
  // replaced in between.
  const unavailable = (reported: boolean) =>
    failures ? (
      <>
        {reported && <ReportFailure id={id} />}
        {plain}
      </>
    ) : (
      <p data-wp-owned="">{t("chat.messageUnavailable")}</p>
    );
  const beingWritten = useContext(InWrittenReply) || writing;
  useEffect(() => {
    // A message body that mounts or changes asks again after a failure, one
    // being written once it is complete; unrelated renders of the chat do
    // not.
    markdownChunk.request(!beingWritten);
  }, [text, beingWritten]);
  // Nothing to render yet (a reply that has not written anything): the
  // wrapper alone, so the bubble does not change shape when text arrives.
  if (text === "") return <div className="wp-markdown" data-wp-owned="" />;
  if (load.status === "failed") return unavailable(true);
  // After a failure the text stays readable while the chunk is asked for
  // again; a body with nothing to show says it is loading.
  if (load.status === "loading" && load.retrying && plain && failures)
    return unavailable(false);
  if (load.status !== "ready")
    return <p data-wp-owned="">{t("chat.messageLoading")}</p>;
  const Rendered = load.module.default;
  return (
    <RenderBoundary
      resetKey={`${text}:${failures?.retry ?? 0}`}
      fallback={unavailable(true)}
    >
      <Rendered
        text={text}
        writing={writing}
        lang={provider.lang}
        sources={sources}
        sourceNames={{
          list: (count) => t("chat.sources", { count }),
          item: (index, title) => t("chat.source", { index, title }),
        }}
        images={provider.markdownImages}
        extraSchemes={provider.extraUrlSchemes}
        scrollLabel={t("chat.scrollRegion")}
        cached={cached}
      />
    </RenderBoundary>
  );
}
function Markdown(props: {
  text: string;
  writing?: boolean;
  sources?: Message["sources"];
}) {
  const Renderer = useProvider().renderers?.markdown;
  return Renderer ? (
    <Renderer text={props.text} />
  ) : (
    <StockMarkdown {...props} />
  );
}
export { problemAction };

/**
 * The words a row's files line follows its failure code with, one message
 * key per outcome: what the host refused, what it asked to wait for, what
 * never reached it, and what is gone for good. The renderer owns these
 * words; the core owns the codes they follow.
 */
const STORE_FAILURE_TEXT = {
  refused: "chat.attachmentFailed",
  "rate-limited": "chat.attachmentNotUploadedYet",
  unavailable: "chat.attachmentNotUploaded",
  "attachments-lost": "chat.attachmentLost",
} as const;
export function defaultProblemText(
  problem: Problem,
  format: FormatMessage,
): { text: string; action?: ReactNode } {
  const text = format(problemView(problem).key);
  return { text: text || format("chat.failure") };
}
function WidgetBody({ block, onReply, disabled }: WidgetProps) {
  const { format: t, primitives: ui, extraUrlSchemes } = context();
  const B = ui.button;
  const body = block.body as Record<string, unknown>;
  switch (block.type) {
    case "form.fill":
    case "table":
    case "diff":
    case "form":
    case "choice":
    case "plan":
      return <ChunkBlock block={block} onReply={onReply} disabled={disabled} />;
    case "markdown":
      return <Markdown text={String(body.text ?? "")} />;
    case "notice":
      return <p data-wp-owned="">{String(body.text ?? "")}</p>;
    case "card":
      return (
        <section data-wp-owned="">
          <h3 data-wp-owned="">{String(body.title ?? "")}</h3>
          {((body.blocks as Block[]) ?? []).map((child) => (
            <Widget
              key={child.id}
              block={child}
              disabled={disabled}
              onReply={onReply}
            />
          ))}
        </section>
      );
    case "details":
      return (
        <details data-wp-owned="">
          <summary data-wp-owned="">{String(body.summary ?? "")}</summary>
          {((body.blocks as Block[]) ?? []).map((child) => (
            <Widget
              key={child.id}
              block={child}
              disabled={disabled}
              onReply={onReply}
            />
          ))}
        </details>
      );
    case "list":
      return (
        <ul data-wp-owned="">
          {((body.items as string[]) ?? []).map((item, index) => (
            <li key={index} data-wp-owned="">
              {item}
            </li>
          ))}
        </ul>
      );
    case "route-link": {
      const route = String(body.route ?? "");
      return isSafeUrl(route, extraUrlSchemes) ? (
        <a href={route} data-wp-owned="">
          {String(body.label ?? t("chat.view"))}
        </a>
      ) : (
        <span data-wp-owned="">{block.fallback}</span>
      );
    }
    case "buttons":
      return (
        <div data-wp-owned="">
          {((body.actions as { id: string; label: string }[]) ?? []).map(
            (action) => (
              <B
                key={action.id}
                disabled={disabled}
                onPress={() =>
                  onReply({
                    kind: "action",
                    blockId: block.id,
                    actionId: action.id,
                  })
                }
              >
                {action.label}
              </B>
            ),
          )}
        </div>
      );
    default:
      return <p data-wp-owned="">{block.fallback}</p>;
  }
}
export const standardWidgets: readonly WidgetRegistration[] = [
  "markdown",
  "form.fill",
  "card",
  "details",
  "list",
  "table",
  "form",
  "choice",
  "buttons",
  "diff",
  "plan",
  "route-link",
  "notice",
].map((type) => ({ type, render: WidgetBody }));
export function Widget(props: WidgetProps) {
  const { widgets, format: t, client } = context();
  const registration =
    widgets?.find((widget) => widget.type === props.block.type) ??
    standardWidgets.find((widget) => widget.type === props.block.type);
  if (!registration)
    return (
      <div data-fallback="true" data-wp-owned="">
        <p data-wp-owned="">
          {props.block.fallback?.trim()
            ? props.block.fallback
            : t("unsupportedContent")}
        </p>
      </div>
    );
  const Renderer = registration.render;
  return <Renderer key={ownerKey(client, "")} {...props} />;
}
function PlanChunk<Module>({
  chunk,
  message,
  resetKey,
  children,
}: {
  chunk: ReturnType<typeof lazyChunk<Module>>;
  message: MessageKey;
  resetKey: string;
  children(module: Module): ReactNode;
}) {
  const { client } = context();
  const load = useChunk(chunk);
  useEffect(() => chunk.request(), [chunk]);
  const [attempt, retry] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const handoff = useHandoff(() => [
    box.current?.querySelector("h3, button"),
    box.current,
  ]);
  const unavailable = (
    <ChunkFailure
      chunk={chunk}
      message={message}
      onFocus={handoff}
      onRetry={() => retry(attempt + 1)}
    />
  );
  return (
    <div ref={box} tabIndex={-1} data-wp-owned="">
      {load.status === "ready" ? (
        <RenderBoundary
          key={ownerKey(client, "")}
          resetKey={`${resetKey}:${attempt}`}
          fallback={unavailable}
        >
          {children(load.module)}
        </RenderBoundary>
      ) : notLoaded(load) ? (
        unavailable
      ) : (
        <LoadingParagraph />
      )}
    </div>
  );
}
/** The steps of a plan record (rendered by the blocks chunk). */
export function PlanDiagram(props: PlanDiagramProps) {
  return (
    <PlanChunk
      chunk={blocksChunk}
      message="chat.planUnavailable"
      resetKey={props.record.id}
    >
      {({ PlanSteps }) => (
        <div data-plan-values="" data-wp-owned="">
          <PlanSteps {...props} />
        </div>
      )}
    </PlanChunk>
  );
}
export interface PlanDiagramProps {
  record: PlanRecord;
  slots?: Slots;
  /** The plan's view; each step's node is given it. */
  view?: PlanView | null;
  /**
   * The host's confirmation beside the steps already lists each change;
   * the steps then leave their before and after values out.
   */
  changesShown?: boolean;
}
export interface WaypointChatProps extends Partial<
  Omit<WaypointProviderProps, "children">
> {
  ref?: Ref<WaypointChatHandle>;
  /** Stable identity within the provider for concurrent chats that remount. */
  instanceKey?: string;
  slots?: Slots;
  features?: readonly Capability[];
  /**
   * Column fills a host with a definite height and puts feedback before the
   * composer when mounted. Changing `layout` alone keeps the parts mounted
   * and preserves their order in the DOM. A browser may add a Tab stop for
   * an area that scrolls. A width breakpoint can still replace the rail and plan.
   * Change the chat key to reset the order and local state.
   * Use the same layout on the server and the first client render, or React
   * can rebuild the chat during hydration and lose typed text.
   */
  layout?: "panel" | "page" | "floating" | "sheet" | "column";
  /**
   * Exact combinations of Mod, Ctrl, Alt, Shift or Meta and a
   * KeyboardEvent.key value, joined by "+". Mod means Command on Apple
   * platforms and Control elsewhere; a literal "+" cannot be bound.
   * Extra or missing modifiers do not match. false disables one action;
   * invalid strings bind nothing and warn outside production. Events and
   * active focus must belong to this chat; modal drawers keep their keys.
   */
  shortcuts?: {
    /** Focuses the composer from outside editable fields/widgets; defaults to "/". */
    focusComposer?: string | false;
    /** Sends from the focused composer; defaults to "Enter". Shift+Enter stays a newline. */
    send?: string | false;
    /**
     * Goes to the latest message while scrolled up and shows the binding
     * beside Back to latest. Defaults to "Mod+ArrowDown". Editable fields,
     * key-owning widgets and handled keys keep their keys. focusComposer
     * wins when both bindings match.
     */
    latest?: string | false;
    /**
     * @deprecated Ignored: a shortcut never moves focus from outside the
     * chat, so there is no page-wide shortcut.
     */
    global?: boolean;
  };
  conversations?: readonly ConversationSummary[];
  conversationSource?: ConversationSource;
  quota?: ReactNode;
  onStop?: () => void;
  suggestions?: readonly string[];
}
export function WaypointChat(props: WaypointChatProps) {
  const inherited = useContext(Context);
  if (props.client)
    return (
      <WaypointProvider {...props} client={props.client}>
        <ChatBody {...props} />
      </WaypointProvider>
    );
  if (inherited) return <ChatBody {...props} />;
  // A chat without a client is an integration mistake: an empty
  // conversation would pass for a working one.
  throw new Error(
    "A client is required: pass the client prop or render inside WaypointProvider",
  );
}
// What keeps its own Page Up, Page Down, Home and End inside a message.
const OWN_KEYS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="listbox"], [role="grid"], [role="slider"], [role="spinbutton"], [role="menu"], [role="menubar"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tree"], [role="treeitem"]';
// A field, or a widget that handles its own keys: the chat's shortcuts and
// the feed's keys leave the key to it.
const keepsKeys = (target: EventTarget | null) =>
  !!(target as Element | null)?.closest?.(OWN_KEYS);
function useShortcut(
  name: keyof NonNullable<WaypointChatProps["shortcuts"]>,
  binding: string | false,
  platform: ShortcutPlatform,
): Shortcut | undefined {
  const keys = binding === false ? undefined : parseShortcut(binding, platform);
  const invalid = binding !== false && !keys ? binding : undefined;
  useEffect(() => {
    if (invalid !== undefined && !production())
      console.warn(
        `waypoint: shortcuts.${name} "${invalid}" is not a key binding, so it has none.`,
      );
  }, [name, invalid]);
  return keys;
}
type TranscriptEntry = import("./transcript-outline").TranscriptEntry;
const outlineChunk = lazyChunk(() => import("./transcript-outline"));
export function TranscriptOutline(
  props: import("./transcript-outline").OutlineContentProps & {
    onToggle(): void;
  },
) {
  const { format: t, primitives } = context();
  const load = useChunk(outlineChunk);
  const listId = useDomId("outline");
  const box = useRef<HTMLElement>(null);
  const [retry, setRetry] = useState(0);
  const pending =
    load.status === "idle" || (load.status === "loading" && !load.retrying);
  const [announcing, setAnnouncing] = useState(false);
  useEffect(() => {
    setAnnouncing(false);
    if (!props.open || !pending) return;
    const timer = setTimeout(() => setAnnouncing(true), 0);
    return () => clearTimeout(timer);
  }, [props.open, pending]);
  const handoff = useHandoff(
    () =>
      props.open
        ? [
            box.current?.querySelector('input[type="search"]'),
            box.current?.querySelector("[aria-expanded]"),
          ]
        : [],
    () => !props.open,
  );
  useEffect(() => {
    if (props.open) outlineChunk.request();
  }, [props.open]);
  const failure = props.open ? (
    <ChunkFailure
      chunk={outlineChunk}
      onFocus={handoff}
      onRetry={() => setRetry((value) => value + 1)}
    />
  ) : null;
  return (
    <nav
      ref={box}
      aria-label={t("chat.outline")}
      data-outline=""
      className="wp-outline"
      data-wp-owned=""
    >
      <primitives.button
        aria-expanded={props.open}
        aria-controls={listId}
        onPress={props.onToggle}
      >
        {t("chat.outline")}
      </primitives.button>
      <RenderBoundary
        resetKey={`${props.owner}:${retry}`}
        fallback={
          <div id={listId} hidden={!props.open} data-wp-owned="">
            {failure}
          </div>
        }
      >
        {load.status === "ready" ? (
          <load.module.default {...props} listId={listId} />
        ) : (
          <div id={listId} hidden={!props.open} data-wp-owned="">
            {notLoaded(load) ? (
              failure
            ) : (
              <p role="status" data-wp-owned="">
                {props.open && announcing ? t("chat.loading") : ""}
              </p>
            )}
          </div>
        )}
      </RenderBoundary>
    </nav>
  );
}
// The narrow conversation list's drawer, with its guarded focus.
function RailDrawer({
  label,
  closeLabel,
  onClose,
  skipRestore,
  onFocusWithin,
  children,
}: {
  label: string;
  closeLabel: string;
  onClose(): void;
  // True when the drawer closed for a choice or for the width.
  skipRestore(): boolean;
  // Focus anywhere in the dialog: the dialog itself, its close control,
  // the list.
  onFocusWithin(target: Element): void;
  children?: ReactNode;
}) {
  const D = context().primitives.drawer;
  const focus = useDrawerFocus("rail");
  const listening = useRef<
    { element: HTMLElement; listener(event: Event): void } | undefined
  >(undefined);
  const within = useRef(onFocusWithin);
  within.current = onFocusWithin;
  return (
    <ModalDrawer
      as={D}
      open
      label={label}
      closeLabel={closeLabel}
      onClose={onClose}
      focusInto={(element) => {
        const listener = (event: Event) =>
          within.current(deepTarget(event) as Element);
        element.addEventListener("focusin", listener);
        listening.current = { element, listener };
        focus.focusInto?.(element);
      }}
      restoreFocus={(element) => {
        const was = listening.current;
        listening.current = undefined;
        was?.element.removeEventListener("focusin", was.listener);
        if (skipRestore()) focus.release?.();
        else focus.restoreFocus?.(element);
      }}
    >
      {children}
    </ModalDrawer>
  );
}
// What a message's parsed body is made from: a read that brings the same
// text and sources again keeps the parse.
const bodySource = (message: Message) =>
  message.sources?.length
    ? `${message.content}\u0000${JSON.stringify(message.sources)}`
    : message.content;
type CardAnswer = Pick<Reply, "kind"> & Record<string, unknown>;
// What every message row calls, with one identity for the chat's life.
interface RowEvents {
  respond(block: Block, messageId: string): (reply: CardAnswer) => void;
  parses: ShownCache<ReactNode>;
}
function RowActions({ slots, message }: { slots?: Slots; message: Message }) {
  const { client } = useProvider();
  return (
    <Part
      name="messageActions"
      slots={slots}
      data={{
        message: {
          id: message.id,
          role: message.role,
          sender: normalizeSender(message.sender),
          status: message.status,
          versionIndex: message.versionIndex,
          versionCount: message.versionCount,
        },
      }}
    >
      <MessageActions client={client} message={message} />
    </Part>
  );
}
interface FailurePresentation {
  record: ReplyFailureRecord;
  view: { text: string; action?: ReactNode };
}
function ReplyFailureText({
  failure,
  announce,
}: {
  failure: FailurePresentation;
  announce?: boolean;
}) {
  const { assistantAnnouncements } = context();
  return (
    <div
      data-reply-failure={failure.record.failure.id}
      role={
        announce && assistantAnnouncements !== "host" ? "status" : undefined
      }
      data-wp-owned=""
    >
      <p data-wp-owned="">
        {failure.view.text}
        {failure.view.action}
      </p>
    </div>
  );
}
// One message of the transcript. It renders again only when one of its
// props changes: a delta into another message, or a keystroke in the
// composer, leaves it as it is.
// What the feed draws, in order.
type FeedRow =
  | { kind: "message"; key: string; message: Message }
  | { kind: "pending"; key: string; pending: PendingSend }
  // An awaited message with no outbox row: a client.reply message while it
  // is sent, or a send the host took that no read has shown yet.
  | { kind: "entry"; key: string; entry: AwaitedReply }
  | { kind: "placeholder"; key: string };
// The keys of the awaited replies' placeholders in one visit: a message that
// takes a placeholder's element keeps its key, and the next placeholder is
// a new element.
interface LiveKeys {
  visit?: string;
  owners: Map<string, string>;
  // The placeholder drawn at the last commit, and the messages then.
  drawn?: string;
  messages: readonly Message[];
}
const liveKeys = (visit: string | undefined): LiveKeys => ({
  visit,
  owners: new Map(),
  messages: [],
});
const MessageRow = memo(function MessageRow({
  message,
  failure,
  slots,
  anchorId,
  writing,
  overdue,
  bodyUnavailable,
  disabled,
  answered,
  actions,
  rows,
  posInSet,
  setSize,
  waiting,
  describedBy,
}: {
  // None while the row stands for a reply that has not started.
  message?: Message;
  failure?: FailurePresentation;
  slots?: Slots;
  anchorId: string;
  // Still streaming in: what it says is not final.
  writing: boolean;
  // Being written, and the reply row says it is taking longer than expected.
  overdue: boolean;
  // Its stock rendering failed and it has nothing else to show.
  bodyUnavailable: boolean;
  disabled: boolean;
  // Whether each of its blocks is answered, "1" or "0" in block order.
  answered: string;
  // Its actions follow it here (else after the plan).
  actions: boolean;
  rows: RowEvents;
  // Its place among all messages, while only a window of them is mounted.
  posInSet?: number;
  setSize?: number;
  // The awaited reply this row stands for until the reply starts.
  waiting?: PartDataMap["writingIndicator"] & { phase: "waiting" | "expected" };
  // What the reply row says, which describes the reply not started yet.
  describedBy?: string;
}) {
  const { format: t, markdownImages, extraUrlSchemes } = useProvider();
  const parse = useMemo(() => {
    if (!message) return undefined;
    const source = bodySource(message);
    return (made: () => ReactNode) => rows.parses.get(message.id, source, made);
  }, [rows, message]);
  // The placeholder has every child a reply has, in the same order, so the
  // reply that takes it keeps the bubble, the body and the indicator.
  const sender = message ? senderName(message, t) : t("chat.roleAssistant");
  const awaiting = !message && waiting ? waiting : undefined;
  return (
    <article
      id={message ? anchorId : undefined}
      tabIndex={-1}
      data-message-id={message?.id}
      data-reply-placeholder={message ? undefined : ""}
      data-role={message?.role ?? "assistant"}
      aria-busy={writing || !message ? true : undefined}
      // With only some messages mounted, each says where it stands among
      // all of them, as the articles of a feed do (WAI-ARIA 1.2, "feed").
      aria-posinset={posInSet}
      aria-setsize={setSize}
      // Named by its sender, whatever the bubble renders.
      aria-label={sender}
      aria-describedby={message ? undefined : describedBy}
      // Nothing to show: the bubble is not drawn empty.
      data-body-unavailable={bodyUnavailable ? "" : undefined}
      data-wp-owned=""
    >
      <Part
        name="bubble"
        slots={slots}
        data={
          message
            ? {
                message: {
                  id: message.id,
                  role: message.role,
                  sender: normalizeSender(message.sender),
                  content: message.content,
                  status: message.status,
                  versionIndex: message.versionIndex,
                  versionCount: message.versionCount,
                  blocks: message.blocks.map(blockSummary),
                  ...(message.attachments
                    ? {
                        attachments: attachmentsOf(
                          message.attachments,
                          true,
                        ).map((file) => ({ ...file })),
                      }
                    : {}),
                },
              }
            : {
                reply: {
                  phase: awaiting?.phase ?? "waiting",
                  overdue: awaiting?.overdue ?? false,
                  ...(awaiting?.label !== undefined && {
                    label: awaiting.label,
                  }),
                },
              }
        }
      >
        {/* Seen first in the bubble; said once, as the article's name. */}
        <span data-sender="" aria-hidden="true" data-wp-owned="">
          <SenderAvatar
            src={message?.sender?.avatarUrl}
            images={markdownImages}
            extraSchemes={extraUrlSchemes}
          />
          {sender}
        </span>
        <BodyOf.Provider value={message?.id}>
          <ParseOf.Provider value={parse}>
            <Markdown
              text={message?.content ?? ""}
              writing={writing}
              sources={message?.sources}
            />
          </ParseOf.Provider>
        </BodyOf.Provider>
        {attachmentsOf(message?.attachments, true).length ? (
          <ul className="wp-attachments" data-wp-owned="">
            {attachmentsOf(message?.attachments, true).map((file, index) => (
              <li key={`${file.id ?? file.name}-${index}`} data-wp-owned="">
                {isSafeUrl(file.url, extraUrlSchemes) ? (
                  <a
                    className="wp-attachment-name"
                    href={file.url}
                    data-wp-owned=""
                  >
                    {file.name}
                  </a>
                ) : (
                  <span className="wp-attachment-name" data-wp-owned="">
                    {file.name}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {/* Seen in the bubble; said once, by the reply row. */}
        {failure ? null : writing || awaiting ? (
          <Part
            name="writingIndicator"
            slots={slots}
            data={
              awaiting
                ? {
                    phase: awaiting.phase,
                    overdue: awaiting.overdue,
                    ...(awaiting.label !== undefined && {
                      label: awaiting.label,
                    }),
                  }
                : { phase: "writing", overdue }
            }
          >
            <span data-writing="" aria-hidden="true" data-wp-owned="">
              {awaiting
                ? (awaiting.label ??
                  t(
                    awaiting.phase === "expected"
                      ? "reply.expected"
                      : "reply.waiting",
                  ))
                : t("reply.writing")}
            </span>
          </Part>
        ) : message?.status === "stopped" ? (
          <span data-stopped="" data-wp-owned="">
            {t("reply.stopped")}
          </span>
        ) : message?.status === "failed" ||
          message?.status === "unavailable" ? (
          // Seen in the reply it is about; said once, by the message region,
          // not the reply row.
          <span data-reply-ended={message.status} data-wp-owned="">
            {t(`reply.${message.status}`)}
          </span>
        ) : null}
        <InWrittenReply.Provider value={writing}>
          {(message?.blocks ?? []).map((block, index) => {
            const isAnswered = answered[index] === "1";
            return (
              <Part
                key={block.id}
                name="widgetFrame"
                slots={slots}
                data={{ block: blockSummary(block) }}
              >
                <div
                  data-open-card={
                    block.type === "card" && !isAnswered ? "true" : undefined
                  }
                  data-wp-owned=""
                >
                  <Widget
                    block={block}
                    disabled={disabled || isAnswered}
                    onReply={rows.respond(block, message!.id)}
                  />
                  {block.answered ? <Answered block={block} /> : null}
                </div>
              </Part>
            );
          })}
        </InWrittenReply.Provider>
      </Part>
      {failure && message ? (
        <ReplyFailureText
          failure={failure}
          announce={message.role !== "assistant"}
        />
      ) : null}
      {actions && message ? (
        <RowActions slots={slots} message={message} />
      ) : null}
    </article>
  );
});
function ChatBody({
  ref: handleRef,
  instanceKey,
  slots: givenSlots,
  features,
  layout = "panel",
  shortcuts,
  conversations = [],
  conversationSource,
  quota,
  onStop,
  suggestions = [],
}: WaypointChatProps) {
  // Inline slots with the same parts keep one identity, so the rows they
  // reach are not rendered again.
  const slots = useStable(givenSlots);
  const instanceId = useId();
  const [firstColumn] = useState(() => layout === "column");
  const [loadingStatus] = useState(createLoadingStatus);
  const provider = context();
  const { client, format: t, tokens, period } = provider;
  const state = useWaypointSnapshot();
  const clientOwner = ownerKey(client, "");
  const root = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const suggestionFocus = useRef<(() => void) | undefined>(undefined);
  const suggestionEnter = useRef(false);
  const insertedSuggestion = useRef<string | undefined>(undefined);
  useEffect(() => {
    suggestionEnter.current = false;
    insertedSuggestion.current = undefined;
    const document = root.current?.ownerDocument;
    if (!document) return;
    const clear = () => {
      suggestionEnter.current = false;
    };
    const keyup = (event: KeyboardEvent) => {
      if (event.key === "Enter") clear();
    };
    const focusout = (event: FocusEvent) => {
      if (
        !root.current ||
        !composedContains(root.current, event.relatedTarget as Node | null)
      )
        clear();
    };
    document.addEventListener("keyup", keyup);
    document.addEventListener("focusout", focusout);
    document.addEventListener("visibilitychange", clear);
    document.defaultView?.addEventListener("blur", clear);
    return () => {
      clear();
      document.removeEventListener("keyup", keyup);
      document.removeEventListener("focusout", focusout);
      document.removeEventListener("visibilitychange", clear);
      document.defaultView?.removeEventListener("blur", clear);
    };
  }, [client, state.conversationId]);
  const edits = messageEdits(client);
  const editProblem = useSyncExternalStore(
    edits.subscribe,
    edits.shownProblem,
    edits.shownProblem,
  );
  const changeDraft = (value: string) => {
    void client.setDraft(value);
  };
  const suggestionUnavailable =
    state.conversationUnavailable || (state.sending && !!state.draft.trim());
  useLayoutEffect(() => {
    const move = suggestionFocus.current;
    suggestionFocus.current = undefined;
    move?.();
  });
  // The files the user picked for the next message. Nothing is uploaded
  // until it is sent, and the message that carries them keeps them. The
  // mirror lets the picker read, in the same tick, what its change kept.
  const [files, setFiles] = useOwnedState<readonly AttachmentUpload[]>(
    period,
    [],
  );
  const filesRef = useOwnedValue(period, () => ({
    current: [] as readonly AttachmentUpload[],
  }));
  // The conversation the files were picked in.
  const [pickedIn, setPickedIn] = useOwnedState<string>(period);
  const changeFiles = (
    update: (
      current: readonly AttachmentUpload[],
    ) => readonly AttachmentUpload[],
  ) => {
    filesRef.current = update(filesRef.current);
    setFiles(filesRef.current);
    setPickedIn(state.conversationId);
  };
  // A file is still being read: the composer's send waits for it.
  const [reading, setReading] = useOwnedState(period, false);
  // The picker forgets what it said when the composer sends.
  const [sent, setSent] = useOwnedState(period, 0);
  // Files dropped because the conversation turned out to take a form are
  // said, not silently lost.
  const [formDropped, setFormDropped] = useOwnedState(period, false);
  const wasForm = useRef(false);
  // The conversation a read started in: the files it reads belong to it,
  // and a notice about them belongs to it too.
  const [readIn, setReadIn] = useOwnedState<string>(period);
  // The files belong to the conversation they were picked in.
  useEffect(() => {
    filesRef.current = [];
    setFiles([]);
    setFormDropped(false);
    wasForm.current = false;
  }, [state.conversationId]);
  // A conversation that turns out to take a form drops the picked files
  // the moment it becomes one, and says so.
  useEffect(() => {
    const form = state.conversation?.mode === "form-fill";
    // A read of another conversation says nothing about this one.
    const mine = readIn === state.conversationId;
    if (
      form &&
      !wasForm.current &&
      (filesRef.current.length || (reading && mine))
    ) {
      filesRef.current = [];
      setFiles([]);
      setFormDropped(true);
    }
    // A conversation that stops taking a form never keeps the form's
    // words above files it now accepts.
    if (!form && wasForm.current) setFormDropped(false);
    wasForm.current = form;
  }, [state.conversation?.mode, reading, readIn, state.conversationId]);
  // The message goes with the files the user picked. They leave with the
  // message that queued them; a message that never queued keeps them with
  // the draft it kept.
  // Why the composer cannot act, read by the button, by the words beside
  // it and by the description it carries.
  // Negotiation has completed: the protocol and the capabilities are set
  // together, and the protocol stays unset before that and after a failed
  // startup negotiation.
  const agreed = state.protocol !== null;
  const formMode = state.conversation?.mode === "form-fill";
  // Files count only in the conversation they were picked in, and never in
  // a form-fill conversation, in this very render: not only after the
  // effects that drop them have run.
  const ownFiles = pickedIn === state.conversationId && !formMode ? files : [];
  // A message of files alone goes only to a host that agreed to take one,
  // which the client offers only with an upload port.
  const textlessAllowed =
    agreed &&
    !!state.attachmentPolicy &&
    state.capabilities.includes("attachment-only-messages");
  const textless = ownFiles.length > 0 && !state.draft.trim();
  const hasMessage = !!state.draft.trim() || (textless && textlessAllowed);
  // The reason is said only once the host has answered without the
  // capability.
  const needsText = textless && agreed && !textlessAllowed;
  const pickFull = ownFiles.length >= MAX_ATTACHMENTS;
  const pickBusy = state.sending;
  const pickGone = state.conversationUnavailable;
  const filesRequired =
    !!state.draftAttachmentsUnavailable && ownFiles.length === 0;
  const reason = pickGone
    ? undefined
    : pickBusy
      ? t("chat.sending")
      : pickFull
        ? t("composer.tooMany", { max: String(MAX_ATTACHMENTS) })
        : undefined;
  const send = () => {
    if (!hasMessage || replyInFlight(state) || reading || filesRequired) return;
    setFormDropped(false);
    const chosen = ownFiles;
    const request = client.send(formMode ? undefined : chosen);
    if (formMode) return;
    void request.then((queued) => {
      if (!queued) return;
      // Only the files this message took leave: ones picked while it was
      // on its way stay for the next message.
      changeFiles((current) =>
        current.filter((kept) => !chosen.includes(kept)),
      );
      setSent((count) => count + 1);
    });
  };
  const transcript = useRef<HTMLDivElement>(null);
  const conversationAlert = useRef<HTMLDivElement>(null);
  const transcriptContent = useRef<HTMLDivElement>(null);
  // Message bodies whose stock rendering failed, said once below. Kept in
  // place, with a version to render again, so many reports stay linear.
  const failedBodies = useOwnedValue(period, () => new Set<string>());
  // The parts of this chat, not of another on the page, whose code did not
  // load; one that has loaded since no longer counts.
  const shownIn = ownerKey(client, state.conversationId);
  const lostChunks = useOwnedValue(shownIn, () => new Set<Chunk<unknown>>());
  const [, setFailureVersion] = useState(0);
  const [renderRetry, setRenderRetry] = useState(0);
  const renderFailures = useMemo(
    () => ({
      retry: renderRetry,
      report(id: string, failed: boolean) {
        if (failedBodies.has(id) === failed) return;
        if (failed) failedBodies.add(id);
        else failedBodies.delete(id);
        setFailureVersion((version) => version + 1);
      },
      lose(chunk: Chunk<unknown>) {
        if (lostChunks.has(chunk)) return;
        lostChunks.add(chunk);
        setFailureVersion((version) => version + 1);
      },
    }),
    [renderRetry, failedBodies, lostChunks],
  );
  const markdownLoad = useChunk(markdownChunk);
  const lost = [
    { chunk: messageActionsChunk, load: useChunk(messageActionsChunk) },
    { chunk: blocksChunk, load: useChunk(blocksChunk) },
    { chunk: markdownChunk, load: markdownLoad },
  ].filter(({ chunk, load }) => lostChunks.has(chunk) && notLoaded(load));
  const { isAnswered, reply: answerCard } = useBlockReply();
  // The answer pressed on a card loses focus while the card waits for the
  // host. Once the card shows what the host holds, focus goes back to it
  // when the card is open, or on to the composer when it is answered.
  const pressedAnswer = useRef<Element | null>(null);
  const answeredElsewhere = useOwnedValue(period, () => ({
    current: null as Problem | null,
  }));
  // Card answers sent here, by reply id, until the read after them settles:
  // a problem one of them caused waits for that read, so the alert says
  // only what it shows.
  const checking = useOwnedValue(period, () => ({
    current: new Set<string>(),
  }));
  // A replaced client's late answer must not run the focus move below.
  const [settledCards, settleCard] = useOwnedState(period, 0);
  const [confirming, setConfirming] = useOwnedState(period, false);
  const [shownConfirmation, showConfirmation] = useState<ConfirmationRecord>();
  // The token this window found replaced at its press.
  const [changed, setChanged] = useOwnedState<string>(period);
  const reload = useRefresh(() => client.refresh());
  // The problem's Retry: owned here, so a new problem keeps it reserved.
  const retrying = useRefresh(() => client.refresh());
  const recovery = usePlanView();
  const B = provider.primitives.button;
  const T = provider.primitives.textarea;
  // A host's own panels, beside the transcript: only when it gives some.
  const extraPanels = !!(slots?.extraPanels || provider.parts?.extraPanels);
  const hintId = useDomId("hint");
  const pendingId = useDomId("pending");
  const rowWordsId = useDomId("reply-words");
  const hostBusyId = useDomId("host-busy");
  const alertId = useDomId("alert");
  const pickerStatusId = useDomId("picker-status");
  const pickerReasonId = useDomId("picker-reason");
  const requiredFilesId = useDomId("required-files");
  const suggestionReasonId = useDomId("suggestion-reason");
  const enabled = (capability: Capability) =>
    (state.conversation?.mode !== "form-fill" ||
      capability === "form-fill" ||
      capability === "widgets") &&
    state.capabilities.includes(capability) &&
    (!features || features.includes(capability));
  // The saved requests' lists: the client's own load status, which only
  // its latest load sets, whoever started it; a failure has a Retry.
  const flowList = state.flowsLoad === "idle" ? "loading" : state.flowsLoad;
  const loadFlows = () => void client.loadFlows().catch(() => {});
  useEffect(() => {
    client.loadFlows().catch(() => {});
  }, [client]);
  // The Markdown chunk loads while the conversation is read, once the page
  // is idle, so the first reply's text does not wait for it after the read.
  // A message body that mounts first asks for it at once.
  useEffect(() => {
    const ask = () => markdownChunk.request();
    if (typeof requestIdleCallback === "function") {
      const idle = requestIdleCallback(ask, { timeout: 1000 });
      return () => cancelIdleCallback(idle);
    }
    const timer = setTimeout(ask, 0);
    return () => clearTimeout(timer);
  }, []);
  // Every focus decision belongs to this client and the conversation it
  // shows: a replaced client owns nothing the previous one started.
  const chatFocus = useChatFocusRoot(
    root,
    ownerKey(client, state.conversationId),
    field,
    transcript,
    (id) => ownerKey(client, id),
    conversationAlert,
  );
  const focusSuggestion = (draft: string) => {
    const owner = chatFocus.value.owner();
    const origin = chatFocus.value.originFor("suggestion");
    return () => {
      const chat = chatFocus.value.root();
      const document = chat?.ownerDocument;
      const canFocusFromAncestor = (): boolean => {
        const active = document && deepActiveElement(document);
        return (
          !!document &&
          (!active ||
            active === document.body ||
            (!!chat && composedContains(active, chat)))
        );
      };
      const nowhere = canFocusFromAncestor();
      const guard = {
        origin,
        owner,
        stillCurrent: () =>
          !isReplaced(period) && chatFocus.value.owner() === owner,
      };
      if (
        client.getSnapshot().draft === draft &&
        (nowhere && origin && chat
          ? moveFocus(field.current, {
              ...guard,
              root: chat,
              preventScroll: true,
              authorize: () =>
                origin.valid &&
                origin.owner === owner &&
                canFocusFromAncestor(),
            })
          : focusFor(chatFocus.value, field.current, guard))
      )
        field.current?.setSelectionRange(draft.length, draft.length);
      if (nowhere) retireOrigin(origin);
    };
  };
  // Notices can disappear and a composer can become disabled after a handoff.
  const transcriptHandoff = useHandoff(() => [chatFocus.value.transcript()]);
  const messages = state.conversation?.messages ?? [];
  const indexed = state.history?.outline;
  const outlineMessages = useMemo<readonly TranscriptEntry[]>(() => {
    if (!indexed) return messages;
    const loaded = new Map(messages.map((message) => [message.id, message]));
    const entries: TranscriptEntry[] = indexed.map(
      (entry) => loaded.get(entry.id) ?? entry,
    );
    const known = new Set(indexed.map((entry) => entry.id));
    return [
      ...entries,
      ...messages.filter((message) => !known.has(message.id)),
    ];
  }, [indexed, messages]);
  const shownId = state.conversation?.id;
  // The outline's disclosure is kept per shown conversation; a switch
  // collapses it.
  const [outline, setOutline] = useOwnedState<{
    conversationId?: string;
    open: boolean;
    query: string;
  }>(period, { open: false, query: "" });
  if (outline.conversationId !== shownId)
    setOutline({ conversationId: shownId, open: false, query: "" });
  const outlineOpen = outline.conversationId === shownId && outline.open;
  const anchorPrefix = `wp${instanceId.replace(/[^\w-]/g, "")}`;
  const anchor = (messageId: string) =>
    `${anchorPrefix}-${messageId.replace(/[^A-Za-z0-9-]/gu, (character) => `_${character.codePointAt(0)}_`)}`;
  const navigationEmptyPause = useRef(false);
  const position = useTranscriptPosition(
    transcript,
    transcriptContent,
    shownId === undefined ? undefined : ownerKey(client, shownId),
    messages.length,
    state,
    navigationEmptyPause,
  );
  // Back to latest, pressed or by its key: the end, pinned, focus on the box.
  const toLatest = () => {
    const origin = chatFocus.value.originFor("latest");
    navigation.supersede();
    position.toLatest();
    focusFor(chatFocus.value, transcript.current, {
      origin,
      owner: chatFocus.value.owner(),
    });
  };
  // Read after mount: rendering never reads browser globals, so the server
  // and the first client render agree on the Control form.
  const [platform, setPlatform] = useState<ShortcutPlatform>("other");
  useLayoutEffect(() => setPlatform(shortcutPlatform()), []);
  const composerKeys = useShortcut(
    "focusComposer",
    shortcuts?.focusComposer ?? "/",
    platform,
  );
  const sendKeys = useShortcut("send", shortcuts?.send ?? "Enter", platform);
  const latestKeys = useShortcut(
    "latest",
    shortcuts?.latest ?? "Mod+ArrowDown",
    platform,
  );
  // Focus is where the key does nothing, so its hint is not shown.
  const [keysHeld, setKeysHeld] = useState(false);
  const messageIds = useMemo(
    () => messages.map((message) => message.id),
    [messages],
  );
  const outlineIds = useMemo(
    () => (indexed ? outlineMessages.map((message) => message.id) : messageIds),
    [indexed, outlineMessages, messageIds],
  );
  const outlinePositions = useMemo(
    () =>
      indexed
        ? new Map(outlineIds.map((id, index) => [id, index + 1]))
        : undefined,
    [indexed, outlineIds],
  );
  // Under client-message-ids (the snapshot then lists awaitedReplies) the
  // feed has three parts: the conversation's messages; the messages not
  // read back yet (being sent, Sent, or not sent), where a streamed copy of
  // one is drawn in its place; and at the end the reply in progress or,
  // while the newest send waits, a placeholder for its reply. Without it
  // the feed is the messages, then the pending rows.
  const awaited = state.awaitedReplies;
  const echo = awaited !== undefined;
  const newest = awaited?.at(-1);
  const waitingFor =
    newest && (newest.state === "waiting" || newest.state === "overdue")
      ? newest
      : undefined;
  // The placeholder is drawn from mount on: a server render, and the first
  // client render it hydrates, end at the user's message.
  const [mountedFeed, setMountedFeed] = useState(false);
  useLayoutEffect(() => setMountedFeed(true), []);
  const live = useOwnedValue(period, () => ({ current: liveKeys(shownId) }));
  if (live.current.visit !== shownId) live.current = liveKeys(shownId);
  const byId = new Map(messages.map((message) => [message.id, message]));
  {
    // A placeholder drawn at the last commit becomes the reply in place:
    // the first reply that started since, or the first reply a read shows
    // after the answered send's copy, if it was not drawn yet.
    const was = live.current;
    if (echo && was.drawn) {
      let taker = state.unreadReplies?.find((id) => !was.owners.has(id));
      const answer = newest?.answeredBy;
      if (
        !taker &&
        answer !== undefined &&
        byId.has(answer) &&
        !was.owners.has(answer) &&
        !was.messages.some((shown) => shown.id === answer)
      )
        taker = answer;
      if (taker) {
        was.owners.set(taker, was.drawn);
        was.drawn = undefined;
      }
    }
  }
  const keyOf = (id: string) =>
    live.current.owners.get(id) ?? `${clientOwner}:message:${id}`;
  // Messages drawn in the second or third part are not drawn in the first.
  const drawnLater = new Set<string>();
  const tail: FeedRow[] = [];
  {
    const placed = new Set<string>();
    const unshown = (id: string, as: string | undefined, row: FeedRow) => {
      if (placed.has(id)) return;
      placed.add(id);
      const message = as === undefined ? undefined : byId.get(as);
      if (message) drawnLater.add(message.id);
      tail.push(
        message ? { kind: "message", key: keyOf(message.id), message } : row,
      );
    };
    const order = new Map(
      (awaited ?? []).map((entry, index) => [entry.id, index]),
    );
    const rows = new Set(state.pending.map((pending) => pending.id));
    const unrowed = (awaited ?? []).filter(
      (entry) => entry.status !== "stored" && !rows.has(entry.id),
    );
    let next = 0;
    const entryRow = (entry: AwaitedReply) =>
      unshown(entry.id, entry.streamedAs, {
        kind: "entry",
        key: `${clientOwner}:pending:${entry.id}`,
        entry,
      });
    // In send order: a message with no row before the rows sent after it.
    // A row with no entry (restored, or from another tab) was sent before
    // this client's entries, so it places none of them.
    for (const pending of state.pending) {
      const at = order.get(pending.id);
      while (
        at !== undefined &&
        next < unrowed.length &&
        order.get(unrowed[next]!.id)! < at
      )
        entryRow(unrowed[next++]!);
      unshown(
        pending.id,
        pending.streamedAs ??
          (at === undefined ? undefined : awaited![at]!.streamedAs),
        {
          kind: "pending",
          key: `${clientOwner}:pending:${pending.id}`,
          pending,
        },
      );
    }
    while (next < unrowed.length) entryRow(unrowed[next++]!);
    for (const id of state.unreadReplies ?? []) {
      const message = byId.get(id);
      if (!message || drawnLater.has(id)) continue;
      drawnLater.add(id);
      tail.push({ kind: "message", key: keyOf(id), message });
    }
  }
  const placeholderRow: FeedRow | undefined =
    mountedFeed &&
    echo &&
    waitingFor &&
    !state.unreadReplies?.some((id) => byId.has(id))
      ? {
          kind: "placeholder",
          key: `${clientOwner}:live:${live.current.owners.size}`,
        }
      : undefined;
  if (placeholderRow) tail.push(placeholderRow);
  const shownMessages = drawnLater.size
    ? messages.filter((message) => !drawnLater.has(message.id))
    : messages;
  const shownIds = drawnLater.size
    ? shownMessages.map((message) => message.id)
    : messageIds;
  const firstOrder = drawnLater.size
    ? outlineIds.filter((id) => !drawnLater.has(id))
    : outlineIds;
  const feedSize = firstOrder.length + tail.length;
  const firstPositions = drawnLater.size
    ? new Map(firstOrder.map((id, index) => [id, index + 1]))
    : outlinePositions;
  // The feed counts every article under client-message-ids; without it,
  // the messages, as before.
  const feedCount = echo ? feedSize : messages.length;
  useLayoutEffect(() => {
    live.current.drawn = placeholderRow?.key;
    live.current.messages = messages;
  });
  const transcriptWindow = useTranscriptWindow(
    transcript,
    transcriptContent,
    shownIds,
    position.pinned,
    position.anchorId(),
    period,
    position.reconcile,
  );
  const navigation = useMessageNavigation({
    client,
    ref: handleRef,
    root,
    transcript,
    position,
    keepEmptyPaused: navigationEmptyPause,
    format: t,
    recordFocus: (target) => recordTranscriptFocus({ target }),
    reveal: (id, callback) => transcriptWindow.reveal(id, callback, callback),
  });
  const [pageTarget, setPageTarget] = useOwnedState<{
    id: string;
    onReveal: () => void;
    effects: NavigationEffects;
  }>(period);
  useEffect(() => {
    if (!pageTarget) return;
    if (!pageTarget.effects.valid()) {
      setPageTarget(undefined);
      return;
    }
    if (!messageIds.includes(pageTarget.id)) return;
    transcriptWindow.reveal(pageTarget.id, pageTarget.onReveal);
    setPageTarget(undefined);
  }, [pageTarget, messageIds, transcriptWindow]);
  const revealMessage = (
    id: string,
    onReveal: () => void,
    onMissed?: () => void,
    effects = navigation.effects(),
  ) => {
    if (!effects.valid()) return;
    const reveal = () => effects.run(onReveal);
    const missed = () => effects.run(() => onMissed?.());
    if (messageIds.includes(id)) transcriptWindow.reveal(id, reveal);
    else
      void client.loadMessage(id).then((loaded) => {
        if (!effects.valid()) return;
        if (loaded) setPageTarget({ id, onReveal: reveal, effects });
        else missed();
      }, missed);
  };
  useEffect(() => {
    const element = transcript.current;
    if (!element || !state.history?.hasOlder) return;
    const older = () => {
      const history = client.getSnapshot().history;
      if (
        element.scrollTop <= 1 &&
        history?.hasOlder &&
        !history.loading &&
        !history.failed
      )
        void client.loadOlder();
    };
    element.addEventListener("scroll", older, { passive: true });
    return () => element.removeEventListener("scroll", older);
  }, [client, shownId, state.history?.hasOlder]);
  // A link to a message the window has not mounted (the page's address
  // names its anchor) mounts it, then shows it at the top of the box.
  const revealLinked = () => {
    let hash: string;
    try {
      hash = decodeURIComponent(location.hash.slice(1));
    } catch {
      // An address fragment that is not valid percent-encoding names no message.
      return;
    }
    const linked = hash.startsWith(`${anchorPrefix}-`)
      ? messageIds.find((id) => anchor(id) === hash)
      : undefined;
    if (linked) {
      navigation.supersede();
      revealMessage(linked, () => position.toMessage(linked));
    }
  };
  const revealLinkedNow = useRef(revealLinked);
  revealLinkedNow.current = revealLinked;
  const windowed = transcriptWindow.windowed;
  useEffect(() => {
    if (!windowed || typeof location === "undefined") return;
    const changed = () => revealLinkedNow.current();
    changed();
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, [windowed]);
  // The feed's keys (WAI-ARIA Authoring Practices, feed pattern): Page
  // Down and Page Up move focus to the next and previous message, mounting
  // it first; Control+End and Control+Home move it to what can be focused
  // after and before the feed. A field or widget inside a message keeps
  // its own keys.
  const feedKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as Element;
    const article = target.closest(
      "article[data-message-id], article[data-pending-id], article[data-reply-placeholder]",
    );
    if (!article || keepsKeys(target)) return;
    const feed = event.currentTarget;
    const origin = chatFocus.value.originFor("feed");
    const owner = chatFocus.value.owner();
    if (event.ctrlKey && (event.key === "Home" || event.key === "End")) {
      const before = event.key === "Home";
      const root = feed.closest(".waypoint") ?? feed.ownerDocument.body;
      const candidates = [
        ...root.querySelectorAll<HTMLElement>(FOCUSABLE),
      ].filter(
        (element) =>
          !feed.contains(element) &&
          focusable(element) &&
          element.tabIndex >= 0 &&
          !!(
            feed.compareDocumentPosition(element) &
            (before
              ? Node.DOCUMENT_POSITION_PRECEDING
              : Node.DOCUMENT_POSITION_FOLLOWING)
          ),
      );
      const next = before ? candidates.at(-1) : candidates[0];
      if (!next) return;
      event.preventDefault();
      navigation.activation(event.nativeEvent);
      navigation.supersede();
      focusFor(chatFocus.value, next, { origin, owner });
      return;
    }
    if (event.key !== "PageDown" && event.key !== "PageUp") return;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
      return;
    // The first part's messages, then the rows after them, as the feed
    // lists them. The rows after them are always mounted, after the window.
    const articles = [
      ...feed.querySelectorAll<HTMLElement>(":scope > article"),
    ];
    const after = tail.length ? articles.slice(-tail.length) : [];
    const inTail = after.indexOf(article as HTMLElement);
    const messageId = article.getAttribute("data-message-id");
    const at =
      inTail >= 0
        ? firstOrder.length + inTail
        : messageId !== null
          ? firstOrder.indexOf(messageId)
          : -1;
    const next = at + (event.key === "PageDown" ? 1 : -1);
    if (at < 0 || next < 0 || next >= firstOrder.length + after.length) return;
    event.preventDefault();
    navigation.activation(event.nativeEvent);
    navigation.supersede();
    if (next >= firstOrder.length) {
      focusFor(chatFocus.value, after[next - firstOrder.length]!, {
        origin,
        owner,
      });
      return;
    }
    const id = firstOrder[next]!;
    revealMessage(id, () =>
      focusFor(chatFocus.value, position.toMessage(id), { origin, owner }),
    );
  };
  const replacementFocus = useHandoff(
    () => [field.current, chatFocus.value.transcript()],
    undefined,
    shownIn,
  );
  // A held Enter must not reach the draft or another plan's actions.
  const recoveryRoot = useRef<Element | null>(null);
  const planHandoff = useHandoff(
    // Recovery owns its controls across commits while the panel remains mounted.
    (removed) => {
      if (removed.isConnected || recoveryRoot.current?.isConnected) return [];
      const target = chatFocus.value.transcript();
      // The live region stays mounted even when there is no problem to read.
      if (target === conversationAlert.current && !target?.textContent?.trim())
        return [];
      return [target];
    },
    (removed) => !removed.isConnected,
  );
  // F6: the message, outline link or Back to latest that had focus, so its
  // removal can hand focus on within the same shown conversation; under
  // client-message-ids also the placeholder, and a message not read back
  // yet, by its client id.
  const transcriptFocus = useRef<
    | {
        kind: "message" | "link" | "latest" | "placeholder" | "unshown";
        id?: string;
        element: Element;
        active: Element;
        effects: NavigationEffects;
        owner: string;
        shown?: string;
        order: string[];
      }
    | undefined
  >(undefined);
  const recordTranscriptFocus = (event: { target: EventTarget }) => {
    const target = event.target as Element;
    const order = messages.map((message) => message.id);
    const base = {
      owner: chatFocus.value.owner(),
      shown: shownId,
      order,
      active: target,
      effects: navigation.effects(false),
    };
    const link = target.closest("[data-outline-link]");
    const latest = target.closest("[data-back-to-latest]");
    const article = target.closest("article[data-message-id]");
    const waiting = target.closest("article[data-reply-placeholder]");
    const unshown = echo ? target.closest("article[data-pending-id]") : null;
    const inFeed = (element: Element | null): element is Element =>
      !!element && composedContains(transcript.current!, element);
    transcriptFocus.current = link
      ? {
          ...base,
          kind: "link",
          id: link.getAttribute("data-outline-link")!,
          element: link,
        }
      : latest
        ? { ...base, kind: "latest", element: latest }
        : inFeed(article)
          ? {
              ...base,
              kind: "message",
              id: article.getAttribute("data-message-id")!,
              element: article,
            }
          : inFeed(waiting)
            ? { ...base, kind: "placeholder", element: waiting }
            : inFeed(unshown)
              ? {
                  ...base,
                  kind: "unshown",
                  id: unshown.getAttribute("data-pending-id")!,
                  element: unshown,
                }
              : undefined;
  };
  useLayoutEffect(() => {
    const was = transcriptFocus.current;
    if (!was) return;
    if (!was.effects.valid()) {
      transcriptFocus.current = undefined;
      return;
    }
    if (was.element.isConnected) {
      if (!was.active.isConnected && navigation.completed()) {
        transcriptFocus.current = undefined;
        const effects = navigation.effects();
        effects.run(() =>
          focusFor(chatFocus.value, was.element as HTMLElement, {
            owner: was.owner,
            removed: was.active,
            stillCurrent: () =>
              was.effects.valid() && effects.valid() && !navigation.pending(),
          }),
        );
        return;
      }
      // A placeholder a message took is that message from now on.
      const id = was.element.getAttribute("data-message-id");
      if (was.kind === "placeholder" && id !== null)
        transcriptFocus.current = {
          ...was,
          kind: "message",
          id,
          order: messages.map((message) => message.id),
        };
      return;
    }
    transcriptFocus.current = undefined;
    const box = transcript.current;
    const scope = box?.parentElement;
    // The current elements are listed once; the remembered order is then
    // walked to the first survivor after the removed one, else before it.
    const nearest = (attribute: string, container?: Element | null) => {
      const current = new Map<string, HTMLElement>();
      for (const element of container?.querySelectorAll<HTMLElement>(
        `[${attribute}]`,
      ) ?? [])
        current.set(element.getAttribute(attribute)!, element);
      const at = was.order.indexOf(was.id!);
      for (let index = at + 1; index < was.order.length; index++) {
        const found = current.get(was.order[index]!);
        if (found) return found;
      }
      for (let index = at - 1; index >= 0; index--) {
        const found = current.get(was.order[index]!);
        if (found) return found;
      }
      return undefined;
    };
    // A message not read back yet hands focus to the copy drawn in its
    // place: the streamed one, or the stored one a read brought.
    const copyOf = (id: string) => {
      const snapshot = client.getSnapshot();
      const messages = snapshot.conversation?.messages ?? [];
      const entry = snapshot.awaitedReplies?.find((entry) => entry.id === id);
      // The core keeps a stored copy's id after a read stops holding it:
      // only a message the conversation still shows is the copy.
      return (
        [
          snapshot.pending.find((pending) => pending.id === id)?.streamedAs,
          entry?.streamedAs,
          entry?.messageId,
        ].find(
          (candidate) =>
            candidate !== undefined &&
            messages.some((message) => message.id === candidate),
        ) ??
        // Otherwise, or with no entry left, the copy by its client id.
        messages.find((message) => message.clientMessageId === id)?.id
      );
    };
    const mountedMessage = (id: string) =>
      [
        ...(box?.querySelectorAll<HTMLElement>("article[data-message-id]") ??
          []),
      ].find((element) => element.getAttribute("data-message-id") === id);
    const removalEffects = navigation.effects();
    const guard = {
      owner: was.owner,
      stillCurrent: () =>
        was.effects.valid() &&
        removalEffects.valid() &&
        chatFocus.value.owner() === was.owner &&
        client.getSnapshot().conversation?.id === was.shown,
      removed: was.element,
      fallback: box,
    };
    const copy = was.kind === "unshown" ? copyOf(was.id!) : undefined;
    // A copy the window has not mounted is mounted first, then focused.
    // It is a message the conversation shows, so this pages no history;
    // a copy that cannot be placed sends focus to the box.
    if (copy !== undefined && !mountedMessage(copy)) {
      revealMessage(
        copy,
        () => focusFor(chatFocus.value, position.toMessage(copy), guard),
        () => focusFor(chatFocus.value, box, guard),
        removalEffects,
      );
      return;
    }
    const streamed = (id: string) => {
      const as = copyOf(id);
      return as === undefined ? undefined : mountedMessage(as);
    };
    const target =
      was.kind === "message"
        ? (nearest("data-message-id", box) ?? box)
        : was.kind === "unshown"
          ? (streamed(was.id!) ?? box)
          : was.kind === "link"
            ? (nearest("data-outline-link", scope) ??
              scope?.querySelector<HTMLElement>(
                "nav[data-outline] [aria-expanded]",
              ) ??
              box)
            : box;
    focusFor(chatFocus.value, target, guard);
  });
  // The narrow conversation list (Table N): below 40rem of the chat's own
  // width the rail moves behind a toggle into a drawer.
  // A host's rail, from a slot or a provider part, counts as a rail: the
  // toggle, the drawer and the grid all follow this one condition.
  const hasRail =
    conversations.length > 0 ||
    !!conversationSource ||
    !!slots?.rail ||
    !!provider.parts?.rail;
  const column = layout === "column";
  const [narrow, setNarrow] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const railId = useDomId("rail");
  const railRetired = useRetiredOnSwitch(
    railOpen,
    chatFocus.value.owner(),
    () => setRailOpen(false),
  );
  // Focus last inside the drawer, for the handoff when it closes because
  // the chat became wide.
  const railFocused = useRef<
    { element: Element; id?: string; owner: string } | undefined
  >(undefined);
  // The drawer closes for a choice or for the width: neither returns focus
  // through the drawer's own way back.
  const choosing = useRef(false);
  const widening = useRef(false);
  const skipRailRestore = () => {
    const skip = choosing.current || widening.current;
    choosing.current = false;
    return skip;
  };
  // A choice in the drawer, the built-in list's or a host rail's.
  const chooseInRail = () => {
    // In the press: back to the toggle while the drawer's owner is still
    // current, then the switch may move focus on to the composer once its
    // read loads.
    const origin = chatFocus.value.originFor("rail-choice");
    choosing.current = true;
    focusFor(
      chatFocus.value,
      root.current?.querySelector<HTMLElement>("[data-rail-toggle] button"),
      { origin, owner: chatFocus.value.owner() },
    );
    setRailOpen(false);
  };
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || typeof ResizeObserver !== "function") return;
    const read = () => {
      // Host scaling changes the painted width but not the space for column tracks.
      const width = column
        ? element.offsetWidth
        : element.getBoundingClientRect().width;
      const rem = parseFloat(getComputedStyle(element).fontSize) || 16;
      // Not laid out yet (0): not narrow.
      setNarrow(width > 0 && width < 40 * rem);
    };
    const observer = new ResizeObserver(read);
    observer.observe(element);
    read();
    return () => observer.disconnect();
  }, [column]);
  const wasNarrow = useRef(narrow);
  useLayoutEffect(() => {
    if (wasNarrow.current && !narrow && railOpen) {
      widening.current = true;
      setRailOpen(false);
    }
    wasNarrow.current = narrow;
  }, [narrow, railOpen]);
  // N2: the drawer closed because the chat became wide while focus was in
  // it: on to the same conversation in the page rail, else the rail (the
  // built-in navigation, or a host rail's first control), else the
  // transcript box.
  useLayoutEffect(() => {
    if (!widening.current || railOpen) return;
    widening.current = false;
    const was = railFocused.current;
    railFocused.current = undefined;
    if (!was || was.element.isConnected) return;
    const page = root.current?.querySelector<HTMLElement>(
      '.wp-shell > [data-part="rail"]',
    );
    const firstControl = (within: HTMLElement | null | undefined) =>
      within
        ? [within, ...within.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
            focusable,
          )
        : undefined;
    // The built-in list's nav is found here because it carries tabIndex={-1}.
    const rail = firstControl(page);
    // Ids are compared, never put into a selector: a host's id may hold
    // any character.
    const item = was.id
      ? firstControl(
          [
            ...(page?.querySelectorAll<HTMLElement>("[data-conversation-id]") ??
              []),
          ].find((row) => row.getAttribute("data-conversation-id") === was.id),
        )
      : undefined;
    focusFor(chatFocus.value, item ?? rail ?? transcript.current, {
      owner: was.owner,
      stillCurrent: () => chatFocus.value.owner() === was.owner,
      removed: was.element,
      fallback: transcript.current,
    });
  });
  // FU13: how many distinct new assistant replies arrived since the
  // transcript was unpinned, for this client and conversation. The live
  // region already says each batch, so the count adds no announcement.
  const seenWhenUnpinned = useRef<
    { owner: string; ids: ReadonlySet<string> } | undefined
  >(undefined);
  const shownOwner = ownerKey(client, state.conversationId);
  if (position.pinned || !messages.length) seenWhenUnpinned.current = undefined;
  else if (seenWhenUnpinned.current?.owner !== shownOwner)
    seenWhenUnpinned.current = {
      owner: shownOwner,
      ids: new Set(messages.map((message) => message.id)),
    };
  const seen = seenWhenUnpinned.current;
  let newReplies = 0;
  if (seen) {
    // No seen row left: cannot tell prepended history from new replies.
    for (let at = messages.length, count = 0; at--;) {
      const { id, clientMessageId, role } = messages[at]!;
      if (seen.ids.has(id) || seen.ids.has(clientMessageId ?? "")) {
        newReplies = count;
        break;
      }
      if (role === "assistant") count++;
    }
  }
  /**
   * The stock renderer's module once its chunk has loaded, and whether message
   * bodies still wait for it: its first load has neither finished nor failed.
   * While a failed load is retried, they show their stored text.
   */
  const markdownModule =
    markdownLoad.status === "ready" ? markdownLoad.module : undefined;
  const markdownPending =
    markdownLoad.status === "idle" ||
    (markdownLoad.status === "loading" && !markdownLoad.retrying);
  // A replacement that can hide message text leaves what a message visibly
  // shows unknown: only the host's own excerpt may then name its content.
  const visibilityUnknown = Boolean(
    provider.renderers?.markdown ||
    provider.parts?.bubble ||
    provider.parts?.transcript ||
    slots?.bubble ||
    slots?.transcript,
  );
  // Each shown message is projected once per source and policy; the cache
  // keeps nothing of messages, conversations or clients no longer shown.
  const imagePolicyKey =
    provider.markdownImages?.cacheKey ?? provider.markdownImages?.allow;
  const projections = useRef(new ExcerptCache()).current;
  projections.begin(
    ownerKey(client, shownId ?? ""),
    [
      visibilityUnknown,
      provider.messageExcerpt,
      markdownModule,
      provider.markdownImages?.origin,
      imagePolicyKey,
      Boolean(provider.markdownImages?.allow),
      provider.extraUrlSchemes?.join(" "),
    ],
    messages.map((message) => ({
      id: message.id,
      source: visibilityUnknown ? message : message.content,
    })),
  );
  // What a message visibly shows, projected once per source and policy:
  // its excerpt and the outline's search are both made from it.
  const visibleTexts = useRef(new ShownCache<string>()).current;
  visibleTexts.begin(
    ownerKey(client, shownId ?? ""),
    [
      markdownModule,
      provider.markdownImages?.origin,
      imagePolicyKey,
      Boolean(provider.markdownImages?.allow),
      provider.extraUrlSchemes?.join(" "),
    ],
    messages.map((message) => ({ id: message.id, source: message.content })),
  );
  const visibleOf = (message: Message, markdown: MarkdownModule) =>
    visibleTexts.get(message.id, message.content, (content) =>
      markdown.visibleText(content, {
        images: provider.markdownImages,
        extraSchemes: provider.extraUrlSchemes,
      }),
    );
  const excerptOf = (message: Message) => {
    if (visibilityUnknown)
      return projections.get(message.id, message, (shown) => {
        const host = provider.messageExcerpt?.(shown);
        return host === undefined ? undefined : excerpt(host);
      });
    if (!markdownModule) return undefined;
    return projections.get(message.id, message.content, () =>
      excerpt(visibleOf(message, markdownModule)),
    );
  };
  // Each shown message's body is parsed once per version of what it says
  // (its text and sources); a message no longer shown takes its parse with
  // it at the next render.
  const parses = useRef(new ShownCache<ReactNode>()).current;
  const bodies = useMemo(
    () =>
      messages.map((message) => ({
        id: message.id,
        source: bodySource(message),
      })),
    [messages],
  );
  parses.begin(
    ownerKey(client, shownId ?? ""),
    [markdownModule, provider.extraUrlSchemes?.join(" "), renderRetry],
    bodies,
  );
  // Labels are made only while the outline shows them.
  const excerpts = outlineOpen
    ? outlineMessages.map((message) =>
        "revision" in message ? excerpt(message.text) : excerptOf(message),
      )
    : [];
  const failurePresentations = useMemo(
    () =>
      (state.replyFailures ?? []).map((record): FailurePresentation => ({
        record,
        view: record.failure.reason
          ? (provider.replyFailureText?.(record.failure) ?? {
              text: t(`reply.${record.status}`),
            })
          : { text: t(`reply.${record.status}`) },
      })),
    [state.replyFailures, provider.replyFailureText, t],
  );
  const failuresByMessage = useMemo(
    () =>
      new Map(
        failurePresentations
          .filter((failure) => failure.record.messageId)
          .map((failure) => [failure.record.messageId!, failure]),
      ),
    [failurePresentations],
  );
  const activeFailure = failurePresentations.find(
    (failure) => failure.record.active,
  );
  const unanchoredFailure = failurePresentations.find(
    ({ record }) =>
      record.failure.id === state.conversation?.replyFailure?.id &&
      (record.active || (record.failure.reason && provider.replyFailureText)) &&
      !messages.some((message) => message.id === record.messageId),
  );
  const failureAnnouncements = useMemo(
    () =>
      new Map(
        failurePresentations
          .filter((failure) =>
            messages.some(
              (message) =>
                message.id === failure.record.messageId &&
                message.role === "assistant",
            ),
          )
          .map((failure) => [failure.record.messageId!, failure.view.text]),
      ),
    [failurePresentations, messages],
  );
  const liveRegion = useRef<HTMLDivElement>(null);
  const announcement = useAnnouncements(
    period,
    state.conversation,
    excerptOf,
    t,
    liveRegion,
    failureAnnouncements,
    instanceKey,
    client,
    provider.assistantAnnouncements === "host",
  );
  // A flow run started by a press here. Focus moves to the composer only
  // when this run's own navigation succeeded and its conversation is
  // shown; a run that fails says so, with a Retry, and moves nothing.
  const flowTabsId = useDomId("flows");
  // A Retry that goes hands focus to the retried flow's row, else the panel.
  const retriedFlow = useRef("");
  const flowHandoff = useHandoff(() => {
    const panel = root.current?.querySelector(`[id="${flowTabsId}-panel"]`);
    return [
      // Compared, never put in a selector: an id may hold any character.
      [...(panel?.querySelectorAll("li[data-flow]") ?? [])]
        .find(
          (element) =>
            element.getAttribute("data-flow") === retriedFlow.current,
        )
        ?.querySelector("button"),
      panel,
    ];
  });
  const flowsPanel = useChunk(flowsChunk);
  const showsFlows = enabled("flows");
  useEffect(() => {
    if (showsFlows) flowsChunk.request();
  }, [showsFlows]);
  // A failed run's Retry sends the same logical run: its own copy of the
  // values, its run id, and the document they were reviewed against.
  const [failedFlow, setFailedFlow] = useOwnedState<{
    id: string;
    owner: string;
    values: Record<string, unknown>;
    runId: string;
    reviewed?: Flow;
  }>(period);
  // A Retry refused because the document changed opens the flow's drawer
  // again with the kept values.
  // It belongs to the client and conversation it was pressed in: shown
  // only there, and dropped once either changes, even while the panel is
  // hidden.
  const [reconfirm, setReconfirm] = useOwnedState<{
    id: string;
    values: Record<string, unknown>;
    token: object;
    owner: string;
  }>(period);
  const currentOwner = chatFocus.value.owner();
  useEffect(() => {
    if (reconfirm && reconfirm.owner !== currentOwner) setReconfirm(undefined);
  }, [reconfirm, currentOwner]);
  const runFlowPress = (
    flowId: string,
    values: Record<string, unknown> = {},
    reviewed?: Flow,
    runId = client.flowRunId(),
  ) => {
    // The client refuses a run while the conversation is gone; pressing
    // must not also drop the failed run's Retry.
    if (client.getSnapshot().conversationUnavailable) return;
    // The run belongs to the client it was pressed on; a replacement
    // client owns none of it.
    const pressed = client;
    const shownOwner = chatFocus.value.owner();
    const key = ownerKey(pressed, `flow:${flowId}`);
    const origin = chatFocus.value.originFor("run-flow", key);
    // Taken at the press: the host may change the object it receives.
    const pressedValues = { ...values };
    const retry = {
      id: flowId,
      owner: shownOwner,
      values: pressedValues,
      runId,
      reviewed,
    };
    setFailedFlow(undefined);
    void pressed.runFlow(flowId, values, { runId, reviewed }).then(
      (opened) => {
        const owner = opened && ownerKey(pressed, opened);
        focusFor(chatFocus.value, field.current, {
          origin,
          owner: key,
          stillCurrent: () =>
            !isReplaced(period) &&
            !!owner &&
            chatFocus.value.owner() === owner &&
            pressed.getSnapshot().conversation?.id === opened,
        });
      },
      (error: unknown) => {
        // A run that failed moved nothing; its Retry runs it again. One
        // refused because its document changed keeps that Retry and asks
        // for the values again first.
        retireOrigin(origin);
        setFailedFlow(retry);
        // Asked again only where it was pressed: a replaced client or
        // another conversation shown since owns none of it.
        if (
          (error as { id?: string } | undefined)?.id === "flow-changed" &&
          chatFocus.value.owner() === shownOwner
        )
          setReconfirm({
            id: flowId,
            values: pressedValues,
            token: {},
            owner: shownOwner,
          });
      },
    );
  };
  const row = state.replyState;
  // The reply being written, while the reply row says so: whatever ended it
  // (a failure, a lost stream) ends its busy state too.
  const last = conversationTail(messages);
  const writingId =
    (row === "writing" || row === "overdue") &&
    last?.role === "assistant" &&
    last.status === "writing"
      ? last.id
      : undefined;
  // The host ended the reply itself: the reply says so, and the message
  // region announces it, so the row's live region stays quiet.
  const endedInReply =
    last?.role === "assistant" &&
    (last.status === "failed" || last.status === "unavailable");
  // Held while a modal drawer makes the row inert; said once it is live.
  const replyRow = useRef<HTMLDivElement>(null);
  const { row: heldRow, stopping: heldStopping } = useHeldWhileInert(
    { row, stopping: client.isStoppingReply() },
    replyRow,
    period,
  );
  const rowView = replyRowView(heldRow, {
    presentation: state.replyPresentation,
    stopping: heldStopping,
  });
  const respond = (block: Block, messageId: string) => (reply: CardAnswer) => {
    const pressed = deepActiveElement(document);
    const id = cardReplyId(state.conversationId, messageId, block.id, reply);
    // A press while the same answer is in flight leaves the id to it;
    // otherwise this press frees it however the answer ends, a call that
    // failed outright included.
    const owned = !checking.current.has(id);
    checking.current.add(id);
    void answerCard(block, reply, messageId).then((outcome) => {
      if (owned) checking.current.delete(id);
      const now = client.getSnapshot();
      // Refused, and the read after it shows the card answered: it was
      // answered elsewhere (another tab, an earlier page), which the
      // problem then says instead of the generic refusal.
      if (
        outcome?.accepted === false &&
        outcome.problem?.code === "refused" &&
        now.problem === outcome.problem &&
        now.conversation?.messages
          .find((message) => message.id === messageId)
          ?.blocks.find((shown) => shown.id === block.id)?.answered
      )
        answeredElsewhere.current = now.problem;
      pressedAnswer.current = pressed;
      settleCard((count) => count + 1);
    });
  };
  useLayoutEffect(() => {
    const pressed = pressedAnswer.current;
    pressedAnswer.current = null;
    // Only while focus is still nowhere: not once the user went on.
    if (pressed)
      focusFor(
        chatFocus.value,
        [pressed, chatFocus.value.composer()].find(focusable),
        {
          owner: chatFocus.value.owner(),
          removed: pressed,
          fallback: chatFocus.value.transcript(),
        },
      );
  }, [settledCards]);
  const elsewhere =
    !!state.problem && state.problem === answeredElsewhere.current;
  const problemOverride =
    state.problem && !checking.current.has(state.problem.id)
      ? provider.problemText?.(state.problem, {
          answeredElsewhere: elsewhere,
        })
      : undefined;
  const problem =
    state.problem && !checking.current.has(state.problem.id)
      ? (problemOverride ??
        (elsewhere
          ? { text: t("chat.problem.answered") || t("chat.failure") }
          : defaultProblemText(state.problem, t)))
      : null;
  const plan = state.plan;
  const planView = recovery.view;
  const shownProblem = visibleProblem(state.problem, {
    checking: !!state.problem && checking.current.has(state.problem.id),
    planStopped: !!planView?.status,
    conversationUnavailable: state.conversationUnavailable,
  });
  // Where the problem is shown: one about a message that could not be sent
  // is shown with that message; any other is about the conversation and is
  // shown after the composer.
  const messageProblem =
    shownProblem &&
    state.pending.some((row) => row.failure && row.id === shownProblem.id)
      ? shownProblem
      : undefined;
  const conversationProblem =
    messageProblem || (shownProblem && editProblem === shownProblem)
      ? undefined
      : shownProblem;
  const showReconnect =
    state.streamUnavailable &&
    !state.conversationUnavailable &&
    !(
      conversationProblem &&
      (provider.problemText || problemAction(conversationProblem))
    );
  const problemFocus = useRef<{
    notice: boolean;
    element: Element;
    owner: string;
    announcement: number;
  } | null>(null);
  const recordProblemFocus = (notice: boolean) => (event: ReactFocusEvent) => {
    if (!composedContains(event.currentTarget, event.target)) return;
    problemFocus.current = {
      notice,
      element: event.target,
      owner: chatFocus.value.owner(),
      announcement: state.announcement,
    };
  };
  useLayoutEffect(() => {
    const was = problemFocus.current;
    if (!was) return;
    if (was.element.isConnected) {
      // The same Retry can outlast several problems beside it.
      if (was.notice && conversationProblem)
        was.announcement = state.announcement;
      return;
    }
    problemFocus.current = null;
    // A host action can hide itself without changing the problem.
    const same = was.announcement === state.announcement;
    if (conversationProblem && same && !was.notice) return;
    const changed = conversationProblem && !same;
    const alert = conversationAlert.current;
    if (changed && !focusable(alert)) return;
    const target = changed ? alert : chatFocus.value.composer();
    focusFor(chatFocus.value, target, {
      owner: was.owner,
      removed: was.element,
      stillCurrent: () => chatFocus.value.owner() === was.owner,
      fallback: chatFocus.value.transcript(),
    });
  });
  const confirmEntry = planView?.actions.find(
    (entry) => entry.id === "confirm",
  );
  const stopEntry = planView?.actions.find((entry) => entry.id === "stop");
  // Only a record bound to this plan, this conversation and its revision.
  const record = confirmationOf(plan, state.conversationId);
  // Rule: only the record shown is confirmed. The press checks, before any
  // await, that the client's current record still has the token rendered.
  const confirmShown = (token: string) => {
    if (confirming || isReplaced(period)) return;
    const now = client.getSnapshot();
    if (confirmationOf(now.plan, now.conversationId)?.token !== token) {
      setChanged(token);
      return;
    }
    setChanged(undefined);
    setConfirming(true);
    void client.confirmPlan().finally(() => setConfirming(false));
  };
  // The host's refusal of the confirmation attempt for the shown record,
  // as the client recorded it: never another reply's problem.
  const answer = state.confirmationRefusal;
  const refusal =
    answer?.token === record?.token && answer?.problemId === state.problem?.id
      ? state.problem?.confirmation?.reason
      : undefined;
  const replaced = changed !== undefined && changed !== record?.token;
  // Wide, the plan has its own column after the conversation. Narrow, it
  // is read where it is decided: after the messages, before the composer,
  // as a region of the conversation rather than a top-level aside.
  const PlanRegion = narrow ? "section" : "aside";
  const complete =
    !!record?.items.length &&
    record.items.every(
      (item) => item.before !== undefined || item.after !== undefined,
    );
  const hostConfirmation = !!(
    slots?.confirmation ||
    slots?.confirmBar ||
    provider.parts?.confirmation ||
    provider.parts?.confirmBar
  );
  const changesShown =
    plan?.state === "awaiting-confirmation" &&
    !planView?.readOnly &&
    complete &&
    (hostConfirmation || shownConfirmation === record);
  const planPanel =
    enabled("plans") && plan ? (
      <PlanRegion
        data-wp-owned=""
        key={chatFocus.value.owner() + plan.id}
        aria-label={t("chat.plan")}
        data-plan=""
        onFocusCapture={(event) => {
          const target = deepTarget(event.nativeEvent) as Element;
          // A drawer restores focus after this commit. Its return takes precedence.
          // A host's dialog around the whole chat is not such a drawer.
          const dialog = target.closest(
            `${DIALOG_SELECTOR}, ${MODAL_SELECTOR}`,
          );
          if (!dialog || dialog.contains(event.currentTarget)) {
            recoveryRoot.current = event.target.closest("[data-recovery]");
            planHandoff({ target });
          }
        }}
      >
        <PlanDiagram
          record={plan}
          slots={slots}
          view={planView}
          changesShown={changesShown}
        />
        <Part
          name="confirmBar"
          slots={slots}
          data={
            planView
              ? {
                  view: planView,
                  actions: planView.actions.filter((entry) =>
                    planView.status
                      ? entry.id === "confirm"
                      : entry.id === "confirm" || entry.id === "stop",
                  ),
                }
              : undefined
          }
        >
          {plan.state === "awaiting-confirmation" && !planView?.readOnly ? (
            <Part
              name="confirmation"
              slots={slots}
              data={record && { confirmation: record }}
            >
              <PlanChunk
                chunk={confirmationChunk}
                message="chat.confirmationUnavailable"
                resetKey={`${plan.id}:${record?.token}`}
              >
                {({ default: Confirmation }) => (
                  <Confirmation
                    record={record}
                    planId={plan.id}
                    entry={
                      confirmEntry &&
                      (confirming
                        ? { ...confirmEntry, available: false, busy: true }
                        : confirmEntry)
                    }
                    onConfirm={() => record && confirmShown(record.token)}
                    refusal={refusal}
                    override={problemOverride}
                    replaced={replaced}
                    complete={complete}
                    onShown={showConfirmation}
                    hostValues={
                      !!(
                        slots?.stepRow ||
                        slots?.planNode ||
                        provider.parts?.stepRow ||
                        provider.parts?.planNode ||
                        hostConfirmation
                      )
                    }
                  />
                )}
              </PlanChunk>
            </Part>
          ) : null}
          {!planView?.status && stopEntry ? (
            <ActionButton
              action={stopEntry}
              onPress={onStop ?? (() => client.stopPlan())}
            />
          ) : null}
        </Part>
        {planView?.status ? (
          <RecoveryPanel
            view={planView}
            onPress={recovery.press}
            slots={slots}
            sheet={recovery.sheet}
            hide={["confirm"]}
          />
        ) : null}
      </PlanRegion>
    ) : null;
  const hasAside = column ? !narrow && !!planPanel : !!planPanel || extraPanels;
  const hasRailTrack = hasRail && (!column || !narrow);
  // Narrow, the plan follows the messages. When the reply that presents it
  // is the last message (it holds the plan's block, and nothing was sent
  // after it), that reply's actions follow the plan, so the reply reads as
  // its text, the plan, then Copy and the ratings.
  const lastMessage = messages.at(-1);
  const actionsAfterPlan =
    narrow &&
    planPanel &&
    !state.pending.length &&
    lastMessage?.blocks.some(
      (block) =>
        block.type === "plan" &&
        (block.body as { planId?: unknown } | null)?.planId === plan?.id,
    )
      ? lastMessage
      : undefined;
  // A row renders again only when what it shows changes: its message (a
  // patch keeps every other message's identity), its flags, and these
  // events, which keep one identity and call the current render's own.
  const respondNow = useRef(respond);
  respondNow.current = respond;
  const rows = useMemo<RowEvents>(
    () => ({
      respond: (block, messageId) => (reply) => {
        if (!isReplaced(period)) respondNow.current(block, messageId)(reply);
      },
      parses,
    }),
    [parses, period],
  );
  const answeredOf = (message: Message) =>
    message.blocks
      .map((block) => (isAnswered(block, message.id) ? "1" : "0"))
      .join("");
  const messageRow = (message: Message, key: string, posInSet: number) => (
    <MessageRow
      key={key}
      posInSet={posInSet}
      setSize={feedSize}
      message={message}
      failure={failuresByMessage.get(message.id)}
      slots={slots}
      anchorId={anchor(message.id)}
      writing={message.id === writingId}
      overdue={message.id === writingId && row === "overdue"}
      bodyUnavailable={
        failedBodies.has(message.id) &&
        !message.blocks.length &&
        // A failed body shows its stored text unless it is only whitespace.
        !message.content.trim() &&
        !attachmentsOf(message.attachments, true).length
      }
      disabled={state.conversationUnavailable}
      answered={answeredOf(message)}
      actions={message !== actionsAfterPlan}
      rows={rows}
    />
  );
  // The placeholder says what the reply row says: an announced reply in the
  // host's words, else a reply being waited for.
  const announced = row === "expected" || row === "expected-overdue";
  const placeholderWaiting = {
    phase: announced ? ("expected" as const) : ("waiting" as const),
    overdue: announced
      ? row === "expected-overdue"
      : waitingFor?.state === "overdue",
    ...(announced &&
      state.replyBusy?.label !== undefined && { label: state.replyBusy.label }),
  };
  const rowWords = !(
    heldRow === "none" ||
    heldRow === "expected" ||
    heldRow === "expected-overdue" ||
    endedInReply ||
    activeFailure ||
    unanchoredFailure
  );
  // An announced reply's words are the host-busy status, not the row's.
  const placeholderWords = rowWords
    ? rowWordsId
    : announced && state.replyBusy
      ? hostBusyId
      : undefined;
  const feedback = (
    <>
      <Part
        name="stepUpPrompt"
        slots={slots}
        data={
          plan?.plan.kind === "immediate" && plan.plan.stage === "final"
            ? { stepUpCount: plan.plan.stepUpCount }
            : undefined
        }
      />
      <Part name="quotaStrip" slots={slots}>
        {quota}
      </Part>
      <LoadingStatus />
      <div
        ref={liveRegion}
        className="wp-sr"
        role="status"
        aria-relevant="additions text"
        data-announcements=""
        data-wp-owned=""
      >
        {announcement}
      </div>
      <div
        ref={conversationAlert}
        id={alertId}
        role="alert"
        tabIndex={-1}
        data-announcement={state.announcement}
        data-wp-owned=""
      >
        {state.conversationUnavailable && (
          <span data-wp-owned="">
            {t("chat.conversationUnavailable")}
            <B
              onPress={reload.press}
              aria-busy={reload.busy || undefined}
              aria-disabled={reload.busy || undefined}
            >
              {t("chat.reload")}
            </B>
          </span>
        )}
        {conversationProblem && problem ? (
          <span
            key={state.announcement}
            onFocus={recordProblemFocus(false)}
            data-wp-owned=""
          >
            {problem.text}
            {problem.action ??
              (!provider.problemText &&
              !(
                state.conversationUnavailable &&
                isPlanNotice(conversationProblem)
              ) ? (
                <ProblemAction
                  problem={conversationProblem}
                  refresh={retrying}
                />
              ) : null)}
          </span>
        ) : null}
      </div>
      {showReconnect ? (
        <p onFocus={recordProblemFocus(true)} data-wp-owned="">
          {t("chat.liveUpdatesStopped")}{" "}
          <ActionButton
            action={{
              id: "status",
              labelKey: "chat.retry",
              available: !retrying.busy,
              busy: retrying.busy,
            }}
            onPress={retrying.press}
          />
        </p>
      ) : null}
      {state.storageConcurrencyUnsupported ? (
        <p role="status" data-wp-owned="">
          {t("chat.problem.storageConcurrency")}
        </p>
      ) : null}
      {conversationProblem ? (
        <ProblemDetails
          key={state.announcement}
          problem={conversationProblem}
        />
      ) : null}
    </>
  );
  const chatView = (
    <ChatFocusContext.Provider value={chatFocus.value}>
      <section
        className="waypoint"
        dir={provider.dir ?? "ltr"}
        lang={provider.lang}
        data-layout={layout}
        data-color-scheme={provider.colorScheme ?? "light"}
        // Colours the library did not choose or check (a `theme` prop).
        data-custom-theme={provider.theme ? "" : undefined}
        style={
          {
            ...themeProperties(tokens),
            // Native controls and scrollbars follow the chat's scheme.
            colorScheme: provider.colorScheme ?? "light",
          } as CSSProperties
        }
        {...chatFocus.captureProps}
        onFocusCapture={(event) => {
          const target = deepTarget(event.nativeEvent) as Element;
          if (
            ownsShortcut(event.currentTarget, event.nativeEvent) ||
            !composedContains(event.currentTarget, target)
          ) {
            replacementFocus({ target });
            if (target === field.current) transcriptHandoff({ target });
          }
        }}
        onFocus={(event) =>
          setKeysHeld(keepsKeys(deepTarget(event.nativeEvent)))
        }
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setKeysHeld(false);
        }}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229 ||
            keepsKeys(deepTarget(event.nativeEvent)) ||
            keepsKeys(deepActiveElement(event.currentTarget.ownerDocument))
          )
            return;
          const composerKey =
            !!composerKeys && matchesShortcut(composerKeys, event.nativeEvent);
          const latestKey =
            !!latestKeys &&
            !position.pinned &&
            matchesShortcut(latestKeys, event.nativeEvent);
          if (
            !(composerKey || latestKey) ||
            !ownsShortcut(event.currentTarget, event.nativeEvent) ||
            // An open modal drawer keeps the keyboard to itself.
            event.currentTarget.querySelector(MODAL_SELECTOR)
          )
            return;
          event.preventDefault();
          navigation.activation(event.nativeEvent);
          if (composerKey) field.current?.focus();
          else toLatest();
        }}
        data-wp-owned=""
      >
        <div
          className="wp-sr-only"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-navigation-status=""
          data-wp-owned=""
        >
          {navigation.status.text && (
            <span key={navigation.status.id} data-wp-owned="">
              {navigation.status.text}
            </span>
          )}
        </div>
        <div
          className="wp-shell"
          data-has-aside={hasAside ? "" : undefined}
          data-has-rail={hasRailTrack ? "" : undefined}
          data-wp-owned=""
        >
          {narrow ? null : (
            <Part name="rail" slots={slots} data={{ placement: "aside" }}>
              <ConversationRail
                conversations={conversations}
                source={conversationSource}
              />
            </Part>
          )}
          <main data-wp-owned="">
            <Part name="topBar" slots={slots}>
              {narrow && hasRail ? (
                <span data-rail-toggle="" data-wp-owned="">
                  <B
                    aria-expanded={railOpen}
                    aria-controls={railId}
                    onPress={() => setRailOpen((open) => !open)}
                  >
                    {t("chat.rail")}
                  </B>
                </span>
              ) : null}
              <h2 data-wp-owned="">
                {state.conversation?.title || t("chat.title")}
              </h2>
            </Part>
            {narrow && railOpen && !railRetired ? (
              <RailDrawer
                label={t("chat.rail")}
                closeLabel={t("chat.close")}
                onClose={() => setRailOpen(false)}
                skipRestore={skipRailRestore}
                onFocusWithin={(target) => {
                  const item = target.closest("[data-conversation-id]");
                  railFocused.current = {
                    element: target,
                    id: item?.getAttribute("data-conversation-id") ?? undefined,
                    owner: chatFocus.value.owner(),
                  };
                }}
              >
                <div id={railId} data-wp-owned="">
                  <Part
                    name="rail"
                    slots={slots}
                    data={{ placement: "drawer" }}
                    onChoose={chooseInRail}
                  >
                    <ConversationRail
                      conversations={conversations}
                      source={conversationSource}
                      onChoose={chooseInRail}
                    />
                  </Part>
                </div>
              </RailDrawer>
            ) : null}
            <Part name="transcript" slots={slots}>
              <div onFocusCapture={recordTranscriptFocus} data-wp-owned="">
                {outlineMessages.length ? (
                  <TranscriptOutline
                    messages={outlineMessages}
                    excerpts={excerpts}
                    anchor={anchor}
                    open={outlineOpen}
                    onToggle={() =>
                      setOutline({
                        conversationId: shownId,
                        open: !outlineOpen,
                        query: outline.query,
                      })
                    }
                    query={outline.query}
                    onQuery={(query) =>
                      setOutline({ conversationId: shownId, open: true, query })
                    }
                    owner={clientOwner}
                    visibilityUnknown={visibilityUnknown}
                    markdownModule={markdownModule}
                    markdownPending={markdownPending}
                    visibleOf={visibleOf}
                    requestMarkdown={() => markdownChunk.request()}
                    onNavigate={(messageId) => {
                      navigation.supersede();
                      const origin = chatFocus.value.originFor("outline");
                      const owner = chatFocus.value.owner();
                      revealMessage(messageId, () =>
                        focusFor(
                          chatFocus.value,
                          position.toMessage(messageId),
                          { origin, owner },
                        ),
                      );
                    }}
                  />
                ) : null}
                <div
                  ref={transcript}
                  className="wp-transcript"
                  role="region"
                  aria-label={t("chat.transcript")}
                  tabIndex={-1}
                  data-wp-owned=""
                >
                  {state.history &&
                  (state.history.hasOlder ||
                    state.history.loading ||
                    state.history.failed) ? (
                    <div data-history="" data-wp-owned="">
                      {state.history.failed ? (
                        <p role="status" data-wp-owned="">
                          {t("chat.historyFailed")}
                        </p>
                      ) : null}
                      <B
                        disabled={state.history.loading}
                        onPress={() => {
                          void (state.history?.hasOlder
                            ? client.loadOlder()
                            : client.refresh());
                        }}
                      >
                        {t(
                          state.history.loading
                            ? "chat.historyLoading"
                            : state.history.failed
                              ? "chat.retry"
                              : "chat.historyOlder",
                        )}
                      </B>
                    </div>
                  ) : null}
                  <RenderFailures.Provider value={renderFailures}>
                    {/* The messages are a feed (WAI-ARIA 1.2, "feed"):
                        each article says its place among all of them,
                        Page Down and Page Up move between them, mounting
                        one the window has not, and Control+End and
                        Control+Home leave the feed. A window change is
                        committed in one render, so only a message being
                        mounted to be shown leaves the feed busy. */}
                    <div
                      ref={transcriptContent}
                      role={feedCount ? "feed" : undefined}
                      aria-busy={transcriptWindow.busy ? true : undefined}
                      onKeyDown={
                        feedCount ? (event) => feedKey(event) : undefined
                      }
                      data-wp-owned=""
                    >
                      {!state.conversation &&
                      !state.conversationUnavailable &&
                      !state.problem ? (
                        <p data-wp-owned="">{t("chat.startupLoading")}</p>
                      ) : state.conversation && !feedCount && !tail.length ? (
                        <Part name="emptyState" slots={slots}>
                          <p data-wp-owned="">{t("chat.empty")}</p>
                        </Part>
                      ) : null}
                      {/* One flat list: a row keeps its identity, and so its
                          focus, as the spacers around it change and as it
                          moves between the parts of the feed. */}
                      {[
                        ...transcriptWindow.segments.flatMap((segment) =>
                          segment.kind === "gap" ? (
                            <div
                              key={`gap-${segment.from}`}
                              data-transcript-gap=""
                              aria-hidden="true"
                              style={{ blockSize: segment.height }}
                              data-wp-owned=""
                            />
                          ) : (
                            shownMessages
                              .slice(segment.from, segment.to + 1)
                              .map((message, offset) =>
                                messageRow(
                                  message,
                                  keyOf(message.id),
                                  firstPositions?.get(message.id) ??
                                    segment.from + offset + 1,
                                ),
                              )
                          ),
                        ),
                        ...tail.map((item, index) => {
                          const posInSet = firstOrder.length + index + 1;
                          if (item.kind === "message")
                            return messageRow(item.message, item.key, posInSet);
                          if (item.kind === "placeholder")
                            return (
                              <MessageRow
                                key={item.key}
                                posInSet={posInSet}
                                setSize={feedSize}
                                slots={slots}
                                anchorId=""
                                writing={false}
                                overdue={false}
                                bodyUnavailable={false}
                                disabled={state.conversationUnavailable}
                                answered=""
                                actions={false}
                                rows={rows}
                                waiting={placeholderWaiting}
                                describedBy={placeholderWords}
                              />
                            );
                          // A Sent message: the host took it, and no read has
                          // shown it yet.
                          const sent =
                            item.kind === "entry" &&
                            item.entry.status === "sent";
                          const pending =
                            item.kind === "pending"
                              ? item.pending
                              : {
                                  id: item.entry.id,
                                  content: item.entry.content,
                                  failure: null,
                                  ...(item.entry.attachments && {
                                    attachments: item.entry.attachments,
                                  }),
                                };

                          const rowProblem = pendingProblem(
                            pending,
                            shownProblem,
                          );
                          // A file the host has not stored yet is still on its
                          // way to the host.
                          const uploading =
                            !sent &&
                            (pending.attachments ?? []).some(
                              (file) => !file.id,
                            );
                          const status: PartPending["status"] = pending.failure
                            ? "failed"
                            : sent
                              ? "sent"
                              : uploading
                                ? "uploading"
                                : "sending";
                          const statusText = provider.pendingStatusText?.(
                            pendingSummary(pending, status),
                          );
                          // The store met these files: a failure that never
                          // reached them does not name them. The words follow
                          // the outcome, one text per code.
                          const failureCode = pending.attachmentsUnavailable
                            ? "attachments-lost"
                            : pending.failure &&
                                isStoreFailure(pending.failure.code)
                              ? pending.failure.code
                              : undefined;
                          const unstoredFiles = (
                            pending.attachments ?? []
                          ).filter((file) => !file.id);
                          const unstored = failureCode
                            ? new Intl.ListFormat(provider.lang).format(
                                unstoredFiles.map((file) => file.name),
                              )
                            : "";
                          const unavailableWithUnknownOutcome =
                            pending.attachmentsUnavailable &&
                            pending.failure?.code === "in-doubt";
                          const filesLine = unavailableWithUnknownOutcome
                            ? t("chat.restoredFilesUnavailable")
                            : pending.attachmentsUnavailable && !unstored
                              ? t("chat.problem.attachmentsLost")
                              : unstored && failureCode
                                ? t(STORE_FAILURE_TEXT[failureCode], {
                                    names: unstored,
                                  })
                                : "";
                          // A row whose files are gone says so in its own live
                          // element: the files line is then the row's words.
                          const filesLost =
                            !!filesLine &&
                            rowProblem?.code === "attachments-lost";
                          const restored =
                            !sent &&
                            (state.pendingRestoration?.ids.includes(
                              pending.id,
                            ) ??
                              false);
                          // The row's buttons name the status line, and the
                          // files line when it is there.
                          const describedBy = filesLine
                            ? `${pendingId}-${pending.id} ${pendingId}-${pending.id}-files`
                            : `${pendingId}-${pending.id}`;
                          // A row whose files are gone for good says it once:
                          // the files line names the files. Without it the row
                          // keeps its own words, or it would say nothing.
                          const rowText =
                            rowProblem && !filesLost
                              ? (provider.problemText?.(rowProblem, {
                                  answeredElsewhere:
                                    rowProblem === answeredElsewhere.current,
                                }) ?? defaultProblemText(rowProblem, t))
                              : undefined;
                          return (
                            <article
                              key={item.key}
                              data-role="pending"
                              data-pending-id={pending.id}
                              tabIndex={-1}
                              aria-posinset={posInSet}
                              aria-setsize={feedSize}
                              aria-label={t("chat.roleUser")}
                              data-wp-owned=""
                            >
                              <Part
                                name="bubble"
                                slots={slots}
                                data={{
                                  pending: pendingSummary(pending, status),
                                }}
                              >
                                <span
                                  data-sender=""
                                  aria-hidden="true"
                                  data-wp-owned=""
                                >
                                  {t("chat.roleUser")}
                                </span>
                                <p data-wp-owned="">{pending.content}</p>
                                {pending.attachments?.length ? (
                                  <ul
                                    className="wp-attachments"
                                    data-wp-owned=""
                                  >
                                    {pending.attachments.map((file, index) => (
                                      <li
                                        key={`${file.id ?? file.name}-${index}`}
                                        data-wp-owned=""
                                      >
                                        <span
                                          className="wp-attachment-name"
                                          data-wp-owned=""
                                        >
                                          {file.name}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                ) : null}
                              </Part>
                              <p
                                id={`${pendingId}-${pending.id}`}
                                data-pending-status={status}
                                data-wp-owned=""
                              >
                                {statusText?.trim()
                                  ? statusText
                                  : t(
                                      status === "failed"
                                        ? "chat.pendingFailed"
                                        : status === "sent"
                                          ? "chat.pendingSent"
                                          : status === "uploading"
                                            ? "chat.pendingUploading"
                                            : "chat.pendingSending",
                                    )}
                              </p>
                              {filesLine && !filesLost ? (
                                <p
                                  id={`${pendingId}-${pending.id}-files`}
                                  className="wp-attachment-line"
                                  data-wp-owned=""
                                >
                                  {filesLine}
                                </p>
                              ) : null}
                              <PendingProblemText
                                key={`${clientOwner}:problem-${state.pendingRestoration?.visit ?? 0}`}
                                id={
                                  filesLost
                                    ? `${pendingId}-${pending.id}-files`
                                    : undefined
                                }
                                className={
                                  filesLost ? "wp-attachment-line" : undefined
                                }
                                text={
                                  rowText?.text ??
                                  (filesLost ? filesLine : undefined)
                                }
                                problem={rowProblem}
                                restored={restored}
                              >
                                {rowText?.action ??
                                  (!provider.problemText &&
                                  rowProblem &&
                                  problemAction(rowProblem) === "refresh" ? (
                                    <ProblemAction
                                      problem={rowProblem}
                                      refresh={retrying}
                                    />
                                  ) : null)}
                              </PendingProblemText>
                              {pending.failure ? (
                                <Part
                                  name="failedSendControls"
                                  slots={slots}
                                  data={{
                                    pending: pendingSummary(pending, status),
                                    describedBy,
                                  }}
                                >
                                  {!pending.attachmentsUnavailable &&
                                  pending.failure.code !== "attachments-lost" &&
                                  !(
                                    failureCode === "refused" &&
                                    unstoredFiles.length
                                  ) ? (
                                    <B
                                      aria-describedby={describedBy}
                                      // Natively disabled while a send is in
                                      // flight, as without the capability; a
                                      // reply request in flight is the same
                                      // wait, so it disables it the same way.
                                      // The reply row's Retry has no such
                                      // base and follows its Stop instead.
                                      disabled={
                                        state.conversationUnavailable ||
                                        replyInFlight(state)
                                      }
                                      onPress={() => {
                                        void client.retry(pending.id);
                                      }}
                                    >
                                      {t("chat.retry")}
                                    </B>
                                  ) : null}
                                  {!unavailableWithUnknownOutcome ? (
                                    <B
                                      aria-describedby={describedBy}
                                      disabled={state.withdrawing.includes(
                                        pending.id,
                                      )}
                                      onPress={() => {
                                        void client.withdraw(pending.id);
                                      }}
                                    >
                                      {t("chat.withdraw")}
                                    </B>
                                  ) : null}
                                  <B
                                    aria-describedby={describedBy}
                                    onPress={() => {
                                      void client.dismiss(pending.id);
                                    }}
                                  >
                                    {t("chat.dismiss")}
                                  </B>
                                </Part>
                              ) : null}
                              {rowProblem ? (
                                <ProblemDetails problem={rowProblem} />
                              ) : null}
                            </article>
                          );
                        }),
                      ]}
                    </div>
                  </RenderFailures.Provider>
                </div>
                {failedBodies.size || lost.length ? (
                  <div data-render-failure="" data-wp-owned="">
                    <LoadFailure
                      message={
                        failedBodies.size ||
                        lost.some(({ chunk }) => chunk === markdownChunk)
                          ? "chat.messagesUnavailable"
                          : "chat.partUnavailable"
                      }
                      retrying={lost.some(({ load }) => retryingLoad(load))}
                      again={lost.some(({ load }) => failedAgain(load))}
                      onFocus={transcriptHandoff}
                      onRetry={() => {
                        for (const { chunk } of lost) chunk.retry();
                        setRenderRetry((count) => count + 1);
                      }}
                    />
                  </div>
                ) : null}
                {position.pinned ? null : (
                  <div data-back-to-latest="" data-wp-owned="">
                    <B
                      onPress={toLatest}
                      aria-keyshortcuts={
                        latestKeys ? ariaKeyShortcuts(latestKeys) : undefined
                      }
                    >
                      {newReplies
                        ? t("chat.latestNew", { count: newReplies })
                        : t("chat.latest")}
                    </B>
                    {latestKeys ? (
                      // Beside the button, not in it: its name stays its
                      // label. Seen only: aria-keyshortcuts says it once.
                      <span
                        data-shortcut-hint=""
                        aria-hidden="true"
                        hidden={keysHeld}
                        data-wp-owned=""
                      >
                        {t("chat.latestShortcut", {
                          keys: shortcutHint(latestKeys, platform),
                        })}
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
            </Part>
            <Part name="replyRow" slots={slots}>
              <div
                ref={replyRow}
                role={
                  provider.assistantAnnouncements === "host" &&
                  (heldRow === "failed" || heldRow === "unavailable")
                    ? undefined
                    : "status"
                }
                data-reply-state={row}
                data-wp-owned=""
              >
                {rowWords ? (
                  <p
                    id={rowWordsId}
                    // A reply being written, or awaited in the feed, shows it
                    // in its bubble: the row says it once, to assistive
                    // technology only.
                    className={
                      heldRow === "writing" && (writingId || placeholderRow)
                        ? "wp-sr-only"
                        : undefined
                    }
                    data-wp-owned=""
                  >
                    {/* A shorter sentence could move the buttons under a
                    pointer, so here only assistive technology hears it. */}
                    {heldRow === "overdue" &&
                    rowView.key === "reply.stopping" ? (
                      <>
                        {t("reply.writingOverdue")}{" "}
                        <span className="wp-sr-only" data-wp-owned="">
                          {t(rowView.key)}
                        </span>
                      </>
                    ) : rowView.key ? (
                      t(rowView.key)
                    ) : null}
                  </p>
                ) : null}
              </div>
              {unanchoredFailure ? (
                <ReplyFailureText
                  failure={{
                    ...unanchoredFailure,
                    view: { text: unanchoredFailure.view.text },
                  }}
                  announce
                />
              ) : null}
              <ReplyControls
                client={client}
                row={row}
                expectedReplyStop={provider.expectedReplyStop}
                shownInFeed={!!placeholderRow}
                busyId={hostBusyId}
              />
            </Part>
            {narrow ? planPanel : null}
            {actionsAfterPlan ? (
              <RenderFailures.Provider value={renderFailures}>
                <RowActions
                  key={clientOwner}
                  slots={slots}
                  message={actionsAfterPlan}
                />
              </RenderFailures.Provider>
            ) : null}
            {enabled("flows") ? (
              <Part name="flowTabs" slots={slots}>
                <nav aria-label={t("chat.flows")} data-wp-owned="">
                  <div
                    role="tablist"
                    onKeyDown={(event) => {
                      const tabs = state.flowTabs;
                      const index = tabs.findIndex(
                        (tab) => flowTabId(tab) === state.flowTab,
                      );
                      let next: number;
                      if (event.key === "Home") next = 0;
                      else if (event.key === "End") next = tabs.length - 1;
                      else if (
                        event.key === "ArrowRight" ||
                        event.key === "ArrowLeft"
                      ) {
                        // Arrows follow the visual order: in a right-to-left
                        // chat, ArrowRight goes to the previous tab.
                        const direction = getComputedStyle(
                          event.currentTarget,
                        ).direction;
                        const forward =
                          (event.key === "ArrowRight") !==
                          ((direction === "rtl" || direction === "ltr"
                            ? direction
                            : provider.dir) ===
                            "rtl");
                        next =
                          (index + (forward ? 1 : tabs.length - 1)) %
                          tabs.length;
                      } else return;
                      // Only keys pressed on this tablist's own DOM, with focus
                      // in it, move between its tabs.
                      const list = event.currentTarget;
                      if (
                        !composedContains(
                          list,
                          deepTarget(event.nativeEvent) as Node | null,
                        ) ||
                        !composedContains(
                          list,
                          deepActiveElement(list.ownerDocument),
                        )
                      )
                        return;
                      event.preventDefault();
                      client.selectFlowTab(tabs[next]!);
                      event.currentTarget
                        .querySelectorAll<HTMLElement>('[role="tab"]')
                        [next]?.focus();
                    }}
                    data-wp-owned=""
                  >
                    {state.flowTabs.map((tab) => (
                      <B
                        key={flowTabId(tab)}
                        id={`${flowTabsId}-${flowTabId(tab)}`}
                        aria-controls={`${flowTabsId}-panel`}
                        role="tab"
                        aria-selected={state.flowTab === flowTabId(tab)}
                        tabIndex={state.flowTab === flowTabId(tab) ? 0 : -1}
                        label={
                          typeof tab === "string"
                            ? t(`flow.${tab}`)
                            : (provider.flowTabLabel?.(tab.labelKey) ??
                              tab.labelKey)
                        }
                        onPress={() => client.selectFlowTab(tab)}
                      >
                        {typeof tab === "string"
                          ? t(`flow.${tab}`)
                          : (provider.flowTabLabel?.(tab.labelKey) ??
                            tab.labelKey)}
                      </B>
                    ))}
                  </div>
                  {failedFlow &&
                  !state.conversationUnavailable &&
                  failedFlow.owner === chatFocus.value.owner() ? (
                    <LoadFailure
                      onFocus={(event) => {
                        retriedFlow.current = failedFlow.id;
                        flowHandoff(event);
                      }}
                      onRetry={() =>
                        runFlowPress(
                          failedFlow.id,
                          failedFlow.values,
                          failedFlow.reviewed,
                          failedFlow.runId,
                        )
                      }
                    />
                  ) : null}
                  {flowsPanel.status === "ready" ? (
                    <flowsPanel.module.FlowPanel
                      id={`${flowTabsId}-panel`}
                      labelledBy={`${flowTabsId}-${state.flowTab}`}
                      flows={state.flows[state.flowTab]}
                      all={state.flows}
                      list={flowList}
                      onRetryList={loadFlows}
                      onRunFlow={runFlowPress}
                      reconfirm={
                        reconfirm?.owner === currentOwner
                          ? reconfirm
                          : undefined
                      }
                      onReconfirmed={() => setReconfirm(undefined)}
                    />
                  ) : (
                    // The panel's code is loading, or failed with a Retry.
                    <div
                      id={`${flowTabsId}-panel`}
                      role="tabpanel"
                      aria-labelledby={`${flowTabsId}-${state.flowTab}`}
                      tabIndex={-1}
                      onFocus={flowHandoff}
                      data-wp-owned=""
                    >
                      {notLoaded(flowsPanel) ? (
                        <ChunkFailure chunk={flowsChunk} />
                      ) : (
                        <LoadingParagraph />
                      )}
                    </div>
                  )}
                </nav>
              </Part>
            ) : null}
            {state.restored.length ? (
              <section aria-label={t("chat.restored")} data-wp-owned="">
                {state.restored.map((item) => (
                  <article key={item.id} data-wp-owned="">
                    <p data-wp-owned="">{item.content}</p>
                    {item.files?.length ? (
                      <p className="wp-attachment-line" data-wp-owned="">
                        {t("chat.restoredFiles", {
                          names: new Intl.ListFormat(provider.lang).format(
                            item.files,
                          ),
                        })}
                      </p>
                    ) : item.attachmentsUnavailable ? (
                      <p className="wp-attachment-line" data-wp-owned="">
                        {t("chat.restoredFilesUnavailable")}
                      </p>
                    ) : null}
                    <B
                      onPress={() => {
                        void client.editRestored(item.id);
                      }}
                    >
                      {t("chat.restoredEdit")}
                    </B>
                    <B
                      onPress={() => {
                        void client.discardRestored(item.id);
                      }}
                    >
                      {t("chat.restoredDiscard")}
                    </B>
                  </article>
                ))}
              </section>
            ) : null}
            {firstColumn ? feedback : null}
            <Part
              name="composer"
              slots={slots}
              data={{ sending: state.sending }}
              disabled={state.conversationUnavailable}
              value={state.draft}
              onChange={changeDraft}
            >
              {state.attachmentPolicy &&
              state.conversation?.mode !== "form-fill" ? (
                <>
                  <ComposerAttachments
                    key={clientOwner}
                    client={client}
                    files={ownFiles}
                    onFiles={changeFiles}
                    onReading={(busy, conversation) => {
                      setReading(busy);
                      setReadIn(busy ? conversation : undefined);
                    }}
                    disabled={pickGone || pickBusy}
                    pickDisabled={pickFull}
                    statusId={pickerStatusId}
                    describedBy={`${pickerStatusId} ${pickGone ? alertId : pickerReasonId}`}
                    reasonId={pickerReasonId}
                    reason={reason}
                    needsText={needsText}

                    reset={sent}
                  />
                </>
              ) : null}
              <p role="status" className="wp-composer-status" data-wp-owned="">
                {formDropped ? t("chat.formFilesRemoved") : ""}
              </p>
              {filesRequired ? (
                <p
                  id={requiredFilesId}
                  role="status"
                  className="wp-attachment-line"
                  data-wp-owned=""
                >
                  {t("chat.restoredFilesRequired")}
                </p>
              ) : null}
              <T
                inputRef={field}
                disabled={state.conversationUnavailable}
                value={state.draft}
                onChange={changeDraft}
                label={t("chat.message")}
                describedBy={
                  [
                    ...(filesRequired ? [requiredFilesId] : []),
                    ...state.hints.map((_, index) => `${hintId}-${index}`),
                  ].join(" ") || undefined
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.repeat)
                    suggestionEnter.current = false;
                  if (
                    event.key === "Enter" &&
                    event.nativeEvent.repeat &&
                    suggestionEnter.current &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault();
                    return;
                  }
                  const chat = root.current;
                  if (
                    chat &&
                    sendKeys &&
                    matchesShortcut(sendKeys, event.nativeEvent) &&
                    !(event.key === "Enter" && event.shiftKey) &&
                    !event.defaultPrevented &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229 &&
                    deepActiveElement(event.currentTarget.ownerDocument) ===
                      event.currentTarget &&
                    ownsShortcut(chat, event.nativeEvent) &&
                    !chat.querySelector(MODAL_SELECTOR)
                  ) {
                    event.preventDefault();
                    if (!event.nativeEvent.repeat) send();
                  }
                }}
              />
              <B
                disabled={
                  state.conversationUnavailable ||
                  !hasMessage ||
                  // A send, or an edit, a regenerate, a Resend or a
                  // client.reply message, waits for its read.
                  replyInFlight(state) ||
                  reading ||
                  filesRequired
                }
                aria-describedby={
                  reading
                    ? pickerStatusId
                    : pickGone
                      ? alertId
                      : filesRequired
                        ? requiredFilesId
                        : needsText
                          ? pickerReasonId
                          : undefined
                }
                onPress={() => {
                  send();
                }}
              >
                {t(state.sending ? "chat.sending" : "chat.send")}
              </B>
              {state.hints.map((hint, index) => (
                <p key={index} id={`${hintId}-${index}`} data-wp-owned="">
                  {hint}
                </p>
              ))}
            </Part>
            <Part name="actionBar" slots={slots}>
              {suggestionUnavailable && suggestions.length ? (
                <span
                  id={suggestionReasonId}
                  className="wp-sr"
                  data-wp-owned=""
                >
                  {t(
                    state.conversationUnavailable
                      ? "chat.conversationUnavailable"
                      : "chat.sending",
                  )}
                </span>
              ) : null}
              {suggestions.map((suggestion) => (
                <span
                  key={suggestion}
                  onKeyDownCapture={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.repeat &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    )
                      suggestionEnter.current = true;
                    if (
                      event.key === "Enter" &&
                      event.repeat &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    )
                      event.preventDefault();
                  }}
                  onClickCapture={(event) => {
                    if (event.detail <= 1)
                      insertedSuggestion.current = undefined;
                    if (
                      event.detail <= 1 ||
                      insertedSuggestion.current !== suggestion
                    )
                      return;
                    event.stopPropagation();
                    const now = client.getSnapshot();
                    if (
                      !now.conversationUnavailable &&
                      !(now.sending && !!now.draft.trim()) &&
                      !isReplaced(period)
                    )
                      focusSuggestion(now.draft)();
                  }}
                  data-wp-owned=""
                >
                  <B
                    aria-disabled={suggestionUnavailable || undefined}
                    aria-describedby={
                      suggestionUnavailable ? suggestionReasonId : undefined
                    }
                    onPress={() => {
                      // Enter and Space activate a button through this click.
                      const now = client.getSnapshot();
                      if (
                        now.conversationUnavailable ||
                        (now.sending && !!now.draft.trim()) ||
                        isReplaced(period)
                      )
                        return;
                      const next = appendComposerText(now.draft, suggestion);
                      suggestionFocus.current = focusSuggestion(next);
                      void client.setDraft(next);
                      if (client.getSnapshot().draft === next)
                        insertedSuggestion.current = suggestion;
                    }}
                  >
                    {suggestion}
                  </B>
                </span>
              ))}
            </Part>
            {firstColumn ? null : feedback}
          </main>
          {narrow ? null : planPanel}
          {extraPanels ? <Part name="extraPanels" slots={slots} /> : null}
        </div>
      </section>
    </ChatFocusContext.Provider>
  );
  return (
    <LoadingStatusContext.Provider value={loadingStatus}>
      {chatView}
    </LoadingStatusContext.Provider>
  );
}

export function ConfirmSheet({
  title,
  body,
  busy = false,
  onProceed,
  onCancel,
}: {
  title: string;
  body: string;
  busy?: boolean;
  onProceed(): void;
  onCancel(): void;
}) {
  const provider = useContext(Context);
  const t = provider?.format ?? createFormatter();
  const ui = provider?.primitives ?? defaults;
  const D = ui.drawer;
  const drawerFocus = useDrawerFocus("confirm-sheet");
  // Its action belongs to the conversation it opened in.
  const retired = useRetiredOnSwitch(true, useChatFocus()?.owner(), onCancel);
  const B = ui.button;
  if (retired) return null;
  return (
    <ModalDrawer
      as={D}
      open
      label={title}
      onClose={onCancel}
      closeLabel={t("chat.close")}
      {...drawerFocus}
    >
      <p data-wp-owned="">{body}</p>
      <B disabled={busy} onPress={onProceed}>
        {t("chat.confirm")}
      </B>
      <B onPress={onCancel}>{t("chat.cancel")}</B>
    </ModalDrawer>
  );
}
