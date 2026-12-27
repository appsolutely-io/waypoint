import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const CONVERSATION_ID = "getting-started";
const PROTOCOLS = ["1.2", "1.1", "1.0"];
const CLIENT_IDS = "client-message-ids";
const MAX_BODY_BYTES = 65536;
const PIECE_PAUSE_MS = 40;
const MAX_CONVERSATIONS = 16;
const MAX_TITLE_LENGTH = 120;
const MAX_MESSAGES = 64;
const MESSAGES_PER_TURN = 2;
const CAPACITY_STATUS = 429;
const MALFORMED_STATUS = 400;
const POST_METHOD = "POST";
const JSON_MEDIA_TYPE = "application/json";
const ABORT_EVENT = "abort";
const LOOPBACK_ADDRESS = "127.0.0.1";
const MAX_RECEIPTS = MAX_MESSAGES;
const MAX_STREAMS = 4;
const MAX_WRITABLE_BYTES = MAX_BODY_BYTES;
const LOOPBACK_HOSTS = ["localhost", LOOPBACK_ADDRESS, "[::1]"];

class Refusal extends Error {
  constructor(status, code = "refused") {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function requestUrl(req, allowedHosts) {
  // A real server also needs sign-in and a conversation ownership check.
  let base;
  try {
    const authority = req.headers.host;
    if (!authority || /[/\\?#@\s]/.test(authority)) throw new Error();
    base = new URL(`http://${authority}`);
    if (
      !LOOPBACK_HOSTS.includes(base.hostname) &&
      !allowedHosts.has(base.hostname) &&
      !allowedHosts.has(authority.toLowerCase())
    )
      throw new Error();
    if (req.headers.origin !== undefined) {
      const origin = new URL(req.headers.origin);
      if (
        !["http:", "https:"].includes(origin.protocol) ||
        origin.host !== new URL(`${origin.protocol}//${authority}`).host ||
        origin.href !== origin.origin + "/"
      )
        throw new Error();
    }
  } catch {
    throw new Refusal(403);
  }
  if (
    req.method === POST_METHOD &&
    req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
      JSON_MEDIA_TYPE
  )
    throw new Refusal(415);
  try {
    const target = req.url;
    if (
      !target?.startsWith("/") ||
      target.startsWith("//") ||
      /[\\#\s]/.test(target)
    )
      throw new Error();
    decodeURI(target);
    const url = new URL(target, base);
    if (url.pathname !== target.split("?")[0]) throw new Error();
    return url;
  } catch {
    throw new Refusal(MALFORMED_STATUS);
  }
}

function replyWait(signal) {
  let cancel;
  const stop = () => cancel?.();
  signal.addEventListener(ABORT_EVENT, stop, { once: true });
  return {
    wait(work) {
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        cancel = abort;
        const finish = (settle, value) => {
          if (cancel === abort) cancel = undefined;
          settle(value);
        };
        Promise.resolve()
          .then(() => {
            if (signal.aborted) throw signal.reason;
            return work();
          })
          .then(
            (value) => finish(resolve, value),
            (error) => finish(reject, error),
          );
      });
    },
    close() {
      signal.removeEventListener(ABORT_EVENT, stop);
      cancel = undefined;
    },
  };
}

/** @param {import('@appsolutely-io/waypoint').Message} message */
async function* echo(message) {
  yield* `Echo: ${message.content}`.split(/(?<=\s)/);
}

/** @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} value */
function json(res, status, value) {
  res.writeHead(status, {
    "Content-Type": JSON_MEDIA_TYPE,
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
}

/** @param {import('node:http').IncomingMessage} req */
async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Refusal(413);
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Error();
    return body;
  } catch {
    throw new Refusal(MALFORMED_STATUS);
  }
}

/** @param {{ allowedHosts?: readonly string[], reply?: (message: import('@appsolutely-io/waypoint').Message, context: { signal: AbortSignal }) => unknown }} options */
export function createChatHandler({ reply = echo, allowedHosts = [] } = {}) {
  const hosts = new Set(allowedHosts.map((host) => host.toLowerCase()));
  // Messages and receipts belong in a database on a real server.
  const conversations = new Map();
  const shutdown = new AbortController();
  const pending = new Set();
  const track = (task) => {
    pending.add(task);
    void task.then(
      () => pending.delete(task),
      () => pending.delete(task),
    );
    return task;
  };
  const make = (id, protocol = PROTOCOLS[0], title = "Chat") => {
    const item = {
      id,
      protocol,
      title,
      messages: [],
      reserved: 0,
      receipts: new Map(),
      answers: new Map(),
      listeners: new Set(),
      sequence: 0,
    };
    conversations.set(id, item);
    return item;
  };
  make(CONVERSATION_ID);
  const emit = (conversation, frame) => {
    const data = `data: ${JSON.stringify({ protocol: conversation.protocol, sequence: ++conversation.sequence, ...frame })}\n\n`;
    for (const res of conversation.listeners) {
      if (res.writableLength + Buffer.byteLength(data) > MAX_WRITABLE_BYTES)
        res.destroy();
      else if (!res.destroyed && !res.writableEnded) res.write(data);
    }
  };
  const start = (conversation, message) => {
    emit(conversation, {
      type: "message.start",
      messageId: message.id,
      role: message.role,
      ...(message.clientMessageId && {
        clientMessageId: message.clientMessageId,
      }),
    });
  };
  const piece = (conversation, message, text) => {
    message.content += text;
    emit(conversation, { type: "text.delta", messageId: message.id, text });
  };
  const end = (conversation, message) =>
    emit(conversation, {
      type: "message.end",
      messageId: message.id,
      status: message.status,
    });
  const answerMessage = async (conversation, body) => {
    const user = {
      id: randomUUID(),
      clientMessageId: body.clientMessageId,
      role: "user",
      content: body.content,
      blocks: [],
      status: "completed",
    };
    const signal = AbortSignal.any([shutdown.signal]);
    const active = replyWait(signal);
    let turn;
    try {
      turn = await active.wait(() => reply(structuredClone(user), { signal }));
    } catch {
      active.close();
      return {
        status: 503,
        body: { code: "unavailable", id: "reply" },
        retryable: true,
      };
    }
    if (turn?.problem) {
      active.close();
      return { status: 409, body: turn.problem };
    }
    conversation.messages.push(user);
    start(conversation, user);
    piece(conversation, { ...user, content: "" }, user.content);
    end(conversation, user);
    const assistant = {
      id: randomUUID(),
      role: "assistant",
      content: "",
      blocks: [],
      status: "writing",
    };
    conversation.messages.push(assistant);
    start(conversation, assistant);
    const streaming = typeof turn?.[Symbol.asyncIterator] === "function";
    const write = async () => {
      try {
        if (streaming) {
          const iterator = turn[Symbol.asyncIterator]();
          try {
            for (;;) {
              const part = await active.wait(() => iterator.next());
              if (part.done || shutdown.signal.aborted) break;
              if (typeof part.value !== "string")
                throw new Error("Invalid reply piece");
              await active.wait(() =>
                pause(PIECE_PAUSE_MS, undefined, { ref: false }),
              );
              piece(conversation, assistant, part.value);
            }
          } finally {
            void iterator.return?.().catch(() => {});
          }
        } else {
          piece(conversation, assistant, turn?.content ?? "");
          assistant.blocks = structuredClone(turn?.blocks ?? []);
          for (const block of assistant.blocks)
            emit(conversation, {
              type: "block",
              messageId: assistant.id,
              block,
            });
        }
        assistant.status = "completed";
      } catch {
        assistant.status = "failed";
      } finally {
        active.close();
      }
      if (!shutdown.signal.aborted) end(conversation, assistant);
    };
    if (streaming) {
      track(write());
    } else await write();
    return { status: 200, body: { id: user.id } };
  };

  // The first answer owns its entire card, including answers addressed to nested blocks.
  const answerCard = (conversation, body) => {
    if (
      typeof body.clientReplyId !== "string" ||
      !body.clientReplyId ||
      body.kind !== "action"
    )
      return { status: MALFORMED_STATUS, body: { code: "refused" } };
    const previous = conversation.answers.get(body.clientReplyId);
    if (previous)
      return isDeepStrictEqual(previous.request, body)
        ? previous.result
        : { status: 409, body: { code: "refused" } };
    const contains = (block) =>
      block.id === body.blockId ||
      (Array.isArray(block.body?.blocks) && block.body.blocks.some(contains));
    const card = conversation.messages
      .flatMap((message) => message.blocks)
      .find(contains);
    const target = (block) =>
      block.id === body.blockId
        ? block
        : block.body?.blocks?.map(target).find(Boolean);
    const action =
      card &&
      target(card)?.body?.actions?.find(
        (action) => action.id === body.actionId,
      );
    if (!card || card.answered || !action)
      return { status: 409, body: { code: "refused" } };
    if (conversation.answers.size >= MAX_RECEIPTS)
      return { status: CAPACITY_STATUS, body: { code: "refused" } };
    card.answered = true;
    card.answer = {
      kind: "action",
      clientReplyId: body.clientReplyId,
      blockId: body.blockId,
      actionId: body.actionId,
    };
    const result = { status: 200, body: { id: randomUUID() } };
    conversation.answers.set(body.clientReplyId, { request: body, result });
    emit(conversation, { type: "stale", reads: ["conversation"] });
    return result;
  };
  return {
    async handle(req, res) {
      try {
        if (shutdown.signal.aborted)
          return json(res, 503, { code: "unavailable" });
        const url = requestUrl(req, hosts);
        if (req.method === POST_METHOD && url.pathname === "/negotiate") {
          const body = await readBody(req);
          const strings = (value) =>
            Array.isArray(value) &&
            value.every((item) => typeof item === "string" && item.length > 0);
          if (
            typeof body.protocol !== "string" ||
            !body.protocol ||
            !strings(body.supported) ||
            (body.offer !== undefined &&
              (!body.offer || !strings(body.offer.capabilities)))
          )
            throw new Refusal(MALFORMED_STATUS);
          const protocol = PROTOCOLS.find((version) =>
            body.supported?.includes(version),
          );
          if (!protocol) return json(res, 409, { code: "update-required" });
          const offered = body.offer?.capabilities;
          return json(res, 200, {
            protocol,
            capabilities:
              !offered || offered.includes(CLIENT_IDS) ? [CLIENT_IDS] : [],
          });
        }
        if (req.method === POST_METHOD && url.pathname === "/conversations") {
          const body = await readBody(req);
          if (
            !PROTOCOLS.includes(body.protocol) ||
            (body.title !== undefined &&
              (typeof body.title !== "string" ||
                body.title.length > MAX_TITLE_LENGTH))
          )
            throw new Refusal(MALFORMED_STATUS);
          if (conversations.size >= MAX_CONVERSATIONS)
            throw new Refusal(CAPACITY_STATUS);
          const conversation = make(
            randomUUID(),
            body.protocol,
            typeof body.title === "string" ? body.title : "Chat",
          );
          return json(res, 200, {
            protocol: conversation.protocol,
            id: conversation.id,
            title: conversation.title,
            messages: [],
          });
        }
        const route =
          /^\/conversations\/([^/]+)(?:\/(messages|replies|stream))?$/.exec(
            url.pathname,
          );
        const conversation =
          route && conversations.get(decodeURIComponent(route[1]));
        if (!conversation) return json(res, 404, { code: "unavailable" });
        if (req.method === "GET" && !route[2]) {
          const { id, protocol, title, messages } = conversation;
          return json(res, 200, { id, protocol, title, messages });
        }
        if (req.method === "GET" && route[2] === "stream") {
          if (conversation.listeners.size >= MAX_STREAMS)
            throw new Refusal(CAPACITY_STATUS);
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
          });
          res.flushHeaders();
          conversation.listeners.add(res);
          res.on("close", () => conversation.listeners.delete(res));
          return;
        }
        if (req.method !== POST_METHOD)
          return json(res, 405, { code: "refused" });
        const body = await readBody(req);
        if (!PROTOCOLS.includes(body.protocol))
          throw new Refusal(MALFORMED_STATUS);
        if (
          (conversation.messages.length || conversation.reserved) &&
          conversation.protocol !== body.protocol
        )
          throw new Refusal(409, "update-required");
        if (route[2] === "messages") {
          if (
            typeof body.clientMessageId !== "string" ||
            !body.clientMessageId ||
            typeof body.content !== "string" ||
            !body.content.trim()
          )
            return json(res, MALFORMED_STATUS, { code: "refused" });
          const previous = conversation.receipts.get(body.clientMessageId);
          if (previous && !isDeepStrictEqual(previous.request, body))
            return json(res, 409, { code: "refused" });
          if (!previous) {
            if (
              conversation.receipts.size >= MAX_RECEIPTS ||
              conversation.messages.length +
                conversation.reserved +
                MESSAGES_PER_TURN >
                MAX_MESSAGES
            )
              throw new Refusal(CAPACITY_STATUS);
            conversation.protocol = body.protocol;
            conversation.reserved += MESSAGES_PER_TURN;
            conversation.receipts.set(body.clientMessageId, {
              request: body,
              result: track(
                answerMessage(conversation, body).finally(() => {
                  conversation.reserved -= MESSAGES_PER_TURN;
                }),
              ),
            });
          }
          const receipt = conversation.receipts.get(body.clientMessageId);
          const result = await receipt.result;
          if (
            result.retryable &&
            conversation.receipts.get(body.clientMessageId) === receipt
          )
            conversation.receipts.delete(body.clientMessageId);
          return json(res, result.status, result.body);
        }
        if (route[2] === "replies") {
          const result = answerCard(conversation, body);
          return json(res, result.status, result.body);
        }
        return json(res, 404, { code: "refused" });
      } catch (error) {
        if (!res.headersSent)
          json(res, error instanceof Refusal ? error.status : 503, {
            code: error instanceof Refusal ? error.code : "unavailable",
          });
        else res.end();
      }
    },
    async close() {
      shutdown.abort();
      for (const conversation of conversations.values())
        for (const res of conversation.listeners) res.end();
      await Promise.allSettled(pending);
    },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const service = createChatHandler();
  const server = createServer((req, res) => {
    void service.handle(req, res);
  });
  const close = async () => {
    await service.close();
    server.close();
    server.closeAllConnections();
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  server.listen(3001, LOOPBACK_ADDRESS, () =>
    console.log("Chat server: http://127.0.0.1:3001"),
  );
}
