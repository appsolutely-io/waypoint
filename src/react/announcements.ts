// History stays silent; a reply still being written on load has an outcome
// during this visit. Batches use the current transcript at delivery.
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { WaypointClient } from "../core/client";
import { useOwnedState, useOwnedValue } from "./headless";
import { clientLoadedWriters, clientVisit } from "../core/client-visit";
import { onAbort } from "../core/scope";
import type { Conversation, Message } from "../protocol/generated";
import type { FormatMessage } from "./i18n";

/** How long the first pending announcement waits for others, in ms. */
export const ANNOUNCEMENT_BATCH_MS = 1000;
type Stage = "arrived" | "completed" | "failed";
// Isolates an excerpt's direction inside the announced text.
const isolate = (text: string) => `⁨${text}⁩`;
const frames = () => typeof requestAnimationFrame === "function";
const nextFrame = (
  callback: () => void,
): number | ReturnType<typeof setTimeout> =>
  frames() ? requestAnimationFrame(callback) : setTimeout(callback, 16);
const cancelFrame = (handle: number | ReturnType<typeof setTimeout>) => {
  if (frames()) cancelAnimationFrame(handle as number);
  else clearTimeout(handle as ReturnType<typeof setTimeout>);
};

/** The stage a message is at for announcing; none while it is written. */
export function stageOf(message: Message): Stage | undefined {
  if (message.role !== "assistant") return undefined;
  const status = (message as { status?: string }).status;
  if (status === undefined || status === null) return "arrived";
  if (status === "completed") return "completed";
  if (status === "failed" || status === "unavailable") return "failed";
  return undefined;
}

interface AnnouncementInput {
  conversation: Conversation | null;
  excerptOf: (message: Message) => string | undefined;
  t: FormatMessage;
  failures?: ReadonlyMap<string, string>;
  region?: { current: Element | null };
  hostOwnsOutcomes: boolean;
}
export function createAnnouncementState() {
  return {
    identity: undefined as string | object | undefined,
    baselineFor: undefined as string | undefined,
    baseline: new Set<string>(),
    announced: new Map<string, Set<Stage>>(),
    failureText: new Map<string, string>(),
    // Replies seen being written: their stream's end says them, and one
    // that ends with no status is not a new arrival.
    writing: new Set<string>(),
    held: undefined as MutationObserver | undefined,
    pending: new Map<string, Stage>(),
    draftSwitch: false,
    batchFor: undefined as string | undefined,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    frame: undefined as number | ReturnType<typeof setTimeout> | undefined,
    // Each newly shown conversation (a switch, also back to an earlier
    // one) starts a new showing; a batch belongs to the showing it began in.
    showing: 0,
    batchShowing: 0,
    latest: undefined as AnnouncementInput | undefined,
    publish: undefined as ((text: string) => void) | undefined,
  };
}
export type AnnouncementState = ReturnType<typeof createAnnouncementState>;
export const createAnnouncementStates = () => ({
  records: new Set<AnnouncementState>(),
  concurrentAnonymous: false,
});
export const AnnouncementContext = createContext<ReturnType<
  typeof createAnnouncementStates
> | null>(null);
export function stopAnnouncements(states: Set<AnnouncementState>): void {
  for (const state of states) {
    clearTimeout(state.timer);
    state.timer = undefined;
    if (state.frame !== undefined) cancelFrame(state.frame);
    state.frame = undefined;
    state.held?.disconnect();
    state.held = undefined;
  }
}

/** The text the live region shows; a new emission empties it for a frame. */
export function useAnnouncements(
  // The client the conversation belongs to: the baseline is per client
  // and conversation, so a replaced client starts over.
  client: object,
  conversation: Conversation | null,
  excerptOf: (message: Message) => string | undefined,
  t: FormatMessage,
  // The live region: while a modal drawer makes it inert, what is due waits.
  region?: { current: Element | null },
  failures?: ReadonlyMap<string, string>,
  instanceKey?: string,
  chatClient: object & Partial<Pick<WaypointClient, "getSnapshot">> = client,
  hostOwnsOutcomes = false,
): string {
  const owner = useMemo(() => ({}), [client, instanceKey, chatClient]);
  const [text, setText] = useOwnedState(owner, "");
  const registry = useContext(AnnouncementContext)!;
  const states = registry.records;
  const identity = instanceKey ?? chatClient;
  const attachment = useOwnedValue(owner, () => ({
    current: createAnnouncementState(),
  }));
  let state = attachment.current;
  state.latest = {
    conversation,
    excerptOf,
    t,
    failures,
    region,
    hostOwnsOutcomes,
  };
  const visit = clientVisit(chatClient);
  const active = () => !visit?.aborted && clientVisit(chatClient) === visit;
  const committed = useRef(chatClient);
  useLayoutEffect(() => {
    const previous = committed.current;
    committed.current = chatClient;
    if (
      previous !== chatClient &&
      !clientVisit(previous)?.aborted &&
      previous.getSnapshot?.().draft.trim()
    )
      state.draftSwitch = true;
  }, [chatClient]);
  useEffect(() => {
    if (!visit) return;
    return onAbort(visit, () => {
      const current = attachment.current;
      stopAnnouncements(new Set([current]));
      current.pending.clear();
      current.showing++;
    });
  }, [visit, attachment]);

  const eligible = (id: string, stage: Stage) => {
    const failure = state.latest!.failures?.get(id);
    if (stage === "failed" && failure !== undefined)
      return state.failureText.get(id) !== failure;
    const said = state.announced.get(id);
    const terminal = !!said && (said.has("completed") || said.has("failed"));
    return stage === "arrived"
      ? !terminal && !said?.has("arrived") && !state.writing.has(id)
      : !terminal;
  };
  // The batch is due: the region is emptied now, and what it says is
  // decided at the frame that says it, from the transcript shown then.
  const emit = () => {
    state.timer = undefined;
    if (!state.publish || !active()) return;
    const pending = [...state.pending];
    const batchFor = state.batchFor;
    const batchShowing = state.draftSwitch ? state.showing : state.batchShowing;
    if (state.frame !== undefined) cancelFrame(state.frame);
    state.publish("");
    state.frame = nextFrame(() => {
      state.frame = undefined;
      if (!state.publish || !active()) return;
      if (batchShowing !== state.showing) return;
      for (const [id, stage] of pending)
        if (state.pending.get(id) === stage) state.pending.delete(id);
      deliver(pending, batchFor);
      if (state.pending.size && !state.held && state.timer === undefined)
        state.timer = setTimeout(emit, ANNOUNCEMENT_BATCH_MS);
    });
  };
  const deliver = (pending: [string, Stage][], batchFor?: string) => {
    if (!active()) return;
    const element = state.latest!.region?.current;
    if (element?.closest("[inert]")) {
      // Said once the region is live again, from the transcript shown then.
      for (const [id, stage] of pending) state.pending.set(id, stage);
      state.held ??= new MutationObserver(() => {
        if (element.closest("[inert]")) return;
        state.held?.disconnect();
        state.held = undefined;
        emit();
      });
      state.held.observe(element.ownerDocument.documentElement, {
        attributes: true,
        attributeFilter: ["inert"],
        subtree: true,
      });
      return;
    }
    const {
      conversation: shown,
      excerptOf: excerptFor,
      t: format,
      hostOwnsOutcomes: hostOwned,
    } = state.latest!;
    const notice = state.draftSwitch ? format("chat.draftLeftBehind") : "";
    const say = (text = ""): void => {
      state.draftSwitch = false;
      const assistant = hostOwned ? "" : text;
      if (notice || assistant)
        state.publish?.([notice, assistant].filter(Boolean).join(" "));
    };
    if (!shown || shown.id !== batchFor) return say();
    const byId = new Map(
      shown.messages.map((message) => [message.id, message]),
    );
    const entries = pending.flatMap(([id]) => {
      const message = byId.get(id);
      const stage =
        message &&
        (state.latest!.failures?.has(id) ? "failed" : stageOf(message));
      return message && stage && eligible(id, stage)
        ? [{ id, stage, message }]
        : [];
    });
    if (!entries.length) return say();
    // Transcript order, so "latest" is the newest of them.
    const order = new Map(
      shown.messages.map((message, at) => [message.id, at]),
    );
    entries.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    const count = entries.length;
    const failed = entries.filter((entry) => entry.stage === "failed").length;
    const completed = entries.filter((entry) => entry.stage === "completed");
    const excerptFrom = (message: Message) => {
      const value = excerptFor(message);
      return value === undefined ? undefined : isolate(value);
    };
    let said: string;
    if (count === 1) {
      const [entry] = entries;
      const excerpt =
        entry!.stage === "completed" ? excerptFrom(entry!.message) : undefined;
      said =
        entry!.stage === "failed"
          ? (state.latest!.failures?.get(entry!.id) ??
            format("chat.arrivalFailed"))
          : excerpt !== undefined
            ? format("chat.arrivalExcerpt", { excerpt })
            : format("chat.arrival");
    } else if (completed.length === count) {
      const excerpt = excerptFrom(completed.at(-1)!.message);
      said =
        excerpt !== undefined
          ? format("chat.arrivalMany", { count, excerpt })
          : format("chat.arrivalManyPlain", { count });
    } else if (failed === count)
      said = format("chat.arrivalAllFailed", { count });
    else if (failed) said = format("chat.arrivalManyFailed", { count, failed });
    else said = format("chat.arrivalManyPlain", { count });
    if (count > 1) {
      const reasons = entries.flatMap((entry) => {
        const reason = state.latest!.failures?.get(entry.id);
        return reason === undefined ? [] : [reason];
      });
      if (reasons.length) said = [said, ...reasons].join(" ");
    }
    for (const entry of entries) {
      const reason = state.latest!.failures?.get(entry.id);
      if (reason !== undefined) state.failureText.set(entry.id, reason);
      const stages = state.announced.get(entry.id) ?? new Set<Stage>();
      stages.add(entry.stage);
      state.announced.set(entry.id, stages);
    }
    // Emptied a frame before, so the same text twice is two changes.
    say(said);
  };

  useEffect(() => {
    // Colliding keys keep independent regions, but only a unique logical
    // identity can transfer history across a remount.
    const active = [...states].filter((entry) => entry.publish);
    if (
      instanceKey === undefined &&
      active.some((entry) => typeof entry.identity !== "string")
    )
      registry.concurrentAnonymous = true;
    const claimed = active.some((entry) => entry.identity === identity);
    const owned =
      claimed || (instanceKey === undefined && registry.concurrentAnonymous)
        ? owner
        : identity;
    const previous = [...states].find(
      (entry) => entry.identity === owned && !entry.publish,
    );
    if (previous) state = attachment.current = previous;
    state.identity = owned;
    states.add(state);
    state.latest = {
      conversation,
      excerptOf,
      t,
      failures,
      region,
      hostOwnsOutcomes,
    };
    state.publish = setText;
    return () => {
      if (state.publish === setText) state.publish = undefined;
      state.held?.disconnect();
      state.held = undefined;
      if (owned === owner) {
        stopAnnouncements(new Set([state]));
        state.latest = undefined;
        states.delete(state);
      }
    };
  }, [registry, states, attachment, setText, identity, owner, instanceKey]);
  useEffect(() => {
    if (!active()) return;
    if (!conversation) {
      // A switch or a held read: the next shown read sets a new baseline.
      state.baselineFor = undefined;
      return;
    }
    if (state.baselineFor !== conversation.id) {
      state.baselineFor = conversation.id;
      state.showing++;
      state.writing = new Set(
        conversation.messages
          .filter(
            (message) =>
              message.role === "assistant" && message.status === "writing",
          )
          .map((message) => message.id),
      );
      const loaded = clientLoadedWriters(chatClient);
      state.baseline = new Set(
        conversation.messages
          .filter(
            (message) =>
              !state.writing.has(message.id) || !loaded?.has(message.id),
          )
          .map((message) => message.id),
      );
      state.announced.clear();
      state.failureText = new Map(failures);
      state.pending.clear();
      clearTimeout(state.timer);
      state.timer = undefined;
      if (state.frame !== undefined) cancelFrame(state.frame);
      state.frame = undefined;
      return;
    }
    for (const message of conversation.messages) {
      if (state.baseline.has(message.id) && !failures?.has(message.id))
        continue;
      if ((message as { status?: string }).status === "writing")
        state.writing.add(message.id);
      const stage = failures?.has(message.id) ? "failed" : stageOf(message);
      if (!stage || !eligible(message.id, stage)) continue;
      if (!state.pending.size) {
        state.batchFor = conversation.id;
        state.batchShowing = state.showing;
      }
      state.pending.set(message.id, stage);
    }
    if (
      state.pending.size &&
      state.timer === undefined &&
      state.frame === undefined
    )
      state.timer = setTimeout(emit, ANNOUNCEMENT_BATCH_MS);
  }, [client, conversation, failures, owner]);
  useEffect(() => {
    if (
      state.draftSwitch &&
      state.timer === undefined &&
      state.frame === undefined
    )
      emit();
  }, [owner, conversation]);
  return text;
}

/**
 * `value` while `region` is live; while a modal drawer makes it inert, the
 * value it last showed, so the latest one is said once it is live again.
 */
export function useHeldWhileInert<T>(
  value: T,
  region: { current: Element | null },
  owner: object = region,
): T {
  const [inert, setInert] = useOwnedState(owner, false);
  const kept = useOwnedValue(owner, () => ({ current: value }));
  useEffect(() => {
    const element = region.current;
    if (!element || typeof MutationObserver !== "function") return;
    const check = () => setInert(!!element.closest("[inert]"));
    check();
    const watch = new MutationObserver(check);
    watch.observe(element.ownerDocument.documentElement, {
      attributes: true,
      attributeFilter: ["inert"],
      subtree: true,
    });
    return () => watch.disconnect();
  }, [region, setInert]);
  if (!inert) kept.current = value;
  return kept.current;
}
