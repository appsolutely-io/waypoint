// A host with one reply being written, driven through the public client:
// reads, frames, sends and their outcomes are released by the test, never
// set inside the client.
import {
  createWaypointClient,
  type ClientConfig,
  type ConversationPageInput,
  type ReplyDelivery,
  type TransportEvent,
} from "../../src/core/client";
import { createHttpTransport } from "../../src/core/transports";
import type { HttpResult } from "../../src/conformance/index";
import type {
  Conversation,
  Frame,
  Message,
  Problem,
  Reply,
} from "../../src/protocol/generated";
import { expect } from "vitest";
import {
  config,
  createManualClock,
  deferred,
  flush,
  type Deferred,
} from "./client";
// Stop runs through the optional client actions and version-display; loaded
// here, a press reaches the transport within a few turns, as it does once a
// client has used them.
import "../../src/core/on-demand";
import "../../src/core/version-display";

export { deferred, flush, type Deferred };

export interface StopHostOptions {
  /** The reply was started by a numbered `message.start` frame and its text streamed. */
  streamed?: boolean;
  capabilities?: string[];
  storage?: ClientConfig["storage"];
  flowSource?: ClientConfig["flowSource"];
  /** The host reads through paged reads (`readPage`). */
  pages?: boolean;
  /**
   * With `pages`, the latest page offers this cursor to an older page; the
   * older page is the reply's user message, from the same snapshot.
   */
  olderCursor?: string;
  reads?: ClientConfig["reads"];
  /** Version selection and regeneration. */
  versioned?: boolean;
  /** The platform's online flag. */
  online?: () => boolean;
  /** Plan ports, for a legacy plan run alongside the reply. */
  plans?: ClientConfig["plans"];
  /** The platform's id source; `stop-1`, `stop-2`… when not given. */
  ids?: () => string;
}

export type StopHost = Awaited<ReturnType<typeof stopHost>>;

/**
 * The reply `a`, written by the host as version 1 of 3, with one user
 * message before it. Every send waits until the test settles or rejects
 * it, unless `onSend` answers it.
 */
export async function stopHost(options: StopHostOptions = {}) {
  const base = config();
  const manual = createManualClock(1000);
  let ids = 0;
  const host: Conversation = {
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [
      { id: "u", role: "user", content: "Question", blocks: [], createdAt: 0 },
      {
        id: "a",
        role: "assistant",
        content: "A",
        blocks: [],
        createdAt: 1,
        status: "writing",
        versionIndex: 1,
        versionCount: 3,
      },
    ],
  };
  let listener: (event: TransportEvent) => void = () => {};
  let sequence = 0;
  const counts = {
    reads: 0,
    negotiations: 0,
    selections: 0,
    regenerations: 0,
  };
  let readFailure: unknown;
  let negotiationFailure = false;
  let selectFailure = false;
  let regenerateFailure: string | undefined;
  let selectedStatus: Message["status"] = "completed";
  const readGates: Deferred<Conversation>[] = [];
  // The signal of each older page read, in order.
  const olderPages: ConversationPageInput["signal"][] = [];
  const sends: { reply: Reply; gate: Deferred<ReplyDelivery> }[] = [];
  const problems: (string | undefined)[] = [];
  const readIds: string[] = [];
  let sendAction: ((reply: Reply) => Promise<ReplyDelivery>) | undefined;
  let regenerateGate: Deferred<void> | undefined;
  let negotiationGate: Deferred<void> | undefined;
  const reply = (): Message => host.messages[1]!;
  const readOne = async (id: string): Promise<Conversation> => {
    readIds.push(id);
    counts.reads++;
    const held = readGates.shift();
    if (held) return held.promise;
    if (readFailure !== undefined) throw readFailure;
    return structuredClone({ ...host, id });
  };
  const client = createWaypointClient(
    config({
      platform: {
        ...base.platform,
        ids: options.ids ?? (() => `stop-${++ids}`),
        clock: manual.clock,
        ...(options.online ? { online: options.online } : {}),
      },
      ...(options.storage ? { storage: options.storage } : {}),
      ...(options.flowSource ? { flowSource: options.flowSource } : {}),
      ...(options.reads ? { reads: options.reads } : {}),
      ...(options.plans ? { plans: options.plans } : {}),
      ...(options.versioned
        ? {
            versions: {
              edit: async () => {},
              select: async (input) => {
                counts.selections++;
                if (selectFailure) throw { code: "unavailable" };
                host.messages[1] = {
                  ...reply(),
                  content: `History ${input.index}`,
                  status: selectedStatus,
                  versionIndex: input.index,
                };
              },
              regenerate: async () => {
                counts.regenerations++;
                if (regenerateGate) await regenerateGate.promise;
                if (regenerateFailure) throw { code: regenerateFailure };
              },
            },
          }
        : {}),
      transport: {
        negotiate: async () => {
          counts.negotiations++;
          if (negotiationGate) await negotiationGate.promise;
          if (negotiationFailure) throw { code: "unavailable" };
          return {
            protocol: "1.2",
            capabilities: options.capabilities ?? ["reply-stop"],
            agreementId: `binding-${counts.negotiations}`,
          };
        },
        read: readOne,
        ...(options.pages
          ? {
              readPage: async (id: string, input: ConversationPageInput) => {
                const older = input.cursor !== undefined;
                if (older) olderPages.push(input.signal);
                const read = await readOne(id);
                const conversation = older
                  ? { ...read, messages: read.messages.slice(0, 1) }
                  : read;
                return {
                  conversation,
                  snapshotId:
                    input.cursor !== undefined
                      ? input.snapshotId
                      : `snapshot-${counts.reads}`,
                  olderCursor: older ? null : (options.olderCursor ?? null),
                  heldClientMessageIds: [],
                  outline: conversation.messages.map((message) => ({
                    id: message.id,
                    role: message.role,
                    text: message.content,
                    revision: JSON.stringify(message),
                  })),
                };
              },
            }
          : {}),
        send: (sent) => {
          const gate = deferred<ReplyDelivery>();
          sends.push({ reply: sent, gate });
          return sendAction ? sendAction(sent) : gate.promise;
        },
        subscribe: (_id, next) => {
          listener = next;
          return () => {};
        },
      },
    }),
  );
  client.on((event) => {
    if (event.type === "problem") problems.push(event.problemId);
  });
  const frame = (fields: Record<string, unknown>) =>
    listener({
      type: "frame",
      frame: {
        protocol: "1.2",
        sequence: ++sequence,
        messageId: "a",
        ...fields,
      } as Frame,
    });
  const start = (versionIndex?: number) =>
    frame({
      type: "message.start",
      role: "assistant",
      ...(versionIndex === undefined ? {} : { versionIndex }),
    });
  const message = () =>
    client.getSnapshot().conversation?.messages.find((one) => one.id === "a");
  /** What the reader sees of the reply and around it. */
  const view = () => {
    const snapshot = client.getSnapshot();
    const shown = message();
    return {
      status: shown?.status ?? null,
      content: shown?.content ?? null,
      version: shown?.versionIndex ?? null,
      stopping: client.isStoppingReply(),
      canStop: client.canStopReply(),
      problem: snapshot.problem
        ? { id: snapshot.problem.id, code: snapshot.problem.code }
        : null,
    };
  };
  await client.ready;
  if (options.streamed) {
    start(1);
    frame({ type: "text.delta", text: reply().content });
  }
  return {
    client,
    host,
    reply,
    manual,
    frame,
    start,
    delta: (text: string) => frame({ type: "text.delta", text }),
    end: (status: string) => frame({ type: "message.end", status }),
    message,
    view,
    sends,
    problems,
    readIds,
    counts: () => ({ ...counts, sends: sends.length }),
    /** The signal of each older page read, in order. */
    olderPages,
    event: (event: TransportEvent) => listener(event),
    /** The stream listener as it is now; it stays the old one after a switch. */
    listener: () => listener,
    holdRead: () => {
      const gate = deferred<Conversation>();
      readGates.push(gate);
      return gate;
    },
    /** Reads fail with `error` until called with `undefined`. */
    failReads: (error: unknown) => {
      readFailure = error;
    },
    failNegotiation: (value: boolean) => {
      negotiationFailure = value;
    },
    holdNegotiation: () => {
      negotiationGate = deferred<void>();
      return negotiationGate;
    },
    selectedStatus: (value: Message["status"]) => {
      selectedStatus = value;
    },
    failSelect: (value: boolean) => {
      selectFailure = value;
    },
    failRegenerate: (value?: string) => {
      regenerateFailure = value;
    },
    holdRegenerate: () => {
      regenerateGate = deferred<void>();
      return regenerateGate;
    },
    onSend: (fn: (sent: Reply) => Promise<ReplyDelivery>) => {
      sendAction = fn;
    },
    /**
     * Answers the send through the HTTP transport's reply path, once `wait`
     * (when given) has settled.
     */
    answerOverHttp: (result: HttpResult, wait?: Promise<unknown>) => {
      const http = createHttpTransport(
        async () => {
          await wait;
          return result;
        },
        { subscribe: () => () => {} },
      );
      sendAction = (sent) => http.send(sent, "conversation-a");
    },
    settle: (index: number, value: unknown = undefined) =>
      sends[index]!.gate.resolve(value as ReplyDelivery),
    /** Rejects the send with exactly `error`, whatever it is. */
    reject: (index: number, error: unknown) => sends[index]!.gate.reject(error),
    /** Rejects the send as a host problem with `code` and, given, `host`. */
    rejectCode: (index: number, code: string, host?: Problem["host"]) =>
      sends[index]!.gate.reject(host === undefined ? { code } : { code, host }),
    /**
     * Presses Stop and lets it reach the transport. `done` is the press's
     * promise, wrapped so awaiting the press does not wait for its outcome.
     */
    press: async () => {
      const before = sends.length;
      let settled = false;
      const done = client.stopReply().finally(() => {
        settled = true;
      });
      for (let turn = 0; turn < 200 && !settled; turn++) {
        await flush();
        if (sends.length > before) break;
      }
      await flush();
      return { done };
    },
    dispose: () => client.dispose(),
  };
}

/** The reply as a handed-off Stop froze it, with no Stop offered. */
export const frozen = (h: StopHost, content = "A") =>
  expect(h.view()).toMatchObject({
    status: "stopped",
    content,
    stopping: false,
    canStop: false,
  });

/** History 1 shown while the host writes version 3, as a press sees it. */
export async function showHistory(h: StopHost) {
  h.reply().versionIndex = 3;
  h.start(3);
  h.selectedStatus("writing");
  await h.client.selectVersion("a", 1);
}

/** The host goes on writing the reply. */
export function writeOn(h: StopHost) {
  Object.assign(h.reply(), { status: "writing", content: "A and more" });
}

/**
 * Rejects the send at `index` with a definite refusal while the read that
 * follows it is held, so the state at the refusal itself can be seen.
 */
export async function refuseHeld(
  h: StopHost,
  done: Promise<void>,
  code = "refused",
  index = 0,
) {
  const followUp = h.holdRead();
  const reads = h.counts().reads;
  h.rejectCode(index, code);
  await flush();
  return {
    reads,
    release: async () => {
      followUp.resolve(structuredClone(h.host));
      await done;
      await flush();
    },
  };
}

/** Lets the client's sends reach `count`, as a press's send takes a few turns. */
export async function untilSends(h: StopHost, count: number) {
  for (let turn = 0; turn < 200 && h.counts().sends < count; turn++)
    await flush();
  if (h.counts().sends < count)
    throw new Error(`expected ${count} sends, saw ${h.counts().sends}`);
}

/** Rejects the send at `index` with a definite refusal; its read answers. */
export async function refuseNow(
  h: StopHost,
  done: Promise<void>,
  code = "refused",
  index = 0,
  host?: Problem["host"],
) {
  h.rejectCode(index, code, host);
  await done;
  await flush();
}

/**
 * A pressed client and its never-pressed twin over equal hosts. Every input
 * goes to both; where the pressed client reads because its Stop settled, the
 * twin reads through the public `refresh()`.
 */
export async function stopTwins(options: StopHostOptions = {}) {
  const h = await stopHost(options);
  const t = await stopHost(options);
  return {
    h,
    t,
    /** Applies the same input to both, the pressed client first. */
    both: async (input: (x: StopHost) => unknown) => {
      await input(h);
      await input(t);
      await flush();
    },
    /** The message and the Stop control, as each client shows them. */
    seen: (x: StopHost) => ({
      message: x.message(),
      canStop: x.client.canStopReply(),
      stopping: x.client.isStoppingReply(),
    }),
    dispose: () => {
      h.dispose();
      t.dispose();
    },
  };
}
