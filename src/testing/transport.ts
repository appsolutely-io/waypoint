import { ConversationReadError } from "../core/client";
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
 * `flows`, `widgets`, `reply-stop`, `client-message-ids` and
 * `attachment-only-messages`) that the client also offered, and a new
 * agreement for each negotiation that carries an offer. A negotiation
 * without an offer gets the legacy answer, `plans`, `flows` and `widgets`
 * without an agreement: a host that issues no agreement must not answer
 * `reply-stop`. A message's attachments come back in its reads.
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
  "attachment-only-messages",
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
 * Under the `negotiated` profile a read or `message.end` under an
 * agreement without `reply-stop` shows a stopped reply as `failed`, with
 * the text it kept, and an agreement it did not issue is refused before any
 * work: a send with `agreement-expired`, a read with a 409
 * `ConversationReadError` of that code, and a subscription with an
 * `unavailable` status. A profile other than `legacy` or `negotiated`
 * throws, `null` included.
 */
export function createScriptedTransport(
  now: () => number = Date.now,
  options: ScriptedTransportOptions = {},
) {
  const profile =
    options.profile === undefined ? "legacy" : (options.profile as unknown);
  if (profile !== "legacy" && profile !== "negotiated")
    throw new Error(
      `Unknown scripted host profile ${JSON.stringify(profile)}: use "legacy" or "negotiated".`,
    );
  const agreements = new Map<string, readonly string[]>();
  let issued = 0;
  // Each stream with the capabilities of the agreement it was opened under;
  // none when it presented no agreement or the profile is legacy.
  type Stream = {
    listener: (event: TransportEvent) => void;
    agreed?: readonly string[];
  };
  const listeners = new Map<string, Set<Stream>>();
  // Under the negotiated profile, the capabilities of the agreement a
  // request presents, or `null` for one this host never issued.
  const agreementOf = (context?: { agreementId: string }) =>
    profile === "negotiated" && context
      ? (agreements.get(context.agreementId) ?? null)
      : undefined;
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
  // A host MUST NOT send `stopped` under an agreement without reply-stop:
  // such a stream gets `failed` instead.
  const emit = (id: string, event: TransportEvent) => {
    for (const { listener, agreed } of listeners.get(id) ?? [])
      listener(
        agreed &&
          !agreed.includes("reply-stop") &&
          event.type === "frame" &&
          event.frame.type === "message.end" &&
          event.frame.status === "stopped"
          ? { ...event, frame: { ...event.frame, status: "failed" } }
          : event,
      );
  };
  const transport: TransportPort = {
    negotiate: async (supported, offer) => {
      if (profile === "legacy")
        return { protocol: "1.0", capabilities: [...LEGACY_CAPABILITIES] };
      const answer = negotiate(
        supported.filter((version) => version === "1.0"),
        NEGOTIATED_CAPABILITIES,
        offer,
      );
      // The two-argument form is the legacy path, without an agreement, and
      // a host without an agreement must not answer reply-stop: give the
      // legacy answer.
      if (!offer)
        return {
          protocol: answer.protocol,
          capabilities: [...LEGACY_CAPABILITIES],
        };
      const agreementId = `agreement-${++issued}`;
      agreements.set(agreementId, answer.capabilities);
      return { ...answer, agreementId };
    },
    read: async (id, context) => {
      const agreed = agreementOf(context);
      if (agreed === null)
        throw new ConversationReadError(id, 409, {
          code: "agreement-expired",
          id: "agreement",
        });
      const read = structuredClone(conversation(id));
      if (agreed && !agreed.includes("reply-stop"))
        for (const message of read.messages)
          if (message.status === "stopped") message.status = "failed";
      return read;
    },
    send: async (reply: Reply, id: string, context) => {
      // As a conforming host: an agreement it does not know is refused
      // before any work.
      if (agreementOf(context) === null)
        throw { id: reply.clientReplyId, code: "agreement-expired" } as const;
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
          ...(reply.attachments ? { attachments: reply.attachments } : {}),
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
    subscribe: (id, listener, context) => {
      const agreed = agreementOf(context);
      if (agreed === null) {
        // A refused stream opens nothing and reports itself unavailable,
        // as a stream that gives up does.
        let open = true;
        queueMicrotask(() => {
          if (open) listener({ type: "status", status: "unavailable" });
        });
        return () => {
          open = false;
        };
      }
      let set = listeners.get(id);
      if (!set) {
        set = new Set();
        listeners.set(id, set);
      }
      const stream: Stream = { listener, ...(agreed && { agreed }) };
      set.add(stream);
      return () => {
        set.delete(stream);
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
