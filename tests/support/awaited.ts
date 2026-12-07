import { vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type ClientConfig,
  type ReaderRequestContext,
  type TransportEvent,
} from "../../src/core/client";
import type { ScopeSignal } from "../../src/core/scope";
import type {
  Conversation,
  Frame,
  Message,
  Problem,
  Reply,
} from "../../src/protocol/generated";
import { config, createManualClock, flush } from "./client";

export const ECHO = "client-message-ids";
type HostConversation = Conversation & {
  replyOverdueFor?: string | null;
  replyOverdueVersion?: number;
  replyExpectedId?: string;
  replyLabel?: string | null;
};
export interface HostOptions {
  /** The host answers with `client-message-ids`; on by default. */
  capability?: boolean;
  /** The host stores a sent message's id on its copy; on by default. */
  echo?: boolean;
  /** The host stores a sent message as soon as it accepts it; on by default. */
  store?: boolean;
  paged?: boolean;
  /** A paged host has these messages before the first page. */
  older?: Message[];
  messages?: Message[];
  replies?: boolean;
  config?: Partial<ClientConfig>;
}
interface Held<T> {
  promise: Promise<T>;
  release(value?: T): void;
  fail(error: unknown): void;
}
function deferred<T>(): Held<T> {
  let release!: (value: T) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release: (value) => release(value as T), fail };
}
/**
 * A scripted host for the awaited reply tests: it negotiates with an
 * agreement, stores what it is sent, and lets a test hold a send or a read
 * and release it later, stream frames, and renegotiate.
 */
export function awaitedHost(options: HostOptions = {}) {
  const manual = createManualClock(1000);
  let capabilities = [
    "reply-stop",
    ...(options.capability === false ? [] : [ECHO]),
  ];
  let issued = 0;
  const expired = new Set<string>();
  let current: HostConversation = {
    protocol: "1.0",
    id: "conversation-a",
    title: "Chat",
    messages: [...(options.messages ?? [])],
  };
  let next = 0;
  const heldSends: Held<void>[] = [];
  let holdSends = 0;
  let holdReads = 0;
  const heldReads: { gate: Held<void>; snapshot: HostConversation }[] = [];
  const scriptedSends: ((reply: Reply) => unknown)[] = [];
  let listener: (event: TransportEvent) => void = () => {};
  let sequence = 0;
  let receipts = false;
  const pageOmits: Set<string>[] = [];
  const log = {
    offers: [] as unknown[],
    pageInputs: [] as { clientMessageIds?: readonly string[] }[],
    reads: 0,
    sends: [] as Reply[],
    /** The signal each send was given, in send order. */
    sendSignals: [] as (ScopeSignal | undefined)[],
    recovers: [] as unknown[],
    edits: [] as unknown[],
    regenerates: [] as unknown[],
  };
  const echo = options.echo !== false;
  // The host keeps one copy per client id: a resend of a stored message
  // is accepted again and stores nothing.
  const stored = new Map<string, Message>();
  const storeUser = (reply: Extract<Reply, { kind: "message" }>) => {
    const known = stored.get(reply.clientMessageId);
    if (known) return known;
    const message: Message = {
      id: `m-${++next}`,
      role: "user",
      content: reply.content,
      blocks: [],
      createdAt: manual.clock.now(),
      ...(echo && { clientMessageId: reply.clientMessageId }),
    };
    current = { ...current, messages: [...current.messages, message] };
    stored.set(reply.clientMessageId, message);
    return message;
  };
  const snapshotOf = (id: string): HostConversation =>
    structuredClone({ ...current, id });
  const older = options.older ?? [];
  const page = (conversation: HostConversation) => ({
    conversation,
    snapshotId: JSON.stringify(conversation),
    olderCursor: older.length ? "older" : null,
    heldClientMessageIds: [] as string[],
    outline: [...older, ...conversation.messages].map((message) => ({
      id: message.id,
      role: message.role,
      sender: message.sender,
      text: message.content,
      revision: JSON.stringify(message),
    })),
  });
  const read = vi.fn(async (id: string, context?: ReaderRequestContext) => {
    log.reads++;
    if (context?.agreementId && expired.has(context.agreementId))
      throw new ConversationReadError(id, 409, {
        code: "agreement-expired",
        id: "agreement",
      });
    const snapshot = snapshotOf(id);
    if (holdReads > 0) {
      holdReads--;
      const gate = deferred<void>();
      heldReads.push({ gate, snapshot });
      await gate.promise;
    }
    return snapshot;
  });
  const base = config();
  const recover = vi.fn(async (input: unknown) => {
    log.recovers.push(input);
    return replyRecover(input);
  });
  let replyRecover: (input: unknown) => unknown = () => ({ accepted: true });
  const client = createWaypointClient({
    ...base,
    platform: {
      ...base.platform,
      clock: manual.clock,
      ids: (() => {
        let id = 0;
        return () => `client-${++id}`;
      })(),
    },
    versions: {
      regenerate: async (input) => {
        log.regenerates.push(input);
      },
      edit: async (input) => {
        log.edits.push(input);
      },
      select: async () => {},
    },
    ...(options.replies === false
      ? {}
      : {
          replies: {
            recover: recover as NonNullable<ClientConfig["replies"]>["recover"],
          },
        }),
    transport: {
      ...base.transport,
      negotiate: async (_supported, offer) => {
        log.offers.push(offer);
        return {
          protocol: "1.0",
          capabilities,
          agreementId: `agreement-${++issued}`,
        };
      },
      read,
      ...(options.paged
        ? {
            readPage: async (id: string, input: unknown) => {
              const asked = input as {
                cursor?: string | null;
                clientMessageIds?: readonly string[];
                context?: ReaderRequestContext;
              };
              if (asked.cursor) {
                const result = page(snapshotOf(id));
                return {
                  ...result,
                  conversation: {
                    ...result.conversation,
                    messages: structuredClone(older),
                  },
                  olderCursor: null,
                };
              }
              log.pageInputs.push({
                clientMessageIds: asked.clientMessageIds,
              });
              const conversation = await read(id, asked.context);
              const result = page(conversation);
              const omit = pageOmits.shift();
              return {
                ...result,
                conversation: {
                  ...result.conversation,
                  messages: result.conversation.messages.filter(
                    (message) => !omit?.has(message.id),
                  ),
                },
                heldClientMessageIds: receipts
                  ? (asked.clientMessageIds ?? []).filter((id) =>
                      log.sends.some(
                        (reply) =>
                          reply.kind === "message" &&
                          reply.clientMessageId === id,
                      ),
                    )
                  : [],
              };
            },
          }
        : {}),
      send: async (
        reply: Reply,
        id: string,
        context?: ReaderRequestContext,
        signal?: ScopeSignal,
      ) => {
        log.sends.push(reply);
        log.sendSignals.push(signal);
        if (context?.agreementId && expired.has(context.agreementId))
          throw { code: "agreement-expired", id: reply.clientReplyId };
        const scripted = scriptedSends.shift();
        if (holdSends > 0) {
          holdSends--;
          const gate = deferred<void>();
          heldSends.push(gate);
          await gate.promise;
        }
        if (scripted) {
          const result = scripted(reply);
          if (result instanceof Error || (result as Problem | null)?.code)
            throw result;
        }
        if (reply.kind === "message" && options.store !== false)
          storeUser(reply);
        return { id: `reply-${++next}` };
      },
      subscribe: (_id, value) => {
        listener = value;
        return () => {};
      },
    },
    ...options.config,
  });
  const snapshot = () => client.getSnapshot();
  return {
    client,
    manual,
    log,
    read,
    recover,
    snapshot,
    host: () => current,
    set(value: Partial<HostConversation>) {
      current = { ...current, ...value };
    },
    push(...messages: Message[]) {
      current = { ...current, messages: [...current.messages, ...messages] };
    },
    drop(id: string) {
      current = {
        ...current,
        messages: current.messages.filter((message) => message.id !== id),
      };
    },
    storeUser,
    /** The next `count` sends wait until released. */
    holdSends(count = 1) {
      holdSends += count;
    },
    releaseSend(index = 0) {
      heldSends.splice(index, 1)[0]!.release();
    },
    failSend(problem: unknown, index = 0) {
      heldSends.splice(index, 1)[0]!.fail(problem);
    },
    heldSendCount: () => heldSends.length,
    /** The next send runs this first: a returned problem is thrown. */
    script(step: (reply: Reply) => unknown) {
      scriptedSends.push(step);
    },
    /** The next `count` reads take their snapshot now and wait. */
    holdReads(count = 1) {
      holdReads += count;
    },
    heldReadCount: () => heldReads.length,
    releaseRead(index = 0) {
      heldReads.splice(index, 1)[0]!.gate.release();
    },
    /** A paged host answers receipts for the ids it was sent. */
    answerReceipts() {
      receipts = true;
    },
    /** The next page leaves these bodies out (its outline keeps them). */
    omitBodies(...ids: string[]) {
      pageOmits.push(new Set(ids));
    },
    setRecover(fn: (input: unknown) => unknown) {
      replyRecover = fn;
    },
    frame(value: Record<string, unknown>) {
      listener({
        type: "frame",
        frame: { protocol: "1.0", sequence: ++sequence, ...value } as Frame,
      });
    },
    /** Answers the next negotiation with these capabilities, now. */
    async renegotiate(next: string[]) {
      capabilities = next;
      for (let id = 1; id <= issued; id++) expired.add(`agreement-${id}`);
      await client.refresh();
      await flush(20);
    },
    async ready() {
      await client.ready;
      await flush();
    },
    async send(text: string) {
      await client.setDraft(text);
      const sent = await client.send();
      await flush();
      return sent;
    },
  };
}
export type AwaitedHost = ReturnType<typeof awaitedHost>;
export const user = (
  id: string,
  content: string,
  clientMessageId?: string,
  createdAt = 0,
): Message => ({
  id,
  role: "user",
  content,
  blocks: [],
  createdAt,
  ...(clientMessageId && { clientMessageId }),
});
export const assistant = (
  id: string,
  content: string,
  status?: Message["status"],
  createdAt = 0,
): Message => ({
  id,
  role: "assistant",
  content,
  blocks: [],
  createdAt,
  ...(status && { status }),
});
export { flush };
