import type { ClientSnapshot } from "./client";
import type { Conversation, Message } from "../protocol/generated";
import type { replyDecision, ReplyDecisionInput } from "./reply-state";
import type { conversationTail } from "./reply-recovery";
import type { normalizeSteps, ReplySteps } from "./reply-steps";
import type { supportsReplySteps } from "../protocol/version";

interface DisplayStop {
  replyId: string;
  content: string;
  version: number | undefined;
}
interface HeldMessage {
  message: Message;
  read: number;
  stop?: DisplayStop;
  stopContent?: string;
  at?: number;
  until?: number;
}
interface DisplayContext {
  stopped: ReadonlyMap<string, DisplayStop>;
  withStops(message: Message, content?: string): Message;
  steps: ReplySteps;
  replyDecision: typeof replyDecision;
  conversationTail: typeof conversationTail;
  normalizeSteps: typeof normalizeSteps;
  supportsReplySteps: typeof supportsReplySteps;
}

export function createVersionDisplay(
  readState: () => ClientSnapshot,
  versionOf: (message: Message) => number | undefined,
  context: DisplayContext,
) {
  const {
    replyDecision,
    conversationTail,
    normalizeSteps,
    supportsReplySteps,
  } = context;
  const messages = new Map<string, HeldMessage>();
  let cache:
    | { source: ClientSnapshot; snapshot: ClientSnapshot; at?: number }
    | undefined;
  const project = (message: Message): Message => {
    const held = messages.get(message.id);
    if (!held) return message;
    return held.stop && context.stopped.get(message.id) === held.stop
      ? context.withStops(held.message, held.stopContent)
      : held.message;
  };
  const snapshot = (
    state: ClientSnapshot,
    input?: ReplyDecisionInput,
  ): ClientSnapshot => {
    if (!messages.size || !state.conversation) return state;
    if (cache?.source === state && !input) return cache.snapshot;
    const conversation = {
      ...state.conversation,
      messages: state.conversation.messages.map(project),
    };
    const tail = conversationTail(conversation.messages);
    const held = tail && messages.get(tail.id);
    if (held && held.at === undefined) held.at = input?.now;
    const decision =
      input &&
      replyDecision({
        ...input,
        conversation,
        messages: conversation.messages,
        version: tail?.versionIndex,
        activityAt: held?.at,
        heldUntil: held?.until,
      });
    const result: ClientSnapshot = {
      ...state,
      conversation,
      toolSteps: context.steps.display(
        conversation.messages,
        state.history?.outline,
      ),
      ...(decision && {
        replyState: decision.state,
        replyPresentation: decision.presentation,
        replyBusy: decision.busy,
      }),
    };
    cache = { source: state, snapshot: result, at: decision?.at };
    return result;
  };
  return {
    holding: (id: string): boolean => messages.has(id),
    message: project,
    version(message: Message): number | undefined {
      return (
        messages.get(message.id)?.message.versionIndex ?? versionOf(message)
      );
    },
    stoppable(message: Message | undefined): Message | undefined {
      if (!message) return undefined;
      const shown = project(message);
      return shown.status === "writing" ? shown : undefined;
    },
    press: (id: string): HeldMessage | undefined => messages.get(id),
    froze: (id: string, stop: DisplayStop): boolean =>
      messages.get(id)?.stop === stop,
    handoff(owner: HeldMessage | undefined, stop: DisplayStop): void {
      if (owner && messages.get(owner.message.id) === owner) {
        owner.stop = stop;
        owner.stopContent = owner.message.content;
      }
    },
    // Ends one press's freeze of the display; the live reply may stay frozen.
    release(id: string, stop: DisplayStop): void {
      const held = messages.get(id);
      if (held?.stop !== stop) return;
      held.stop = undefined;
      held.stopContent = undefined;
      cache = undefined;
    },
    wait(until: number): boolean {
      const tail = conversationTail(readState().conversation?.messages ?? []);
      const held = tail && messages.get(tail.id);
      if (!held) return false;
      held.until = until;
      cache = undefined;
      return true;
    },
    adopt(
      conversation: Conversation,
      token: number,
      tokens?: ReadonlyMap<string, number>,
      selectedMessageIds?: ReadonlySet<string>,
    ): Conversation {
      if (!messages.size && !selectedMessageIds?.size) return conversation;
      cache = undefined;
      for (const id of messages.keys())
        if (!conversation.messages.some((message) => message.id === id))
          messages.delete(id);
      let changed = false;
      const next = conversation.messages.map((message) => {
        const held = messages.get(message.id);
        const selected =
          selectedMessageIds?.has(message.id) &&
          (!tokens || tokens.get(message.id) === token);
        const live = readState().conversation?.messages.find(
          (entry) => entry.id === message.id,
        );
        if (
          (held || selected) &&
          live &&
          message.versionIndex !== undefined &&
          versionOf(live) !== undefined &&
          message.versionIndex < versionOf(live)!
        ) {
          changed = true;
          const { steps, ...body } = message;
          const normalized: Message = {
            ...body,
            ...(steps !== undefined &&
              message.role === "assistant" &&
              supportsReplySteps(conversation.protocol) && {
                steps: normalizeSteps(steps),
              }),
          };
          if (
            selected ||
            !held ||
            held.message.versionIndex !== message.versionIndex
          )
            messages.set(message.id, { message: normalized, read: token });
          else {
            if (held.message.content !== normalized.content)
              held.at = undefined;
            held.message = normalized;
          }
          return live;
        }
        messages.delete(message.id);
        return message;
      });
      return changed ? { ...conversation, messages: next } : conversation;
    },
    snapshot,
    publish(
      state: ClientSnapshot,
      input: ReplyDecisionInput,
    ): number | undefined {
      snapshot(state, input);
      return cache?.source === state ? cache.at : undefined;
    },
    clear(): void {
      messages.clear();
      cache = undefined;
    },
  };
}

export type VersionDisplay = ReturnType<typeof createVersionDisplay>;
