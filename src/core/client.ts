import {
  asProblem,
  ConversationReadError,
  hostDetail,
  readProblem,
} from "./problem";
export { asProblem, ConversationReadError, readProblem } from "./problem";
import {
  DEFAULT_FLOW_TABS,
  flowTabId,
  type BuiltinFlowTab,
  type FlowTab,
} from "./flow-tabs";
export {
  DEFAULT_FLOW_TABS,
  flowTabId,
  type BuiltinFlowTab,
  type FlowTab,
} from "./flow-tabs";
import {
  awaitedCallback,
  hostCallback,
  hostRead,
  reportHostError,
  FORM_SESSION_RECEIVE_CALLBACK,
  STORAGE_GET_CALLBACK,
  TRANSPORT_NEGOTIATE_CALLBACK,
  TRANSPORT_SEND_CALLBACK,
} from "./host-callback";
import type { FormSession } from "./form-fill";
import { confirmationOf } from "./confirmation";
import { registerReadConfirmation } from "./read-confirmation";
import { editProblems, registerClientVisit } from "./client-visit";
import { loadReadHandlers, STREAM_READS_UNAVAILABLE } from "./reads";
import { load as loadReads, loaded as readCode } from "./reads-load";
import type { RunnerPorts } from "./runner";
import {
  isPlanNotice,
  planBusy,
  planReadId,
  planStoppedHere,
  stepUncertain,
} from "./plan-notice";
import {
  createInternalPlanRunner,
  PlanReadRefused,
  type RunHandoff,
} from "./runner-internal";
import {
  adoptedEntry,
  gateDecision,
  type AdoptedEntry,
  type GateDecision,
} from "./plan-gate";
import { semanticKey, type CoreIntentKind } from "./same-intent";
import { definiteStopRefusal, stopRefusedId } from "./stop-refusal";
import { createScope, onAbort, type Scope, type ScopeSignal } from "./scope";
import type { OnDemand } from "./on-demand";
import type { VersionDisplay } from "./version-display";
import { FrameOverlay } from "./frame-overlay";
import {
  normalizeSteps,
  ReplySteps,
  replyStep,
  stepEnvelope,
  upsertStep,
} from "./reply-steps";
import { supportsFormFill, supportsReplySteps } from "../protocol/version";
import { RECOVERY_PHASES } from "../protocol/plan-values";
import type { ConversationPages, PageCandidate } from "./conversation-pages";
import {
  frameDeadline,
  normalizeReplyConversation,
  normalizeReplyFrame,
  awaitedState,
  replyDecision,
  sameReplyOwner,
  REPLY_STALL_MS,
  type AwaitedRead,
  type AwaitedState,
  type ReplyBusy,
  type ReplyDecision,
  type ReplyDecisionInput,
  type ReplyOwner,
  type ReplyPresentation,
} from "./reply-state";
export type {
  ReplyBusy,
  ReplyDecisionInput,
  ReplyPresentation,
} from "./reply-state";
import {
  conversationTail,
  replyFailures,
  recoveryRequest,
  type RecoverHooks,
  type RecoverOutcome,
  type RecoveryRequest,
  type RetainedReplyFailure,
  type ReplyFailureRecord,
} from "./reply-recovery";
export type { ReplyFailureRecord } from "./reply-recovery";
import { revisionOf, storageLocks, type StoredRecord } from "./stored-record";
import type {
  IntentAlert,
  IntentMachine,
  IntentNotice,
  IntentOverlay,
} from "./intent";
import {
  CAPABILITIES,
  SUPPORTED_PROTOCOLS,
  withPrerequisites,
  type Capability,
  type NegotiationOffer,
} from "../protocol/index";
import type {
  LeaveAcknowledgment,
  ExecutionAcceptance,
  IntentCause,
  IntentKind,
  Flow,
  Conversation,
  ConversationPage,
  MessageAttachment,
  OutlineMessage,
  Frame,
  Message,
  PlanRecord,
  Problem,
  ReplyFailure,
  Reply,
  ReadTemplate,
  ManifestEntry,
  ToolCall,
} from "../protocol/generated";
import type { StagedFiles } from "./attachment-upload";
import {
  attachmentWellFormed,
  isClientOnlyStoreFailure,
  MAX_ATTACHMENTS,
  MAX_NAME_LENGTH,
} from "./attachment-shape";
export type {
  IntentAlert,
  IntentFailure,
  IntentNotice,
  IntentOverlay,
} from "./intent";
export type MaybePromise<T> = T | Promise<T>;
export type KeepDisabledReason =
  | "loading"
  | "intentUnavailable"
  | "capabilityMissing"
  | "keepNoDecision"
  | "sealed"
  | "keepBlockedActive"
  | "keepBlockedUnknown";
export interface KeepChangesReview {
  // forward-only: the remaining planned work ends; end-retention: only
  // this plan's own history retention ends.
  review: "forward-only" | "end-retention";
  remaining: number;
  acknowledgment: LeaveAcknowledgment;
}
export type KeepChangesReviewResult =
  KeepChangesReview | { disabled: KeepDisabledReason };
export interface StoragePort {
  get(key: string): MaybePromise<string | null>;
  set(key: string, value: string): MaybePromise<void>;
  remove(key: string): MaybePromise<void>;
  /**
   * Optional atomic commit: writes `value` only if the stored value is still
   * `expected` (null for absent), and reports whether it wrote. Stores shared
   * by several runtimes require it unless every writer shares a Web Lock
   * for the key and origin. Without either, saving is best effort only.
   */
  compareAndSet?(
    key: string,
    expected: string | null,
    value: string,
  ): MaybePromise<boolean>;
}
export interface PlatformPorts {
  clock: {
    /** Current time in finite Unix epoch milliseconds, like Date.now(). */
    now(): number;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  online(): boolean;
  visibility(): boolean;
  ids(): string;
  /**
   * Optional notification of connectivity changes. The client retries a failed
   * startup when it reports `true`, and unsubscribes on dispose. Without it the
   * client falls back to its retry timer and the `online()` boolean.
   */
  subscribeOnline?(listener: (online: boolean) => void): () => void;
  /**
   * Optional notification of visibility changes. The client retries a failed
   * startup when the view becomes visible, and unsubscribes on dispose.
   */
  subscribeVisibility?(listener: (visible: boolean) => void): () => void;
}
/**
 * The binding a client sends with each request once the host issued an
 * agreement. It identifies the negotiated answer; it is never authority.
 */
export interface ReaderRequestContext {
  agreementId: string;
}
/**
 * What a host returns for a delivered reply. A first accepting confirmation
 * of a protected plan also carries the private acceptance, which only the
 * runner receives; public `reply` stays a boolean.
 */
export interface ReplyDelivery {
  id: string;
  acceptance?: ExecutionAcceptance;
}
export type ConversationPageInput = {
  clientMessageIds: readonly string[];
  signal: ScopeSignal;
  context?: ReaderRequestContext;
} & (
  | { cursor?: never; aroundMessageId?: never; snapshotId?: string }
  | { cursor: string; snapshotId: string; aroundMessageId?: never }
  | { aroundMessageId: string; snapshotId?: string; cursor?: never }
);
export interface ConversationHistory {
  outline: readonly OutlineMessage[];
  hasOlder: boolean;
  loading: boolean;
  failed: boolean;
}
export interface TransportPort {
  /**
   * Negotiates without storing any binding: each client owns its answer, even
   * when several clients share one transport.
   */
  negotiate(
    supported: readonly string[],
    offer?: NegotiationOffer,
  ): Promise<{
    protocol: string;
    capabilities: string[];
    agreementId?: string;
  }>;
  read(
    conversationId: string,
    context?: ReaderRequestContext,
  ): Promise<Conversation>;
  readPage?(
    conversationId: string,
    input: ConversationPageInput,
  ): Promise<ConversationPage>;
  /**
   * `signal`, passed only for a `client.reply` message under
   * `client-message-ids`, is aborted when the conversation it was made in
   * is left; the client then no longer waits on the answer, so a transport
   * may cancel the request.
   */
  send(
    reply: Reply & { extensions?: Record<string, unknown> },
    conversationId: string,
    context?: ReaderRequestContext,
    signal?: ScopeSignal,
  ): Promise<ReplyDelivery>;
  subscribe(
    conversationId: string,
    listener: (event: TransportEvent) => void,
    context?: ReaderRequestContext,
  ): () => void;
}
export type TransportEvent =
  | {
      type: "status";
      status: "connecting" | "open" | "reconnecting" | "unavailable";
    }
  | { type: "frame"; frame: Frame }
  /** A hint that the conversation changed; it is never applied as content. */
  | { type: "invalidate" };
export type WaypointEvent =
  | { type: "send" | "reply"; conversationId: string; replyId: string }
  | { type: "plan.state"; planId: string }
  | { type: "problem"; problemId: string }
  | { type: "transport.status"; conversationId: string };
export interface ComposerContribution {
  id: string;
  evaluate(context: {
    draft: string;
    conversationId: string;
  }): MaybePromise<{ hold?: string; hint?: string; payload?: unknown }>;
}
export interface MessageVersionInput {
  conversationId: string;
  messageId: string;
  clientReplyId: string;
  signal?: ScopeSignal;
}
export interface ReplyRecoveryInput extends MessageVersionInput {
  kind: "regenerate" | "resend";
  signal: ScopeSignal;
}
export type ReplyRecoveryResult = void | { accepted: false; problem: Problem };
export interface ReplyRecoveryPort {
  recover(input: ReplyRecoveryInput): MaybePromise<ReplyRecoveryResult>;
}
export interface MessageVersionPort {
  edit(input: MessageVersionInput & { content: string }): MaybePromise<void>;
  regenerate(input: MessageVersionInput): MaybePromise<void>;
  select(input: MessageVersionInput & { index: number }): MaybePromise<void>;
}
/** The user's rating of a reply, with the reply it rates. */
export interface FeedbackInput extends MessageVersionInput {
  /** Identifies the displayed answer version so feedback targets its history. */
  versionIndex?: number;
  /** Good response (`positive`) or Bad response (`negative`). */
  rating: "positive" | "negative";
}
/** Where a host takes the user's rating of a reply. */
export interface FeedbackPort {
  /**
   * Records a rating. The same rating of the same reply is not sent again
   * while one is in flight, and each call has a new `clientReplyId`; a
   * throw is reported as the press's problem.
   */
  send(input: FeedbackInput): MaybePromise<void>;
}
/** One logical run of a saved request. */
export interface FlowRunContext {
  /**
   * The run's idempotency key: a Retry of the run sends the same id, so a
   * host must not execute a repeated `runId` twice.
   */
  runId: string;
}
export interface FlowSource {
  load?(id: string): MaybePromise<Flow>;
  list(tab: FlowTab): MaybePromise<FlowSummary[]>;
  setFavourite(id: string, favourite: boolean): MaybePromise<void>;
  /**
   * Runs a saved request. With `load`, the client has already checked the
   * document's identity and the values against it; the host still
   * validates on its side. Without `load`, `document` is undefined and the
   * host owns all validation.
   */
  run(
    id: string,
    values: Record<string, unknown>,
    document: Flow | undefined,
    run: FlowRunContext,
  ): MaybePromise<{ conversationId: string; plan?: PlanRecord }>;
  /**
   * Whether the document `documentId` may run as the selected request
   * `selectedId`; without it, a document whose `id` differs is refused
   * (`refused` / `flow-identity`).
   */
  isAlias?(selectedId: string, documentId: string): boolean;
}
export interface FlowSummary {
  id: string;
  title: string;
  favourite?: boolean;
  runCount?: number;
  lastRunAt?: number;
}
/** A file the user attached to a message, before the host stores it. */
export interface AttachmentUpload {
  /** The name the file goes by. */
  name: string;
  /** The file's media type. */
  mediaType: string;
  /** The file's bytes. */
  data: Uint8Array;
}
/**
 * A file a message carries, as the host stored it. The host's id is
 * absent until the host has stored the file.
 */
export type PendingAttachment = Omit<MessageAttachment, "id" | "url"> & {
  /** The host's id for the stored file; absent until it is stored. */
  id?: string;
};
export interface PendingSend {
  id: string;
  content: string;
  failure: Problem | null;
  extensions?: Record<string, unknown>;
  /** The files the message carries, as the host stored them. */
  attachments?: readonly PendingAttachment[];
  /** Unusable restored files block sending independently of delivery uncertainty. */
  attachmentsUnavailable?: boolean;
  /**
   * The id of a message the host streamed for this one, carrying its id
   * (`client-message-ids`): a transcript draws that message in this row's
   * place until a read holds the message's body or drops it.
   */
  streamedAs?: string;
}
/**
 * A message this client sent whose reply the chat waits on, kept in memory
 * for the visit while the host answers with `client-message-ids`.
 */
export interface AwaitedReply {
  /** The message's client id. */
  id: string;
  /**
   * `sending` until the host accepts the message, `sent` until a read
   * holds its stored copy, then `stored`.
   */
  status: AwaitedStatus;
  /** The text the message was sent with. */
  content: string;
  /** The files the message was sent with. */
  attachments?: readonly PendingAttachment[];
  /** The stored copy's id, once a read holds it. */
  messageId?: string;
  /**
   * From the latest read: `answered` once it holds an assistant message
   * after the copy in its turn, `ended` once it holds a later user message
   * or completes the turn, `failed` or `unavailable` while it reports that
   * failure for the turn, otherwise `waiting`, `overdue` past `at`.
   */
  state: AwaitedState;
  /** The assistant message the latest read shows answering it: set while `answered`. */
  answeredBy?: string;
  /** When a waiting message goes overdue. */
  at?: number;
  /** As on `PendingSend`. */
  streamedAs?: string;
}
export type { AwaitedState };
/** Where a sent message is on its way to the conversation's store. */
export type AwaitedStatus = "sending" | "sent" | "stored";
export type ReplyState =
  | "none"
  | "writing"
  | "unavailable"
  | "failed"
  | "overdue"
  | "expected"
  | "expected-overdue";
export interface ClientSnapshot {
  protocol: string | null;
  replyState: ReplyState;
  replyPresentation?: ReplyPresentation;
  replyBusy?: ReplyBusy;
  conversationId: string;
  conversation: Conversation | null;
  history?: ConversationHistory;
  conversationUnavailable: boolean;
  draft: string;
  /** The draft needs replacement files or explicit Discard of the restored item. */
  draftAttachmentsUnavailable?: boolean;
  pending: readonly PendingSend[];
  /** Actual outbox rows loaded for this visit, for silent restoration. */
  pendingRestoration?: { visit: number; ids: readonly string[] };
  /** Host failures remain anchored to their original conversational turns. */
  replyFailures?: readonly ReplyFailureRecord[];
  problem: Problem | null;
  /** Hosts must use one writer when storage cannot coordinate runtimes. */
  storageConcurrencyUnsupported?: boolean;
  announcement: number;
  observerFailures: number;
  capabilities: readonly Capability[];
  status: string;
  plan: PlanRecord | null;
  flows: Partial<Record<string, FlowSummary[]>>;
  /**
   * The flow lists' load: `idle` until the first `loadFlows()`, `loading`
   * (`retrying` after a failure) from a call, then `done` or `failed`.
   * Only the latest load sets it. A client without `flowSource` is `done`.
   */
  flowsLoad: "idle" | "loading" | "retrying" | "failed" | "done";
  flowTab: string;
  flowTabs: readonly FlowTab[];
  hints: readonly string[];
  sending: boolean;
  /**
   * True while an edit, a regenerate, a Resend or a message sent through
   * `reply` is in flight, until its read settles; a send in flight shows
   * as `sending` instead. `send` does not queue behind either: it returns
   * false meanwhile. Present while the host answers with
   * `client-message-ids`.
   */
  replying?: boolean;
  /**
   * The messages this client sent whose reply the chat waits on, in send
   * order; the last one is the one the reply row is about. Present while
   * the host answers with `client-message-ids`.
   */
  awaitedReplies?: readonly AwaitedReply[];
  /**
   * Assistant messages a `message.start` added in this visit that no read
   * has yet shown finished, in start order: a transcript draws them at its
   * end. Present while the host answers with `client-message-ids`.
   */
  unreadReplies?: readonly string[];
  /**
   * What the host takes as attachments: the media types and the size it
   * allows. Absent when the host gave the client no upload port.
   */
  attachmentPolicy?: { accept?: readonly string[]; maxBytes?: number };
  /** Live updates stopped after exhaustion, sign-in or failed renewal. `refresh()` retries. */
  streamUnavailable: boolean;
  /**
   * The latest confirmation attempt whose send failed. The host may still
   * have accepted it. This mark belongs to the current problem only when
   * problemId matches that problem's id.
   */
  confirmationRefusal?: { token: string; problemId: string };
  /** Queued messages whose withdrawal is waiting for its commit. */
  withdrawing: readonly string[];
  /**
   * Host-run work and client reads since the user's last message, in order,
   * each running, done or failed.
   */
  toolSteps: readonly ToolStep[];
  /** Restored items from withdrawn messages or displaced drafts, kept apart from the draft until discarded. */
  restored: readonly RestoredMessage[];
  /** Pending terminal intents of protected plans, by plan id. */
  intentOverlays: Readonly<Record<string, IntentOverlay>>;
  /** The facts of the last resolved intent, as its reply gave them. */
  intentNotice: IntentNotice | null;
  intentAlert: IntentAlert | null;
  /**
   * The shown plan is protected but this client cannot control it now (a
   * profile, phase or agreement it lacks, or a fresh read still due after
   * a new agreement): it is shown, and nothing can be done with it here.
   */
  planReadOnly?: boolean;
}
/** Work performed for a reply, as the user sees it. */
export interface ToolStep {
  id: string;
  /** The host's plain words for the step, when it gave any. */
  label?: string;
  status: "running" | "done" | "failed";
}
export interface RestoredMessage {
  id: string;
  content: string;
  /** The files required by the restored item, by name. */
  files?: readonly string[];
  /** The original file metadata cannot be used, even when no names survived. */
  attachmentsUnavailable?: boolean;
}
export interface ReadPorts {
  manifest: readonly ManifestEntry[];
  request(call: ToolCall): Promise<unknown>;
  planning?: {
    template(planId: string, stepId: string): MaybePromise<ReadTemplate | null>;
    request(template: ReadTemplate): Promise<{
      rows: Record<string, unknown>;
      versions: Record<string, string>;
    }>;
  };
}
export interface ClientConfig {
  formSession?: FormSession;
  reads?: ReadPorts;
  versions?: MessageVersionPort;
  replies?: ReplyRecoveryPort;
  feedback?: FeedbackPort;
  plans?: RunnerPorts & {
    resume?(id: string): Promise<PlanRecord>;
    retryUndo?(id: string): Promise<PlanRecord>;
  };
  accountId: string;
  conversationId: string;
  platform: PlatformPorts;
  transport: TransportPort;
  storage?: StoragePort;
  beforeSend?: (reply: Reply) => MaybePromise<Reply | false | void>;
  contributions?: readonly ComposerContribution[];
  /**
   * Where the host stores the files a message carries. Without it the
   * composer offers no files and a message carries none.
   */
  attachments?: AttachmentPort;
  flowSource?: FlowSource;
  flowOperations?: readonly string[];
  tabs?: readonly FlowTab[];
}
export type ReplyInput = Reply extends infer R
  ? R extends { protocol: string }
    ? Omit<R, "protocol"> & { protocol?: string }
    : never
  : never;
/** How a reply ended: accepted, or not, and why when something was sent. */
export type ReplyOutcome =
  { accepted: true } | { accepted: false; problem?: Problem };
export type ConversationReadResult =
  | { kind: "loaded"; conversationId: string; conversation: Conversation }
  | { kind: "missing"; conversationId: string; status: 404 | 410 }
  | { kind: "unavailable" | "superseded"; conversationId: string };
export interface WaypointClient {
  /** Stable client lifetime; synchronously aborted before disposal cleanup. */
  readonly signal?: AbortSignal;
  /** The injected clock shared by client behavior and renderer deadlines. */
  readonly clock: PlatformPorts["clock"];
  ready: Promise<void>;
  getSnapshot(): ClientSnapshot;
  subscribe(listener: () => void): () => void;
  on(listener: (event: WaypointEvent) => void): () => void;
  setDraft(value: string): Promise<void>;
  editMessage(messageId: string, content: string): Promise<boolean | void>;
  regenerate(messageId: string): Promise<void>;
  canRegenerate?(messageId: string): boolean;
  selectVersion(messageId: string, index: number): Promise<void>;
  /** Whether a `versions` port can edit, regenerate and select versions. */
  canChangeVersions(): boolean;
  /** Whether a `feedback` port takes ratings of replies. */
  canSendFeedback(): boolean;
  /**
   * Rates a reply the default actions rate (an assistant reply that is
   * completed, stopped or has no status) through the `feedback` port, once
   * per rating while it is in flight, and resolves with whether the port
   * took it. Any other message is reported as `refused` /
   * `message-feedback` and resolves `false`. Without a `feedback` port it
   * resolves `false` and reports nothing. Once the client is disposed or its
   * conversation left, a call made after that resolves `false`; one already
   * in flight still resolves with whether the port took it, and reports
   * nothing about the port. A failed load of the code behind this action
   * reports `on-demand-load` only while its originating conversation visit
   * is current; leaving, including returning, suppresses that report. The
   * call resolves `false`. After a return, the same rating joins a
   * request still in flight from before and resolves with its result, also
   * without a report.
   */
  sendFeedback(
    messageId: string,
    rating: FeedbackInput["rating"],
  ): Promise<boolean>;
  /**
   * Sends the draft, with the files it carries, and says whether the
   * message was queued. It resolves once the row is queued; the delivery
   * continues on its own and settles the row.
   *
   * A draft without text is sent only when the host negotiated
   * `attachment-only-messages` and it carries 1 to 20 files the host
   * takes; otherwise it resolves `false`. It reports `refused` with the id
   * `attachments` only when such a draft carries files, the send is
   * otherwise allowed and the capability, the upload port or a file check
   * is missing; a draft without files, a form-fill conversation,
   * incomplete negotiation, an unavailable conversation or a busy send
   * gate report nothing, and a file check that cannot load reports
   * `before-send`. A message with text queues its files, and a file the
   * host refuses fails the row.
   */
  send(attachments?: readonly AttachmentUpload[]): Promise<boolean>;
  /**
   * Sends a queued message again under its own id. It resolves once the
   * attempt is queued; the delivery continues on its own and settles the
   * row. It does nothing while negotiation is incomplete, the conversation
   * is unavailable or the send gate is busy, preserving the current problem.
   * Otherwise, unavailable files report `attachments-lost` without changing
   * the delivery outcome.
   */
  retry(id: string): Promise<void>;
  withdraw(id: string): Promise<void>;
  /** Appends a restored item's content to the draft. The item stays. */
  editRestored(id: string): Promise<void>;
  /** Deletes a restored item. */
  discardRestored(id: string): Promise<void>;
  dismiss(id: string): Promise<void>;
  reply(reply: ReplyInput): Promise<boolean>;
  /**
   * Sends a reply and says how it ended: accepted, or not, with the problem
   * the host or the network gave (none when nothing was sent). Resolves
   * after the conversation was read again, so a card shows what the host
   * holds.
   */
  replyOutcome(reply: ReplyInput): Promise<ReplyOutcome>;
  loadOlder(): Promise<boolean>;
  loadMessage(messageId: string): Promise<boolean>;
  refresh(): Promise<ConversationReadResult>;
  switchConversation(id: string): Promise<ConversationReadResult>;
  report(problem: Problem): void;
  setPlan(plan: PlanRecord): void;
  confirmPlan(): Promise<void>;
  runPlan(id: string, confirmedDigest: string): Promise<void>;
  /**
   * Stops a plan in the conversation shown when called. To stop a plan in
   * that conversation, call this before switching away.
   */
  stopPlan(id?: string): void;
  /**
   * Declines a protected plan's initial review: an initial Cancel through
   * the intent port, never the normal replies route.
   */
  declinePlan(): Promise<void>;
  /**
   * Leaves a protected plan's decision: a Leave through the intent port,
   * acknowledging the evidence and versions of the adopted record.
   */
  leavePlan(id?: string): Promise<void>;
  /**
   * Redelivers a protected plan's pending intent exactly as it was first
   * built (status and Retry are one action): the host returns the stored
   * outcome if it applied, or applies it once.
   */
  checkIntentStatus(id?: string): Promise<void>;
  /**
   * Read the injected client clock for a pending rate-limit wait. Returns
   * its fixed deadline, NaN until the first finite sample, or undefined
   * without a rate-limit wait. Adapters delegate to the Retry owner.
   */
  getIntentRetryAt?(id: string): number | undefined;
  /** The same action as `checkIntentStatus`, named for Leave. */
  checkSavedChoice(id?: string): Promise<void>;
  /** The same action as `checkIntentStatus`, named for Keep. */
  checkKeepStatus(id?: string): Promise<void>;
  retryIntent(id?: string): Promise<void>;
  /**
   * What "Keep these changes" would confirm for a protected plan, read
   * synchronously from the adopted record, or why it is not possible.
   */
  keepChangesReview(id?: string): KeepChangesReviewResult;
  canKeepChanges(id?: string): boolean;
  /** Sends exactly the Keep a review returned by `keepChangesReview`. */
  keepChanges(review: KeepChangesReviewResult): Promise<void>;
  resumePlan(): Promise<void>;
  retryUndo(): Promise<void>;
  /**
   * Reads a plan's record from the host again; without an id, the plan on screen.
   * Every host call to `readPlan(id)` with an id opens that plan, so polling
   * another plan this way brings it to the front on each live, valid answer.
   */
  readPlan(id?: string): Promise<void>;
  /**
   * Loads every flow tab's list; a newer call supersedes this one, which
   * then resolves with nothing. Rejects when the latest load fails.
   */
  loadFlows(): Promise<void>;
  selectFlowTab(tab: FlowTab): void;
  /**
   * Writes a favourite, then loads the lists again. Rejects only when the
   * write fails; a failed reload is reported by `flowsLoad`.
   */
  setFavourite(id: string, favourite: boolean): Promise<void>;
  /**
   * Runs a flow; resolves with the conversation this run opened when its
   * own navigation succeeded and is still shown, otherwise with nothing (a
   * run superseded by a newer one, which also does not reject).
   *
   * With a document loader, the document must be the request's own (or a
   * host-declared alias, else `refused` / `flow-identity`), structurally
   * equal to `options.reviewed` when given (else `refused` /
   * `flow-changed`), and the values must bind to it; otherwise the host is
   * not called. The host receives the checked values: only declared
   * parameters, each with its own value or else its default, and an optional
   * parameter with neither is absent. Without a loader the client checks
   * neither identity nor values, `options.reviewed` is ignored, and the host
   * receives the values' own properties as JSON data: a `Date` becomes its
   * ISO string, a non-finite number `null`, a function or `undefined` is
   * dropped (inside an array it becomes `null`), and a value JSON cannot write, such as a BigInt, is refused
   * (`Invalid parameter type`) before the host is called. `options.runId` is
   * the run id the host receives; without it, each call gets a new one.
   */
  runFlow(
    id: string,
    values: Record<string, unknown>,
    options?: { runId?: string; reviewed?: Flow },
  ): Promise<string | void>;
  /** A new run id, for a run whose Retry must send the same one. */
  flowRunId(): string;
  /** Whether `prepareFlow` can read a flow's document (the source has `load`). */
  canPrepareFlow(): boolean;
  /**
   * Whether the reply being written can be stopped: the agreement held
   * includes `reply-stop`, and no replacement for it is being negotiated.
   */
  canStopReply(): boolean;
  /**
   * Whether Stop was pressed for the reply being written and has not yet
   * been handed to the transport or withdrawn. Changes are published to
   * subscribers.
   */
  isStoppingReply(): boolean;
  /**
   * Stops the reply being written. Until the Stop is handed to the
   * transport the reply stays as the host writes it; then its text so far
   * stays, marked `stopped`, and the host is asked once to stop writing it.
   * Text that still arrives for it is dropped. Does nothing while
   * `canStopReply()` is false: without an agreement that includes
   * `reply-stop`, or while a replacement for it is being negotiated. The
   * start of such a negotiation withdraws a Stop not yet handed over.
   * A Stop the host definitely refuses (`refused`, or `agreement-expired`
   * for the agreement it was sent under) is reported under the id
   * `reply-stop-refused`; the reply stays as shown until a read whose body
   * for it was fetched after the refusal and after the last stream frame
   * the stopped display hid shows it as the host has it. A read that
   * catches up while a history display is shown releases the live reply
   * only when no stream frame was hidden and Stop was pressed on the live
   * reply; otherwise the live reply stays stopped, with Stop not offered
   * for it, until the next read of the live version fetched after the last
   * hidden frame. Nothing is reported when the host has already shown that
   * reply stopped, or when the press no longer holds its display: a newer
   * version was read or the reply is gone (the stopped display goes at
   * once), or another press or a new start replaced it. The Stop is never
   * sent again.
   */
  stopReply(): Promise<void>;
  /**
   * Waits again for an overdue reply: the reply row says `writing` and
   * turns overdue again only after another 15 seconds without progress.
   */
  keepWaiting(): void;
  /**
   * Waits again and reads the conversation again (`refresh()`). A failed
   * reply is asked for again instead (`regenerate`) when a `versions` port
   * is given: a new version, with the failed one kept. A reply the host
   * ended as `failed` or `unavailable` is only ever asked for again: without
   * a `versions` port a read would show it unchanged, so this does nothing
   * (see `canRetryReply()`).
   */
  retryReply(): Promise<void>;
  /**
   * Whether `retryReply()` can do anything for the reply row's state: false
   * only for a reply the host ended as `failed` or `unavailable` when no
   * `versions` port is given.
   */
  canRetryReply(): boolean;
  /**
   * Loads and validates a flow's document, to ask for its parameters, and
   * keeps it for the next `runFlow` of that flow in this conversation (a
   * failed run keeps it for a retry); without an id, forgets it. Resolves
   * with nothing when the source cannot load documents, without an id, or
   * when the client actions' code cannot load. A code-load failure reports
   * the retryable `on-demand-load` problem only while the originating
   * conversation visit is still current. Rejects with what `load` or the
   * document's validation threw, with `{ code: "refused", id:
   * "flow-identity" }` when the document is another request's (and not an
   * alias the source declares), and with `{ code: "refused", id:
   * "flow-prepare" }` when the conversation changed or a later
   * preparation (or forgetting) superseded this one: nothing is kept then.
   */
  prepareFlow(id?: string): Promise<Flow | void>;
  dispose(): void;
}
export function createMemoryStorage(asynchronous = false): StoragePort {
  const values = new Map<string, string>();
  return {
    get: (key) =>
      asynchronous
        ? Promise.resolve(values.get(key) ?? null)
        : (values.get(key) ?? null),
    set: (key, value) => {
      values.set(key, value);
      return asynchronous ? Promise.resolve() : undefined;
    },
    remove: (key) => {
      values.delete(key);
      return asynchronous ? Promise.resolve() : undefined;
    },
    compareAndSet: (key, expected, value) => {
      const matches = (values.get(key) ?? null) === expected;
      if (matches) values.set(key, value);
      return asynchronous ? Promise.resolve(matches) : matches;
    },
  };
}
const MAX_HELD_FRAMES = 128;
// Read frames whose handlers could not be loaded, kept to answer later.
const MAX_KEPT_READS = 16;
const STARTUP_STEP_BUDGET_MS = 10000;
// Stream recovery: at most five reopens after a failure, and a continuously
// healthy open of 10 s before the count starts again.
const STREAM_REOPEN_DELAYS_MS = [250, 500, 1000, 2000, 4000];
const STREAM_HEALTHY_MS = 10000;
// Without online notifications, a deferred attempt rechecks connectivity.
const STREAM_OFFLINE_RECHECK_MS = 4000;
const HYDRATION_BUDGET_MS = 1000;
const STARTUP_RETRY_FIRST_MS = 1000;
const STARTUP_RETRY_MAX_MS = 30000;
const budgetExceeded = Symbol("budget-exceeded");
type StartupFailure = "sign-in" | "unavailable" | "update-required";
function classifyStartupFailure(error: unknown): StartupFailure {
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === "sign-in") return "sign-in";
  if (code === "update-required") return "update-required";
  return "unavailable";
}
function validAnswer(answer: unknown): answer is {
  protocol: string;
  capabilities: string[];
  agreementId?: string;
} {
  if (typeof answer !== "object" || answer === null) return false;
  const value = answer as {
    protocol?: unknown;
    capabilities?: unknown;
    agreementId?: unknown;
  };
  return (
    typeof value.protocol === "string" &&
    value.protocol.trim() !== "" &&
    Array.isArray(value.capabilities) &&
    value.capabilities.every((item) => typeof item === "string") &&
    (value.agreementId === undefined ||
      (typeof value.agreementId === "string" &&
        /^[A-Za-z0-9._~-]{1,128}$/.test(value.agreementId)))
  );
}
function negotiatedCapabilities(
  answer: {
    protocol: string;
    capabilities: string[];
  },
  offered: readonly string[],
): Capability[] {
  // A capability holds only when this client offered it and the host echoed
  // it; an echo alone never enables one.
  return withPrerequisites(
    CAPABILITIES.filter(
      (value) =>
        answer.capabilities.includes(value) &&
        offered.includes(value) &&
        (value !== "form-fill" || supportsFormFill(answer.protocol)),
    ),
  );
}

export function createWaypointClient(config: ClientConfig): WaypointClient {
  // The platform's synchronous readings. A failing one is reported once under
  // the path of the very method it reads, so the two cannot drift apart.
  const readNow = () =>
    hostRead("platform.clock", config.platform.clock, "now");
  const readId = () => hostRead("platform", config.platform, "ids");
  const readOnline = () => hostRead("platform", config.platform, "online");
  const readVisible = () => hostRead("platform", config.platform, "visibility");
  const timerClock: PlatformPorts["clock"] = {
    now: readNow,
    setTimeout: (fn, ms) =>
      hostCallback("platform.clock.setTimeout", () =>
        config.platform.clock.setTimeout(fn, ms),
      ),
    clearTimeout: (handle) =>
      hostCallback("platform.clock.clearTimeout", () =>
        config.platform.clock.clearTimeout(handle),
      ),
  };
  // The files a message will carry, until the host has stored them. Kept
  // here, not in the chunk, so they belong to this client alone and go when
  // it goes.
  const stagedFiles = new Map<string, StagedFiles>();
  const tabIds = new Set<string>();
  for (const tab of config.tabs ?? DEFAULT_FLOW_TABS) {
    const id = flowTabId(tab);
    if (
      tabIds.has(id) ||
      (typeof tab !== "string" &&
        DEFAULT_FLOW_TABS.includes(id as BuiltinFlowTab))
    )
      throw new Error("Invalid flow tab id");
    tabIds.add(id);
  }
  const listeners = new Set<() => void>();
  const observers = new Set<(event: WaypointEvent) => void>();
  let state: ClientSnapshot = {
    protocol: null,
    replyState: "none",
    conversationId: config.conversationId,
    conversation: null,
    conversationUnavailable: false,
    storageConcurrencyUnsupported:
      !!config.storage && !config.storage.compareAndSet && !storageLocks(),
    draft: "",
    pending: [],
    problem: null,
    announcement: 0,
    observerFailures: 0,
    capabilities: [],
    status: "unsubscribed",
    plan: null,
    flows: {},
    // Nothing to load without a source: its lists are empty, not loading.
    flowsLoad: config.flowSource ? "idle" : "done",
    flowTab: flowTabId(
      (config.tabs ?? DEFAULT_FLOW_TABS)[0] ?? DEFAULT_FLOW_TABS[0]!,
    ),
    flowTabs: config.tabs ?? DEFAULT_FLOW_TABS,
    hints: [],
    sending: false,
    attachmentPolicy: config.attachments && {
      accept: config.attachments.accept,
      maxBytes: config.attachments.maxBytes,
    },
    withdrawing: [],
    restored: [],
    toolSteps: [],
    streamUnavailable: false,
    intentOverlays: {},
    intentNotice: null,
    intentAlert: null,
  };
  let formRetry:
    { key: string; request: ReturnType<FormSession["begin"]> } | undefined;
  let replyTimer: unknown;
  // When the reply being written last made progress, and the text it had
  // then: progress is any change to its text, by a frame or by a read, so
  // it is measured the same on every transport.
  let replyProgress: { id: string; content: string; at: number } | undefined;
  // Until when the user chose to keep waiting for an overdue reply.
  let waitUntil: number | undefined;
  let replyRequestOrder = 0;
  const requestReply = () =>
    echoes()
      ? undefined
      : {
          order: ++replyRequestOrder,
          at: readNow(),
          users: new Set(
            [
              ...(state.history?.outline ?? []),
              ...(state.conversation?.messages ?? []),
            ]
              .filter((message) => message.role === "user")
              .map((message) => message.id),
          ),
        };
  let askedReply: ReturnType<typeof requestReply>;
  const askReply = (request: ReturnType<typeof requestReply>) => {
    if (request && (!askedReply || request.order > askedReply.order))
      askedReply = request;
  };
  // Scopes replace the ad-hoc tokens: the client scope is aborted on dispose,
  // and the conversation scope, its child, on every navigation. Effects check
  // the signal of the scope that produced them where they land.
  const clientScope = createScope("client");
  const isDisposed = () => clientScope.signal.aborted;
  let negotiated = false;
  let conversationScope = createScope("conversation", clientScope.signal);
  let navigationEpoch = 0;
  let loadedWriters = new Set<string>();
  let pages: ConversationPages | undefined;
  let pageNavigation: Scope | undefined;
  let pageCode: Promise<ConversationPages> | undefined;
  const getPages = (): Promise<ConversationPages> =>
    (pageCode ??= import("./conversation-pages").then(
      ({ ConversationPages }) =>
        (pages ??= new ConversationPages((id, input) =>
          config.transport.readPage!(id, input),
        )),
      (error: unknown) => {
        // The next read asks for the code again.
        pageCode = undefined;
        throw error;
      },
    ));
  const navigate = () => {
    pages?.reset();
    forgetAwaited();
    askedReply = undefined;
    lastStartRead = undefined;
    entryRead = undefined;
    // Requests waiting for the gate, and the one holding it, belong to the
    // conversation before.
    for (const waiter of gateWaiters.splice(0)) waiter(true);
    gateHeld = 0;
    conversationScope.abort();
    conversationScope = createScope("conversation", clientScope.signal);
    loadedWriters = new Set();
  };
  let readGeneration = 0;
  const overlays = new FrameOverlay();
  let presentationOwner: ReplyOwner | undefined;
  let completedTailId: string | undefined;
  // Every plan read owns a scope under the conversation scope. A newer
  // "latest" read (frame or recovery) aborts older ones, and any plan
  // publication aborts every read still pending, so a read publishes only if
  // nothing superseded it. Runner reads keep their record for execution but
  // lose publication.
  let heldEnd: PlanRecord | undefined;
  // A lost Undo reply leaves the runner's proof uncertain even after publication.
  const undoAttempts = new Set<string>();
  const pendingPlanReads = new Map<Scope, boolean>();
  const readScopes = new WeakMap<PlanRecord, ScopeSignal>();
  const beginPlanRead = (
    latest: boolean,
    parent: ScopeSignal = conversationScope.signal,
  ): Scope => {
    if (latest)
      for (const [read, isLatest] of pendingPlanReads)
        if (isLatest) {
          read.abort();
          pendingPlanReads.delete(read);
        }
    const read = createScope("plan-read", parent);
    pendingPlanReads.set(read, latest);
    return read;
  };
  const finishPlanRead = (read: Scope) => {
    const live = !read.signal.aborted;
    if (pendingPlanReads.delete(read) && heldEnd)
      automaticRead(
        Promise.resolve().then(() => {
          if (heldEnd && !pendingPlanReads.size) adoptPlan(heldEnd);
        }),
        conversationScope.signal,
      );
    read.end();
    return live;
  };
  let flowLoad: Scope | undefined;
  let flowRun: Scope | undefined;
  let close: () => void = () => {};
  let sequence = -1;
  let storageWrites = Promise.resolve();
  let tabSelected = false;
  const protectedPlan = (plan: PlanRecord | null | undefined) =>
    !!plan?.recovery &&
    !!config.plans?.intent &&
    state.capabilities.includes("plan-recovery") &&
    plan.recovery.profile === "plan-recovery-v1" &&
    (RECOVERY_PHASES as readonly string[]).includes(plan.recovery.phase);
  // A protected plan this client cannot control: shown, never acted on.
  // After a new agreement gives plan recovery, each plan adopted before
  // stays read-only until a fresh read of it passes the gate. Every time a
  // plan turns read-only the epoch moves, so a response to a request sent
  // before never starts anything.
  const staleControl = new Set<string>();
  const readOnlyEpoch = new Map<string, number>();
  // Shared by every caller, so nobody can change it for the next.
  const readOnlyKeep = Object.freeze({
    disabled: "capabilityMissing",
  } as const);
  const readOnly = (plan: PlanRecord | null | undefined) =>
    !!plan?.recovery && (!protectedPlan(plan) || staleControl.has(plan.id));
  const failureMemory = new Map<string, RetainedReplyFailure>();
  const replySteps = new ReplySteps();
  // The messages this client sent whose reply the chat waits on, while the
  // host answers with `client-message-ids`. Only these facts are kept: a
  // send's state comes from reads, by the protocol's turn, never from which
  // streamed reply came when.
  interface Entry {
    id: string;
    content: string;
    attachments?: readonly PendingAttachment[];
    // Sent as an outbox row, which is sending while the row exists.
    row: boolean;
    inFlight: boolean;
    accepted: boolean;
    acceptedAt?: number;
    messageId?: string;
    hold?: number;
  }
  let entries: Entry[] = [];
  // A streamed user message carrying this client's id stands in for that
  // send's row or entry, by client id, until a read holds its body or the
  // conversation no longer holds it.
  const streamedCopies = new Map<string, string>();
  // Assistant messages a start added, with the read token current then.
  let unread: { id: string; at: number }[] = [];
  let lastStartRead: number | undefined;
  let entryRead: (AwaitedRead & { recovery?: string }) | undefined;
  let rowEntry: { entry: Entry; state: AwaitedState } | undefined;
  // One new reply request at a time: waiters take the gate in order.
  let gateHeld = 0;
  const gateWaiters: ((ungated: boolean) => void)[] = [];
  const echoes = () =>
    negotiated && state.capabilities.includes("client-message-ids");
  // A message without text goes only to a host that takes one, and only
  // with files that host takes; it is checked again wherever the agreed
  // capabilities may have changed since. The file check loads with the
  // upload chunk.
  const attachmentOnly = () =>
    negotiated && state.capabilities.includes("attachment-only-messages");
  const textlessSendable = async (files?: readonly AttachmentUpload[]) =>
    attachmentOnly() &&
    !!files?.length &&
    (await import("./attachment-upload")).filesSendable(
      files,
      config.attachments,
    );
  // A send, or under client-message-ids a request holding the gate, is in
  // flight: a new reply request waits, and send and retry refuse.
  const gateBusy = () => state.sending || (echoes() && gateHeld > 0);
  const forgetAwaited = () => {
    entries = [];
    unread = [];
    streamedCopies.clear();
  };
  // The refusal told for a pressed Stop, kept only while it is the Problem
  // shown: the host's own stopped ending of that reply explains it away.
  let refusal:
    | {
        problem: Problem;
        id: string;
        version: number | undefined;
        attempt: object | undefined;
      }
    | undefined;
  const update = (patch: Partial<ClientSnapshot>) => {
    if (isDisposed()) return;
    if ("plan" in patch) heldEnd = undefined;
    if (patch.conversation) {
      const shown = new Set(state.conversation?.messages);
      patch = {
        ...patch,
        conversation: {
          ...patch.conversation,
          messages: patch.conversation.messages.map((message) => {
            if (shown.has(message) || message.steps === undefined)
              return message;
            const { steps, ...rest } = message;
            return {
              ...rest,
              ...(message.role === "assistant" &&
                supportsReplySteps(patch.conversation!.protocol) &&
                steps !== undefined && { steps: normalizeSteps(steps) }),
            };
          }),
        },
      };
    }
    state = { ...state, ...patch };
    if (refusal && refusal.problem !== state.problem) refusal = undefined;
    state = {
      ...state,
      toolSteps: replySteps.display(
        state.conversation?.messages ?? [],
        state.history?.outline,
      ),
    };
    const shown = state.conversation?.messages ?? [];
    if (!echoes()) {
      forgetAwaited();
      // Requests waiting behind another go on at once, as without it.
      for (const waiter of gateWaiters.splice(0)) waiter(true);
    } else {
      if (state.conversationUnavailable) {
        entries = [];
        unread = [];
      }
      while (gateWaiters.length && !gateBusy()) {
        gateHeld++;
        gateWaiters.shift()!(false);
      }
    }
    for (const [id, messageId] of streamedCopies)
      if (!shown.some((message) => message.id === messageId))
        streamedCopies.delete(id);
    unread = unread.filter((item) =>
      shown.some((message) => message.id === item.id),
    );
    for (const entry of entries)
      entry.messageId ??= shown.find(
        (message) => message.clientMessageId === entry.id,
      )?.id;
    const clock = readNow();
    const awaited = entries.map((entry, index) => {
      const copy = entry.messageId
        ? shown.find((message) => message.id === entry.messageId)
        : undefined;
      const standIn =
        !copy && !entry.inFlight && streamedCopies.has(entry.id)
          ? shown.find((message) => message.id === streamedCopies.get(entry.id))
          : undefined;
      const owner = copy ?? standIn;
      const result = awaitedState({
        copy,
        owner: owner && { id: owner.id, version: versionOf(owner) },
        inFlight: entry.inFlight,
        acceptedAt: entry.acceptedAt,
        heldUntil: entry.hold,
        newest: index === entries.length - 1,
        now: clock,
        read: entryRead,
        lastStartRead,
        conversation: state.conversation,
      });
      const status: AwaitedReply["status"] = entry.messageId
        ? "stored"
        : (
              entry.row
                ? state.pending.some((row) => row.id === entry.id)
                : !entry.accepted
            )
          ? "sending"
          : "sent";
      return {
        entry,
        status,
        owner: (entry.inFlight
          ? { kind: "pending", id: entry.id }
          : {
              kind: "waiting",
              id: owner?.id ?? entry.id,
              version: owner && versionOf(owner),
            }) satisfies ReplyOwner,
        ...result,
      };
    });
    const newest = awaited.at(-1);
    state = {
      ...state,
      replyFailures: replyFailures(
        failureMemory,
        state,
        newest?.status === "sent" &&
          (newest.state === "waiting" || newest.state === "overdue"),
      ),
    };
    const activeFailure = state.replyFailures?.find(
      (failure) => failure.active,
    );
    const failureStatus = state.conversation?.replyFailure
      ? activeFailure?.status
      : state.conversation?.replyStatus;
    if (replyTimer !== undefined) {
      timerClock.clearTimeout(replyTimer);
      replyTimer = undefined;
    }
    const now = readNow();
    const latest = conversationTail(state.conversation?.messages ?? []);
    const streaming =
      latest?.role === "assistant" && latest.status === "writing";
    if (!streaming) replyProgress = undefined;
    else if (
      replyProgress?.id !== latest.id ||
      replyProgress.content !== latest.content
    )
      replyProgress = { id: latest.id, content: latest.content, at: now };
    const input = {
      messages: state.conversation?.messages ?? [],
      pending: state.pending,
      now,
      conversation: state.conversation,
      overdueAt: state.conversation?.replyOverdueAt ?? undefined,
      unavailable: failureStatus === "unavailable",
      failed: failureStatus === "failed",
      streamLost: stream?.gaveUp === true,
      activityAt: streaming ? replyProgress?.at : undefined,
      askedAt:
        latest?.role === "user" && !askedReply?.users.has(latest.id)
          ? askedReply?.at
          : undefined,
      heldUntil: waitUntil,
      version:
        latest &&
        (started.has(latest.id) && started.get(latest.id) === versionOf(latest)
          ? startedAt.get(latest.id)?.version
          : versionOf(latest)),
      generation: streaming ? startGenerations.get(latest.id) : undefined,
      completeTailId: completedTailId,
    };
    // The row is about the newest send only while nothing is being
    // written or announced, and no streamed reply awaits its read.
    const decide = (heldUntil: number | undefined): ReplyDecision => {
      rowEntry = undefined;
      const base = replyDecision({ ...input, heldUntil });
      if (!newest) return base;
      if (
        (latest?.role === "assistant" && latest.status === "writing") ||
        state.conversation?.replyStatus === "expected"
      )
        return replyDecision({ ...input, heldUntil, pending: [] });
      if (unread.length) return base;
      if (newest.state === "waiting" || newest.state === "overdue") {
        rowEntry = { entry: newest.entry, state: newest.state };
        return {
          state: newest.state === "overdue" ? "overdue" : "writing",
          presentation: "waiting",
          owner: newest.owner,
          ...(newest.at !== undefined && { at: newest.at }),
        };
      }
      if (newest.state === "failed" || newest.state === "unavailable") {
        rowEntry = { entry: newest.entry, state: newest.state };
        return { state: newest.state };
      }
      return base;
    };
    let decision = decide(waitUntil);
    if (!sameReplyOwner(presentationOwner, decision.owner)) {
      waitUntil = undefined;
      decision = decide(undefined);
    }
    presentationOwner = decision.owner;
    if (decision.state === "none") waitUntil = undefined;
    // These fields are present only while the host echoes client ids.
    const rest: ClientSnapshot = { ...state };
    delete rest.awaitedReplies;
    delete rest.unreadReplies;
    delete rest.replying;
    const pending = state.pending.map((row) => {
      const streamedAs = echoes() ? streamedCopies.get(row.id) : undefined;
      if (row.streamedAs === streamedAs) return row;
      const plain: PendingSend = { ...row };
      delete plain.streamedAs;
      return streamedAs ? { ...plain, streamedAs } : plain;
    });
    state = {
      ...rest,
      ...(echoes() && {
        replying: gateHeld > 0,
        unreadReplies: unread.map((item) => item.id),
        awaitedReplies: awaited.map((item) => {
          const streamedAs = streamedCopies.get(item.entry.id);
          return {
            id: item.entry.id,
            status: item.status,
            content: item.entry.content,
            ...(item.entry.attachments && {
              attachments: item.entry.attachments,
            }),
            ...(item.entry.messageId && { messageId: item.entry.messageId }),
            state: item.state,
            ...(item.answeredBy && { answeredBy: item.answeredBy }),
            ...(item.at !== undefined && { at: item.at }),
            ...(streamedAs && { streamedAs }),
          };
        }),
      }),
      pending: pending.every((row, index) => row === state.pending[index])
        ? state.pending
        : pending,
      planReadOnly: readOnly(state.plan),
      replyState: decision.state,
      replyPresentation: decision.presentation,
      replyBusy: decision.busy,
    };
    const displayAt = held?.publish(state, input);
    const due = [
      displayAt,
      decision.at,
      ...awaited.map((item) => item.at),
    ].filter((at): at is number => at !== undefined && at > now);
    if (due.length)
      replyTimer = timerClock.setTimeout(
        () => {
          replyTimer = undefined;
          update({});
        },
        Math.min(...due) - now,
      );
    for (const fn of listeners) {
      try {
        hostCallback("subscribe", fn);
      } catch {
        // Listener failures are reported by hostCallback and cannot stop publication.
      }
    }
  };
  const emit = (event: WaypointEvent) => {
    for (const fn of observers) {
      try {
        hostCallback("on", () => fn(Object.freeze({ ...event })));
      } catch {
        update({ observerFailures: state.observerFailures + 1 });
      }
    }
  };
  const publishProblem = (
    problem: Problem,
    confirmationToken?: string,
    stop?: { binding: StreamBinding; streamUnavailable: boolean },
  ) => {
    const navigation = navigationEpoch;
    update({
      ...(stop && {
        status: "unavailable",
        streamUnavailable: stop.streamUnavailable,
      }),
      problem,
      announcement: state.announcement + 1,
      ...(confirmationToken !== undefined && {
        confirmationRefusal: {
          token: confirmationToken,
          problemId: problem.id,
        },
      }),
    });
    if (
      !stop ||
      (navigation === navigationEpoch &&
        stop.binding === stream &&
        !stop.binding.scope.signal.aborted)
    )
      emit({ type: "problem", problemId: problem.id });
  };
  const report = (problem: Problem) => publishProblem(problem);
  const key = (id: string) =>
    JSON.stringify(["waypoint", config.accountId, id]);
  // Saves are operations, not snapshots. Each change (set the draft, add a
  // row, claim or finish a send attempt, withdraw or remove a row) carries
  // the precondition it was made under, and is applied to the stored record
  // at commit time inside the per-key commit. An operation whose
  // precondition no longer holds is dropped. The in-memory view is the last
  // stored record this client observed plus its operations not yet
  // committed; loading a record only replaces that view and never writes.
  // Outbox rows never change: one row is one logical message, and its id is
  // the server's dedupe key, so resending a row is idempotent.
  interface OutboxRow extends PendingSend {
    // Attempts whose outcome is not settled: in flight, or ended without a
    // definite answer. Only an acknowledgement of the message or a definite
    // failure of that same attempt settles one.
    open: readonly string[];
  }
  interface Outbox {
    revision: number;
    draft: string;
    draftRevision: number;
    draftWriter: string;
    draftAttachmentSources: readonly string[];
    pending: readonly OutboxRow[];
    restored: readonly RestoredMessage[];
    // The edits applied for each restored item, and an entry without an
    // operation for each discard. They outlive the item, so that an edit
    // replayed after a lost acknowledgement is not applied twice.
    restoredEdits: readonly { id: string; operation: string }[];
  }
  type KeepOperation = { kind: "keep"; item: RestoredMessage };
  type Operation =
    | KeepOperation
    | {
        kind: "draft";
        /** Absent: the text stays, and only sent files leave the draft. */
        value?: string;
        seen: string;
        unchanged?: boolean;
        /** The version below the first unwritten restored edit, if any. */
        base?: string;
        /** The restored messages whose files no longer bind the draft. */
        clearSources?: readonly string[];
      }
    | {
        kind: "edit-restored";
        id: string;
        seen: string;
        operation: string;
        content: string;
        /** An accepted send already carried the text. */
        sent?: boolean;
      }
    | { kind: "add"; row: OutboxRow }
    | { kind: "claim"; id: string; attempt: string }
    | { kind: "finish"; id: string; attempt: string; failure: Problem }
    | { kind: "withdraw"; id: string; restoredId: string }
    | { kind: "dismiss"; id: string; restoredId: string }
    | { kind: "discard"; id: string }
    | { kind: "remove"; id: string }
    | { kind: "attach"; id: string; attachments: readonly PendingAttachment[] };
  const empty: Outbox = {
    revision: 0,
    draft: "",
    draftRevision: 0,
    draftWriter: "",
    draftAttachmentSources: [],
    pending: [],
    restored: [],
    restoredEdits: [],
  };
  // A draft version names its revision and the client that wrote it, so an
  // edit chained on this client's own earlier edit does not match another
  // client's edit that happens to reach the same revision.
  const writer = Math.random().toString(36).slice(2);
  let restoredEdit = 0;
  let keptDraft = 0;
  const draftSeparator = "\n\n";
  const draftVersion = (record: Outbox) =>
    `${record.draftRevision}:${record.draftWriter}`;
  const definite = (failure: Problem | null) =>
    failure !== null && failure.code !== "in-doubt";
  // A row can be withdrawn only when no attempt is unsettled and the last
  // one was definitely refused: a message that may have been delivered is
  // only ever resent, under its own id.
  const settled = (row: OutboxRow) =>
    row.open.length === 0 && definite(row.failure);
  const draftWith = (
    record: Outbox,
    value: string,
    sources: readonly string[] = record.draftAttachmentSources,
  ): Outbox => ({
    ...record,
    draft: value,
    draftAttachmentSources: sources,
    draftRevision: record.draftRevision + 1,
    draftWriter: writer,
  });
  // An item keeps all its entries. Of the discarded items only the latest
  // entries are kept, so a record does not grow for ever; an unwritten edit
  // of such an item lands only while an entry remains. The entries of one item
  // are cut together: a discard left alone would let a saved edit land again.
  const noteEdit = (record: Outbox, id: string, operation = ""): Outbox => {
    const edits = [...record.restoredEdits, { id, operation }];
    const cut = edits
      .map((edit) => edit.id)
      .filter((id) => !record.restored.some((item) => item.id === id))
      .slice(0, -32);
    return {
      ...record,
      restoredEdits: edits.filter((edit) => !cut.includes(edit.id)),
    };
  };
  const applyOperation = (record: Outbox, operation: Operation): Outbox => {
    // The draft is ordered by commit, not by any clock: each applied edit
    // advances the record's persisted draft revision, and the later commit
    // wins. Once this client is disposed, its edit lands only if the draft
    // still has the version it last saw.
    if (operation.kind === "draft") {
      const sources = record.draftAttachmentSources.filter(
        (id) => !operation.clearSources?.includes(id),
      );
      const version = draftVersion(record);
      if (
        operation.value !== undefined &&
        (version === operation.seen ||
          version === operation.base ||
          record.draftWriter === writer ||
          !(operation.unchanged || isDisposed()))
      )
        return draftWith(record, operation.value, sources);
      // Sent files stop binding the draft even when another writer kept its text.
      return sources.length === record.draftAttachmentSources.length
        ? record
        : { ...record, draftAttachmentSources: sources };
    }
    if (operation.kind === "edit-restored") {
      if (isDisposed() && draftVersion(record) !== operation.seen)
        return record;
      const item = record.restored.find((item) => item.id === operation.id);
      const edits = record.restoredEdits;
      if (
        edits.some((edit) => edit.operation === operation.operation) ||
        // The text still lands after a discard elsewhere, unless nothing
        // tells whether it already did: an older client keeps no entries.
        (!item &&
          (isDisposed() || !edits.some((edit) => edit.id === operation.id)))
      )
        return record;
      const next = draftWith(
        noteEdit(record, operation.id, operation.operation),
        [record.draft, !operation.sent && operation.content]
          .filter(Boolean)
          .join(draftSeparator),
        item?.attachmentsUnavailable || item?.files?.length
          ? [...new Set([...record.draftAttachmentSources, item.id])]
          : record.draftAttachmentSources,
      );
      // Without the item, or after the text was sent, the draft keeps its
      // version: what another tab wrote or sent still applies to it.
      return item && !operation.sent
        ? next
        : {
            ...next,
            draftRevision: record.draftRevision,
            draftWriter: record.draftWriter,
          };
    }
    if (operation.kind === "keep") {
      const { item } = operation;
      return record.restored.some(({ id }) => id === item.id) ||
        record.restoredEdits.some(
          ({ id, operation }) => id === item.id && !operation,
        )
        ? record
        : { ...record, restored: [...record.restored, item] };
    }
    if (operation.kind === "add")
      return record.pending.some((row) => row.id === operation.row.id)
        ? record
        : { ...record, pending: [...record.pending, operation.row] };
    if (operation.kind === "discard") {
      const next = {
        ...record,
        restored: record.restored.filter((item) => item.id !== operation.id),
        draftAttachmentSources: record.draftAttachmentSources.filter(
          (id) => id !== operation.id,
        ),
      };
      return record.restored.some((item) => item.id === operation.id)
        ? noteEdit(next, operation.id)
        : next;
    }
    const current = record.pending.find((row) => row.id === operation.id);
    if (!current) return record;
    if (operation.kind === "claim" && current.attachmentsUnavailable)
      return record;
    const without = record.pending.filter((row) => row !== current);
    // Withdrawing moves a settled row's content into its own restored item
    // and removes the row in the same commit. It never touches the draft,
    // so no draft edit can overwrite it.
    if (operation.kind === "withdraw")
      return settled(current)
        ? {
            ...record,
            pending: without,
            restored: [
              ...record.restored,
              {
                id: operation.restoredId,
                content: current.content,
                // The bytes are not kept; the item names what to pick again.
                files: current.attachments?.map((file) => file.name),
                ...(current.attachmentsUnavailable && {
                  attachmentsUnavailable: true,
                }),
              },
            ],
          }
        : record;
    if (operation.kind === "dismiss")
      return {
        ...record,
        pending: without,
        restored:
          !settled(current) && current.attachmentsUnavailable
            ? [
                ...record.restored,
                {
                  id: operation.restoredId,
                  content: current.content,
                  files: current.attachments?.map((file) => file.name),
                  attachmentsUnavailable: true,
                },
              ]
            : record.restored,
      };
    if (operation.kind === "remove") return { ...record, pending: without };
    const next: OutboxRow =
      operation.kind === "claim"
        ? {
            ...current,
            open: [...current.open, operation.attempt],
            failure: null,
          }
        : operation.kind === "attach"
          ? // The files a message carries are the host's references; the row
            // keeps them, so a message that is sent twice carries the same
            // ones.
            { ...current, attachments: operation.attachments }
          : {
              ...current,
              open: definite(operation.failure)
                ? current.open.filter(
                    (attempt) => attempt !== operation.attempt,
                  )
                : current.open,
              failure: operation.failure,
              ...(operation.failure.code === "attachments-lost" && {
                attachmentsUnavailable: true,
              }),
            };
    return {
      ...record,
      pending: record.pending.map((row) => (row === current ? next : row)),
    };
  };
  const readOutbox = (value: StoredRecord | null): Outbox => {
    const sources = [
      ...new Set(
        Array.isArray(value?.draftAttachmentSources)
          ? value.draftAttachmentSources.filter(
              (id): id is string => typeof id === "string",
            )
          : [],
      ),
    ];
    const restoredItems: RestoredMessage[] = (
      Array.isArray(value?.restored) ? value.restored : []
    )
      .filter(
        (item): item is RestoredMessage =>
          typeof (item as RestoredMessage | null)?.id === "string",
      )
      .filter(
        (item) =>
          typeof item.content === "string" ||
          sources.includes(item.id) ||
          item.files !== undefined,
      )
      .map((item) => {
        const files = item.files;
        const validName = (name: unknown): name is string =>
          typeof name === "string" &&
          name.length > 0 &&
          name.length <= MAX_NAME_LENGTH;
        const attachmentsUnavailable =
          typeof item.content !== "string" ||
          item.attachmentsUnavailable === true ||
          (files !== undefined &&
            (!Array.isArray(files) ||
              files.length > MAX_ATTACHMENTS ||
              !files.every(validName)));
        return {
          ...item,
          content: typeof item.content === "string" ? item.content : "",
          attachmentsUnavailable: attachmentsUnavailable || undefined,
          files: Array.isArray(files)
            ? files.slice(0, MAX_ATTACHMENTS).filter(validName)
            : undefined,
        };
      });
    for (const id of sources)
      if (!restoredItems.some((item) => item.id === id))
        restoredItems.push({ id, content: "", attachmentsUnavailable: true });
    return {
      revision: revisionOf(value),
      draft: typeof value?.draft === "string" ? value.draft : "",
      draftRevision:
        typeof value?.draftRevision === "number" ? value.draftRevision : 0,
      draftWriter:
        typeof value?.draftWriter === "string" ? value.draftWriter : "",
      draftAttachmentSources: sources,
      pending: (Array.isArray(value?.pending) ? value.pending : [])
        .filter(isPending)
        .map((row) => {
          const open = (row as Partial<OutboxRow>).open;
          const files = row.attachments;
          const attachmentsUnavailable =
            row.attachmentsUnavailable === true ||
            row.failure?.code === "attachments-lost" ||
            (files !== undefined &&
              (!Array.isArray(files) ||
                files.length > MAX_ATTACHMENTS ||
                !files.every((file) => attachmentWellFormed(file, false))));
          return {
            ...row,
            open: Array.isArray(open)
              ? open.filter((a): a is string => typeof a === "string")
              : [],
            attachmentsUnavailable: attachmentsUnavailable || undefined,
            failure:
              attachmentsUnavailable && definite(row.failure)
                ? { code: "attachments-lost" as const, id: row.id }
                : row.failure,
            attachments: Array.isArray(files)
              ? files
                  .slice(0, MAX_ATTACHMENTS)
                  .filter((file) => attachmentWellFormed(file, false))
              : undefined,
          };
        }),
      restored: restoredItems,
      restoredEdits: Array.isArray(value?.restoredEdits)
        ? value.restoredEdits.filter(
            (entry): entry is { id: string; operation: string } => {
              const edit = entry as {
                id?: unknown;
                operation?: unknown;
              } | null;
              return (
                typeof edit?.id === "string" &&
                typeof edit.operation === "string"
              );
            },
          )
        : [],
    };
  };
  interface OutboxState {
    key: string;
    stored: Outbox;
    queued: Operation[];
    // These operations become visible only after their commit succeeds.
    committing: Operation[];
    draftEdits: number;
    writes: number;
    requests: number;
    hasRead: boolean;
    carriedDraft?: {
      hasRead: boolean;
      revision: number;
      writer: string;
      operations: ReadonlySet<Operation>;
    };
  }
  const outboxes = new Map<string, OutboxState>();
  const parkedKeeps = new Map<string, KeepOperation[]>();
  const makeOutbox = (at: string): OutboxState => {
    const owner: OutboxState = {
      key: at,
      stored: empty,
      queued: parkedKeeps.get(at) ?? [],
      committing: [],
      draftEdits: 0,
      writes: 0,
      requests: 0,
      hasRead: false,
    };
    parkedKeeps.delete(at);
    outboxes.set(at, owner);
    return owner;
  };
  let outbox = makeOutbox(key(config.conversationId));
  const dismissing = new Map<Operation, OutboxState>();
  const landed = new WeakSet<Operation>();
  const consumedDraft = new WeakSet<Operation>();
  const inFlight = new Set<string>();
  let view = empty;
  const releaseOutbox = (owner: OutboxState) => {
    if (
      owner === outbox ||
      owner.writes ||
      owner.requests ||
      owner.queued.some((operation) => operation.kind !== "keep") ||
      owner.committing.length ||
      outboxes.get(owner.key) !== owner
    )
      return;
    const record = owner.stored;
    if (
      !config.storage &&
      (record.draft || record.pending.length || record.restored.length)
    )
      return;
    const keeps = owner.queued.filter((operation) => operation.kind === "keep");
    if (keeps.length) {
      parkedKeeps.set(owner.key, keeps);
      owner.queued = [];
    }
    outboxes.delete(owner.key);
  };
  const unstage = (owner: OutboxState, operation: Operation) => {
    owner.committing = owner.committing.filter((entry) => entry !== operation);
    releaseOutbox(owner);
  };
  const reconcileDraft = (
    read: Outbox,
    operations: Operation[],
    owner: OutboxState,
  ): Operation[] => {
    const carried = owner.carriedDraft;
    if (
      !carried ||
      !carried.hasRead ||
      read.draftRevision < carried.revision ||
      (read.draftRevision === carried.revision &&
        read.draftWriter === carried.writer) ||
      read.draftWriter === writer
    )
      return operations;
    return operations.filter(
      (operation) =>
        !carried.operations.has(operation) ||
        (operation.kind === "draft"
          ? operation.unchanged
          : operation.kind !== "edit-restored"),
    );
  };
  const exclusions = (operations: Operation[], reconciled: Operation[]) =>
    operations === reconciled
      ? []
      : operations.filter((operation) => !reconciled.includes(operation));
  const keepDisplaced = (
    owner: OutboxState,
    stored: Outbox,
    queued: Operation[],
    excluded: readonly Operation[],
  ): KeepOperation | undefined => {
    if (!excluded.length || isDisposed()) return;
    let parts: string[] = [];
    const old = owner.queued.reduce((record, operation) => {
      const next = applyOperation(record, operation);
      const keep =
        excluded.includes(operation) && !consumedDraft.has(operation);
      // A replacement ends earlier contributions even if it repeats the text.
      if (
        operation.kind === "draft" &&
        next.draftRevision !== record.draftRevision
      )
        parts = keep && operation.value ? [operation.value] : [];
      if (
        operation.kind === "edit-restored" &&
        next !== record &&
        operation.content &&
        keep
      )
        parts.push(operation.content);
      return next;
    }, owner.stored);
    const content = parts.join(draftSeparator);
    if (!content.trim()) return;
    const next = queued.reduce(applyOperation, stored);
    const sources = old.draftAttachmentSources.filter(
      (source) =>
        !next.restoredEdits.some(
          ({ id, operation }) => id === source && !operation,
        ),
    );
    if (
      content === next.draft &&
      sources.every((id) => next.draftAttachmentSources.includes(id))
    )
      return;

    const files: string[] = [];
    let attachmentsUnavailable = false;
    for (const id of sources) {
      const item = old.restored.find((item) => item.id === id);
      if (!item || item.attachmentsUnavailable) attachmentsUnavailable = true;
      files.push(...(item?.files ?? []));
    }
    const used = (id: string) =>
      [owner.stored, old, stored, next].some(
        (record) =>
          record.pending.some((row) => row.id === id) ||
          record.restored.some((item) => item.id === id) ||
          record.restoredEdits.some((edit) => edit.id === id),
      ) ||
      [...owner.queued, ...owner.committing].some(
        (operation) =>
          ("id" in operation && operation.id === id) ||
          ("restoredId" in operation && operation.restoredId === id) ||
          (operation.kind === "add" && operation.row.id === id) ||
          (operation.kind === "keep" && operation.item.id === id),
      );
    let id: string;
    do id = `keep-${writer}-${++keptDraft}`;
    while (used(id));
    return {
      kind: "keep",
      item: {
        id,
        content,
        files: files.length ? files.slice(0, MAX_ATTACHMENTS) : undefined,
        ...((attachmentsUnavailable || files.length > MAX_ATTACHMENTS) && {
          attachmentsUnavailable: true,
        }),
      },
    };
  };
  const adoptOutbox = (
    owner: OutboxState,
    stored: Outbox,
    queued: Operation[],
    excluded: Operation[],
  ) => {
    const keep = keepDisplaced(owner, stored, queued, excluded);
    owner.stored = stored;
    owner.queued = queued;
    if (keep) queued.push(keep);
  };
  let hydrating: ScopeSignal | undefined;
  const livePendingIds = new Set<string>();
  let pendingRestoration = { visit: 0, ids: [] as readonly string[] };
  const containAutomaticError = () => {
    // The delivery is settled and recorded, and no caller awaits this late
    // callback error. Re-raising would be an unhandled rejection that can end
    // a Node process; hosts must catch errors in their own callbacks.
  };
  const derive = (
    patch: Partial<ClientSnapshot> = {},
    owner: OutboxState = outbox,
  ) => {
    if (owner !== outbox || isDisposed()) return;
    // A save can publish restored rows before the opening read returns.
    if (hydrating === conversationScope.signal)
      pendingRestoration = {
        visit: pendingRestoration.visit,
        ids: owner.stored.pending
          .map((row) => row.id)
          .filter((id) => !livePendingIds.has(id)),
      };
    view = owner.queued.reduce(applyOperation, owner.stored);
    // A row the transcript already acknowledges is removed, wherever the
    // record it came from was loaded.
    const acknowledged = view.pending.filter((row) =>
      (patch.conversation === undefined
        ? state.conversation
        : patch.conversation
      )?.messages.some((message) => message.clientMessageId === row.id),
    );
    if (acknowledged.length) {
      for (const row of acknowledged) remove(row.id, owner);
      view = owner.queued.reduce(applyOperation, owner.stored);
      void persist(owner).catch(containAutomaticError);
    }
    update({
      ...patch,
      draft: view.draft,
      draftAttachmentsUnavailable: view.draftAttachmentSources.length > 0,
      restored: view.restored,
      pendingRestoration,
      // A row without a settled outcome, and not being sent here, may or may
      // not have been delivered.
      pending: view.pending.map((row) => ({
        id: row.id,
        content: row.content,
        failure: row.open.some((attempt) => inFlight.has(attempt))
          ? null
          : row.open.length === 0 && row.failure
            ? row.failure
            : { code: "in-doubt", id: row.id },
        ...(row.extensions ? { extensions: row.extensions } : {}),
        attachments: row.attachments,
        attachmentsUnavailable: row.attachmentsUnavailable,
      })),
    });
  };
  // The bytes a message's files hold are released through this one point,
  // whichever way the row goes: acknowledged by the transcript, withdrawn,
  // discarded, or never queued at all.
  const release = (id: string) => {
    stagedFiles.delete(id);
  };
  const remove = (id: string, owner: OutboxState = outbox) => {
    release(id);
    owner.queued.push({ kind: "remove", id });
    for (const [operation, at] of dismissing)
      if (at === owner && operation.kind === "dismiss" && operation.id === id)
        owner.queued.push({ kind: "discard", id: operation.restoredId });
  };
  // The draft version below the first unwritten restored edit, if any. An
  // edit that is not applied, or that lands without its item, leaves it.
  const versionBelowEdits = (owner: OutboxState) => {
    const edit = owner.queued.findIndex(
      (queued) => queued.kind === "edit-restored",
    );
    return edit < 0
      ? undefined
      : draftVersion(
          owner.queued.slice(0, edit).reduce(applyOperation, owner.stored),
        );
  };
  const record = (operation: Operation, owner: OutboxState = outbox) => {
    if (isDisposed()) return;
    if (
      operation.kind === "remove" ||
      operation.kind === "withdraw" ||
      operation.kind === "discard"
    )
      release(operation.id);
    if (operation.kind === "draft" || operation.kind === "edit-restored") {
      const before = owner.queued.reduce(applyOperation, owner.stored);
      if (applyOperation(before, operation).draft !== before.draft)
        owner.draftEdits++;
    }
    if (operation.kind === "draft") operation.base ??= versionBelowEdits(owner);
    owner.queued.push(operation);
    derive({}, owner);
  };
  const viewRow = (id: string) => view.pending.find((row) => row.id === id);
  // A send, a retry here or a message through `reply` is awaited under its
  // client id; a re-added one goes last, after the stored ones before it go.
  const awaitEntry = (
    id: string,
    content: string,
    row: boolean,
    attachments?: readonly PendingAttachment[],
  ) => {
    if (!echoes()) return;
    entries = entries.filter(
      (entry) => entry.id !== id && entry.messageId === undefined,
    );
    entries.push({
      id,
      content,
      row,
      inFlight: true,
      accepted: false,
      ...(attachments && { attachments }),
    });
  };
  const acceptEntry = (id: string) => {
    const entry = entries.find((item) => item.id === id);
    if (!entry) return;
    entry.inFlight = false;
    entry.accepted = true;
    entry.acceptedAt = readNow();
  };
  const dropEntry = (id: string) => {
    entries = entries.filter((entry) => entry.id !== id);
  };
  // Runs a request that asks the host for a new reply once no other one,
  // and no send, is in flight; it ends as not sent when the conversation
  // changes while it waits.
  const gated = async <T>(run: () => Promise<T>, notSent: T): Promise<T> => {
    if (!echoes()) return run();
    const scope = conversationScope.signal;
    if (gateBusy()) {
      const ungated = await new Promise<boolean>((resolve) =>
        gateWaiters.push(resolve),
      );
      if (ungated) return scope.aborted ? notSent : run();
    } else gateHeld++;
    let failed = false;
    try {
      if (scope.aborted) return notSent;
      update({});
      return await run();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      // A hold ends with its conversation: a request still running from
      // the one before does not release the next conversation's gate.
      if (!scope.aborted) gateHeld--;
      try {
        update({});
      } catch (error) {
        if (!failed) throw error;
      }
    }
  };
  // Edit time, strictly after the draft this client last saw.
  const editTime = () => ({ seen: draftVersion(view) });
  type BackgroundReadFailure = (problem: Problem) => void;
  const persist = (
    owner: OutboxState = outbox,
    backgroundFailure?: BackgroundReadFailure,
  ) => {
    if (isDisposed()) return storageWrites;
    const includeDraft = backgroundFailure === undefined;
    const port = config.storage;
    owner.writes++;
    const work = storageWrites
      .then(async () => {
        const batch = includeDraft
          ? [...owner.queued, ...owner.committing]
          : owner.queued.some(
                (operation) =>
                  operation.kind === "draft" ||
                  operation.kind === "edit-restored",
              )
            ? []
            : [...owner.queued];
        let next = owner.stored;
        let retired = batch;
        let excluded: Operation[] = [];
        let committed: number | undefined;
        try {
          if (port)
            // A write keeps its conversation's object through every await.
            committed = await (
              await import("./storage-commit")
            ).commitRecord(port, owner.key, (current) => {
              let read = readOutbox(current);
              // An older store record cannot replace a write already observed.
              if (read.revision < owner.stored.revision) read = owner.stored;
              const reconciled = reconcileDraft(read, batch, owner);
              excluded = exclusions(batch, reconciled);
              retired = batch;
              const ordinary = reconciled.filter(
                (operation) => operation.kind !== "keep",
              );
              next = ordinary.reduce(applyOperation, read);
              const dropsWrite = () => next === read && read !== owner.stored;
              if (ordinary.length !== reconciled.length) {
                // An Edit of an unsaved copy has no effect without that copy,
                // so both are applied together.
                const usesKeep = ordinary.some(
                  (operation) =>
                    operation.kind === "edit-restored" &&
                    reconciled.some(
                      (entry) =>
                        entry.kind === "keep" && entry.item.id === operation.id,
                    ),
                );
                if (!dropsWrite() || usesKeep)
                  next = reconciled.reduce(applyOperation, read);
                else
                  retired = batch.filter(
                    (operation) => operation.kind !== "keep",
                  );
              }
              return dropsWrite() ? null : { ...next };
            });
          else {
            next = batch.reduce(applyOperation, owner.stored);
            if (next !== owner.stored)
              next = { ...next, revision: owner.stored.revision + 1 };
          }
        } catch {
          if (owner === outbox && !isDisposed()) {
            (backgroundFailure ?? report)({
              code: "unavailable",
              id: "storage-write",
            });
          }
          return;
        }
        if (includeDraft)
          owner.committing = owner.committing.filter(
            (operation) => !batch.includes(operation),
          );
        for (const operation of retired) landed.add(operation);
        adoptOutbox(
          owner,
          { ...next, revision: committed ?? next.revision },
          owner.queued.filter((operation) => !retired.includes(operation)),
          excluded,
        );
        if (includeDraft) owner.carriedDraft = undefined;
        owner.hasRead = true;
        // Without storage, revisions belong to one owner and restart on release.
        const shown = port && outboxes.get(owner.key);
        if (
          shown &&
          shown !== owner &&
          shown.stored.revision <= owner.stored.revision
        ) {
          shown.stored = owner.stored;
          shown.hasRead = true;
          derive({}, shown);
        }
        derive({}, owner);
      })
      .finally(() => {
        owner.writes--;
        releaseOutbox(owner);
      });
    storageWrites = work.catch(() => {});
    return work;
  };
  const hydrate = async (owner: OutboxState, token: ScopeSignal) => {
    hydrating = token;
    try {
      const raw = await awaitedCallback(
        STORAGE_GET_CALLBACK,
        () => config.storage?.get(owner.key),
        () => token.aborted,
      );
      if (token.aborted || owner !== outbox || isDisposed()) return;
      if (!raw) {
        owner.hasRead = true;
        return;
      }
      const loaded = readOutbox(JSON.parse(raw) as StoredRecord);
      // A record older than one this client already observed is not loaded.
      if (loaded.revision < owner.stored.revision) return;
      const queued = reconcileDraft(loaded, owner.queued, owner);
      adoptOutbox(owner, loaded, queued, exclusions(owner.queued, queued));
      owner.hasRead = true;
      derive({}, owner);
    } catch {
      if (!token.aborted && owner === outbox && !isDisposed())
        report({ code: "unavailable", id: "storage-read" });
    } finally {
      if (hydrating === token) hydrating = undefined;
    }
  };
  let knownMode: "ordinary" | "form-fill" | undefined;
  let heldFrames: { frame: Frame; origin: ScopeSignal }[] = [];
  const heldSequences = new Set<number>();
  let streamStopped = false;
  let releaseStartup!: () => void;
  const startupStopped = new Promise<void>((resolve) => {
    releaseStartup = resolve;
  });
  const formMode = () => knownMode === "form-fill";
  const restricted = () => knownMode !== "ordinary";
  const sensitiveFrame = (frame: Frame) =>
    [
      "tool.call",
      "planning-read",
      "plan.draft",
      "plan.final",
      "plan.step",
    ].includes(frame.type);
  const startFrame = async (frame: Frame, scope: ScopeSignal) => {
    try {
      await processFrame(frame, scope);
    } catch {
      if (!isDisposed() && !scope.aborted)
        report({ code: "unavailable", id: "frame-dispatch" });
    }
  };
  const releaseFrames = () => {
    const frames = heldFrames;
    heldFrames = [];
    heldSequences.clear();
    for (const { frame, origin } of frames) {
      // A frame from a closed connection does no work and leaves the current
      // connection's sequence alone.
      if (origin.aborted) continue;
      sequence = Math.max(sequence, frame.sequence);
      if (formMode()) processFrame(frame, origin);
      else startFrame(frame, origin);
    }
  };
  let appliedRead:
    | {
        scope: ScopeSignal;
        token: number;
        result: Extract<ConversationReadResult, { kind: "loaded" | "missing" }>;
      }
    | undefined;
  // What a stream said about an assistant message, by id: the binding whose
  // frames made it, the status they gave it (writing, an end frame's, or
  // none once dropped), the read generation when that was decided, and the
  // last read's own status. A read asked for earlier leaves the message as
  // it is; a binding that ends drops its marks back to the read's status.
  type Status = Message["status"];
  interface Mark {
    binding?: StreamBinding;
    status?: Status;
    at: number;
    read?: { status: Status; version: number };
    reopen?: number;
    version?: number;
    // The version the read or end that set a final `status` spoke for:
    // only a `stopped` of the stopped version is the host's word on it.
    statusVersion?: number;
  }
  const marks = new Map<string, Mark>();
  let held: VersionDisplay | undefined;
  const displayedState = (): ClientSnapshot => held?.snapshot(state) ?? state;
  const newerThanMark = (message: Message, mark: Mark | undefined): boolean =>
    mark !== undefined &&
    mark.binding === stream &&
    mark.version !== undefined &&
    message.versionIndex !== undefined &&
    message.versionIndex > mark.version;
  const patch = (
    id: string,
    change: (message: Message) => Partial<Message>,
    also: Partial<ClientSnapshot> = {},
  ) =>
    state.conversation &&
    update({
      ...also,
      conversation: {
        ...state.conversation,
        messages: state.conversation.messages.map((message) =>
          message.id === id ? { ...message, ...change(message) } : message,
        ),
      },
    });
  const framePatch = (
    id: string,
    change: (message: Message) => Partial<Message>,
  ) =>
    patch(id, (message) => {
      const next = change(message);
      overlays.writeMessage(message, next, readGeneration);
      return next;
    });
  const setStatus = (
    id: string,
    status: Status,
    also: Partial<ClientSnapshot> = {},
  ) => patch(id, () => ({ status }), also);
  const markAs = (
    id: string,
    status: Status,
    read?: Mark["read"],
    statusVersion?: number,
  ) =>
    marks.set(id, {
      binding: stream,
      status,
      at: readGeneration,
      read,
      statusVersion,
      version: started.has(id)
        ? started.get(id)
        : marks.has(id)
          ? marks.get(id)?.version
          : state.conversation?.messages.find((message) => message.id === id)
              ?.versionIndex,
    });
  // After a gap in a stream, the first read asked for decides what the gap
  // ended: a reply it gives no status is no longer shown as being written.
  const gap = (binding: StreamBinding) => {
    for (const mark of marks.values())
      if (mark.binding === binding && mark.status === "writing")
        mark.reopen = readGeneration;
  };
  const dropMarks = (binding?: StreamBinding) => {
    for (const [id, mark] of marks)
      if (mark.binding === binding) {
        marks.delete(id);
        if (
          !state.conversation?.messages.some(
            (message) => message.id === id && newerThanMark(message, mark),
          )
        )
          patch(id, (message) => ({
            status:
              mark.read?.version === readVersion(message)
                ? mark.read.status
                : undefined,
          }));
      }
  };
  // Replies the user stopped, each with the version it stopped, the id of
  // its stop request and the text it had then: a read that still says the
  // host is writing that version shows it stopped with that text, and text
  // that arrives for it is dropped. A new version of the message is a new
  // attempt, with its own stop. A version the client cannot number is
  // undefined, and its stop holds for whichever version is written.
  interface StopRecord {
    replyId: string;
    content: string;
    version: number | undefined;
    // The read generation when the host definitely refused this stop. The
    // freeze then ends at the first read whose body for the message was
    // fetched after it and after the last frame the freeze skipped for it;
    // a read a history display holds ends it only as `withMarks` allows.
    refused?: number;
    // The read generation when the freeze last skipped a frame for the
    // message: a read issued before it lacks what that frame brought.
    skipped?: number;
    // The host itself showed this stopped: a read or an admitted end said
    // so. A definite refusal is then not told.
    hostStopped?: boolean;
    // Stop was pressed on a history display.
    onHistory?: boolean;
    // The attempt of the reply the press stopped: host-stopped evidence
    // explains its refusal only while that attempt is still the reply's.
    attempt: object | undefined;
  }
  const stopped = new Map<string, StopRecord>();
  // Stops pressed and not yet handed to the transport. Until then the reply
  // stays as the host writes it; only the Stop control says it is stopping.
  interface StopPress {
    promise: Promise<void>;
    abort(): void;
    live(): boolean;
    handOff(sending: string): void;
    // The record this press handed off, kept for its own outcome.
    handed?: StopRecord;
  }
  const stopping = new Map<string, StopPress>();
  // The version of each reply that started on the stream: a message keeps
  // the previous version's number until a read shows the new one.
  const started = new Map<string, number | undefined>();
  const startedAt = new Map<string, { at: number; version?: number }>();
  // An older or already stopped start still identifies its stream's next
  // end. Consume that association once: a later end may end the shown reply.
  const passedStarts = new Map<
    string,
    { binding: StreamBinding | undefined; version: number }
  >();
  const startGenerations = new Map<string, number>();
  let nextStart = 0;
  // The last start of each reply, noted before it is first told of: a Stop
  // pressed then belongs to that start.
  const attempts = new Map<string, object>();
  const versionOf = (message: Message) => {
    const version = started.has(message.id)
      ? started.get(message.id)
      : readVersion(message);
    return version === undefined
      ? undefined
      : Math.max(version, readVersion(message));
  };
  // A stop that still holds: for the version being written now.
  const stopOf = (id: string) => {
    const stop = stopped.get(id);
    const shown = state.conversation?.messages.find((m) => m.id === id);
    const version = shown && versionOf(shown);
    return stop &&
      (stop.version === undefined ||
        version === undefined ||
        version <= stop.version)
      ? stop
      : undefined;
  };
  const withStops = (message: Message, content?: string): Message => {
    const stop = stopped.get(message.id);
    return stop &&
      message.status === "writing" &&
      (stop.version === undefined || readVersion(message) <= stop.version)
      ? { ...message, status: "stopped", content: content ?? stop.content }
      : message;
  };
  // Whether the host's word is about the Stop's own target. A stopped reply
  // stays frozen when a read shows a lower version of it, but an older
  // version's stopped status says nothing about a Stop of a newer one. A
  // read speaks for its own version, an end for the attempt its stream
  // started. An unknown version on either side matches any version: an
  // attempt the client cannot number has no identity a read or its end
  // could be checked against, so a stopped read of an earlier attempt
  // cannot be told from the host stopping this one.
  const sameTarget = (
    target: { version: number | undefined },
    version: number | undefined,
  ) =>
    target.version === undefined ||
    version === undefined ||
    version === target.version;
  // The host's own word that a stopped reply is stopped. The client's own
  // marking, at hand-off or over a writing read, never counts.
  const noteHostStopped = (id: string, version: number | undefined) => {
    const stop = stopped.get(id);
    if (stop && sameTarget(stop, version)) stop.hostStopped = true;
  };
  // What showing a read or an end changes about stops. It is applied in the
  // change that shows it, so a read that fails before then changes nothing:
  // `ended` holds the records whose freeze the read ends, `hostStopped` the
  // replies it shows the host itself stopped.
  interface StopMarks {
    ended: Map<string, StopRecord>;
    hostStopped: [id: string, version: number | undefined][];
    // Records whose history display the read releases while the live reply
    // under it stays frozen.
    released: Map<string, StopRecord>;
  }
  // A told refusal the host's own stopped ending explains goes, in the same
  // change that shows the ending; any other Problem stays.
  const explainsRefusal = (hostStopped: StopMarks["hostStopped"]) => {
    const told = refusal;
    return (
      told !== undefined &&
      told.problem === state.problem &&
      attempts.get(told.id) === told.attempt &&
      hostStopped.some(
        ([id, version]) => id === told.id && sameTarget(told, version),
      )
    );
  };
  const applyMarks = (marked: StopMarks, explained: boolean) => {
    for (const [id, stop] of marked.ended)
      if (stopped.get(id) === stop) stopped.delete(id);
    for (const [id, version] of marked.hostStopped)
      noteHostStopped(id, version);
    if (explained) refusal = undefined;
    for (const [id, stop] of marked.released) held?.release(id, stop);
  };
  const skip = (id: string) => {
    const stop = stopped.get(id);
    if (stop) stop.skipped = readGeneration;
  };
  const withMarks = (
    conversation: Conversation,
    token: number,
    tokens?: ReadonlyMap<string, number>,
    selectedMessageIds?: ReadonlySet<string>,
  ) => {
    const read = conversation;
    const marked: StopMarks = {
      ended: new Map(),
      hostStopped: [],
      released: new Map(),
    };
    // A refused stop holds its freeze until a read of the message carries
    // everything the freeze skipped: one whose body was fetched after the
    // refusal and after the last skipped frame. That read is then shown as
    // if the stop had never been pressed.
    for (const message of read.messages) {
      const stop = stopped.get(message.id);
      const fetched = tokens?.get(message.id) ?? token;
      if (
        stop?.refused !== undefined &&
        fetched > stop.refused &&
        fetched > (stop.skipped ?? -1)
      )
        marked.ended.set(message.id, stop);
    }
    conversation =
      held?.adopt(conversation, token, tokens, selectedMessageIds) ??
      conversation;
    // A read the history display holds carries no live text. It ends the
    // freeze of the live reply underneath only when that reply already has
    // its whole text: no frame was skipped and the press was not on history.
    for (const [id, stop] of marked.ended)
      if (held?.holding(id) && (stop.skipped !== undefined || stop.onHistory)) {
        marked.ended.delete(id);
        marked.released.set(id, stop);
      }
    for (const message of conversation.messages) {
      if (held?.holding(message.id)) continue;
      const known = startedAt.get(message.id)?.version;
      if (
        started.has(message.id) &&
        (tokens?.get(message.id) ?? token) >
          (startedAt.get(message.id)?.at ?? -1) &&
        (known === undefined
          ? message.status === "writing"
          : readVersion(message) >= known)
      ) {
        started.delete(message.id);
        startedAt.delete(message.id);
      }
    }
    const next = overlays.apply(
      {
        ...conversation,
        messages: shownWithMarks(conversation, token, tokens),
      },
      token,
      state.conversation?.messages ?? [],
      tokens,
      (message) =>
        !held?.holding(message.id) &&
        !newerThanMark(message, marks.get(message.id)),
    );
    // Each `stopped` counts for the version that said it: this read's own,
    // or the one recorded when an earlier read or end set the mark.
    for (const message of next.messages) {
      if (message.status !== "stopped" || held?.holding(message.id)) continue;
      const own = read.messages.find((one) => one.id === message.id);
      const mark = marks.get(message.id);
      if (own?.status === "stopped")
        marked.hostStopped.push([message.id, readVersion(own)]);
      else if (mark?.status === "stopped")
        marked.hostStopped.push([message.id, mark.statusVersion]);
    }
    return {
      conversation: {
        ...next,
        messages: next.messages.map((message) =>
          !marked.ended.has(message.id)
            ? withStops(message)
            : // Under a history display: the status the hand-off took.
              held?.holding(message.id) &&
                message.status === "stopped" &&
                !marked.ended.get(message.id)!.hostStopped
              ? { ...message, status: "writing" as const }
              : message,
        ),
      },
      marked,
    };
  };
  const shownWithMarks = (
    conversation: Conversation,
    readToken: number,
    tokens?: ReadonlyMap<string, number>,
  ) => {
    const before = state.conversation?.messages ?? [];
    return conversation.messages.map((message) => {
      if (held?.holding(message.id)) return message;
      const token = tokens?.get(message.id) ?? readToken;
      const mark = marks.get(message.id);
      if (!mark || mark.binding !== stream) return message;
      if (mark.reopen !== undefined && token > mark.reopen) {
        mark.reopen = undefined;
        if (!message.status) mark.status = undefined;
      }
      if (!mark.status) return message;
      let status: Status = mark.status;
      if (token <= mark.at) {
        const prior = before.find((shown) => shown.id === message.id);
        status = prior ? prior.status : mark.status;
      } else {
        mark.read = { status: message.status, version: readVersion(message) };
        if (message.status && message.status !== "writing") {
          if (
            mark.version !== undefined &&
            message.versionIndex !== undefined &&
            message.versionIndex < mark.version
          )
            return message;
          mark.status = message.status;
          mark.statusVersion = readVersion(message);
          mark.at = token;
        }
        status = mark.status;
      }
      return newerThanMark(message, mark) ? message : { ...message, status };
    });
  };
  // The read handlers' code loads with the first read frame. Frames whose
  // load failed are kept, in order, and handled again by a later read frame
  // or a refresh, while their connection is current. A kept frame handled
  // again never retries the others: failing frames would retry each other
  // without end. They stay in the order they first failed in; past the
  // bound the earliest is dropped.
  let keptReads: { frame: Frame; scope: ScopeSignal }[] = [];
  const keptFrames = new WeakMap<Frame, number>();
  let keptCount = 0;
  const retryKeptReads = (readFailed = false) => {
    const kept = keptReads;
    keptReads = [];
    for (const entry of kept)
      processFrame(entry.frame, entry.scope, readFailed);
  };
  // `owner` is set when a connection asked for the read: its result is then
  // dropped if that connection has closed by the time it lands.
  const historyOf = (candidate: PageCandidate): ConversationHistory => ({
    outline: candidate.outline,
    hasOlder: candidate.boundary.cursor !== null,
    loading: false,
    failed: false,
  });
  const settlePage = (candidate: PageCandidate): void => {
    const held = new Set(candidate.held);
    for (const message of candidate.conversation.messages)
      if (message.clientMessageId) held.add(message.clientMessageId);
    for (const id of held) if (viewRow(id)) remove(id);
  };
  const runConversationRead = async (
    owner?: ScopeSignal,
    failed?: (cause: StartupFailure) => void,
    selectedMessageIds?: ReadonlySet<string>,
    backgroundFailure?: BackgroundReadFailure,
  ): Promise<ConversationReadResult> => {
    if (isDisposed())
      return { kind: "superseded", conversationId: state.conversationId };
    if (streamStopped)
      return { kind: "unavailable", conversationId: state.conversationId };
    const token = ++readGeneration;
    if (config.transport.readPage) {
      pages?.cancel();
      if (state.history?.loading)
        update({ history: { ...state.history, loading: false } });
    }
    const scope = conversationScope.signal;
    const id = state.conversationId;
    const bound = agreement;
    const reportFailure = backgroundFailure ?? report;
    try {
      let candidate: PageCandidate | undefined;
      if (config.transport.readPage)
        candidate = await (
          await getPages()
        ).latest(
          id,
          token,
          state.pending.map((row) => row.id),
          scope,
          requestContext(),
          owner,
          state.conversation?.messages ?? [],
        );
      const raw =
        candidate?.conversation ??
        (await awaitedCallback(
          "transport.read",
          () => config.transport.read(id, requestContext()),
          () =>
            scope.aborted ||
            owner?.aborted === true ||
            token !== readGeneration,
        ));
      if (raw.id !== id) throw new Error("Invalid conversation read");
      const conversation = normalizeReplyConversation({
        ...raw,
        ...(raw.replyFailure !== undefined && {
          replyFailure: normalizeReplyFailure(raw.replyFailure),
        }),
      });
      const observer =
        conversation.replyFailure || failureMemory.size
          ? await within(
              loadActionModule(),
              STARTUP_STEP_BUDGET_MS,
              owner ?? scope,
            )
          : undefined;
      if (observer === budgetExceeded) throw new Error("reply details budget");
      if (
        scope.aborted ||
        owner?.aborted ||
        isDisposed() ||
        id !== state.conversationId ||
        bound !== agreement
      )
        return { kind: "superseded", conversationId: id };
      if (
        token !== readGeneration &&
        (knownMode !== undefined ||
          (appliedRead?.scope === scope &&
            appliedRead.token > token &&
            appliedRead.result.kind === "missing"))
      )
        return { kind: "superseded", conversationId: id };
      if (knownMode === undefined)
        loadedWriters = new Set(
          conversation.messages
            .filter(
              (message) =>
                message.role === "assistant" && message.status === "writing",
            )
            .map((message) => message.id),
        );
      const { conversation: adoptedConversation, marked } = withMarks(
        conversation,
        token,
        candidate?.tokens,
        selectedMessageIds,
      );
      completedTailId =
        conversation.replyStatus === "complete"
          ? conversationTail(conversation.messages)?.id
          : undefined;
      observer?.observeReplyFailure(failureMemory, {
        ...adoptedConversation,
        messages: conversation.messages,
      });
      if (echoes()) {
        // What this read itself holds, before overlays: for a page, its
        // outline, and only the bodies it fetched.
        const own = candidate
          ? candidate.outline.map(({ id, role }) => ({ id, role }))
          : conversation.messages;
        const body = (id: string) =>
          conversation.messages.find(
            (message) =>
              message.id === id &&
              (!candidate || candidate.tokens.get(id) === token),
          );
        const record = conversation.replyFailure
          ? failureMemory.get(conversation.replyFailure.id)
          : undefined;
        entryRead = {
          token,
          messages: own,
          reportsFailure: !!conversation.replyFailure,
          ...(record && {
            failure: { anchor: record.messageId, status: record.status },
          }),
          recovery: conversation.replyFailure?.recovery?.kind,
          replyStatus: conversation.replyStatus,
        };
        for (const [id, messageId] of streamedCopies)
          if (body(messageId)) streamedCopies.delete(id);
        unread = unread.filter((item) => {
          const held = body(item.id);
          if (held) return held.status === "writing";
          return !(
            token > item.at && !own.some((message) => message.id === item.id)
          );
        });
      }
      if (candidate) settlePage(candidate);
      else
        for (const message of conversation.messages)
          if (message.clientMessageId && viewRow(message.clientMessageId))
            remove(message.clientMessageId);
      const result: Extract<ConversationReadResult, { kind: "loaded" }> = {
        kind: "loaded",
        conversationId: id,
        conversation,
      };
      appliedRead = { scope, token, result };
      boundResponse(bound, true);
      knownMode = conversation.mode === "form-fill" ? "form-fill" : "ordinary";
      // Held frames follow publication of the conversation that owns them.
      let binding: StreamBinding | undefined;
      try {
        const clearsReadProblem = [
          "conversation-read",
          "conversation-unavailable",
        ].includes(state.problem?.id ?? "");
        const explained =
          !clearsReadProblem && explainsRefusal(marked.hostStopped);
        const patch: Partial<ClientSnapshot> = {
          conversation: adoptedConversation,
          ...(candidate ? { history: historyOf(candidate) } : {}),
          conversationUnavailable: false,
          ...(clearsReadProblem || explained ? { problem: null } : {}),
        };
        if (candidate) pages!.adopt(candidate);
        applyMarks(marked, explained);
        binding = stream;
        if (candidate) derive(patch);
        else {
          update(patch);
          derive();
        }
      } finally {
        releaseFrames();
      }
      afterPublishedLoad(binding);
      if (conversation.mode === "form-fill") {
        for (const message of conversation.messages)
          for (const block of message.blocks)
            if (block.type === "form.fill")
              hostCallback(FORM_SESSION_RECEIVE_CALLBACK, () =>
                config.formSession?.receive(block.body),
              );
      }
      await persist(outbox, backgroundFailure);
      return result;
    } catch (error) {
      if (
        isDisposed() ||
        scope.aborted ||
        owner?.aborted ||
        id !== state.conversationId ||
        bound !== agreement
      )
        return { kind: "superseded", conversationId: id };
      if (token !== readGeneration)
        return { kind: "superseded", conversationId: id };
      failed?.(
        error instanceof ConversationReadError && error.status === 401
          ? "sign-in"
          : error instanceof ConversationReadError
            ? classifyStartupFailure(error.problem)
            : classifyStartupFailure(error),
      );
      if (isAgreementRefusal(error)) {
        // The binding owner renegotiates and reads again; an older agreement's
        // refusal is one ordinary failed read.
        const owned = bound !== undefined && bound === agreement;
        void bindingRefused(bound);
        if (!owned) reportFailure(readProblem(error, "conversation-read"));
        return { kind: "unavailable", conversationId: id };
      }
      if (
        error instanceof ConversationReadError &&
        error.conversationId === id &&
        (error.status === 404 || error.status === 410)
      ) {
        const result: Extract<ConversationReadResult, { kind: "missing" }> = {
          kind: "missing",
          conversationId: id,
          status: error.status,
        };
        appliedRead = { scope, token, result };
        held?.clear();
        update({
          conversation: null,
          history: undefined,
          conversationUnavailable: true,
        });
        reportFailure({ code: "unavailable", id: "conversation-read" });
        return result;
      }
      reportFailure(readProblem(error, "conversation-read"));
      return { kind: "unavailable", conversationId: id };
    }
  };
  const readConversation = (
    owner?: ScopeSignal,
    failed?: (cause: StartupFailure) => void,
    selectedMessageIds?: ReadonlySet<string>,
    backgroundFailure?: BackgroundReadFailure,
  ): Promise<ConversationReadResult> => {
    // The order is taken before the read starts: a listener that starts
    // another read from inside this one's synchronous start records the
    // inner read first, and this call must not write itself back over it.
    const order = ++readOrder;
    const done = runConversationRead(
      owner,
      failed,
      selectedMessageIds,
      backgroundFailure,
    );
    if (!readTrack || readTrack.order < order) readTrack = { order, done };
    return done;
  };
  let reading: { scope: ScopeSignal; done: Promise<unknown> } | undefined;
  let latestRead: Promise<ConversationReadResult> | undefined;
  let readOrder = 0;
  let readTrack: { order: number; done: Promise<unknown> } | undefined;
  const refresh = async (
    owner?: ScopeSignal,
    selectedMessageIds?: ReadonlySet<string>,
  ): Promise<ConversationReadResult> => {
    retryKeptReads();
    const scope = conversationScope.signal;
    const id = state.conversationId;
    const previousApplied = appliedRead;
    let resolve!: (result: ConversationReadResult) => void;
    let reject!: (error: unknown) => void;
    const read = new Promise<ConversationReadResult>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    latestRead = read;
    const done = readConversation(owner, undefined, selectedMessageIds);
    if (latestRead === read) reading = { scope, done };
    void done.then(resolve, reject).finally(() => {
      if (reading?.done !== done) return;
      reading = undefined;
      drainInvalidated();
    });
    let current = read;
    for (;;) {
      const result = await current;
      if (scope.aborted || id !== state.conversationId)
        return { kind: "superseded", conversationId: id };
      if (latestRead === current) {
        if (
          result.kind === "unavailable" &&
          appliedRead !== previousApplied &&
          appliedRead?.scope === scope &&
          appliedRead.result.conversationId === id
        )
          return appliedRead.result;
        return result;
      }
      current = latestRead;
    }
  };
  const automaticRead = (
    done: Promise<unknown> | undefined,
    scope: ScopeSignal,
  ): void => {
    void done?.catch((error: unknown) =>
      reportHostError("client.read", error, scope.aborted),
    );
  };
  const refreshAccepted = async (
    id: string,
    selectedMessageId?: string,
    retired = false,
  ) => {
    if (isDisposed() || id !== state.conversationId) return;
    if (!retired)
      return refresh(
        undefined,
        selectedMessageId === undefined
          ? undefined
          : new Set([selectedMessageId]),
      );
    if (hydrating === conversationScope.signal) return;
    const scope = conversationScope.signal;
    invalidated(selectedMessageId, (problem) => {
      if (!scope.aborted && !isDisposed() && !state.problem) report(problem);
    });
  };
  let olderRead:
    | {
        scope: ScopeSignal;
        token: number;
        baseRead: typeof appliedRead;
        owner?: ScopeSignal;
        done: Promise<OlderOutcome>;
      }
    | undefined;
  type OlderOutcome = true | false | "overtaken";
  const readOlder = (owner?: ScopeSignal): Promise<OlderOutcome> => {
    const scope = conversationScope.signal;
    const token = readGeneration;
    // A read can replace the page's base without advancing its generation.
    const baseRead = appliedRead;
    if (
      olderRead?.scope === scope &&
      olderRead.token === token &&
      olderRead.baseRead === baseRead &&
      !olderRead.owner?.aborted
    )
      return olderRead.done;
    const history = state.history;
    if (!pages || !history?.hasOlder || scope.aborted || isDisposed())
      return Promise.resolve(false);
    const id = state.conversationId,
      bound = agreement;
    const pager = pages;
    const overtaken = (): boolean =>
      !scope.aborted &&
      !owner?.aborted &&
      !isDisposed() &&
      bound === agreement &&
      !state.conversationUnavailable &&
      (token !== readGeneration || baseRead !== appliedRead);
    const done = (async () => {
      update({ history: { ...history, loading: true, failed: false } });
      try {
        const candidate = await pager.older(
          id,
          state.pending.map((row) => row.id),
          scope,
          requestContext(),
          owner,
        );
        if (overtaken()) return "overtaken";
        if (
          scope.aborted ||
          owner?.aborted ||
          isDisposed() ||
          bound !== agreement ||
          state.conversationUnavailable
        )
          return false;
        const { conversation, marked } = withMarks(
          candidate.conversation,
          candidate.token,
          candidate.tokens,
        );
        settlePage(candidate);
        pager.adopt(candidate);
        // A page read clears a failed read's Problem, not an unavailable
        // conversation's.
        const clearsReadFailure = state.problem?.id === "conversation-read";
        const explained =
          !clearsReadFailure && explainsRefusal(marked.hostStopped);
        applyMarks(marked, explained);
        const binding = stream;
        derive({
          conversation,
          history: historyOf(candidate),
          ...(clearsReadFailure || explained ? { problem: null } : {}),
        });
        afterPublishedLoad(binding);
        await persist();
        return true;
      } catch (error) {
        if (overtaken()) return "overtaken";
        if (
          !scope.aborted &&
          !owner?.aborted &&
          !isDisposed() &&
          token === readGeneration
        ) {
          if (state.history)
            update({
              history: { ...state.history, loading: false, failed: true },
            });
          if (isAgreementRefusal(error)) void bindingRefused(bound);
          // A page that fails after the conversation read as gone keeps the
          // unavailable problem; a retryable one must not speak over it.
          else if (!state.conversationUnavailable)
            report(readProblem(error, "conversation-read"));
        }
        return false;
      }
    })().finally(() => {
      if (olderRead?.done === done) {
        olderRead = undefined;
        if (
          !scope.aborted &&
          !isDisposed() &&
          token === readGeneration &&
          state.history?.loading
        )
          update({ history: { ...state.history, loading: false } });
      }
    });
    olderRead = { scope, token, baseRead, owner, done };
    return done;
  };
  const loadOlder = (owner?: ScopeSignal): Promise<boolean> =>
    readOlder(owner).then((outcome) => outcome === true);
  // While the read handlers load for a read frame, it and every frame after
  // it wait, so they are handled in arrival order once the load settles.
  let readsLoaded = false;
  // Each failed load is one problem for the user, however many frames it
  // held: set by a failed load, cleared by its first report.
  let unreported = false;
  const gatedFrames: {
    frame: Frame;
    scope: ScopeSignal;
  }[] = [];
  const processFrame = (
    frame: Frame,
    scope: ScopeSignal,
    readFailed = false,
  ) => {
    if (isDisposed() || scope.aborted) return;
    const gated = gatedFrames.length;
    if (
      !readFailed &&
      (gated ||
        (!readsLoaded &&
          config.reads &&
          !formMode() &&
          (frame.type === "tool.call" || frame.type === "planning-read")))
    ) {
      gatedFrames.push({ frame, scope });
      if (gated) return;
      const open = (loaded?: unknown) => {
        readsLoaded = loaded !== false;
        if (!readsLoaded) unreported = true;
        let failed: ScopeSignal | undefined;
        const attempt = (
          run: () => void,
          origin = stream?.scope.signal ?? scope,
        ) => {
          try {
            run();
          } catch {
            failed = origin;
          }
        };
        if (readsLoaded && state.problem?.id === STREAM_READS_UNAVAILABLE.id)
          attempt(() => update({ problem: null }));
        while (gatedFrames.length) {
          const entry = gatedFrames[0]!;
          attempt(
            () => handleFrame(entry.frame, entry.scope, !readsLoaded),
            entry.scope,
          );
          gatedFrames.shift();
        }
        if (failed && !failed.aborted && !isDisposed()) {
          const binding = stream;
          if (binding) gap(binding);
          const recover = agreement !== undefined && binding && !binding.gaveUp;
          attempt(() => {
            if (recover) close();
            update({ status: recover ? "reconnecting" : "unavailable" });
            emit({
              type: "transport.status",
              conversationId: state.conversationId,
            });
          });
          if (recover)
            void Promise.resolve()
              .then(() => streamFailed(binding))
              .catch(() => {
                if (
                  binding === stream &&
                  !binding.scope.signal.aborted &&
                  !isDisposed()
                ) {
                  attempt(() => update({ status: "unavailable" }));
                  attempt(() => report({ code: "unavailable", id: "stream" }));
                }
              });
        }
      };
      void loadReadHandlers().then(open, () => open(false));
      return;
    }
    handleFrame(frame, scope, readFailed);
  };
  const handleFrame = (
    frame: Frame,
    scope: ScopeSignal,
    readFailed: boolean,
  ) => {
    if (isDisposed() || scope.aborted) return;
    frame = normalizeReplyFrame(frame);
    if (formMode() && sensitiveFrame(frame)) {
      publishProblem({ code: "refused", id: "form-tools" });
      return;
    }
    if (
      frame.type === "block" &&
      frame.block.type === "form.fill" &&
      formMode()
    )
      hostCallback(FORM_SESSION_RECEIVE_CALLBACK, () =>
        config.formSession?.receive(frame.block.body),
      );
    if (frame.type === "step") {
      const step = replyStep(frame.step);
      const tail = conversationTail(state.conversation?.messages ?? []);
      if (
        step &&
        tail?.id === frame.messageId &&
        tail.role === "assistant" &&
        tail.status === "writing" &&
        !newerThanMark(tail, marks.get(tail.id))
      )
        framePatch(tail.id, (message) => ({
          steps: upsertStep(message.steps ?? [], step),
        }));
      // Only a step the freeze itself drops: its reply is the tail and shows
      // the stopped status the hand-off gave it.
      else if (
        step &&
        tail?.id === frame.messageId &&
        tail.role === "assistant" &&
        tail.status === "stopped" &&
        stopOf(frame.messageId)
      )
        skip(frame.messageId);
      return;
    }
    if (frame.type === "tool.call" || frame.type === "planning-read") {
      if (!keptFrames.has(frame)) retryKeptReads(readFailed);
      const conversationId = state.conversationId;
      const call = frame.type === "tool.call" ? frame.call : undefined;
      const turn = replySteps.generation;
      // A step keeps its place: it is added once, then its status changes.
      const step = (status: ToolStep["status"]) => {
        if (!call || !current() || !replySteps.hasTurn(turn)) return;
        const next = {
          id: call.id,
          ...(call.label && { label: call.label }),
          status,
        };
        replySteps.set(next);
        update({});
      };
      const current = () =>
        !isDisposed() &&
        !scope.aborted &&
        conversationId === state.conversationId;
      step("running");
      return (async () => {
        if (readFailed) throw { ...STREAM_READS_UNAVAILABLE };
        const reads = config.reads;
        if (!reads)
          return report({ code: "invalid-read", id: "read-unavailable" });
        const watch = <T>(name: string, invoke: () => T): Promise<Awaited<T>> =>
          awaitedCallback(name, invoke, () => !current());
        // Once loaded, the read starts in this turn, in arrival order.
        const answered = await (readCode ?? (await loadReads())).answerRead(
          frame,
          reads,
          conversationId,
          current,
          report,
          (reply) => sendReply(scope, reply),
          watch,
        );
        step(answered === false ? "failed" : "done");
      })().catch((error: unknown) => {
        step("failed");
        if (!current()) return;
        if ((error as Problem | undefined)?.id !== STREAM_READS_UNAVAILABLE.id)
          return report({ code: "invalid-read", id: "read-failed" });
        // Kept for the stream binding, which outlives a reconnect; past the
        // bound the oldest is dropped and the problem stays shown.
        if (!keptFrames.has(frame)) keptFrames.set(frame, keptCount++);
        keptReads.push({ frame, scope: stream?.scope.signal ?? scope });
        keptReads.sort(
          (a, b) => keptFrames.get(a.frame)! - keptFrames.get(b.frame)!,
        );
        if (keptReads.length > MAX_KEPT_READS) keptReads.shift();
        if (readFailed) {
          if (!unreported) return;
          unreported = false;
        }
        report({ ...STREAM_READS_UNAVAILABLE });
      });
    }
    if (
      (frame.type === "plan.draft" || frame.type === "plan.final") &&
      config.plans
    ) {
      // The read belongs to the connection that delivered the frame.
      return showPlan(frame.plan.id, scope);
    }
    if (frame.type === "problem") {
      const collision = state.pending.some(
        (row) => row.id === frame.problem.id && row.failure === null,
      );
      report(asProblem(frame.problem, collision ? readId() : frame.problem.id));
      return;
    }
    const mark = "messageId" in frame ? marks.get(frame.messageId) : undefined;
    const shown =
      "messageId" in frame &&
      state.conversation?.messages.find((m) => m.id === frame.messageId);
    if (frame.type === "message.start" && frame.role === "assistant") {
      const stop = stopped.get(frame.messageId);
      const numbered = frame.versionIndex;
      if (shown && shown.role !== "assistant") return;
      const older =
        numbered !== undefined &&
        shown &&
        versionOf(shown) !== undefined &&
        numbered < versionOf(shown)!;
      const stopCovered =
        stop?.version !== undefined &&
        numbered !== undefined &&
        numbered <= stop.version;
      if (older || stopCovered) {
        passedStarts.set(frame.messageId, {
          binding: stream,
          version: numbered!,
        });
        if (older) return;
        return skip(frame.messageId);
      }
      passedStarts.delete(frame.messageId);
      attempts.set(frame.messageId, {});
      for (const record of failureMemory.values()) record.retired = true;
      const cleared = {
        replyFailure: undefined,
        replyStatus: undefined,
        replyLabel: undefined,
        replyExpectedId: undefined,
      };
      overlays.writeConversation(cleared, readGeneration);
      if (state.conversation)
        update({ conversation: { ...state.conversation, ...cleared } });
    }
    if (frame.type === "text.delta" && stopOf(frame.messageId))
      return skip(frame.messageId);
    if (frame.type === "text.delta" && shown && newerThanMark(shown, mark))
      return;
    if (frame.type === "text.delta") {
      // A reply that went on after its mark was dropped is written again.
      const again = mark && mark.binding === stream && !mark.status;
      if (again) markAs(frame.messageId, "writing", mark.read);
      framePatch(frame.messageId, (message) => ({
        content: message.content + frame.text,
        ...(again && { status: "writing" as const }),
      }));
    }
    if (
      frame.type === "message.start" &&
      frame.role === "assistant" &&
      (!shown || shown.role === "assistant")
    ) {
      // A start begins the whole text of a version: what is shown is
      // replaced, never joined. Over a reply that ended it is the next
      // version, numbered only when this client knows the host keeps
      // versions; over one being written, the same version again.
      const version =
        frame.versionIndex ??
        (!shown
          ? 1
          : shown.status === "writing"
            ? versionOf(shown)
            : config.versions
              ? Math.max(
                  shown.versionCount ?? 1,
                  started.get(frame.messageId) ?? 0,
                ) + 1
              : undefined);
      started.set(frame.messageId, version);
      startedAt.set(frame.messageId, {
        at: readGeneration,
        version: frame.versionIndex,
      });
      lastStartRead = readGeneration;
      startGenerations.set(frame.messageId, ++nextStart);
      const stop = stopped.get(frame.messageId);
      if (
        stop &&
        (stop.version === undefined ||
          version === undefined ||
          version > stop.version)
      )
        stopped.delete(frame.messageId);
      markAs(frame.messageId, "writing", mark?.read);
      framePatch(frame.messageId, () => ({
        status: "writing",
        content: "",
        blocks: [],
        steps: [],
        ...(frame.versionIndex !== undefined && {
          versionIndex: frame.versionIndex,
        }),
      }));
    }
    if (frame.type === "message.end") {
      const passed = passedStarts.get(frame.messageId);
      const ended =
        passed && passed.binding === stream
          ? passed.version
          : shown
            ? versionOf(shown)
            : undefined;
      passedStarts.delete(frame.messageId);
      const version = shown ? versionOf(shown) : undefined;
      const older =
        passed &&
        passed.binding === stream &&
        version !== undefined &&
        passed.version < version;
      if (
        shown &&
        ["completed", "failed", "unavailable", "stopped"].includes(
          frame.status,
        ) &&
        !older &&
        // A reply stopped here stays stopped whatever end the host sent
        // before it handled the stop; the read after the end decides.
        !(stopOf(frame.messageId) && frame.status !== "stopped") &&
        !newerThanMark(shown, mark) &&
        (shown.status === "writing" ||
          (mark && mark.binding === stream && mark.status === "writing")) &&
        (mark
          ? mark.binding === stream
          : !shown.status || shown.status === "writing")
      ) {
        markAs(
          frame.messageId,
          frame.status,
          mark?.read ?? { status: shown.status, version: readVersion(shown) },
          ended,
        );
        const hostStopped: StopMarks["hostStopped"] =
          frame.status === "stopped" ? [[frame.messageId, ended]] : [];
        const explained = explainsRefusal(hostStopped);
        applyMarks(
          { ended: new Map(), hostStopped, released: new Map() },
          explained,
        );
        setStatus(
          frame.messageId,
          frame.status,
          explained ? { problem: null } : {},
        );
      } else if (stopOf(frame.messageId)) skip(frame.messageId);
    }
    if (frame.type === "message.start" && shown && frame.sender)
      framePatch(frame.messageId, () => ({ sender: frame.sender }));
    if (frame.type === "message.start" && state.conversation && !shown) {
      const message: Message = {
        id: frame.messageId,
        role: frame.role,
        ...(frame.sender && { sender: frame.sender }),
        content: "",
        blocks: [],
        createdAt: readNow(),
        ...(frame.versionIndex !== undefined && {
          versionIndex: frame.versionIndex,
        }),
        ...(frame.role === "assistant" && { status: "writing" as const }),
      };
      overlays.writeMessage(message, message, readGeneration, true);
      if (echoes() && frame.role === "assistant")
        unread.push({ id: message.id, at: readGeneration });
      // A start for this client's own message takes its row's or entry's
      // place; the message never carries the id until a read says so.
      const own = frame.role === "user" ? frame.clientMessageId : undefined;
      if (
        echoes() &&
        own &&
        (entries.some((entry) => entry.id === own) ||
          view.pending.some((row) => row.id === own))
      )
        streamedCopies.set(own, message.id);
      update({
        conversation: {
          ...state.conversation,
          messages: [...state.conversation.messages, message],
        },
      });
    }
    if (
      (frame.type === "message.start" || frame.type === "stale") &&
      state.conversation
    ) {
      const deadline = frameDeadline(
        frame,
        state.conversation,
        presentationOwner,
      );
      if (deadline) {
        overlays.writeConversation(deadline, readGeneration);
        update({ conversation: { ...state.conversation, ...deadline } });
      }
    }
    if (frame.type === "stale" || frame.type === "message.end")
      automaticRead(refresh(scope), scope);
  };
  const connect = (
    continued?: StreamBinding,
    onEarlyThrow?: (error: unknown) => void,
  ): Promise<void> | void => {
    close();
    // Frames buffered by an earlier connection belong to it; they are dropped
    // so their sequence numbers cannot shadow the new connection's.
    heldFrames = heldFrames.filter((held) => !held.origin.aborted);
    heldSequences.clear();
    for (const held of heldFrames) heldSequences.add(held.frame.sequence);
    sequence = -1;
    // A reopen by recovery continues its stream binding; any other connect
    // starts a new one, retiring the previous binding's episode and state.
    const current = continued ?? newStream();
    if (continued) gap(continued);
    // The connection's scope is a child of the stream binding: closing,
    // rebinding, navigating or disposing aborts it and unsubscribes.
    const connection = createScope("connection", current.scope.signal);
    let unsubscribe = () => {};
    onAbort(connection.signal, () => unsubscribe());
    close = () => connection.abort();
    // A subscription opened under an agreement is recovered by the client;
    // others keep their adapter's own reconnect.
    const bound = agreement;
    let healthy = false;
    let callbackEntered = false;
    try {
      unsubscribe = hostCallback("transport.subscribe", () =>
        config.transport.subscribe(
          state.conversationId,
          (event) => {
            callbackEntered = true;
            if (connection.signal.aborted) return;
            if (event.type === "invalidate") return invalidated();
            if (event.type === "status") {
              const failed =
                event.status === "reconnecting" ||
                event.status === "unavailable";
              if (bound !== undefined && failed) {
                automaticRead(
                  failBoundStream(current, connection),
                  current.scope.signal,
                );
                return;
              }
              if (failed) gap(current);
              if (event.status === "open" || event.status === "reconnecting") {
                sequence = -1;
                automaticRead(refresh(connection.signal), connection.signal);
              }
              if (bound !== undefined && event.status === "open" && !healthy) {
                healthy = true;
                // An established stream ends the report of an earlier failure.
                if (state.problem?.id === "stream") update({ problem: null });
                // Only a continuously healthy open ends the failure episode.
                const timer = timerClock.setTimeout(() => {
                  if (!connection.signal.aborted) current.failures = 0;
                }, STREAM_HEALTHY_MS);
                onAbort(connection.signal, () =>
                  timerClock.clearTimeout(timer),
                );
              }
              update({ status: event.status });
              emit({
                type: "transport.status",
                conversationId: state.conversationId,
              });
              return;
            }
            const frame = event.frame;
            if (
              frame.type === "step" &&
              (!stepEnvelope(frame) ||
                frame.protocol !== state.protocol ||
                !supportsReplySteps(state.protocol))
            )
              return;
            if (frame.sequence <= sequence) return;
            sequence = frame.sequence;
            if (frame.protocol !== state.protocol) {
              report({ code: "update-required", id: "stream-version" });
              return;
            }
            if (sensitiveFrame(frame)) {
              if (knownMode === undefined) {
                if (!heldSequences.has(frame.sequence)) {
                  heldSequences.add(frame.sequence);
                  heldFrames.push({ frame, origin: connection.signal });
                  if (heldFrames.length >= MAX_HELD_FRAMES) {
                    streamStopped = true;
                    // The send gate belongs to the conversation that stopped,
                    // as on a switch away from it.
                    update({ conversationUnavailable: true, sending: false });
                    releaseStartup();
                    navigate();
                    close();
                    heldFrames = [];
                    heldSequences.clear();
                    report({
                      code: "unavailable",
                      id: "conversation-unavailable",
                    });
                  }
                }
              } else if (formMode()) processFrame(frame, connection.signal);
              else startFrame(frame, connection.signal);
            } else processFrame(frame, connection.signal);
          },
          requestContext(),
        ),
      );
    } catch (error) {
      if (callbackEntered || bound === undefined) throw error;
      if (!continued && !onEarlyThrow) throw error;
      if (current === stream && !connection.signal.aborted) {
        if (continued) return failBoundStream(current, connection);
        connection.abort();
        current.awaitingLoad = true;
        // The closed connection no longer counts; a stream already shown as
        // unavailable stays so until a read succeeds.
        if (state.status !== "unsubscribed" && state.status !== "unavailable")
          update({ status: "unsubscribed" });
      }
      return onEarlyThrow?.(error);
    }
    if (connection.signal.aborted) unsubscribe();
    else subscribed = connection.signal;
  };
  // Each stream binding owns its failure count, give-up state and at most
  // one recovery episode; transitions are listed in the phase notes' table.
  // Every outcome of an episode lands in its binding, and a retired binding
  // aborts its episode.
  interface StreamBinding {
    scope: Scope;
    failures: number;
    gaveUp: boolean;
    awaitingLoad: boolean | Problem;
    episode?: Scope;
    online?: () => void;
    // The renegotiation that created this binding, if any, and its first
    // read: outcomes arriving before that read settles wait for it.
    createdBy?: Promise<unknown>;
    settling?: Promise<unknown>;
  }
  let stream: StreamBinding | undefined;
  // Renewal closes the handle before negotiating. Its signal distinguishes
  // a lost subscription from a visit that never installed one.
  let subscribed: ScopeSignal | undefined;
  const newStream = (): StreamBinding => {
    // Renewing during recovery must not buy another series of probes.
    const failures =
      rebinding && stream && !stream.scope.signal.aborted ? stream.failures : 0;
    stream?.scope.abort();
    pages?.cancel();
    dropMarks(stream);
    overlays.clear();
    stream = {
      scope: createScope("stream", conversationScope.signal),
      failures,
      gaveUp: false,
      awaitingLoad: false,
      createdBy: rebinding,
    };
    // Flags describe the current binding only.
    if (state.streamUnavailable) update({ streamUnavailable: false });
    return stream;
  };
  const wait = (
    ms: number,
    signal: ScopeSignal,
    early?: (go: () => void) => void,
  ) =>
    new Promise<void>((resolve) => {
      const timer = timerClock.setTimeout(resolve, ms);
      early?.(resolve);
      onAbort(signal, () => {
        timerClock.clearTimeout(timer);
        resolve();
      });
    });
  const stranded = (binding: StreamBinding) =>
    subscribed?.aborted && !binding.episode && !binding.gaveUp;
  const streamFailed = (binding: StreamBinding, warning?: Problem) => {
    if (binding !== stream || binding.scope.signal.aborted || binding.gaveUp)
      return;
    if (binding.episode && !binding.episode.signal.aborted) return;
    const episode = createScope("recovery", binding.scope.signal);
    binding.episode = episode;
    const signal = episode.signal;
    const stop = (code: StartupFailure | "unavailable", gaveUp: boolean) => {
      binding.gaveUp = gaveUp;
      if (gaveUp) dropMarks(binding);
      const problem: Problem = { code, id: "stream" };
      if (code === "sign-in") {
        binding.awaitingLoad = problem;
        // A listener can publish a load before this episode's cleanup.
        binding.episode = undefined;
      }
      publishProblem(problem, undefined, {
        binding,
        streamUnavailable: gaveUp || code === "sign-in",
      });
    };
    return (async () => {
      for (;;) {
        if (binding.failures >= STREAM_REOPEN_DELAYS_MS.length)
          return stop("unavailable", true);
        await wait(STREAM_REOPEN_DELAYS_MS[binding.failures]!, signal);
        // While offline an attempt waits for connectivity without being
        // spent; regaining it resets the count.
        let offline = false;
        while (!signal.aborted && !readOnline()) {
          offline = true;
          await wait(STREAM_OFFLINE_RECHECK_MS, signal, (go) => {
            binding.online = go;
          });
        }
        binding.online = undefined;
        if (offline) binding.failures = 0;
        if (signal.aborted) return;
        binding.failures++;
        const bound = agreement;
        let cause: StartupFailure = "unavailable";
        const result = await readConversation(signal, (failure) => {
          cause = failure;
        });
        // An outcome waits for this binding's own first read to settle.
        await binding.settling;
        // A newer renegotiation owns recovery. Neither the one that created
        // this binding nor a stalled agreement cancels its recovery.
        if (
          signal.aborted ||
          binding !== stream ||
          bound !== agreement ||
          (rebinding !== undefined && rebinding !== binding.createdBy)
        )
          return;
        if (result.kind === "loaded") {
          if (warning && state.problem === warning) {
            update({ problem: null });
            if (
              signal.aborted ||
              binding !== stream ||
              bound !== agreement ||
              (rebinding && rebinding !== binding.createdBy)
            )
              return;
          }
          // Ownership passes to the reopened connection before it can fail.
          binding.episode = undefined;
          return connect(binding);
        }
        if (result.kind === "missing" || cause !== "unavailable") {
          binding.episode = undefined;
          if (result.kind !== "missing") return stop(cause, false);
          return;
        }
      }
    })().finally(() => {
      const current = binding.episode === episode && !signal.aborted;
      if (binding.episode === episode) binding.episode = undefined;
      episode.end();
      if (
        current &&
        bindingStall &&
        stranded(binding) &&
        !state.streamUnavailable
      )
        update({ status: "unavailable", streamUnavailable: true });
    });
  };
  const failBoundStream = (
    binding: StreamBinding,
    connection?: Scope,
    warning?: Problem,
  ) => {
    gap(binding);
    // Close before the adapter can retry the old URL.
    connection?.abort();
    if (binding !== stream || binding.scope.signal.aborted) return;
    const navigation = navigationEpoch;
    const current = () =>
      navigation === navigationEpoch &&
      binding === stream &&
      !binding.scope.signal.aborted;
    update({ status: "reconnecting", streamUnavailable: false });
    if (!current()) return;
    emit({ type: "transport.status", conversationId: state.conversationId });
    if (current()) return streamFailed(binding, warning);
  };
  const afterPublishedLoad = (binding: StreamBinding | undefined): void => {
    if (
      !binding?.awaitingLoad ||
      binding !== stream ||
      binding.scope.signal.aborted
    )
      return;
    const wait = binding.awaitingLoad;
    binding.awaitingLoad = false;
    if (wait !== true) binding.failures = 0;
    automaticRead(
      failBoundStream(binding, undefined, wait === true ? undefined : wait),
      binding.scope.signal,
    );
  };
  const streamOnline = () => {
    const binding = stream;
    if (!binding || binding.scope.signal.aborted) return;
    binding.failures = 0;
    binding.online?.();
    if (binding.gaveUp) {
      binding.gaveUp = false;
      update({ streamUnavailable: false });
      automaticRead(streamFailed(binding), binding.scope.signal);
    }
  };
  let trailing:
    | {
        scope: ScopeSignal;
        selectedMessageIds: Set<string>;
        backgroundFailure?: BackgroundReadFailure;
      }
    | undefined;
  const drainInvalidated = () => {
    const request = trailing;
    if (!request) return;
    if (request.scope.aborted || isDisposed()) {
      trailing = undefined;
      return;
    }
    if (reading?.scope === request.scope) return;
    trailing = undefined;
    const pending =
      request.backgroundFailure !== undefined
        ? readConversation(
            undefined,
            undefined,
            request.selectedMessageIds,
            request.backgroundFailure,
          )
        : refresh(undefined, request.selectedMessageIds);
    automaticRead(
      pending.catch(() => {
        if (request.scope.aborted) return;
        (request.backgroundFailure ?? report)({
          code: "unavailable",
          id: "conversation-read",
        });
      }),
      request.scope,
    );
  };
  const invalidated = (
    selectedMessageId?: string,
    backgroundFailure?: BackgroundReadFailure,
  ) => {
    const scope = conversationScope.signal;
    if (scope.aborted || isDisposed()) return;
    let request = trailing?.scope === scope ? trailing : undefined;
    if (!request) {
      request = { scope, selectedMessageIds: new Set(), backgroundFailure };
      trailing = request;
    } else if (backgroundFailure === undefined)
      request.backgroundFailure = undefined;
    if (selectedMessageId !== undefined)
      request.selectedMessageIds.add(selectedMessageId);
    drainInvalidated();
  };
  const dispatch = async (id: string) => {
    const scope = conversationScope.signal;
    const owner = outbox;
    const recordHere = (operation: Operation) => record(operation, owner);
    const persistHere = () => persist(owner);
    const conversationId = state.conversationId;
    const bound = agreement;
    const current = viewRow(id);
    if (!current || current.attachmentsUnavailable) return;
    const storage = config.storage;
    const writeFailed = () => {
      if (owner === outbox && !isDisposed())
        report({ code: "unavailable", id: "storage-write" });
    };
    const attempt = Math.random().toString(36).slice(2);
    const claimed = (record: Outbox) => {
      const row = record.pending.find((row) => row.id === id);
      return row?.open.includes(attempt) ? row : undefined;
    };
    const result = (failure: Problem): Operation => ({
      kind: "finish",
      id,
      attempt,
      failure,
    });
    const finish = (failure: Problem) => {
      recordHere(result(failure));
      return persistHere();
    };
    let attemptedSend = false;
    const settledAbroad = async (error?: unknown) => {
      if (isDisposed()) return;
      const cause = asProblem(error, id);
      if (!attemptedSend || definite(cause)) {
        const problem: Problem = definite(cause)
          ? cause
          : { code: "unavailable", id };
        if (!storage) return finish(problem);
        // The owner may have been released. An upload or a peer may also
        // have settled the attempt since the last read, even during a CAS.
        try {
          await (
            await import("./storage-commit")
          ).commitRecord(storage, owner.key, (stored) => {
            const latest = readOutbox(stored);
            if (!claimed(latest)) return null;
            return {
              ...stored,
              pending: applyOperation(latest, result(problem)).pending,
            };
          });
        } catch {
          writeFailed();
        }
      }
      if (conversationId === state.conversationId) await persistHere();
    };
    let accepted = false;
    let preparing = true;
    let failed = false;
    let failure: unknown;
    const fail = (error: unknown) => {
      if (!failed) {
        failed = true;
        failure = error;
      }
    };
    const publish = (change: () => void) => {
      try {
        change();
      } catch (error) {
        fail(error);
      }
    };
    try {
      update({ sending: true });
      inFlight.add(attempt);
      // Nothing is sent until the claim is committed.
      const claim: Operation = { kind: "claim", id, attempt };
      recordHere(claim);
      await persistHere();
      const row = owner.queued.includes(claim)
        ? undefined
        : claimed(owner.stored);
      if (owner.queued.includes(claim)) {
        // Not committed: the message stays unsent, and can be withdrawn.
        owner.queued = owner.queued.filter((operation) => operation !== claim);
        if (!scope.aborted) dropEntry(id);
        recordHere(result({ code: "unavailable", id }));
      }
      preparing = false;
      if (isDisposed() || !row) return;
      if (scope.aborted) {
        await settledAbroad();
        return;
      }
      if (state.conversationUnavailable) {
        dropEntry(id);
        await finish({ code: "unavailable", id });
        return;
      }
      // A row without text is never sent without files, nor to a host that
      // no longer takes such a message (after a renegotiation or a reload);
      // nothing is uploaded for it.
      if (
        !row.content.trim() &&
        (!row.attachments?.length || !attachmentOnly())
      )
        throw { code: "refused", id };
      // The files the message carries are stored before it is sent: a store
      // that fails fails the message itself, not the conversation. A
      // conversation that changes while they upload does not get the
      // message: the chunk settles the attempt it opened on the row's own
      // conversation, so it does not hang open.
      const references = row.attachments?.length
        ? await (
            await import("./attachment-upload")
          ).upload(
            row.attachments,
            stagedFiles.get(id),
            config.attachments,
            conversationId,
            id,
            attempt,
            recordHere,
            persistHere,
            scope,
            storage,
            owner.key,
            writeFailed,
          )
        : undefined;
      if (scope.aborted) {
        await settledAbroad();
        return;
      }
      const requested = requestReply();
      try {
        attemptedSend = true;
        await awaitedCallback(
          TRANSPORT_SEND_CALLBACK,
          () =>
            config.transport.send(
              {
                kind: "message",
                protocol: state.protocol!,
                clientReplyId: id,
                clientMessageId: id,
                content: row.content,
                ...(row.extensions ? { extensions: row.extensions } : {}),
                ...(references ? { attachments: references } : {}),
              },
              conversationId,
              requestContext(bound),
            ),
          () => scope.aborted || isDisposed(),
        );
      } catch (error) {
        // A host cannot know the client no longer holds its files; a code
        // only the client may say about them comes back as the refusal it
        // is. Every other problem travels as the side that said it said it.
        const code = (error as { code?: unknown } | null)?.code;
        throw typeof code === "string" && isClientOnlyStoreFailure(code)
          ? { ...(error as object), code: "refused", id }
          : error;
      }
      accepted = true;
      if (!scope.aborted) {
        askReply(requested);
        inFlight.delete(attempt);
        publish(() => acceptEntry(id));
      }
      publish(() => recordHere({ kind: "remove", id }));
      if (!scope.aborted) {
        publish(() => boundResponse(bound));
        publish(() => update({ problem: null }));
      }
      await persistHere().catch(fail);
      await refreshAccepted(conversationId, undefined, scope.aborted).catch(
        fail,
      );
    } catch (error) {
      if (accepted) fail(error);
      else if (preparing) {
        fail(error);
        try {
          if (scope.aborted) {
            if (claimed(owner.stored)) await settledAbroad(error);
          } else {
            // Close an unsent claim before another publication can fail.
            owner.queued.push(result({ code: "unavailable", id }));
            await persistHere();
          }
        } catch (cleanup) {
          fail(cleanup);
        }
      } else {
        if (scope.aborted) {
          await settledAbroad(error);
          return;
        }
        const problem = asProblem(error, id);
        // A refused message stays in the outbox with its id; only an explicit
        // retry sends it again, under the replacement agreement. After an
        // unknown outcome a retry resends the same row under the same id.
        inFlight.delete(attempt);
        dropEntry(id);
        report(problem);
        await finish(problem);
        if (problem.code === "agreement-expired") void bindingRefused(bound);
      }
    } finally {
      if (!scope.aborted && entries.find((entry) => entry.id === id)?.inFlight)
        dropEntry(id);
      publish(() => {
        if (inFlight.delete(attempt)) derive({}, owner);
      });
      publish(() => {
        if (!scope.aborted) update({ sending: false });
      });
    }
    if (failed) throw failure;
  };
  // A protected plan record passes one monotone gate wherever it comes from
  // (see `gateDecision`); an unknown phase or a profile without the
  // negotiated capability is shown read-only.
  // The gate remembers every protected plan it adopted, per conversation and
  // plan, for the client's lifetime: showing another plan, or a record that
  // omits its recovery view, never erases that history.
  const adopted = new Map<string, AdoptedEntry>();
  const gateKey = (planId: string) =>
    JSON.stringify([state.conversationId, planId]);
  const recoveryGate = (plan: PlanRecord): GateDecision =>
    gateDecision(plan, adopted.get(gateKey(plan.id)), state.conversationId);
  const remember = (plan: PlanRecord) => {
    if (protectedPlan(plan)) preload();
    if (plan.recovery) adopted.set(gateKey(plan.id), adoptedEntry(plan));
  };
  const adoptedRecord = (id: string) => adopted.get(gateKey(id))?.record;
  // A terminal action captures synchronously, before any await, the adopted
  // record it saw (records are never changed once adopted); the intent chunk
  // builds the request from exactly that record.

  // The intent client is a lazy chunk. If it cannot be loaded, the action
  // reports a fixed retryable problem and changes nothing else; a local
  // inhibition already applied by the caller stays.
  // Terminal intents: the pending overlay and its delivery live in the lazy
  // intent chunk. A press waits for the chunk within its own 10 s budget;
  // presses made during the load are decided together when it arrives, and
  // one whose budget ended first sends nothing.
  let machine: IntentMachine | undefined;
  // The press of each plan waiting for the chunk: a later press is decided
  // against it at once (an identical or higher press is let through, any
  // other is refused), and status joins its completion.
  const reserved = new Map<
    string,
    { kind: IntentKind; key: string; settled: Promise<void> }
  >();
  const rank = (kind: string) => "lkcs".indexOf(kind[0]!);
  // New consent waits while a terminal intent of the plan is pending.
  const refusedPending = (id: string) =>
    (machine?.pending(id) || reserved.has(id)) && (refuse(), true);
  const refuse = () => report({ code: "refused", id: "intentPending" });
  // A protected plan loads the intent chunk ahead of its first terminal
  // action; a failed load is retried by the next review, adoption or press.
  let loadFailed = false;
  let preloading: Promise<unknown> | undefined;
  const preload = () =>
    (preloading ??= import("./intent")
      .then(
        (module) => {
          machine ??= module.createIntentMachine({
            config: { plans: config.plans, platform: { clock: timerClock } },
            readNow,
            readId,
            readOnline,
            publish: update,
            client: {
              getSnapshot: client.getSnapshot,
              setPlan: adoptPlan,
            },
            scope: () => conversationScope.signal,
            report: publishProblem,
            // The core's own read ownership: a newer plan read or a retired
            // scope supersedes this one, and only a live read is published.
            read(id) {
              const read = beginPlanRead(true);
              return [
                read,
                planRead(id, read.signal),
                () => finishPlanRead(read),
              ];
            },
          });
        },
        () => {
          preloading = undefined;
        },
      )
      .finally(() => {
        loadFailed = !machine;
        update({});
      }));
  const submitIntent = (
    record: PlanRecord,
    kind: CoreIntentKind,
    cause: IntentCause = "user",
    ownRun = false,
  ): Promise<void> | void => {
    if (readOnly(adoptedRecord(record.id))) return refuse();
    const scope = conversationScope.signal;
    const id = record.id;
    const key = semanticKey(record, kind);
    const held = !machine && reserved.get(id);
    if (held) {
      // The same intent joins the reserved press, its deadline and its
      // completion; only a higher-ranked press takes the reservation over.
      if (held.key === key) return held.settled;
      if (rank(kind) <= rank(held.kind)) return refuse();
    }
    // A loaded chunk takes the press synchronously; a press made while it
    // loaded keeps its press time and conversation, which is still current
    // when its scope has not ended.
    const send = (pressedAt?: number) =>
      machine!.submit(record, kind, cause, ownRun, pressedAt);
    if (machine) return send();
    const startedAt = readNow();
    const entry = {
      kind,
      key,
      // The press waits for the chunk within its own 10 s budget; ending
      // its scope retires the reservation at once.
      settled: within(preload(), 10000, scope).then(() => {
        if (reserved.get(id) === entry) reserved.delete(id);
        if (!scope.aborted && !isDisposed())
          return machine
            ? send(startedAt)
            : report({ code: "retryable", id: "intent-load" });
      }),
    };
    reserved.set(id, entry);
    return entry.settled;
  };
  const checkIntentStatus = (id = state.plan?.id) =>
    (id &&
      (readOnly(adoptedRecord(id))
        ? Promise.resolve(refuse())
        : (reserved.get(id)?.settled ?? machine?.status(id)))) ||
    Promise.resolve();
  const makeRunner = () => {
    const scope = conversationScope.signal;
    if (config.plans)
      return createInternalPlanRunner(
        {
          ...config.plans,
          signal: scope,
          read: (id) => {
            const read = beginPlanRead(false);
            return planRead(id, scope).then(
              (fetched) => {
                finishPlanRead(read);
                // The runner consumes only what the gate accepts: a peer
                // error ends the run, and an older record never replaces
                // newer facts.
                const gate = recoveryGate(fetched);
                if (gate === "error") {
                  report({ code: "invalid-plan", id: fetched.id });
                  throw new PlanReadRefused();
                }
                const record =
                  gate === "ignore"
                    ? (adopted.get(gateKey(fetched.id))?.record ?? fetched)
                    : fetched;
                // A plan that turned read-only gets nothing more.
                if (readOnly(record)) throw new PlanReadRefused();
                // Eligibility belongs to this read: the runner gets its own
                // copy, tied to the read's scope, never the adapter's object.
                const own = JSON.parse(JSON.stringify(record)) as PlanRecord;
                readScopes.set(own, read.signal);
                return own;
              },
              (error: unknown) => {
                finishPlanRead(read);
                throw error;
              },
            );
          },
          clock: timerClock,
          // An interruption of a protected run submits the automatic Stop
          // with its cause before the runner reads every step.
          // It belongs to the interrupted plan, from that plan's last
          // validated record, whichever plan is displayed now.
          interrupted: async (id, cause, acceptance) => {
            const plan = adoptedRecord(id);
            const executionId = plan?.recovery?.executionId;
            if (
              executionId &&
              acceptance?.executionId &&
              executionId !== acceptance.executionId
            )
              return;
            if (plan && protectedPlan(plan))
              await submitIntent(plan, "stop", cause, true);
          },
          stepUncertain: (id) => {
            if (scope.aborted || restricted() || adoptedRecord(id)) return;
            if (state.plan?.id === id && state.plan.state === "completed")
              return;
            if (state.problem === null) report({ ...stepUncertain });
          },
        },
        (record, run, id) => {
          if (scope.aborted) return;
          const didAdopt =
            !readScopes.get(record)?.aborted && adoptPlan(record);
          let observed = record;
          if (!didAdopt) {
            if (run.signal.aborted || restricted() || record.id !== id) return;
            const gate = recoveryGate(record);
            if (gate === "error") return;
            const accepted = gate === "ignore" ? adoptedRecord(id) : record;
            if (
              !accepted ||
              readOnly(accepted) ||
              ["proposed", "awaiting-confirmation", "running"].includes(
                accepted.state,
              )
            )
              return;
            if (accepted.recovery) {
              const { executionId, revision } = accepted.recovery;
              if (!executionId || run.acceptance?.executionId !== executionId)
                return;
              const shown = state.plan;
              if (
                (accepted.state === "completed" ||
                  accepted.state === "undone") &&
                shown?.state === "running" &&
                shown.id === accepted.id &&
                shown.recovery?.executionId === executionId &&
                !stoppedPlans.has(gateKey(id))
              ) {
                if (!pendingPlanReads.size) adoptPlan(accepted);
                else if (!undoAttempts.has(executionId)) heldEnd = accepted;
              }
              if (revision <= (run.reportedRevision ?? -1)) return;
            }
            observed = JSON.parse(JSON.stringify(accepted)) as PlanRecord;
          }
          if (observed.recovery)
            run.reportedRevision = Math.max(
              run.reportedRevision ?? -1,
              observed.recovery.revision,
            );
          const notify = () =>
            hostCallback("plans.onRecord", () =>
              config.plans?.onRecord?.(observed),
            );
          if (didAdopt) notify();
          else {
            try {
              notify();
            } catch {
              // hostCallback logged the error; extra observations cannot interrupt the run.
            }
          }
        },
      );
    return undefined;
  };
  let runner = makeRunner();
  const settleConfirmedHandoff = (
    scope: ScopeSignal,
    handoff: RunHandoff | undefined,
  ): Promise<void> | undefined => {
    if (handoff?.outcome === "other-active") {
      // Publishing can throw; observe the known collision before reporting it.
      const settled = handoff.promise.catch(() => undefined);
      if (!scope.aborted) report({ ...planBusy });
      return settled;
    }
    if (
      !scope.aborted &&
      handoff?.outcome === "banned" &&
      (!state.problem ||
        isPlanNotice(state.problem) ||
        (state.problem.code === stepUncertain.code &&
          state.problem.id === stepUncertain.id))
    )
      report({ ...planStoppedHere });
    return handoff?.promise;
  };
  const stoppedPlans = new Set<string>();
  const runLegacyPlan = async (
    id: string,
    confirmedDigest: string,
    confirmation?: ScopeSignal,
  ): Promise<void> => {
    if (restricted()) return;
    await ready;
    if (restricted()) return;
    if (isDisposed() || confirmation?.aborted) return;
    if (stoppedPlans.has(gateKey(id))) {
      report({ code: "stopped", id });
      return;
    }
    if (!negotiated) return;
    // A protected plan starts only through its confirmation, under the
    // private acceptance; this public entry point refuses it.
    if (
      adopted.has(gateKey(id)) ||
      (state.plan?.id === id && state.plan.recovery)
    ) {
      report({ code: "refused", id });
      return;
    }
    const scope = conversationScope.signal;
    if (id) {
      let handoff: RunHandoff | undefined;
      try {
        if (confirmation) {
          handoff = runner?.runWithOutcome(id, confirmedDigest);
          await settleConfirmedHandoff(confirmation, handoff);
        } else await runner?.run(id, confirmedDigest);
      } catch (error) {
        // The collision was handled before publishing its notice.
        if (handoff?.outcome === "other-active") throw error;
        // A binding refusal belongs to the binding owner, not the plan.
        if (!scope.aborted && !isAgreementRefusal(error))
          report({ code: "invalid-plan", id });
      }
    }
  };
  const confirmedDigests = new Map<string, string>();
  // The answer of a confirmation that sends nothing.
  const sendsNothing = Promise.resolve();
  const confirmations = new Map<
    string,
    { id: string; planId: string; active?: Promise<void> }
  >();
  // Stops the plan locally at once (any pending handoff included); returns
  // whether this window had a run of it in progress.
  const inhibit = (planId: string) => {
    const running = clearPlanMemory(planId);
    if (heldEnd?.id === planId) heldEnd = undefined;
    stoppedPlans.add(gateKey(planId));
    runner?.stop(planId);
    return running;
  };
  // Returns whether this window had a run of the plan in progress.
  const clearPlanMemory = (planId: string) => {
    let running = false;
    for (const [key, attempt] of confirmations)
      if (attempt.planId === planId) {
        running ||= !!attempt.active;
        confirmations.delete(key);
      }
    confirmedDigests.delete(gateKey(planId));
    return running;
  };
  // Actions that wait for readiness first and are not needed for the
  // first render load with their own chunk on first use.
  let actionLoadProblem: Problem | undefined;
  let reportedActionLoadProblem: Problem | undefined;
  const recoverActionLoad = <T>(load: Promise<T>): Promise<T> => {
    const previous = reportedActionLoadProblem;
    return load.then((module) => {
      if (previous && state.problem === previous) update({ problem: null });
      return module;
    });
  };
  let actionModule: Promise<typeof import("./on-demand")> | undefined;
  const loadActionModule = (): Promise<typeof import("./on-demand")> => {
    if (!actionModule) {
      const attempt = recoverActionLoad(import("./on-demand"));
      actionModule = attempt;
      void attempt.catch(() => {
        if (actionModule === attempt) actionModule = undefined;
      });
    }
    return actionModule;
  };
  let onDemand: Promise<OnDemand> | undefined;
  let actionCode: OnDemand | undefined;
  const later = <T = void>(
    use: (actions: OnDemand) => Promise<T>,
    scope = conversationScope.signal,
  ) =>
    (onDemand ??= recoverActionLoad(
      loadActionModule().then(async (module) => {
        held ??= (await import("./version-display")).createVersionDisplay(
          () => state,
          versionOf,
          {
            stopped,
            withStops,
            steps: replySteps,
            replyDecision,
            conversationTail,
            normalizeSteps,
            supportsReplySteps,
          },
        );
        return (actionCode = module.createOnDemand({
          ready,
          config,
          client,
          state: () => state,
          live: () => negotiated && !isDisposed(),
          disposed: isDisposed,
          readId,
          awaited: awaitedCallback,
          restricted,
          formMode,
          report: (problem) => {
            report(problem);
            return problem;
          },
          emit,
          refresh: refreshAccepted,
          stopped: (id) => stoppedPlans.has(gateKey(id)),
          versionAsking: (id) => {
            const message = state.conversation?.messages.find(
              (m) => m.id === id,
            );
            const asked = message && versionOf(message);
            // Once the host answered, a stop of the version the request
            // replaces no longer holds; a stop of a newer one still does.
            return () => {
              const stop = stopped.get(id);
              if (
                stop &&
                (stop.version === undefined ||
                  asked === undefined ||
                  stop.version <= asked)
              )
                stopped.delete(id);
            };
          },
          refusedPending,
          readOnly: (id) => readOnly(adoptedRecord(id)),
          adoptedRecord,
          confirmedDigest: (id) => confirmedDigests.get(gateKey(id)),
          finishPlanRead,
          showPlan,
          switchTo,
          update,
          tabSelected: () => tabSelected,
          sendReplyOutcome,
          confirmed: (planId, digest) =>
            confirmedDigests.set(gateKey(planId), digest),
          runConfirmed: (scope, planId, digest, acceptance) => {
            if (!acceptance) return runLegacyPlan(planId, digest, scope);
            const handoff = runner?.runWithOutcome(planId, digest, acceptance);
            return settleConfirmedHandoff(scope, handoff)?.catch(
              (error: unknown) => {
                // A refused read was already reported by the gate.
                if (!scope.aborted && !(error instanceof PlanReadRefused))
                  report({ code: "unavailable", id: planId });
              },
            );
          },
        }));
      }),
    ).catch((error: unknown) => {
      onDemand = undefined;
      throw error;
    })).then(use, () => {
      actionLoadProblem = { code: "retryable", id: "on-demand-load" };
      if (!scope.aborted) {
        reportedActionLoadProblem = actionLoadProblem;
        report(reportedActionLoadProblem);
      }
    });
  // Every plan record, from any source, is adopted only through the gate.
  const adoptPlan = (plan: PlanRecord, openId?: string): boolean => {
    if (restricted()) return false;
    const gate = recoveryGate(plan);
    if (gate === "error") {
      report({ code: "invalid-plan", id: plan.id });
      return false;
    }
    // A fresh read that passes the gate (a newer record, or the same one
    // again) is what gives controls back after a new agreement.
    const freed =
      (gate === "adopt" ||
        plan.recovery?.revision === adopted.get(gateKey(plan.id))?.revision) &&
      staleControl.delete(plan.id);
    if (gate === "ignore") {
      const held =
        openId === plan.id && state.plan?.id !== plan.id
          ? adopted.get(gateKey(plan.id))
          : undefined;
      if (held) update({ plan: JSON.parse(held.bytes) as PlanRecord });
      else if (freed) update({});
      return false;
    }
    remember(plan);
    if (readOnly(plan)) {
      const key = gateKey(plan.id);
      readOnlyEpoch.set(key, (readOnlyEpoch.get(key) ?? 0) + 1);
    }
    if (["completed", "undone", "cancelled", "submitted"].includes(plan.state))
      clearPlanMemory(plan.id);
    for (const read of pendingPlanReads.keys()) read.abort();
    pendingPlanReads.clear();
    update({ plan: JSON.parse(JSON.stringify(plan)) as PlanRecord });
    emit({ type: "plan.state", planId: plan.id });
    return true;
  };
  // One attempt per message version: a repeated Retry or Regenerate while
  // it is held at the gate or under way gets that attempt's own promise.
  const activeReplies = new Map<
    string,
    { done: Promise<void>; owner: Scope }
  >();
  // Regenerate is an operation on a reply: the request recovery would make
  // for the message, only when that request regenerates it. The action, its
  // availability and Retry all ask this, so they cannot disagree.
  const regeneration = (id: string) => {
    const request = recoveryRequest(displayedState(), config, id);
    return request?.kind === "regenerate" ? request : undefined;
  };
  const recoverReply = (
    offered: () => RecoveryRequest | undefined,
    hooks?: RecoverHooks,
  ): Promise<void> | undefined => {
    const request = offered();
    if (!request) return undefined;
    const message = state.conversation?.messages.find(
      (message) => message.id === request.messageId,
    );
    if (!message || isDisposed()) return Promise.resolve();
    const version = held?.version(message) ?? versionOf(message);
    const navigation = navigationEpoch;
    const generation = startGenerations.get(message.id) ?? 0;
    const selected = held?.holding(message.id);
    const current = () => {
      const now = state.conversation?.messages.find(
        (message) => message.id === request.messageId,
      );
      return (
        navigation === navigationEpoch &&
        !!now &&
        (!selected || held?.holding(now.id)) &&
        (held?.version(now) ?? versionOf(now)) === version &&
        (startGenerations.get(now.id) ?? 0) === generation
      );
    };
    const key = JSON.stringify([
      state.conversationId,
      message.id,
      version,
      generation,
    ]);
    const active = activeReplies.get(key);
    if (active) return active.done;
    const owner = createScope("reply-recovery", conversationScope.signal);
    let canceled!: () => void;
    const cancellation = new Promise<void>((resolve) => {
      canceled = resolve;
    });
    const entry = { owner, done: Promise.resolve() };
    const release = () => {
      if (activeReplies.get(key) === entry) activeReplies.delete(key);
    };
    const detach = onAbort(owner.signal, () => {
      release();
      canceled();
    });
    entry.done = Promise.race([
      // Only the request waits at the gate, so the attempt is shared from
      // the press on. The wait may outlast the message or the version the
      // user pressed on: then nothing is asked for.
      gated(() => {
        if (!current()) return Promise.resolve<RecoverOutcome>("not-sent");
        return later<RecoverOutcome>((actions) =>
          actions.recover(
            owner.signal,
            request,
            () => (current() ? offered() : undefined),
            version === undefined ? `start:${generation}` : version,
            hooks,
          ),
        );
      }, "not-sent")
        // Callers get no outcome: a refusal or an error is reported, and
        // the next read shows the rest.
        .then(() => {}),
      cancellation,
    ]).finally(() => {
      detach();
      owner.end();
      release();
    });
    activeReplies.set(key, entry);
    return entry.done;
  };
  const client: WaypointClient = {
    signal: clientScope.signal,
    get clock() {
      return config.platform.clock;
    },
    get ready() {
      return ready;
    },
    getSnapshot: displayedState,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    on: (fn) => {
      observers.add(fn);
      return () => {
        observers.delete(fn);
      };
    },
    editMessage: (id, content) => {
      const call: Promise<boolean> = gated(async () => {
        const scope = conversationScope.signal;
        const result =
          (await later((actions) =>
            actions.version(scope, "edit", id, content),
          )) ?? actionLoadProblem;
        if (typeof result === "object") editProblems.set(call, result);
        return result === true;
      }, false);
      editProblems.set(call, undefined);
      return call;
    },
    regenerate: (id) => {
      if (!negotiated)
        return ready.then(() =>
          negotiated ? client.regenerate(id) : undefined,
        );
      if (isDisposed()) return Promise.resolve();
      const attempt = recoverReply(() => regeneration(id));
      if (attempt) return attempt;
      // Refused where edit and select are refused, under the same checks,
      // except in a form-fill conversation, where it does nothing.
      const scope = conversationScope.signal;
      return ready.then(async () => {
        if (!formMode())
          await later(
            (actions) => actions.version(scope, "regenerate", id),
            scope,
          );
      });
    },
    canRegenerate: (id) => negotiated && !isDisposed() && !!regeneration(id),
    selectVersion: (id, index) => {
      const scope = conversationScope.signal;
      return later((actions) =>
        actions.version(scope, "select", id, undefined, index),
      ).then(() => undefined);
    },
    canChangeVersions: () => !!config.versions,
    canSendFeedback: () => !!config.feedback,
    sendFeedback: (id, rating) => {
      const scope = conversationScope.signal;
      const message = displayedState().conversation?.messages.find(
        (message) => message.id === id,
      );
      const target = message && {
        versionIndex: message.versionIndex,
        content: message.content,
      };
      return later((actions) =>
        actions.feedback(scope, id, rating, target),
      ).then((sent) => sent === true);
    },
    async setDraft(draft) {
      if (isDisposed()) return;
      const owner = outbox;
      record(
        {
          kind: "draft",
          value: draft,
          ...editTime(),
        },
        owner,
      );
      await ready;
      await persist(owner);
    },
    async send(attachments?: readonly AttachmentUpload[]): Promise<boolean> {
      await ready;
      const refused = () =>
        !negotiated ||
        isDisposed() ||
        state.conversationUnavailable ||
        gateBusy();
      if (refused()) return false;
      // The message is the draft when Send was pressed, with the restored
      // messages whose files it carries; text typed while it is checked
      // stays in the draft.
      const draft = state.draft;
      const owner = outbox;
      const draftGeneration = draftVersion(view);
      const base = versionBelowEdits(owner);
      const capturedEdits = owner.draftEdits;
      const sources = view.draftAttachmentSources;
      const captured = [...owner.queued];
      // Every accepted send, a message or a form, settles the draft here: its
      // text is cleared if it is still the one sent, and the restored edits
      // it carried add nothing when they are written later.
      const settleDraft = () => {
        const same = owner.draftEdits === capturedEdits;
        // Applied only to a draft that no other client wrote since Send.
        const value =
          same &&
          owner.queued.reduce(applyOperation, owner.stored).draft === draft
            ? ""
            : undefined;
        for (const operation of captured) {
          if (operation.kind === "edit-restored") operation.sent = true;
          if (operation.kind === "draft" || operation.kind === "edit-restored")
            consumedDraft.add(operation);
        }
        record(
          {
            kind: "draft",
            value,
            // Locally edited text may still need the captured files.
            clearSources: same || !draft.trim() ? sources : [],
            seen: draftGeneration,
            base,
            unchanged: true,
          },
          owner,
        );
      };
      // The message belongs to the conversation it was sent from, even when
      // a check below waits.
      const scope = conversationScope.signal;
      const missingFiles = () =>
        view.draftAttachmentSources.length > 0 &&
        (!attachments?.length || formMode());
      const refuseFiles = () =>
        report({
          code: "attachments-lost",
          id: view.draftAttachmentSources[0]!,
        });
      // The send gate a message without text holds while its files are
      // checked, and whether this send went on to hold it as its own.
      let marked = false;
      let owned = false;
      try {
        if (!draft.trim()) {
          if (formMode() || !attachments?.length) return false;
          // A second send waits for this one, as during any send in flight.
          marked = true;
          update({ sending: true });
          // Every file of a message without text is checked before anything
          // runs: such a message is never queued to fail later.
          let sendable: boolean | undefined;
          try {
            sendable = await textlessSendable(attachments);
          } catch {
            // A chunk that cannot load leaves the message unsent.
          }
          // A read meanwhile may have turned the conversation to form-fill,
          // which takes no files and no message: the draft, with or without
          // text added meanwhile, stays unsent. A new agreement meanwhile
          // may have dropped messages without text. The gate this send
          // holds is not a reason to refuse it.
          if (
            scope.aborted ||
            !negotiated ||
            isDisposed() ||
            state.conversationUnavailable ||
            (echoes() && gateHeld > 0) ||
            formMode()
          )
            return false;
          if (sendable === undefined) {
            report({ code: "refused", id: "before-send" });
            return false;
          }
          if (!sendable || !attachmentOnly()) {
            report({ code: "refused", id: "attachments" });
            return false;
          }
        }
        if (missingFiles()) {
          refuseFiles();
          return false;
        }
        if (formMode()) {
          if (!config.formSession) {
            report({ code: "refused", id: "form-session" });
            return false;
          }
          marked = true;
          update({ sending: true });
          owned = true;
          try {
            const material = { text: draft, field: state.conversation?.field };
            const key = JSON.stringify([
              state.conversationId,
              material,
              config.formSession.getSnapshot().fields,
            ]);
            if (formRetry?.key !== key)
              formRetry = { key, request: config.formSession.begin(material) };
            const request = formRetry.request;
            owner.requests++;
            await sendReply(
              undefined,
              {
                kind: "form-fill",
                clientReplyId: request.requestId,
                request,
              },
              () => {
                if (isDisposed()) return;
                if (!scope.aborted) formRetry = undefined;
                try {
                  settleDraft();
                  void persist(owner).catch(containAutomaticError);
                } finally {
                  if (!scope.aborted) update({ sending: false });
                }
              },
              undefined,
              () => {
                owner.requests--;
                releaseOutbox(owner);
              },
            );
          } finally {
            if (!scope.aborted && !isDisposed()) update({ sending: false });
          }
          return true;
        }
        replySteps.begin(
          state.conversation?.messages ?? [],
          state.history?.outline,
        );
        marked = true;
        update({ sending: true });
        owned = true;
      } finally {
        // Every early return above, and a throw, leave the gate this send
        // marked; a send that went on holds it as its own.
        if (marked && !owned && !scope.aborted && !isDisposed())
          update({ sending: false });
      }
      let handed = false;
      try {
        const extensions: Record<string, unknown> = {};
        const hints: string[] = [];
        let held = false;
        for (const contribution of config.contributions ?? []) {
          const result = await awaitedCallback(
            "contributions.evaluate",
            () =>
              contribution.evaluate({
                draft,
                conversationId: state.conversationId,
              }),
            () => scope.aborted,
          );
          if (result.hold) held = true;
          if (result.hint) hints.push(result.hint);
          if (result.payload !== undefined)
            extensions[contribution.id] = result.payload;
        }
        update({ hints });
        if (held || scope.aborted || state.conversationUnavailable)
          return false;
        const id = readId();
        if (attachments && attachments.length > MAX_ATTACHMENTS) {
          report({ code: "refused", id });
          return false;
        }
        replySteps.bind(id);
        let outgoing: Reply = {
          kind: "message",
          protocol: state.protocol!,
          clientReplyId: id,
          clientMessageId: id,
          content: draft,
        };
        const transformed = await awaitedCallback(
          "beforeSend",
          () => config.beforeSend?.(outgoing),
          () => scope.aborted,
        );
        if (
          transformed === false ||
          scope.aborted ||
          state.conversationUnavailable
        )
          return false;
        if (missingFiles()) {
          refuseFiles();
          return false;
        }
        if (transformed) outgoing = transformed;
        if (
          outgoing.kind !== "message" ||
          outgoing.clientReplyId !== id ||
          outgoing.clientMessageId !== id
        )
          throw new Error("Invalid middleware reply");
        // The contributions and the middleware were awaited: the agreed
        // capabilities may have changed, and the middleware may have left
        // the message without text.
        if (
          !outgoing.content.trim() &&
          !(await textlessSendable(attachments))
        ) {
          report({ code: "refused", id });
          return false;
        }
        // The files the message carries are kept until the host stores them.
        const staged = attachments?.length
          ? await (
              await import("./attachment-upload")
            ).stage(id, attachments, stagedFiles)
          : undefined;
        // Every path a message takes crosses here after its last await, and
        // no row keeps the bytes of a message stopped here. A conversation
        // that changed meanwhile does not get the message: it belongs to the
        // conversation before. One that turned to form-fill or became
        // unavailable, or a disposed client, takes none, and the draft
        // stays. The send gate is this send's own, so it is not
        // checked again.
        if (
          scope.aborted ||
          formMode() ||
          isDisposed() ||
          state.conversationUnavailable
        ) {
          release(id);
          return false;
        }
        // An agreement that dropped messages without text refuses this one
        // as after the middleware: under its own id.
        if (!outgoing.content.trim() && !attachmentOnly()) {
          release(id);
          report({ code: "refused", id });
          return false;
        }
        livePendingIds.add(id);
        awaitEntry(id, outgoing.content, true, staged);
        record({
          kind: "add",
          row: {
            id,
            content: outgoing.content,
            failure: null,
            extensions,
            open: [],
            attachments: staged,
          },
        });
        settleDraft();
        emit({
          type: "send",
          conversationId: state.conversationId,
          replyId: id,
        });
        // The row is queued: the composer is cleared now, and the delivery
        // keeps the sending state until it settles.
        handed = true;
        void dispatch(id).catch(containAutomaticError);
        return true;
      } catch {
        report({ code: "refused", id: "before-send" });
        return false;
      } finally {
        if (!handed && !scope.aborted) update({ sending: false });
      }
    },
    async retry(id) {
      await ready;
      if (formMode() || isDisposed()) return;
      const row = viewRow(id);
      if (!row) return;
      if (!negotiated || state.conversationUnavailable || gateBusy()) return;
      if (
        row.attachmentsUnavailable ||
        row.failure?.code === "attachments-lost"
      ) {
        report({ code: "attachments-lost", id });
        return;
      }
      awaitEntry(id, row.content, true, row.attachments);
      replySteps.begin(
        state.conversation?.messages ?? [],
        state.history?.outline,
        id,
      );
      emit({ type: "send", conversationId: state.conversationId, replyId: id });
      // The attempt is queued; it settles the row on its own.
      void dispatch(id).catch(containAutomaticError);
    },
    async withdraw(id) {
      if (!viewRow(id) || state.withdrawing.includes(id)) return;
      const owner = outbox;
      const scope = conversationScope.signal;
      // Nothing changes until the withdrawal commits, so its content never
      // becomes sendable when the commit fails or refuses it.
      const operation: Operation = {
        kind: "withdraw",
        id,
        restoredId: readId(),
      };
      owner.committing.push(operation);
      let failed = false;
      try {
        update({ withdrawing: [...state.withdrawing, id] });
        await persist(owner);
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        unstage(owner, operation);
        try {
          if (!isDisposed())
            update({ withdrawing: state.withdrawing.filter((w) => w !== id) });
        } catch (error) {
          if (!failed) throw error;
        }
      }
      if (scope.aborted || isDisposed() || owner !== outbox) return;
      // A message whose send is in flight or whose outcome is unknown can
      // only be resent; withdrawing it could deliver it twice.
      if (landed.has(operation) && viewRow(id))
        report({ code: "refused", id: "sending" });
      else if (landed.has(operation)) {
        dropEntry(id);
        update({});
      }
    },
    async editRestored(id) {
      const item = state.restored.find((restored) => restored.id === id);
      if (!item) return;
      record({
        kind: "edit-restored",
        id,
        operation: `${writer}:${++restoredEdit}`,
        content: item.content,
        ...editTime(),
      });
      await persist();
    },
    async discardRestored(id) {
      record({ kind: "discard", id });
      await persist();
    },
    async dismiss(id) {
      if (state.sending || isDisposed() || !viewRow(id)) return;
      const owner = outbox;
      const scope = conversationScope.signal;
      const operation: Operation = {
        kind: "dismiss",
        id,
        restoredId: readId(),
      };
      owner.committing.push(operation);
      dismissing.set(operation, owner);
      try {
        await persist(owner);
        if (
          !scope.aborted &&
          !isDisposed() &&
          owner === outbox &&
          landed.has(operation) &&
          !viewRow(id)
        ) {
          release(id);
          dropEntry(id);
          update({});
        }
      } finally {
        unstage(owner, operation);
        dismissing.delete(operation);
      }
    },
    reply: (reply) => sendReply(undefined, reply),
    replyOutcome: (reply) => sendReplyOutcome(undefined, reply),
    refresh: () => {
      // Reset at the press, even if a probe already in flight wins the read.
      if (stream) stream.failures = 0;
      if (stream?.gaveUp && negotiated && !isDisposed())
        connect(undefined, (error) => {
          if (isDisposed()) throw error;
        });
      return negotiated && bindingStall && !isDisposed()
        ? retryBinding()
        : !negotiated && !isDisposed()
          ? startup().then(
              (result) =>
                result ?? {
                  kind: "unavailable",
                  conversationId: state.conversationId,
                },
            )
          : state.conversationUnavailable && streamStopped
            ? client.switchConversation(state.conversationId)
            : refresh();
    },
    loadOlder: () => loadOlder(),
    async loadMessage(id) {
      await ready;
      pageNavigation?.abort();
      const navigation = createScope(
        "conversation-page",
        conversationScope.signal,
      );
      pageNavigation = navigation;
      const scope = navigation.signal;
      try {
        const limit = (state.history?.outline.length ?? 0) + 1;
        let count = 0;
        for (;;) {
          if (scope.aborted || isDisposed() || state.conversationUnavailable)
            return false;
          if (state.conversation?.messages.some((message) => message.id === id))
            return true;
          if (
            !state.history?.outline.some((message) => message.id === id) ||
            !state.history.hasOlder
          ) {
            if (state.history)
              update({ history: { ...state.history, failed: true } });
            report({ code: "retryable", id: "conversation-read" });
            return false;
          }
          if (count >= limit) return false;
          const outcome = await readOlder(scope);
          if (outcome === "overtaken") {
            // A newer read of this visit owns the history for now; the walk
            // goes on once the newest read settles, from the history then
            // current, with its checks run again. It continues at most once
            // per newer read, never polls, and an overtaken page spends no
            // budget. The wait is raced against the walk's own scope, so
            // disposal, a conversation switch or a newer walk ends it at
            // once, and the abort listener comes off when the wait ends.
            for (;;) {
              const read = readTrack;
              if (!read) break;
              let off: (() => void) | undefined;
              try {
                await Promise.race([
                  Promise.resolve(read.done).catch(() => {}),
                  new Promise<void>((resolve) => {
                    off = onAbort(scope, resolve);
                  }),
                ]);
              } finally {
                off?.();
              }
              if (scope.aborted || readTrack === read) break;
            }
            continue;
          }
          if (!outcome) return false;
          count++;
        }
      } finally {
        navigation.end();
        if (pageNavigation === navigation) pageNavigation = undefined;
      }
    },
    switchConversation: (id) => switchTo(id),
    report,
    confirmPlan() {
      const scope = conversationScope.signal;
      const navigation = navigationEpoch;
      const plan = state.plan;
      if (formMode() || isDisposed() || !plan) return sendsNothing;
      if (readOnly(plan)) {
        report({ code: "refused", id: plan.id });
        return sendsNothing;
      }
      if (stoppedPlans.has(gateKey(plan.id))) {
        report({ code: "stopped", id: plan.id });
        return sendsNothing;
      }
      // Only a plan the host issued a confirmation for can be confirmed,
      // and only by sending that record's token.
      const token = confirmationOf(plan, state.conversationId)?.token;
      if (refusedPending(plan.id) || !token) return sendsNothing;
      // A timed plan has no digest; its token alone schedules it.
      const digest = (plan.plan as { digest?: string }).digest;
      const key = `${plan.id}:${token}`;
      const existing = confirmations.get(key);
      if (existing?.active) return existing.active;
      if (plan.state !== "awaiting-confirmation") return sendsNothing;
      const attempt = existing ?? {
        id: readId(),
        planId: plan.id,
      };
      confirmations.set(key, attempt);
      const keyEpoch = gateKey(plan.id);
      const epoch = readOnlyEpoch.get(keyEpoch);
      const stale = () =>
        readOnly(adoptedRecord(plan.id)) ||
        epoch !== readOnlyEpoch.get(keyEpoch);
      // Sending and what follows load with the client actions.
      attempt.active = later((actions) =>
        actions.confirm({
          scope,
          planId: plan.id,
          token,
          digest,
          replyId: attempt.id,
          current: () =>
            navigation === navigationEpoch &&
            confirmations.get(key) === attempt,
          canSend: () =>
            navigation === navigationEpoch &&
            confirmations.get(key) === attempt &&
            state.plan?.id === plan.id &&
            confirmationOf(state.plan, state.conversationId)?.token === token &&
            !stale(),
          stale,
          // A protected run starts only under its private acceptance, and an
          // acceptance for a plan that turned read-only since the press is
          // discarded: nothing starts from it.
          refused: (acceptance) =>
            (protectedPlan(plan) && !acceptance) || stale(),
        }),
      ).finally(() => {
        delete attempt.active;
      });
      return attempt.active;
    },
    runPlan: (id, digest) => runLegacyPlan(id, digest),
    stopPlan(id = state.plan?.id) {
      if (id && readOnly(adoptedRecord(id))) report({ code: "refused", id });
      else if (id) {
        // The local run and any pending handoff are inhibited at once.
        const ownRun = inhibit(id);
        // A protected plan is always one the gate adopted.
        const plan = adopted.get(gateKey(id))?.record;
        if (protectedPlan(plan))
          void submitIntent(plan!, "stop", "user", ownRun);
      }
    },
    async declinePlan() {
      const plan = state.plan;
      if (!plan) return;
      if (readOnly(plan)) return refuse();
      if (!protectedPlan(plan)) {
        report({ code: "unavailable", id: "plan-decline" });
        return;
      }
      inhibit(plan.id);
      await submitIntent(plan, "cancel-initial");
    },
    checkIntentStatus,
    getIntentRetryAt: (id) => machine?.retryAt(id, readNow()),
    checkSavedChoice: checkIntentStatus,
    checkKeepStatus: checkIntentStatus,
    retryIntent: checkIntentStatus,
    // Synchronous: answered by the intent chunk, which a protected plan
    // preloads; until it has loaded the review says so.
    keepChangesReview(id = state.plan?.id): KeepChangesReviewResult {
      if (id && readOnly(adoptedRecord(id))) return readOnlyKeep;
      if (machine)
        return machine.keepReview(
          id ? adopted.get(gateKey(id))?.record : undefined,
        );
      preload();
      return { disabled: loadFailed ? "intentUnavailable" : "loading" };
    },
    canKeepChanges(id?: string) {
      return !("disabled" in client.keepChangesReview(id));
    },
    keepChanges: (review: KeepChangesReviewResult) =>
      review === readOnlyKeep
        ? Promise.resolve(refuse())
        : (machine?.keepChanges(review) ??
          Promise.resolve(report({ code: "unavailable", id: "plan-keep" }))),
    async leavePlan(id = state.plan?.id) {
      const plan = id ? adopted.get(gateKey(id))?.record : undefined;
      if (readOnly(plan)) return refuse();
      const phase = plan?.recovery?.phase;
      // Leave needs an agreed capability and a decision to leave.
      if (
        !protectedPlan(plan) ||
        !state.capabilities.includes("plan-leave") ||
        !["readback", "left-reopened", "forward-active"].includes(phase!)
      ) {
        report({ code: "unavailable", id: "plan-leave" });
        return;
      }
      // Captured before any await; a running local execution stops at once.
      if (phase === "forward-active") inhibit(plan!.id);
      await submitIntent(plan!, "leave");
    },
    resumePlan() {
      const scope = conversationScope.signal;
      return later((actions) => actions.resumePlan(scope));
    },
    retryUndo() {
      const scope = conversationScope.signal;
      const id = state.plan?.id;
      // Owned from the press: a plan published after it supersedes it, and
      // the read is released on every outcome.
      const executionId = state.plan?.recovery?.executionId;
      if (executionId) undoAttempts.add(executionId);
      heldEnd = undefined;
      const read = beginPlanRead(false);
      return later((actions) => actions.retryUndo(scope, read, id)).finally(
        () => finishPlanRead(read),
      );
    },
    readPlan(id) {
      const scope = conversationScope.signal;
      const target = id === undefined ? state.plan?.id : id;
      return later((actions) => actions.readPlan(scope, target, id));
    },
    setPlan(plan) {
      adoptPlan(plan);
    },
    async loadFlows() {
      if (!config.flowSource) return sendsNothing;
      // A newer load supersedes this one from its call.
      flowLoad?.abort();
      const load = (flowLoad = createScope("flow-load", clientScope.signal));
      try {
        update({
          // A load that supersedes a retry is still a retry.
          flowsLoad:
            state.flowsLoad === "failed" || state.flowsLoad === "retrying"
              ? "retrying"
              : "loading",
        });
        await later((actions) => actions.loadFlows(load), clientScope.signal);
      } finally {
        // The client actions' code could not load, so no load ended it.
        if (
          flowLoad === load &&
          !load.signal.aborted &&
          (state.flowsLoad === "loading" || state.flowsLoad === "retrying")
        )
          update({ flowsLoad: "failed" });
      }
    },
    selectFlowTab(tab) {
      const flowTab = flowTabId(tab);
      if (
        !(config.tabs ?? DEFAULT_FLOW_TABS).some(
          (value) => flowTabId(value) === flowTab,
        )
      )
        return;
      tabSelected = true;
      update({ flowTab });
    },
    setFavourite: (id, favourite) =>
      later(
        (actions) => actions.setFavourite(id, favourite),
        clientScope.signal,
      ),
    canPrepareFlow: () => !!config.flowSource?.load,
    flowRunId: () => readId(),
    keepWaiting() {
      const until = readNow() + REPLY_STALL_MS;
      if (held?.wait(until)) {
        update({});
        return;
      }
      // The waiting send the row is about keeps its own hold, through the
      // read that stores it.
      if (rowEntry?.state === "waiting" || rowEntry?.state === "overdue")
        rowEntry.entry.hold = until;
      else waitUntil = until;
      update({});
    },
    retryReply() {
      const about = rowEntry;
      if (about) {
        // Retry is about the newest send only: Keep waiting and read again,
        // or that send's own recovery, never an earlier reply.
        if (about.state === "waiting" || about.state === "overdue") {
          client.keepWaiting();
          return client.refresh().then(() => {});
        }
        const recovery = entryRead?.recovery;
        if (recovery === "none") return Promise.resolve();
        if (recovery !== undefined) {
          const entry = about.entry;
          const live = () => entries.includes(entry);
          const attempt = recoverReply(
            () => {
              const request = recoveryRequest(
                displayedState(),
                config,
                entry.messageId,
              );
              return request?.kind === "resend" ? request : undefined;
            },
            {
              onDispatch: () => {
                if (!live()) return;
                entry.inFlight = true;
                update({});
              },
              onAccepted: () => {
                if (!live()) return;
                entry.inFlight = false;
                entry.acceptedAt = readNow();
                update({});
              },
            },
          );
          if (!attempt) return Promise.resolve();
          const release = () => {
            if (live() && entry.inFlight) {
              entry.inFlight = false;
              update({});
            }
          };
          return attempt.then(release, (error: unknown) => {
            try {
              release();
            } catch {
              // Cleanup must not replace the original host failure.
            }
            throw error;
          });
        }
        return client.refresh().then(() => {});
      }
      const current = state.replyFailures?.find((failure) => failure.active);
      if (current?.failure.recovery !== undefined)
        return (
          recoverReply(() => recoveryRequest(displayedState(), config)) ??
          Promise.resolve()
        );
      const displayed = displayedState();
      const last = conversationTail(displayed.conversation?.messages ?? []);
      const ended = endedReply();
      if (
        ended ||
        ((displayed.replyState === "failed" ||
          displayed.replyState === "overdue") &&
          last?.role === "assistant")
      )
        if (config.versions) {
          // Retry asks again only where a regenerate exists; unlike a direct
          // regenerate it never reports a refusal of its own.
          return (
            recoverReply(() => regeneration((ended ?? last)!.id)) ??
            Promise.resolve()
          );
        } else if (ended) return Promise.resolve();
      client.keepWaiting();
      return client.refresh().then(() => {});
    },
    canRetryReply: () => {
      const about = rowEntry;
      if (about) {
        if (about.state === "waiting" || about.state === "overdue") return true;
        const recovery = entryRead?.recovery;
        if (recovery === "none") return false;
        return recovery === undefined
          ? true
          : recoveryRequest(displayedState(), config, about.entry.messageId)
              ?.kind === "resend";
      }
      const current = state.replyFailures?.find((failure) => failure.active);
      return current?.failure.recovery !== undefined
        ? !!recoveryRequest(displayedState(), config)
        : !endedReply() || !!config.versions;
    },
    canStopReply: () => !!displayedStoppable() && stopOffered(),
    isStoppingReply: () => {
      const message = displayedStoppable();
      return !!message && !!stopping.get(message.id)?.live();
    },
    // Marked stopped once it is handed to the transport, not before.
    stopReply() {
      const message = displayedStoppable();
      if (!message || !stopOffered()) return Promise.resolve();
      const pending = stopping.get(message.id);
      if (pending) return pending.promise;
      const owner = createScope("reply-stop", conversationScope.signal);
      const replyId = readId();
      const version = versionOf(stoppable()!);
      const attempt = attempts.get(message.id);
      const displayOwner = held?.press(message.id);
      // Still offered, on the reply it was pressed on: the one test for
      // showing Stop as stopping and for handing it off.
      const live = () => {
        const shown = stoppable();
        const now = shown && versionOf(shown);
        return (
          stopOffered() &&
          shown?.id === message.id &&
          (version === undefined || now! <= version) &&
          attempts.get(message.id) === attempt
        );
      };
      let content = stoppable()!.content;
      const entry: StopPress = {
        promise: Promise.resolve(),
        abort: owner.abort,
        live,
        handOff(sending: string) {
          // Another Stop for this reply, sent directly, is not this press.
          if (sending !== replyId) return;
          stopping.delete(message.id);
          const stop: StopRecord = {
            replyId,
            content,
            version,
            attempt,
            ...(displayOwner && { onHistory: true }),
          };
          stopped.set(message.id, stop);
          entry.handed = stop;
          held?.handoff(displayOwner, stop);
          patch(message.id, () => ({ status: "stopped", content }));
        },
      };
      const withdraw = () => {
        if (stopping.get(message.id) !== entry) return;
        // Whatever took Stop away from the press tells the view of that itself.
        const shown = live();
        stopping.delete(message.id);
        if (shown)
          try {
            update({});
          } catch {
            // Abort cleanup must finish even when the injected clock fails.
          }
      };
      const detach = client.subscribe(() => {
        if (stopping.get(message.id) !== entry) return;
        if (!live()) return owner.abort();
        // A read of a lower version shows its own text, but the version a
        // numbered start named stays the one being written.
        const shown = stoppable()!;
        const written =
          startedAt.get(shown.id)?.version === undefined
            ? versionOf(shown)
            : readVersion(shown);
        if (version === undefined || written === version)
          content = shown.content;
      });
      let cancel!: () => void;
      const canceled = new Promise<void>((resolve) => {
        cancel = resolve;
      });
      const detachAbort = onAbort(owner.signal, () => {
        withdraw();
        cancel();
      });
      stopping.set(message.id, entry);
      entry.promise = Promise.race([
        later((actions) =>
          actions.stopReply(owner.signal, message.id, replyId, version),
        ),
        canceled,
      ]).finally(() => {
        detach();
        detachAbort();
        owner.end();
        withdraw();
      });
      // Publish after installing the press so reentrant presses join it.
      update({});
      return entry.promise;
    },
    prepareFlow(id) {
      const scope = conversationScope.signal;
      return later((actions) => actions.prepareFlow(scope, id));
    },
    runFlow(id, values, options = {}) {
      if (restricted() || state.conversationUnavailable) return sendsNothing;
      // A flow run owns a scope: a newer flow run or dispose aborts it, and a
      // navigation away from the conversation it started in retires it.
      flowRun?.abort();
      const run = (flowRun = createScope("flow-run", clientScope.signal));
      const origin = conversationScope.signal;
      return later((actions) =>
        actions.runFlow(run, origin, id, values, options),
      );
    },
    dispose() {
      if (disposing) return;
      const withdrawingStop = client.isStoppingReply();
      disposing = true;
      for (const stop of stopping.values()) stop.abort();
      if (withdrawingStop)
        try {
          update({});
        } catch {
          // Disposal must abort the lifetime even when the injected clock fails.
        }
      clientScope.abort();
      heldFrames = [];
      heldSequences.clear();
      streamStopped = false;
      formRetry = undefined;
      config.formSession?.dispose();
      confirmations.clear();
      confirmedDigests.clear();
      runner?.dispose();
      if (replyTimer !== undefined) timerClock.clearTimeout(replyTimer);
      failureMemory.clear();
      replySteps.clear();
      actionCode?.dispose();
      for (const owner of outboxes.values()) owner.carriedDraft = undefined;
      outboxes.clear();
      parkedKeeps.clear();
      held?.clear();
      close();
      listeners.clear();
      observers.clear();
    },
  };
  registerReadConfirmation(client, () => appliedRead?.result);
  registerClientVisit(
    client,
    () => conversationScope.signal,
    () => loadedWriters,
  );
  const endedReply = () => {
    const last = conversationTail(
      displayedState().conversation?.messages ?? [],
    );
    return last?.role === "assistant" &&
      (last.status === "failed" || last.status === "unavailable")
      ? last
      : undefined;
  };
  const stoppable = () => {
    const last = conversationTail(state.conversation?.messages ?? []);
    return last?.role === "assistant" &&
      last.status === "writing" &&
      !["failed", "unavailable"].includes(state.replyState)
      ? last
      : undefined;
  };
  const displayedStoppable = () =>
    held ? held.stoppable(stoppable()) : stoppable();
  let disposing = false;
  // Negotiations under way of an agreement that replaces another.
  let negotiating = 0;
  // Stop is offered, a press accepted, kept and sent under one test (a client
  // being disposed accepts no press).
  const stopOffered = () =>
    !disposing &&
    !isDisposed() &&
    negotiated &&
    !restricted() &&
    !state.conversationUnavailable &&
    !!agreement &&
    !negotiating &&
    state.capabilities.includes("reply-stop");
  // A reply owned by a connection (a tool or planning result) is dropped, and
  // its side effects skipped, once that connection has closed.
  const sendReply = async (
    owner: ScopeSignal | undefined,
    reply: ReplyInput,
    delivered?: (delivery: ReplyDelivery) => void,
    canSend?: () => boolean,
    settled?: () => void,
  ): Promise<boolean> =>
    (await sendReplyOutcome(owner, reply, delivered, canSend, settled))
      .accepted;
  const sendReplyOutcome = (
    owner: ScopeSignal | undefined,
    reply: ReplyInput,
    delivered?: (delivery: ReplyDelivery) => void,
    canSend?: () => boolean,
    settled?: () => void,
  ): Promise<ReplyOutcome> =>
    // A message asks for a new reply and waits its turn; an answer to
    // something already in the conversation never waits: the host may need
    // it to finish the reply in progress.
    reply.kind === "message"
      ? ready.then(() =>
          gated(() => deliverReply(owner, reply, delivered, canSend, settled), {
            accepted: false,
          }),
        )
      : deliverReply(owner, reply, delivered, canSend, settled);
  const deliverReply = (
    owner: ScopeSignal | undefined,
    reply: ReplyInput,
    delivered?: (delivery: ReplyDelivery) => void,
    canSend?: () => boolean,
    settled?: () => void,
  ): Promise<ReplyOutcome> => {
    const notSent = { accepted: false } as const;
    const conversationId = state.conversationId;
    const scope = conversationScope.signal;
    const navigation = navigationEpoch;
    const current = () => !scope.aborted && !owner?.aborted;
    const dispatchCurrent = () => current() && navigation === navigationEpoch;
    const operation = async (): Promise<ReplyOutcome> => {
      await ready;
      if (
        !negotiated ||
        state.conversationUnavailable ||
        !dispatchCurrent() ||
        canSend?.() === false ||
        (reply.kind === "stop" && !stopOffered())
      )
        return notSent;
      if (restricted() && reply.kind !== "form-fill") return notSent;
      // Only a message under client-message-ids holds the reply gate.
      const held = reply.kind === "message" && echoes();
      if (
        reply.kind === "form-fill" &&
        (!formMode() ||
          !supportsFormFill(state.protocol) ||
          !state.capabilities.includes("form-fill"))
      )
        return notSent;
      let accepted = false;
      let dispatched = false;
      let failed = false;
      let undoMessage: (() => void) | undefined;
      let requested: ReturnType<typeof requestReply>;
      let bound = agreement;
      // Kept here because the hand-off removes the press from `stopping`
      // and a newer press or start can replace the record in `stopped`: the
      // outcome settles against this very record.
      let pressed: StopRecord | undefined;
      try {
        if (reply.kind === "message") {
          const previousIndex = entries.findIndex(
            (entry) => entry.id === reply.clientMessageId,
          );
          const previous = entries[previousIndex];
          const following = entries.slice(previousIndex + 1);
          const undoSteps = replySteps.begin(
            state.conversation?.messages ?? [],
            state.history?.outline,
            reply.clientMessageId,
          );
          awaitEntry(reply.clientMessageId, reply.content, false);
          const prepared = entries.find(
            (entry) => entry.id === reply.clientMessageId,
          );
          undoMessage = () => {
            if (!current()) return;
            const at = prepared ? entries.indexOf(prepared) : -1;
            if (at >= 0) {
              entries.splice(at, 1);
              if (
                previous &&
                !entries.some((entry) => entry.id === previous.id)
              ) {
                const next = entries.findIndex((entry) =>
                  following.includes(entry),
                );
                entries.splice(
                  next < 0 ? Math.min(at, entries.length) : next,
                  0,
                  previous,
                );
              }
            }
            undoSteps?.();
            update({});
          };
          update({});
        }
        emit({
          type: "reply",
          conversationId,
          replyId: reply.clientReplyId,
        });
        bound = agreement;
        // A reply observer may have left, disposed, ended the reply or started a
        // negotiation. A pressed Stop that is no longer live is withdrawn, which
        // aborts its owner, including when earlier preparation failed.
        if (reply.kind === "stop") {
          const pressed = stopping.get(reply.messageId);
          if (pressed && !pressed.live()) pressed.abort();
          if (!stopOffered()) return notSent;
        }
        if (
          !dispatchCurrent() ||
          state.conversationUnavailable ||
          canSend?.() === false
        )
          return notSent;
        requested = reply.kind === "message" ? requestReply() : undefined;
        dispatched = true;
        let sending: Promise<ReplyDelivery>;
        try {
          sending = awaitedCallback(
            TRANSPORT_SEND_CALLBACK,
            () =>
              config.transport.send(
                { ...reply, protocol: state.protocol! },
                conversationId,
                requestContext(bound),
                ...(held ? [scope] : []),
              ),
            () => !current(),
          );
        } catch (error) {
          if (reply.kind !== "stop") throw error;
          // The transport was asked all the same, and nobody knows what it
          // did: as a send that fails later.
          sending = Promise.reject(error);
        }
        // Marked only now, so nothing a listener does about the mark comes
        // between that check and the Stop.
        if (reply.kind === "stop") {
          const press = stopping.get(reply.messageId);
          try {
            press?.handOff(reply.clientReplyId);
          } catch {
            // A view failure says nothing about the delivery under way.
          }
          pressed = press?.handed;
        }
        const delivery = await sending;
        accepted = true;
        // Only form acceptance may settle a captured draft after navigation.
        if (reply.kind === "form-fill" || current()) delivered?.(delivery);
        if (!current()) {
          if (scope.aborted)
            await refreshAccepted(conversationId, undefined, true);
          return notSent;
        }
        if (reply.kind === "message") {
          askReply(requested);
          acceptEntry(reply.clientMessageId);
          update({});
        }
        boundResponse(bound);
        if (
          current() &&
          reply.kind === "confirm" &&
          (isPlanNotice(state.problem) ||
            (state.problem?.code === "in-doubt" &&
              state.problem.id === reply.clientReplyId))
        )
          update({ problem: null });
        if (current()) await readAfter(refresh(owner), owner ?? scope);
        return current() ? { accepted: true } : notSent;
      } catch (error) {
        failed = true;
        if (!dispatched || accepted) throw error;
        // Nor is a failure after it: how a transport that cancels with the
        // signal ends the request.
        if (!current()) return notSent;
        // A refused reply or confirmation is never resent automatically, and
        // a reply from a retired conversation cannot disturb the current one.
        const problem = asProblem(error, reply.clientReplyId);
        if (reply.kind === "message") dropEntry(reply.clientMessageId);
        let holds = false;
        if (
          reply.kind === "stop" &&
          pressed &&
          definiteStopRefusal(problem.code)
        )
          holds = settleRefused(reply.messageId, pressed, problem);
        else if (current())
          publishProblem(
            problem,
            owner && reply.kind === "confirm"
              ? reply.confirmationToken
              : undefined,
          );
        // Whatever the failure, the host may hold this reply or another one
        // for the same card: the read that follows shows what it holds. On
        // an agreement refusal the binding owner renegotiates and reads.
        if (current() && isAgreementRefusal(error)) {
          const renewal = bindingRefused(bound);
          // A refused Stop's freeze waits for a read fetched after the
          // refusal. When no renewal is negotiating to issue one (the binding
          // was already replaced, or its renewal has read already), this
          // reads once. This refusal adds no read while the binding is stalled.
          if (
            holds &&
            current() &&
            !bindingStall &&
            (renewal === undefined || !negotiating)
          )
            await readAfter(refresh(owner), owner ?? scope);
        } else if (current()) await readAfter(refresh(owner), owner ?? scope);
        return current() ? { accepted: false, problem } : notSent;
      } finally {
        if (!dispatched)
          try {
            undoMessage?.();
          } catch (error) {
            if (!failed) throw error;
          }
      }
    };
    let cancel!: () => void;
    const cancellation = new Promise<ReplyOutcome>((resolve) => {
      cancel = () => resolve(notSent);
    });
    const detach = onAbort(scope, cancel);
    const detachOwner = owner ? onAbort(owner, cancel) : () => {};
    const pending = operation();
    return Promise.race([
      settled ? pending.finally(settled) : pending,
      cancellation,
    ]).finally(() => {
      detach();
      detachOwner();
    });
  };
  // A Stop the host definitely refused, settled once against the record its
  // press handed off, as the conversation stands now. While the record still
  // holds the reply, the stopped text shown is the refusal's to tell, so it
  // is told unless the host itself has shown the reply stopped, and the
  // record is marked so a read that catches up ends its freeze. A record a
  // newer version or a removed reply left behind goes, with whatever
  // display it froze, and says nothing; nor does a record another press or
  // a new start replaced. It is told under the reserved id, with the host's
  // code and detail; only this association, not the id, lets host-stopped
  // evidence clear it.
  const settleRefused = (id: string, stop: StopRecord, problem: Problem) => {
    if (stopped.get(id) !== stop) return false;
    if (
      state.conversation?.messages.some((message) => message.id === id) &&
      stopOf(id) === stop
    ) {
      stop.refused = readGeneration;
      if (stop.hostStopped) return true;
      const told: Problem = { ...problem, id: stopRefusedId };
      refusal = {
        problem: told,
        id,
        version: stop.version,
        attempt: stop.attempt,
      };
      report(told);
      return true;
    }
    stopped.delete(id);
    if (held?.froze(id, stop)) update({});
    return false;
  };
  // A read after a reply, within the startup step's budget: one that never
  // answers ends as the failed read, whose Retry reads again.
  const readAfter = async (read: Promise<unknown>, signal: ScopeSignal) => {
    if ((await within(read, STARTUP_STEP_BUDGET_MS, signal)) === budgetExceeded)
      if (!isDisposed() && !signal.aborted)
        report({ code: "unavailable", id: "conversation-read" });
  };
  // A navigation may be owned by work such as a flow run: if that owner is
  // aborted before the navigation lands, it does not navigate.
  const switchTo = async (
    id: string,
    owners: readonly ScopeSignal[] = [],
  ): Promise<ConversationReadResult> => {
    // A switch retires unsent presses before storage can delay navigation.
    navigationEpoch++;
    const outgoing = outbox;
    await ready;
    await persist(outgoing);
    // Ownership is checked immediately before navigating; the navigation
    // below then retires the origin it was allowed to leave.
    if (owners.some((owner) => owner.aborted) || isDisposed())
      return { kind: "superseded", conversationId: id };
    const sameConversation = id === state.conversationId;
    livePendingIds.clear();
    failureMemory.clear();
    replySteps.clear();
    startGenerations.clear();
    attempts.clear();
    started.clear();
    startedAt.clear();
    passedStarts.clear();
    stopped.clear();
    held?.clear();
    overlays.clear();
    waitUntil = undefined;
    presentationOwner = undefined;
    completedTailId = undefined;
    replyProgress = undefined;
    pendingRestoration = {
      visit: pendingRestoration.visit + 1,
      ids: sameConversation ? outbox.stored.pending.map((row) => row.id) : [],
    };
    close();
    navigate();
    knownMode = undefined;
    heldFrames = [];
    heldSequences.clear();
    streamStopped = false;
    formRetry = undefined;
    config.formSession?.cancel();
    confirmations.clear();
    confirmedDigests.clear();
    runner?.dispose();
    runner = makeRunner();
    inFlight.clear();
    if (!sameConversation) {
      const previous = outbox;
      const at = key(id);
      const retained = outboxes.get(at);
      outbox = retained ?? makeOutbox(at);
      if (retained)
        retained.carriedDraft = {
          hasRead: retained.hasRead,
          revision: retained.stored.draftRevision,
          writer: retained.stored.draftWriter,
          operations: new Set(retained.queued),
        };
      releaseOutbox(previous);
    }
    subscribed = undefined;
    update({
      conversationId: id,
      conversation: null,
      history: undefined,
      status: "unsubscribed",
      ...(sameConversation ? {} : { conversationUnavailable: false }),
      plan: null,
      problem: null,
      sending: false,
      streamUnavailable: false,
      toolSteps: [],
    });
    derive();
    const scope = conversationScope.signal;
    if (
      sameConversation &&
      outbox.queued.some((operation) => operation.kind !== "keep")
    )
      await persist();
    if (!sameConversation) {
      await hydrate(outbox, scope);
      if (!scope.aborted && !isDisposed() && outbox.carriedDraft)
        await persist();
    }
    if (isDisposed() || scope.aborted)
      return { kind: "superseded", conversationId: id };
    if (negotiated) {
      connect(undefined, (error) => {
        if (!scope.aborted && !isDisposed()) automaticRead(refresh(), scope);
        throw error;
      });
      return refresh();
    }
    return { kind: "unavailable", conversationId: id };
  };
  // Agreement binding: the client owns its current agreement. A refusal of
  // that agreement starts one coalesced renegotiation; a refusal of an older
  // agreement is an ordinary failure. If the replacement is refused before
  // any bound response succeeds, the episode ends as unavailable until an
  // explicit refresh, so refusals cannot loop.
  // Plan recovery is offered only when the plan port can deliver intents,
  // and messages without text only when there is a port to store files.
  const offer: NegotiationOffer = {
    capabilities: CAPABILITIES.filter(
      (capability) =>
        ((capability !== "plan-recovery" &&
          capability !== "plan-leave" &&
          capability !== "plan-keep") ||
          !!config.plans?.intent) &&
        (capability !== "attachment-only-messages" || !!config.attachments),
    ),
  };
  let agreement: string | undefined;
  let rebinding: Promise<ConversationReadResult | undefined> | undefined;
  let replacementPending = false;
  let bindingStall: Problem | undefined;
  const requestContext = (
    id: string | undefined = agreement,
  ): ReaderRequestContext | undefined =>
    id === undefined ? undefined : { agreementId: id };
  // Reads a plan's record for the scope that asked and shows it, unless a
  // newer read or the end of that scope superseded it.
  const showPlan = (id: string, scope: ScopeSignal, openId?: string) => {
    const read = beginPlanRead(true, scope);
    return planRead(id, scope).then(
      (record) => {
        if (finishPlanRead(read)) adoptPlan(record, openId);
      },
      (error: unknown) => {
        if (finishPlanRead(read) && !isAgreementRefusal(error))
          report(readProblem(error, planReadId));
      },
    );
  };
  const planRead = async (id: string, scope: ScopeSignal) => {
    const bound = agreement;
    try {
      const record = await awaitedCallback(
        "plans.read",
        () => config.plans!.read(id, requestContext(bound)),
        () => scope.aborted,
      );
      if (!scope.aborted) boundResponse(bound);
      return record;
    } catch (error) {
      if (!scope.aborted && isAgreementRefusal(error))
        void bindingRefused(bound);
      throw error;
    }
  };
  const isAgreementRefusal = (error: unknown) =>
    (error instanceof ConversationReadError
      ? error.problem?.code
      : typeof error === "object" && error !== null
        ? (error as { code?: unknown }).code
        : undefined) === "agreement-expired";
  const boundResponse = (
    bound: string | undefined,
    recoverHostFailure = false,
  ) => {
    // A completed read must keep its result when a retried host adapter fails.
    machine?.authenticated(recoverHostFailure);
    // Only explicit Retry or an accepted agreement can end a binding stall,
    // even if subscribing to that agreement throws before the first callback.
    if (bindingStall || bound === undefined || bound !== agreement) return;
    replacementPending = false;
    if (state.problem?.id === "agreement") update({ problem: null });
  };
  const stallBinding = (code: StartupFailure) => {
    const problem: Problem = { code, id: "agreement" };
    bindingStall = problem;
    if (stream && !stream.scope.signal.aborted && stranded(stream))
      publishProblem(problem, undefined, {
        binding: stream,
        streamUnavailable: true,
      });
    else report(problem);
  };
  const rebind = async (): Promise<ConversationReadResult | undefined> => {
    const episode = createScope("binding", clientScope.signal);
    try {
      return await rebindIn(episode.signal);
    } finally {
      episode.end();
    }
  };
  const rebindIn = async (
    episode: ScopeSignal,
  ): Promise<ConversationReadResult | undefined> => {
    close();
    negotiating++;
    // Not left to the next view: a transport that throws at once has ended the
    // negotiation before there is one.
    for (const stop of stopping.values()) stop.abort();
    let answer: Awaited<ReturnType<TransportPort["negotiate"]>>;
    try {
      const outcome = await within(
        () => config.transport.negotiate(SUPPORTED_PROTOCOLS, offer),
        STARTUP_STEP_BUDGET_MS,
        undefined,
        (error) =>
          reportHostError(TRANSPORT_NEGOTIATE_CALLBACK, error, episode.aborted),
      );
      if (outcome === budgetExceeded) throw new Error("negotiation budget");
      answer = outcome;
    } catch (error) {
      negotiating--;
      if (!episode.aborted) stallBinding(classifyStartupFailure(error));
      return undefined;
    }
    negotiating--;
    if (episode.aborted) return undefined;
    if (!validAnswer(answer) || answer.agreementId === undefined) {
      stallBinding("unavailable");
      return undefined;
    }
    // A different protocol is a genuine incompatibility, not a silent rebind.
    if (answer.protocol !== state.protocol) {
      stallBinding("update-required");
      return undefined;
    }
    const priorStall = bindingStall;
    agreement = answer.agreementId;
    replacementPending = true;
    const recovered = state.capabilities.includes("plan-recovery");
    const capabilities = negotiatedCapabilities(answer, offer.capabilities);
    // Marked before the snapshot changes, so no render offers controls in
    // between.
    if (recovered !== capabilities.includes("plan-recovery")) {
      for (const [key, { record }] of adopted)
        if (record.recovery) {
          readOnlyEpoch.set(key, (readOnlyEpoch.get(key) ?? 0) + 1);
          if (!recovered) staleControl.add(record.id);
        }
    }
    update({ capabilities });
    // A successful authenticated negotiation counts as signed in.
    machine?.authenticated(false);
    // Listeners and a synchronous subscribe may dispose the client.
    if (episode.aborted) return undefined;
    connect(undefined, () => {});
    if (episode.aborted) return undefined;
    // A synchronous subscription callback can already have reported a new stall.
    if (stream && !stream.scope.signal.aborted && bindingStall === priorStall)
      bindingStall = undefined;
    const settling = refresh();
    // The replacement binding owns its recovery from now on; outcomes that
    // arrive before this read settles wait for it.
    if (stream) stream.settling = settling.catch(() => undefined);
    const result = await settling;
    const interruptedPlan = state.plan?.id;
    if (!episode.aborted && !bindingStall && interruptedPlan && config.plans) {
      // Same ownership as frame reads: a newer read or scope wins.
      const read = beginPlanRead(true);
      void planRead(interruptedPlan, conversationScope.signal)
        .then((record) => {
          if (finishPlanRead(read) && state.plan?.id === record.id)
            adoptPlan(record);
        })
        .catch(() => finishPlanRead(read));
    }
    return result;
  };
  const bindingRefused = (
    refused: string | undefined,
  ): Promise<ConversationReadResult | undefined> | undefined => {
    if (isDisposed() || refused === undefined || refused !== agreement)
      return undefined;
    // An owned refusal retires the active legacy invocation locally: no
    // further step and no remote stop or undo.
    heldEnd = undefined;
    runner?.interrupt?.();
    if (replacementPending) {
      stallBinding("unavailable");
      return undefined;
    }
    if (rebinding) return rebinding;
    const offered = client.canStopReply();
    // The transport may call back into the client while it is asked to
    // negotiate, which can start another renewal before this one is stored.
    const attempt = rebind().finally(() => {
      if (rebinding === attempt) {
        rebinding = undefined;
        // Retry can consume the stall while joining this very attempt.
        if (
          state.streamUnavailable &&
          !bindingStall &&
          !stream?.gaveUp &&
          typeof stream?.awaitingLoad !== "object"
        )
          update({ streamUnavailable: false });
      }
      scheduleRetry();
    });
    rebinding = attempt;
    automaticRead(attempt, clientScope.signal);
    // Tells the view that Stop is not offered while this lasts.
    if (offered) update({});
    return attempt;
  };
  const retryBinding = async (): Promise<ConversationReadResult> => {
    const scope = conversationScope.signal;
    const bound = agreement;
    const problem = state.problem;
    bindingStall = undefined;
    replacementPending = false;
    const pending = rebinding ?? bindingRefused(agreement);
    const result = (await pending) ?? {
      kind: "unavailable" as const,
      conversationId: state.conversationId,
    };
    if (
      result.kind === "loaded" &&
      !isDisposed() &&
      !scope.aborted &&
      bound === agreement &&
      !bindingStall &&
      state.problem === problem &&
      problem?.id === "agreement"
    )
      update({ problem: null });
    return result;
  };
  // One owner per client retries startup: bounded backoff, explicit refresh,
  // and online/visibility changes. It never resends a message or reply and
  // never confirms or runs a plan; it only negotiates and reads.
  const within = <T>(
    work: Promise<T> | (() => Promise<T>),
    ms: number,
    signal: ScopeSignal = clientScope.signal,
    failed?: (error: unknown) => void,
  ): Promise<T | typeof budgetExceeded> => {
    let pending: Promise<T>;
    try {
      pending = typeof work === "function" ? work() : work;
    } catch (error) {
      failed?.(error);
      throw error;
    }
    return new Promise((resolve, reject) => {
      // The wait ends at its budget or when its scope (the client's by
      // default) aborts; the abandoned answer is consumed and never applied.
      pending.catch(failed ?? (() => {}));
      if (isDisposed()) {
        resolve(budgetExceeded);
        return;
      }
      let release = () => {};
      const timer = timerClock.setTimeout(() => {
        release();
        resolve(budgetExceeded);
      }, ms);
      const finish = () => {
        timerClock.clearTimeout(timer);
        release();
      };
      release = onAbort(signal, () => {
        timerClock.clearTimeout(timer);
        resolve(budgetExceeded);
      });
      pending.then(
        (value) => {
          finish();
          resolve(value);
        },
        (error: unknown) => {
          finish();
          reject(error);
        },
      );
    });
  };
  let startupFailure: StartupFailure | null = null;
  let firstReadSettled = false;
  let startupAttempt: Promise<ConversationReadResult | undefined> | undefined;
  let retryTimer: unknown;
  let retryDelay = STARTUP_RETRY_FIRST_MS;
  let platformSubscriptions: (() => void)[] = [];
  const hydration = within(
    hydrate(outbox, conversationScope.signal),
    HYDRATION_BUDGET_MS,
  ).catch(() => undefined);
  const awaitingStartup = () =>
    !isDisposed() &&
    !bindingStall &&
    !rebinding &&
    (!negotiated ||
      (!firstReadSettled && appliedRead?.scope !== conversationScope.signal));
  const scheduleRetry = () => {
    if (isDisposed() || retryTimer !== undefined || startupAttempt) return;
    if (!awaitingStartup()) return;
    if (startupFailure === "update-required" || startupFailure === "sign-in")
      return;
    const delay = retryDelay;
    retryDelay = Math.min(retryDelay * 2, STARTUP_RETRY_MAX_MS);
    retryTimer = timerClock.setTimeout(() => {
      retryTimer = undefined;
      if (!awaitingStartup()) return;
      if (readOnline() && readVisible()) void startup();
      else scheduleRetry();
    }, delay);
  };
  const attemptStartup = async (): Promise<
    ConversationReadResult | undefined
  > => {
    if (!negotiated) {
      let answer: Awaited<ReturnType<TransportPort["negotiate"]>>;
      try {
        const outcome = await within(
          () => config.transport.negotiate(SUPPORTED_PROTOCOLS, offer),
          STARTUP_STEP_BUDGET_MS,
          undefined,
          (error) =>
            reportHostError(TRANSPORT_NEGOTIATE_CALLBACK, error, isDisposed()),
        );
        if (outcome === budgetExceeded) throw new Error("negotiation budget");
        answer = outcome;
      } catch (error) {
        if (isDisposed()) return undefined;
        startupFailure = classifyStartupFailure(error);
        report({ code: startupFailure, id: "negotiation" });
        return undefined;
      }
      if (isDisposed()) return undefined;
      if (!validAnswer(answer)) {
        startupFailure = "unavailable";
        report({ code: "unavailable", id: "negotiation" });
        return undefined;
      }
      if (
        !(SUPPORTED_PROTOCOLS as readonly string[]).includes(answer.protocol)
      ) {
        startupFailure = "update-required";
        report({ code: "update-required", id: "negotiation" });
        return undefined;
      }
      negotiated = true;
      startupFailure = null;
      agreement = answer.agreementId;
      update({
        protocol: answer.protocol,
        capabilities: negotiatedCapabilities(answer, offer.capabilities),
        ...(state.problem?.id === "negotiation" ? { problem: null } : {}),
      });
      await hydration;
      if (isDisposed()) return undefined;
      connect(undefined, () => {});
      // A synchronous stream notification may have disposed the client.
      if (isDisposed()) return undefined;
    }
    const scope = conversationScope.signal;
    const id = state.conversationId;
    const result = await Promise.race([
      within(refresh(), STARTUP_STEP_BUDGET_MS),
      startupStopped.then(() => undefined),
    ]);
    if (isDisposed()) return undefined;
    if (scope.aborted) {
      // A conversation switch owns its own read from here on.
      firstReadSettled = true;
      return { kind: "superseded", conversationId: id };
    }
    if (result === budgetExceeded) {
      // A newer read in this scope already loaded or definitively missed.
      if (appliedRead?.scope === scope) return appliedRead.result;
      report({ code: "unavailable", id: "conversation-read" });
      return { kind: "unavailable", conversationId: state.conversationId };
    }
    // A loaded or definitive missing read settles startup through appliedRead;
    // a stopped stream ends it too. Only a transient read is retried.
    if (!result) firstReadSettled = true;
    return result;
  };
  const startup = (): Promise<ConversationReadResult | undefined> => {
    if (startupAttempt) return startupAttempt;
    if (retryTimer !== undefined) {
      timerClock.clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    const attempt = attemptStartup()
      .catch(() => undefined)
      .finally(() => {
        if (startupAttempt === attempt) startupAttempt = undefined;
        if (!awaitingStartup()) retryDelay = STARTUP_RETRY_FIRST_MS;
        scheduleRetry();
      });
    startupAttempt = attempt;
    return attempt;
  };
  const onPlatformChange = (available: boolean) => {
    if (!available || !awaitingStartup() || startupAttempt) return;
    if (startupFailure === "update-required") return;
    if (!readOnline() || !readVisible()) return;
    void startup();
  };
  for (const [callback, subscribe, listener] of [
    [
      "platform.subscribeOnline",
      config.platform.subscribeOnline,
      (online: boolean) => {
        onPlatformChange(online);
        // Regaining connectivity resets the stream's attempt budget.
        if (online) streamOnline();
      },
    ],
    [
      "platform.subscribeVisibility",
      config.platform.subscribeVisibility,
      onPlatformChange,
    ],
  ] as const)
    if (subscribe)
      try {
        platformSubscriptions.push(
          hostCallback(callback, () =>
            subscribe.call(config.platform, listener),
          ),
        );
      } catch {
        // A host that cannot notify keeps the timer fallback.
      }
  onAbort(clientScope.signal, () => {
    if (retryTimer !== undefined) timerClock.clearTimeout(retryTimer);
    retryTimer = undefined;
    for (const unsubscribe of platformSubscriptions) unsubscribe();
    platformSubscriptions = [];
  });
  const ready = Promise.allSettled([startup(), hydration]).then(() => {});
  return client;
}
function isPending(value: unknown): value is PendingSend {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PendingSend).id === "string" &&
    typeof (value as PendingSend).content === "string"
  );
}
function normalizeReplyFailure(
  value: unknown,
): ReplyFailure | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.id !== "string" || !candidate.id) return undefined;
  const reason = hostDetail(candidate.reason);
  const recovery = candidate.recovery as
    Record<string, unknown> | null | undefined;
  const selected: ReplyFailure["recovery"] =
    recovery?.kind === "none"
      ? { kind: "none" }
      : (recovery?.kind === "regenerate" || recovery?.kind === "resend") &&
          typeof recovery.messageId === "string" &&
          recovery.messageId
        ? { kind: recovery.kind, messageId: recovery.messageId }
        : undefined;
  return {
    id: candidate.id,
    ...(typeof candidate.forMessageId === "string" &&
      candidate.forMessageId && { forMessageId: candidate.forMessageId }),
    ...(reason !== undefined && { reason }),
    ...(selected && { recovery: selected }),
  };
}
export { confirmationOf };

export function replyRow(input: ReplyDecisionInput): ReplyState {
  return replyDecision(input).state;
}
function readVersion(message: { versionIndex?: number | null }): number {
  return message.versionIndex ?? 1;
}
export function versionWalk(message: {
  versionIndex?: number | null;
  versionCount?: number | null;
}): {
  index: number;
  count: number;
  previous: number | null;
  next: number | null;
} | null {
  const index = readVersion(message);
  const count = message.versionCount ?? 1;
  if (
    !Number.isInteger(index) ||
    !Number.isInteger(count) ||
    count < 2 ||
    index < 1 ||
    index > count
  )
    return null;
  return {
    index,
    count,
    previous: index > 1 ? index - 1 : null,
    next: index < count ? index + 1 : null,
  };
}

export interface AttachmentPort {
  /**
   * Stores one file and returns the host's id for it. The client calls it
   * once per file, with the message's `clientMessageId`, so the host can
   * store the file once for a message it may receive twice.
   */
  upload(
    data: Uint8Array,
    context: {
      conversationId: string;
      /** The message the file belongs to; the same on every attempt. */
      clientMessageId: string;
      /** The file's place in the message, counting from zero. */
      index: number;
      fileName: string;
      contentType: string;
    },
  ): MaybePromise<{ id: string }>;
  /** The MIME types the host takes; the composer offers these. */
  accept?: readonly string[];
  /** The largest file the host takes, in bytes. */
  maxBytes?: number;
}
