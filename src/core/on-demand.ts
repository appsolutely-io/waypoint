// Client actions that wait on the client or a host first and are never
// needed by ordinary first renders: message versions, flow lists, favourites
// and runs, plan resume and undo retry, and reading a plan again. Loaded
// the first time one is used.
import type { awaitedCallback } from "./host-callback";
import type {
  ClientConfig,
  ClientSnapshot,
  ConversationReadResult,
  ReplyDelivery,
  ReplyInput,
  ReplyOutcome,
  ReplyRecoveryInput,
  WaypointClient,
  WaypointEvent,
} from "./client";
import { asProblem } from "./problem";
import { DEFAULT_FLOW_TABS, flowTabId } from "./flow-tabs";
import { flowValues, jsonData, reviewedText, takeFlow } from "./flows";
import type {
  ExecutionAcceptance,
  Flow,
  PlanRecord,
  Problem,
} from "../protocol/generated";
import type { Scope, ScopeSignal } from "./scope";
import {
  conversationTail,
  rateable,
  related,
  type RecoverHooks,
  type RecoverOutcome,
  type RecoveryRequest,
  type RetainedReplyFailure,
} from "./reply-recovery";
import type { Conversation } from "../protocol/generated";

export function observeReplyFailure(
  memory: Map<string, RetainedReplyFailure>,
  conversation: Conversation,
): void {
  const failure = conversation.replyFailure;
  const tail = conversationTail(conversation.messages);
  if (!failure) {
    for (const [id, record] of memory)
      if (
        failure === null ||
        (tail && related(conversation.messages, record.messageId, tail.id))
      )
        memory.delete(id);
    return;
  }
  const old = memory.get(failure.id);
  const explicitTarget =
    failure.forMessageId ??
    (failure.recovery && failure.recovery.kind !== "none"
      ? failure.recovery.messageId
      : undefined);
  let messageId = explicitTarget ?? (old ? old.messageId : tail?.id);
  const targetIndex = conversation.messages.findIndex(
    (message) => message.id === messageId,
  );
  if (targetIndex >= 0 && conversation.messages[targetIndex]!.role === "user")
    for (
      let index = targetIndex + 1;
      index < conversation.messages.length;
      index++
    ) {
      const message = conversation.messages[index]!;
      if (message.role === "user") break;
      if (message.role === "assistant") messageId = message.id;
    }
  const message = conversation.messages.find((entry) => entry.id === messageId);
  const status = [conversation.replyStatus, message?.status, old?.status].find(
    (status) => status === "failed" || status === "unavailable",
  );
  if (!status) return;
  if (messageId)
    for (const [id, record] of memory)
      if (id !== failure.id && record.messageId === messageId)
        memory.delete(id);
  memory.set(failure.id, {
    failure,
    messageId,
    status,
    retired: old?.retired ?? false,
  });
}

/** What the client lends these actions: its own state and ownership. */
export interface OnDemandContext {
  ready: Promise<unknown>;
  config: ClientConfig;
  client: WaypointClient;
  state(): ClientSnapshot;
  // Negotiated and not disposed.
  live(): boolean;
  disposed(): boolean;
  restricted(): boolean;
  formMode(): boolean;
  // Reports the problem and returns that same object.
  report(problem: Problem): Problem;
  // An id from the host's platform, reported once if the host throws.
  readId(): string;
  // Calls a host callback this module awaits and reports its failure, unless
  // the work it belongs to was cancelled. The client gives it, so this lazy
  // code does not carry the observation itself.
  awaited: typeof awaitedCallback;
  emit(event: WaypointEvent): void;
  refresh(
    conversationId: string,
    selectedMessageId?: string,
    retired?: boolean,
  ): Promise<unknown>;
  stopped(planId: string): boolean;
  // A new version of the message was asked for: a stop of the version
  // before it no longer describes the reply.
  // Called as a new version is asked for; the function it returns once the
  // host has answered.
  versionAsking(messageId: string): () => void;
  refusedPending(planId: string): boolean;
  // A plan shown but not controllable here: nothing is sent for it.
  readOnly(planId: string): boolean;
  adoptedRecord(planId: string): PlanRecord | undefined;
  confirmedDigest(planId: string): string | undefined;
  finishPlanRead(read: Scope): boolean;
  // Reads a plan's record for the scope and shows it unless superseded.
  showPlan(planId: string, scope: ScopeSignal): Promise<void>;
  switchTo(
    id: string,
    owners: readonly ScopeSignal[],
  ): Promise<ConversationReadResult>;
  update(patch: Partial<ClientSnapshot>): void;
  // Whether the user chose a flow tab, which a load then keeps.
  tabSelected(): boolean;
  sendReplyOutcome(
    owner: ScopeSignal | undefined,
    reply: ReplyInput,
    delivered?: (delivery: ReplyDelivery) => void,
    canSend?: () => boolean,
  ): Promise<ReplyOutcome>;
  // Records the digest a confirmation was accepted for.
  confirmed(planId: string, digest: string): void;
  runConfirmed(
    scope: ScopeSignal,
    planId: string,
    digest: string,
    acceptance?: ExecutionAcceptance,
  ): Promise<void> | void;
}
export type OnDemand = ReturnType<typeof createOnDemand>;

const flowLoadCallback = "flowSource.load";

// A run's values with no document to check them against: each own property
// as JSON data, in a copy of the host's own, so an own `toJSON` is one more
// property rather than the whole copy. A value JSON writes nothing for is
// dropped, as in an object; one JSON cannot write is a mistyped value, not
// invalid flow data.
function ownValues(values: Record<string, unknown>): Record<string, unknown> {
  try {
    return Object.fromEntries(
      Object.entries(values).flatMap(([key, value]) => {
        // Never an empty string: JSON writes nothing for it or some text.
        const text = JSON.stringify(value) as string | undefined;
        return text ? [[key, JSON.parse(text)]] : [];
      }),
    ) as Record<string, unknown>;
  } catch {
    throw new Error("Invalid parameter type");
  }
}
export function createOnDemand(context: OnDemandContext) {
  const { config, client, report } = context;
  const versionAttempts = new Map<
    string,
    {
      id: string;
      messageKey: string;
      problem?: Problem;
      active?: (scope: ScopeSignal) => Promise<boolean | Problem>;
    }
  >();
  // One prepared flow document, for the conversation it was prepared in;
  // each preparation supersedes the ones still loading.
  let prepared:
    | { id: string; document: Flow; text: string; scope: ScopeSignal }
    | undefined;
  let preparation = 0;
  const feedbackAttempts = new Map<string, Promise<boolean>>();
  const replyReplay = new Map<string, { id: string }>();
  const retireVersions = (messageKey: string) => {
    for (const [key, attempt] of versionAttempts)
      if (attempt.messageKey === messageKey && !attempt.active)
        versionAttempts.delete(key);
  };
  // A document runs as the selected request only when it is that request's
  // own, or one the host declares an alias of it.
  const checkIdentity = (id: string, document: Flow) => {
    if (
      document.id !== id &&
      config.flowSource?.isAlias?.(id, document.id) !== true
    )
      throw { code: "refused", id: "flow-identity" } satisfies Problem;
  };
  return {
    dispose() {
      replyReplay.clear();
      versionAttempts.clear();
      feedbackAttempts.clear();
      prepared = undefined;
    },
    async recover(
      scope: ScopeSignal,
      request: RecoveryRequest,
      offered: () => RecoveryRequest | undefined,
      version: string | number,
      hooks?: RecoverHooks,
    ): Promise<RecoverOutcome> {
      await context.ready;
      if (!context.live() || context.formMode() || scope.aborted)
        return "not-sent";
      const state = context.state();
      const current = () => {
        const now = offered();
        return (
          context.live() &&
          !scope.aborted &&
          !context.formMode() &&
          !context.state().conversationUnavailable &&
          now?.kind === request.kind &&
          now.messageId === request.messageId &&
          now.episode === request.episode
        );
      };
      if (!current()) return "not-sent";
      const key = JSON.stringify([
        state.conversationId,
        request.episode,
        request.kind,
        request.messageId,
        version,
      ]);
      const replay = { id: replyReplay.get(key)?.id ?? context.readId() };
      const clientReplyId = replay.id;
      const retireReplay = () => {
        if (replyReplay.get(key) === replay) replyReplay.delete(key);
      };
      const input: ReplyRecoveryInput = {
        conversationId: state.conversationId,
        messageId: request.messageId,
        clientReplyId,
        kind: request.kind,
        signal: scope,
      };
      const asked =
        request.kind === "regenerate"
          ? context.versionAsking(request.messageId)
          : undefined;
      context.emit({
        type: "reply",
        conversationId: input.conversationId,
        replyId: clientReplyId,
      });
      hooks?.onDispatch?.();
      if (!current()) return "not-sent";
      // Only a request that is really sent takes the id over.
      replyReplay.set(key, replay);
      const replies =
        request.episode !== undefined ? config.replies : undefined;
      try {
        const result = await context.awaited(
          replies ? "replies.recover" : "versions.regenerate",
          () =>
            replies
              ? replies.recover(input)
              : config.versions!.regenerate(input),
          () => scope.aborted,
        );
        if (result && result.accepted === false) {
          retireReplay();
          if (scope.aborted) return "not-sent";
          report(asProblem(result.problem, clientReplyId));
          return "refused";
        }
        if (request.kind === "regenerate")
          retireVersions(
            JSON.stringify([input.conversationId, input.messageId]),
          );
        if (request.episode === undefined) retireReplay();
        const retired = scope.aborted;
        if (!retired) {
          hooks?.onAccepted?.();
          asked?.();
        }
        await context.refresh(input.conversationId, undefined, scope.aborted);
        // Without a readable conversation the end of the episode is unknown.
        const shown = context.state().conversation;
        if (
          !scope.aborted &&
          shown &&
          shown.replyFailure?.id !== request.episode
        )
          retireReplay();
        return retired ? "not-sent" : "accepted";
      } catch (error) {
        if (scope.aborted) return "not-sent";
        report(asProblem(error, clientReplyId));
        return "error";
      }
    },
    // Rates a finished reply, once per identical rating in flight.
    async feedback(
      scope: ScopeSignal,
      messageId: string,
      rating: "positive" | "negative",
      target: { versionIndex?: number; content: string } | undefined,
    ): Promise<boolean> {
      await context.ready;
      if (!context.live() || scope.aborted || !config.feedback) return false;
      const state = context.client.getSnapshot();
      const message = state.conversation?.messages.find(
        (message) => message.id === messageId,
      );
      if (
        !rateable(message) ||
        !target ||
        message?.versionIndex !== target.versionIndex ||
        (target.versionIndex === undefined &&
          message?.content !== target.content)
      ) {
        report({ code: "refused", id: "message-feedback" });
        return false;
      }
      const key = JSON.stringify([
        state.conversationId,
        messageId,
        target.versionIndex ?? target.content,
        rating,
      ]);
      const active = feedbackAttempts.get(key);
      if (active) return active;
      const input = {
        conversationId: state.conversationId,
        messageId,
        clientReplyId: context.readId(),
        rating,
        ...(target.versionIndex !== undefined && {
          versionIndex: target.versionIndex,
        }),
      };
      const attempt = (async () => {
        try {
          await context.awaited(
            "feedback.send",
            () => config.feedback!.send(input),
            () => scope.aborted,
          );
          return true;
        } catch (error) {
          if (!scope.aborted) report(asProblem(error, input.clientReplyId));
          return false;
        }
      })().finally(() => {
        feedbackAttempts.delete(key);
      });
      feedbackAttempts.set(key, attempt);
      return attempt;
    },
    // Asks the host to stop writing a reply, which the client marks stopped
    // as it hands the request to the transport. The reply id is that
    // version's stop, so a repeat of it is a replay and the stop of a later
    // version is a new request. Naming the version keeps a stop that arrives
    // late off the version after it.
    async stopReply(
      scope: ScopeSignal,
      messageId: string,
      clientReplyId: string,
      versionIndex: number | undefined,
    ) {
      await context.sendReplyOutcome(scope, {
        kind: "stop",
        clientReplyId,
        messageId,
        ...(versionIndex !== undefined && { versionIndex }),
      });
    },
    // Edits or selects a message version. An identical request in flight is
    // joined before any check. A form-fill conversation refuses both; the
    // client sends no regenerate from one here. Elsewhere a regenerate reaches
    // here only when the client found no way to ask for it again, and is
    // refused. Resolves with whether the host accepted it, or with the problem
    // reported for it.
    async version(
      scope: ScopeSignal,
      operation: "edit" | "select" | "regenerate",
      messageId: string,
      content?: string,
      index?: number,
    ): Promise<boolean | Problem> {
      await context.ready;
      if (!context.live() || scope.aborted) return false;
      const state = client.getSnapshot();
      const key = JSON.stringify([
        state.conversationId,
        operation,
        messageId,
        content,
        index,
      ]);
      const previous = versionAttempts.get(key);
      if (previous?.active) return previous.active(scope);
      const message = state.conversation?.messages.find(
        (message) => message.id === messageId,
      );
      if (
        operation === "regenerate" ||
        context.formMode() ||
        !config.versions ||
        !message ||
        (operation === "edit"
          ? message.role !== "user"
          : message.role === "notice" ||
            !Number.isInteger(index) ||
            index! < 1 ||
            index! > (message.versionCount ?? 1))
      ) {
        return report({ code: "refused", id: "message-version" });
      }
      const messageKey = JSON.stringify([state.conversationId, messageId]);
      const attempt: NonNullable<typeof previous> = previous ?? {
        id: context.readId(),
        messageKey,
      };
      versionAttempts.set(key, attempt);
      const input = {
        conversationId: state.conversationId,
        messageId,
        clientReplyId: attempt.id,
        signal: scope,
      };
      let participant = scope;
      const done = (async (): Promise<
        boolean | { recipient: ScopeSignal; problem: Problem }
      > => {
        context.emit({
          type: "reply",
          conversationId: input.conversationId,
          replyId: attempt.id,
        });
        if (scope.aborted || !context.live()) return false;
        const editing = operation === "edit";
        let accepted = false;
        try {
          await context.awaited(
            editing ? "versions.edit" : "versions.select",
            () =>
              editing
                ? config.versions!.edit({ ...input, content: content ?? "" })
                : config.versions!.select({ ...input, index: index! }),
            () => participant.aborted,
          );
          accepted = true;
          delete attempt.active;
          retireVersions(messageKey);
          if (
            editing &&
            !scope.aborted &&
            context.state().problem === attempt.problem
          )
            context.update({ problem: null });
          await context.refresh(
            input.conversationId,
            editing ? undefined : messageId,
            scope.aborted,
          );
        } catch (error) {
          const recipient = participant;
          if (!accepted && !recipient.aborted) {
            const problem = (attempt.problem = asProblem(error, attempt.id));
            report(problem);
            return { recipient, problem };
          }
        }
        return accepted;
      })().finally(() => {
        delete attempt.active;
      });
      attempt.active = async (joined) => {
        participant = joined;
        const result = await done;
        return typeof result === "boolean"
          ? result
          : result.recipient === joined && result.problem;
      };
      return attempt.active(scope);
    },
    // Sends a confirmation pressed in the chat and, when it is accepted and
    // nothing stopped or superseded it on the way, starts the run.
    async confirm(input: {
      scope: ScopeSignal;
      planId: string;
      token: string;
      digest?: string;
      replyId: string;
      current(): boolean;
      canSend(): boolean;
      // The plan turned read-only since the press.
      stale(): boolean;
      refused(acceptance?: ExecutionAcceptance): boolean;
    }): Promise<void> {
      const { scope, planId, token, digest } = input;
      await context.ready;
      if (!context.live() || scope.aborted || context.restricted()) return;
      if (input.stale()) {
        report({ code: "refused", id: planId });
        return;
      }
      let acceptance: ExecutionAcceptance | undefined;
      const outcome = await context.sendReplyOutcome(
        scope,
        {
          kind: "confirm",
          clientReplyId: input.replyId,
          planId,
          confirmationToken: token,
          ...(digest && { digest }),
        },
        (delivery) => {
          if (delivery?.acceptance?.planId === planId)
            acceptance = delivery.acceptance;
        },
        input.canSend,
      );
      if (scope.aborted || context.disposed()) return;
      if (!outcome.accepted) {
        // A reply observer can report the same ID before the press is sent.
        if (
          !input.current() &&
          (!outcome.problem || context.state().problem?.id !== input.replyId)
        )
          return;
        context.update({
          confirmationRefusal: { token, problemId: input.replyId },
        });
        return;
      }
      if (!input.current()) return;
      if (input.refused(acceptance)) {
        if (!input.stale()) report({ code: "in-doubt", id: input.replyId });
        return;
      }
      if (!digest || context.stopped(planId)) return;
      context.confirmed(planId, digest);
      const problem = context.state().problem;
      if (problem?.code === "plan-changed" && problem.id === planId)
        context.update({ problem: null });
      await context.runConfirmed(scope, planId, digest, acceptance);
    },
    async resumePlan(scope: ScopeSignal): Promise<void> {
      await context.ready;
      if (context.restricted()) return;
      const plan = context.state().plan;
      if (!context.live() || scope.aborted || !plan || !config.plans?.resume)
        return;
      if (context.stopped(plan.id)) {
        report({ code: "stopped", id: plan.id });
        return;
      }
      if (context.refusedPending(plan.id)) return;
      if (context.readOnly(plan.id)) {
        report({ code: "refused", id: plan.id });
        return;
      }
      try {
        const record = await context.awaited(
          "plans.resume",
          () => config.plans!.resume!(plan.id),
          () => scope.aborted || context.disposed(),
        );
        if (scope.aborted || context.disposed()) return;
        if (record.id !== plan.id) {
          client.setPlan(
            record.plan.kind === "immediate" && record.plan.stage === "final"
              ? { ...record, state: "awaiting-confirmation" }
              : record,
          );
          report({ code: "plan-changed", id: record.id });
          return;
        }
        if (record.plan.kind === "timed") {
          client.setPlan(record);
          return;
        }
        if (record.plan.stage !== "final") {
          client.setPlan(record);
          report({ code: "invalid-plan", id: record.id });
          return;
        }
        // Completion clears the confirmation while Resume may still be in flight.
        const adopted = context.adoptedRecord(plan.id);
        if (
          (adopted?.state === "completed" || adopted?.state === "undone") &&
          record.recovery?.executionId &&
          adopted.recovery?.executionId === record.recovery.executionId
        ) {
          if (!context.readOnly(plan.id)) client.setPlan(record);
          return;
        }
        const digest = context.confirmedDigest(plan.id);
        if (!digest || record.plan.digest !== digest) {
          client.setPlan({ ...record, state: "awaiting-confirmation" });
          report({ code: "plan-changed", id: record.id });
          return;
        }
        client.setPlan(record);
        await client.runPlan(record.id, digest);
      } catch (error) {
        if (!scope.aborted && !context.disposed())
          report(asProblem(error, plan.id));
      }
    },
    // Retries an undo for the plan and conversation of its press only; the
    // caller releases the read on every outcome.
    async retryUndo(
      scope: ScopeSignal,
      read: Scope,
      planId: string | undefined,
    ): Promise<void> {
      await context.ready;
      if (
        context.restricted() ||
        !context.live() ||
        scope.aborted ||
        read.signal.aborted ||
        !planId ||
        context.state().plan?.id !== planId ||
        !config.plans?.retryUndo
      )
        return;
      if (context.readOnly(planId)) {
        report({ code: "refused", id: planId });
        return;
      }
      const record = await context.awaited(
        "plans.retryUndo",
        () => config.plans!.retryUndo!(planId),
        () => read.signal.aborted,
      );
      if (context.finishPlanRead(read) && !scope.aborted)
        client.setPlan(record);
    },
    // Runs a flow under the run scope its press created: a newer run,
    // dispose or leaving its conversation retires it before it dispatches
    // or navigates.
    async runFlow(
      run: Scope,
      origin: ScopeSignal,
      id: string,
      values: Record<string, unknown>,
      options: { runId?: string; reviewed?: Flow } = {},
    ): Promise<string | void> {
      const live = () => !run.signal.aborted && !origin.aborted;
      await context.ready;
      // The client's entry check and this one are not the same moment: the
      // action module is loaded, and ready is awaited, in between. A read can
      // report the conversation missing in that window, and the document must
      // not be asked for then.
      if (
        context.restricted() ||
        context.state().conversationUnavailable ||
        !live()
      )
        return;
      const runId = options.runId ?? context.readId();
      const kept = prepared?.id === id && !prepared.scope.aborted;
      let loaded;
      try {
        // A kept document is not loaded again.
        if (!kept)
          loaded = await context.awaited(
            flowLoadCallback,
            () => config.flowSource?.load?.(id),
            () => !live(),
          );
      } catch (error) {
        // A superseded run's failure is no one's to show.
        if (!live()) return;
        throw error;
      }
      if (!live()) return;
      // The conversation may have turned unavailable while the document loaded.
      if (context.state().conversationUnavailable) return;
      // With a loader every run has a document, even when it loaded nothing.
      const taken = kept
        ? prepared!
        : config.flowSource?.load
          ? takeFlow(loaded, config.flowOperations ?? [])
          : undefined;
      const document = taken?.document;
      // Checked before the host is called; a refusal keeps the prepared
      // document. Without a loader the host owns all of this, the review
      // included.
      if (document) checkIdentity(id, document);
      if (
        taken &&
        options.reviewed &&
        reviewedText(options.reviewed) !== taken.text
      )
        throw { code: "refused", id: "flow-changed" } satisfies Problem;
      // The caller's values are read once, here; the host gets the checked
      // ones in its own copy. Checked values bind to the document, so
      // binding them again would find nothing new.
      const sent = document
        ? { ...flowValues(document, values) }
        : ownValues(values);
      let result;
      try {
        // The host gets its own copy, so the kept document and what the user
        // reviewed stay as they were; a document is taken as JSON data when
        // loaded, so the JSON copy is exact. A failure to copy is the core's
        // own, not a host callback's: it is made here, outside the reported
        // call, and ends a superseded run like any other failure.
        const copy = document && (jsonData(document) as Flow);
        result = await context.awaited(
          "flowSource.run",
          () => config.flowSource?.run(id, sent, copy, { runId }),
          () => !live(),
        );
      } catch (error) {
        // A superseded run's failure is no one's to show.
        if (!live()) return;
        throw error;
      }
      // A current run that went through uses up its prepared document; a
      // failed one keeps it for its Retry, and a superseded one leaves it to
      // the run that superseded it.
      if (kept && live() && prepared?.document === document)
        prepared = undefined;
      if (!result || !live()) return;
      const switched = await context.switchTo(result.conversationId, [
        run.signal,
        origin,
      ]);
      // The flow's own navigation retired its origin; from here the switch
      // it made must still be current and the run not superseded.
      if (
        run.signal.aborted ||
        switched.kind === "superseded" ||
        context.state().conversationId !== result.conversationId
      )
        return;
      run.end();
      if (result.plan) client.setPlan(result.plan);
      // Opened only once its authoritative read loaded it and it is shown.
      if (
        switched.kind === "loaded" &&
        context.state().conversation?.id === result.conversationId
      )
        return result.conversationId;
    },
    // Loads and validates a flow's document and keeps it for the next run
    // of that flow in this conversation; without an id, forgets it.
    async prepareFlow(scope: ScopeSignal, id?: string): Promise<Flow | void> {
      prepared = undefined;
      const ticket = ++preparation;
      const load = config.flowSource?.load;
      if (!id || !load) return;
      await context.ready;
      const taken = takeFlow(
        await context.awaited(
          flowLoadCallback,
          () => load(id),
          () => scope.aborted || ticket !== preparation,
        ),
        config.flowOperations ?? [],
      );
      // A document for a conversation no longer shown, or one a later
      // preparation (or forgetting) superseded, is kept by no one.
      if (scope.aborted || ticket !== preparation)
        throw { code: "refused", id: "flow-prepare" } satisfies Problem;
      checkIdentity(id, taken.document);
      prepared = { id, ...taken, scope };
      // The caller gets its own copy; the kept document stays the client's.
      return jsonData(taken.document) as Flow;
    },
    // Lists every flow tab under the load scope its call created; a newer
    // load supersedes it, and only the latest one sets the lists and
    // their status.
    async loadFlows(load: Scope): Promise<void> {
      const flows: ClientSnapshot["flows"] = {};
      const tabs = config.tabs ?? DEFAULT_FLOW_TABS;
      try {
        for (const tab of tabs) {
          if (load.signal.aborted) return;
          flows[flowTabId(tab)] = await context.awaited(
            "flowSource.list",
            () => config.flowSource!.list(tab),
            () => load.signal.aborted,
          );
        }
      } catch (error) {
        if (load.signal.aborted) return;
        context.update({ flowsLoad: "failed" });
        throw error;
      }
      if (load.signal.aborted) return;
      load.end();
      const first = tabs.find((tab) => flows[flowTabId(tab)]?.length);
      context.update({
        flows,
        flowsLoad: "done",
        ...(!context.tabSelected() && first
          ? { flowTab: flowTabId(first) }
          : {}),
      });
    },
    async setFavourite(id: string, favourite: boolean): Promise<void> {
      await context.awaited(
        "flowSource.setFavourite",
        () => config.flowSource?.setFavourite(id, favourite),
        context.disposed,
      );
      // A failed reload is the lists' own failure, reported by their status
      // with the lists' Retry; the favourite itself was written.
      await client.loadFlows().catch(() => {});
    },
    // Reads the plan's record from the host again and shows its facts.
    async readPlan(scope: ScopeSignal, planId?: string): Promise<void> {
      await context.ready;
      if (
        !planId ||
        !config.plans ||
        !context.live() ||
        context.restricted() ||
        scope.aborted
      )
        return;
      await context.showPlan(planId, scope);
    },
  };
}
