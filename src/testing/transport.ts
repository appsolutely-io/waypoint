import type {
  TransportPort,
  TransportEvent,
  PlatformPorts,
} from "../core/client";
import type {
  Block,
  Conversation,
  Problem,
  CardAnswer,
  Reply,
  ReplyAction,
} from "../protocol/generated";
import { negotiate } from "../protocol/index";
export interface ScriptedTurn {
  content?: string;
  blocks?: Block[];
  problem?: Problem;
  events?: TransportEvent[];
  /** The reply is left being written, as a reply still streaming in. */
  writing?: boolean;
}
/**
 * What a scripted host negotiates. `legacy`, the default, answers every
 * negotiation with protocol 1.0 and `plans`, `flows` and `widgets`, whatever
 * the client offers, and issues no agreement, so a client never reaches the
 * features it does not list, Stop among them. `negotiated` answers as a
 * conforming host: protocol 1.0, the capabilities it implements (`plans`,
 * `flows`, `widgets`, `reply-stop` and `client-message-ids`) that the client
 * also offered, and a new agreement each time.
 */
export type ScriptedProfile = "legacy" | "negotiated";
/** Options for `createScriptedTransport`. */
export interface ScriptedTransportOptions {
  /** What the host negotiates; `legacy` when left out. */
  profile?: ScriptedProfile;
}
const LEGACY_CAPABILITIES = ["plans", "flows", "widgets"];
const NEGOTIATED_CAPABILITIES = [
  ...LEGACY_CAPABILITIES,
  "reply-stop",
  "client-message-ids",
];
// A reply's JSON with every object's keys in order and without its
// `protocol`: two replies are the same request when these match, whatever
// order their keys were set in. Array order still counts. It compares what
// arrives over HTTP, so what JSON cannot tell apart is the same reply: a key
// set to undefined and a missing key, NaN and null, -0 and 0, a Date and
// its ISO string.
const replyBody = (reply: Reply) =>
  JSON.stringify({ ...reply, protocol: undefined }, (_, value: unknown) =>
    value && typeof value == "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : value,
  );
// Whether a message's block is, or holds, the block a reply answers.
const holds = (block: Block, id: string): boolean =>
  block.id === id ||
  ((block.body as { blocks?: Block[] } | null)?.blocks ?? []).some((child) =>
    holds(child, id),
  );
/**
 * A scripted host. A `stop` ends the reply being written as `stopped` and
 * keeps its text; a stop that names another version changes nothing. Like
 * a real one it deduplicates by reply id, comparing a repeated reply by its
 * content (the same reply with its keys in another order is a replay),
 * refuses the same id with another body, and holds one answer per card: the first
 * answer it applies marks the card answered and names it in the card's
 * `answer`, and any other answer to that card is refused (`refused`).
 * Under the `negotiated` profile a read made under an agreement without
 * `reply-stop` shows a stopped reply as `failed`, with the text it kept; a
 * send under an agreement it did not issue is refused with
 * `agreement-expired`, and a stop under one without `reply-stop` with
 * `refused`. A profile other than `legacy` or `negotiated` throws.
 */
export function createScriptedTransport(
  now: () => number = Date.now,
  options: ScriptedTransportOptions = {},
) {
  const profile = options.profile ?? "legacy";
  if (profile !== "legacy" && profile !== "negotiated")
    throw new Error(
      `Unknown scripted host profile ${JSON.stringify(profile)}: use "legacy" or "negotiated".`,
    );
  const agreements = new Map<string, readonly string[]>();
  let issued = 0;
  const listeners = new Map<string, Set<(event: TransportEvent) => void>>();
  const replies = new Map<string, { body: string; result: { id: string } }>();
  const conversations = new Map<string, Conversation>();
  const turns: ScriptedTurn[] = [];
  let next = 0;
  const conversation = (id: string) => {
    let value = conversations.get(id);
    if (!value) {
      value = { protocol: "1.0", id, title: "Example", messages: [] };
      conversations.set(id, value);
    }
    return value;
  };
  const emit = (id: string, event: TransportEvent) => {
    for (const listener of listeners.get(id) ?? []) listener(event);
  };
  const transport: TransportPort = {
    negotiate: async (supported, offer) => {
      if (profile === "legacy")
        return { protocol: "1.0", capabilities: [...LEGACY_CAPABILITIES] };
      const answer = negotiate(
        supported.filter((version) => version === "1.0"),
        NEGOTIATED_CAPABILITIES,
        offer ?? { capabilities: [] },
      );
      const agreementId = `agreement-${++issued}`;
      agreements.set(agreementId, answer.capabilities);
      return { ...answer, agreementId };
    },
    read: async (id, context) => {
      const read = structuredClone(conversation(id));
      const agreed = context && agreements.get(context.agreementId);
      if (agreed && !agreed.includes("reply-stop"))
        for (const message of read.messages)
          if (message.status === "stopped") message.status = "failed";
      return read;
    },
    send: async (reply: Reply, id: string, context) => {
      if (profile === "negotiated" && context) {
        // As a conforming host: an agreement it does not know is refused
        // before any work, and a stop needs an agreement with reply-stop.
        const agreed = agreements.get(context.agreementId);
        if (!agreed)
          throw {
            id: reply.clientReplyId,
            code: "agreement-expired",
          } as const;
        if (reply.kind === "stop" && !agreed.includes("reply-stop"))
          throw { id: reply.clientReplyId, code: "refused" } as const;
      }
      const key = JSON.stringify([id, reply.clientReplyId]);
      const body = replyBody(reply);
      const existing = replies.get(key);
      const conflict = { id: reply.clientReplyId, code: "refused" } as const;
      if (existing) {
        if (existing.body !== body) throw conflict;
        return existing.result;
      }
      const value = conversation(id);
      const card =
        "blockId" in reply
          ? value.messages
              .flatMap((message) => message.blocks)
              .find((block) => holds(block, reply.blockId))
          : undefined;
      if (card?.answered) throw conflict;
      if (reply.kind === "stop") {
        const message = value.messages.find(
          (item) => item.id === reply.messageId && item.role === "assistant",
        );
        if (!message) throw conflict;
        if (
          message.status === "writing" &&
          (reply.versionIndex === undefined ||
            reply.versionIndex === (message.versionIndex ?? 1))
        )
          message.status = "stopped";
        const result = { id: `reply-${++next}` };
        replies.set(key, { body, result });
        return result;
      }
      const turn = turns.shift();
      if (turn?.problem) throw turn.problem;
      if (card) {
        const answer: Partial<ReplyAction> = { ...(reply as ReplyAction) };
        delete answer.protocol;
        card.answered = true;
        card.answer = answer as CardAnswer;
      }
      if (reply.kind === "message")
        value.messages.push({
          id: `message-${++next}`,
          clientMessageId: reply.clientMessageId,
          role: "user",
          content: reply.content,
          blocks: [],
          createdAt: now(),
        });
      if (turn && (turn.content !== undefined || turn.blocks !== undefined))
        value.messages.push({
          id: `message-${++next}`,
          role: "assistant",
          content: turn.content ?? "",
          blocks: turn.blocks ?? [],
          createdAt: now(),
          ...(turn.writing && { status: "writing" as const }),
        });
      for (const event of turn?.events ?? []) emit(id, event);
      const result = { id: `reply-${++next}` };
      replies.set(key, { body, result });
      return result;
    },
    subscribe: (id, listener) => {
      let set = listeners.get(id);
      if (!set) {
        set = new Set();
        listeners.set(id, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
  };
  return {
    transport,
    enqueue: (turn: ScriptedTurn) => {
      turns.push(turn);
    },
    emit,
    activeStreams: () =>
      [...listeners.values()].reduce((count, set) => count + set.size, 0),
  };
}
export function createTestPlatform(): PlatformPorts {
  let id = 0;
  return {
    clock: {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    online: () => true,
    visibility: () => true,
    ids: () => `test-${++id}`,
  };
}
