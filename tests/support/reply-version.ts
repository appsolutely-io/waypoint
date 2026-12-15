import { afterEach, vi } from "vitest";
import {
  createWaypointClient,
  type ReplyDelivery,
  type MessageVersionInput,
  type ClientConfig,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import type {
  Conversation,
  Frame,
  Message,
  Reply,
} from "../../src/protocol/generated";
import { config, createManualClock } from "./client";

const clients: WaypointClient[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.dispose()));
const user: Message = {
  id: "u",
  role: "user",
  content: "Question",
  blocks: [],
  createdAt: 0,
};
const writer: Message = {
  id: "a",
  role: "assistant",
  content: "Live",
  blocks: [],
  createdAt: 1,
  status: "writing",
  versionIndex: 2,
  versionCount: 3,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function harness(
  initial: Message = writer,
  versioned = true,
  readPage?: ClientConfig["transport"]["readPage"],
) {
  const base = config();
  const clock = createManualClock(60000);
  let host: Conversation = {
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, initial],
  };
  let receive: (event: TransportEvent) => void = () => {};
  let sequence = 0;
  let subscriptions = 0;
  let reads = 0;
  let readWait: Promise<Conversation> | undefined;
  let readFailure: { code: string; once: boolean } | undefined;
  let sendWait: Promise<ReplyDelivery> | undefined;
  let historyStatus: Message["status"] = "completed";
  const sends: Reply[] = [];
  const regenerate = vi.fn(async (_input: MessageVersionInput) => {});
  const feedback = vi.fn(async () => {});
  const select = vi.fn(async (input: { index: number }) => {
    host = {
      ...host,
      messages: [
        user,
        {
          ...writer,
          versionIndex: input.index,
          content: `History ${input.index}`,
          status: historyStatus,
          steps: [{ id: "history", status: "done", label: "History work" }],
        },
      ],
    };
  });
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: clock.clock },
    ...(versioned && {
      versions: { select, regenerate, edit: async () => {} },
    }),
    transport: {
      ...base.transport,
      ...(readPage && { readPage }),
      negotiate: async () => ({
        protocol: "1.2",
        capabilities: ["reply-stop"],
        agreementId: "binding",
      }),
      read: async (id) => {
        reads++;
        if (readFailure) {
          const { code, once } = readFailure;
          if (once) readFailure = undefined;
          throw { code };
        }
        return readWait ? await readWait : structuredClone({ ...host, id });
      },
      subscribe: (_id, next) => {
        subscriptions++;
        receive = next;
        return () => {};
      },
      send: async (reply) => {
        sends.push(reply);
        return sendWait ? await sendWait : { id: reply.clientReplyId };
      },
    },
    feedback: { send: feedback },
  });
  clients.push(client);
  await client.ready;
  return {
    client,
    sends,
    regenerate,
    feedback,
    select,
    clock,
    shown: () =>
      client.getSnapshot().conversation!.messages.find((m) => m.id === "a")!,
    reads: () => reads,
    subscriptions: () => subscriptions,
    set(message: Message) {
      host = { ...host, messages: [user, message] };
    },
    setConversation(conversation: Conversation) {
      host = conversation;
    },
    failRead(code?: string, once = false) {
      readFailure = code === undefined ? undefined : { code, once };
    },
    event(event: TransportEvent) {
      receive(event);
    },
    holdRead() {
      const wait = deferred<Conversation>();
      readWait = wait.promise;
      return wait;
    },
    releaseReads() {
      readWait = undefined;
    },
    holdSend() {
      const wait = deferred<ReplyDelivery>();
      sendWait = wait.promise;
      return wait;
    },
    history(status: Message["status"]) {
      historyStatus = status;
    },
    frame(fields: Record<string, unknown>) {
      receive({
        type: "frame",
        frame: {
          protocol: "1.2",
          sequence: ++sequence,
          messageId: "a",
          ...fields,
        } as Frame,
      });
    },
  };
}

export { harness, user, writer, deferred };
