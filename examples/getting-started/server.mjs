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

/** @param {import('@appsolutely-io/waypoint').Message} message */
async function* echo(message) {
  yield* `Echo: ${message.content}`.split(/(?<=\s)/);
}

/** @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} value */
function json(res, status, value) {
  res.writeHead(status, {
    "Content-Type": "application/json",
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
    if (size > MAX_BODY_BYTES) throw { status: 413, code: "refused" };
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Error();
    return body;
  } catch {
    throw { status: 400, code: "refused" };
  }
}

/** @param {{ reply?: (message: import('@appsolutely-io/waypoint').Message, context: { signal: AbortSignal }) => unknown }} options */
export function createChatHandler({ reply = echo } = {}) {
  const conversations = new Map();
  const shutdown = new AbortController();
  const stopped = new Promise((resolve) => {
    shutdown.signal.addEventListener("abort", () => resolve({ done: true }), {
      once: true,
    });
  });
  const pending = new Set();
  const make = (id, protocol = PROTOCOLS[0], title = "Chat") => {
    const item = {
      id,
      protocol,
      title,
      messages: [],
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
    for (const res of conversation.listeners) res.write(data);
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
    let turn;
    try {
      turn = await reply(structuredClone(user), { signal: shutdown.signal });
    } catch {
      return {
        status: 503,
        body: { code: "unavailable", id: "reply" },
        retryable: true,
      };
    }
    if (shutdown.signal.aborted)
      return { status: 503, body: { code: "unavailable", id: "server" } };
    if (turn?.problem) return { status: 409, body: turn.problem };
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
              const part = await Promise.race([iterator.next(), stopped]);
              if (part.done || shutdown.signal.aborted) break;
              if (typeof part.value !== "string")
                throw new Error("Invalid reply piece");
              await pause(PIECE_PAUSE_MS, undefined, {
                signal: shutdown.signal,
              });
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
      }
      if (!shutdown.signal.aborted) end(conversation, assistant);
    };
    if (streaming) {
      const task = write();
      pending.add(task);
      void task.finally(() => pending.delete(task));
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
      return { status: 400, body: { code: "refused" } };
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
        const url = new URL(req.url, "http://localhost");
        if (req.method === "POST" && url.pathname === "/negotiate") {
          const body = await readBody(req);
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
        if (req.method === "POST" && url.pathname === "/conversations") {
          const body = await readBody(req);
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
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
          });
          res.flushHeaders();
          conversation.listeners.add(res);
          res.on("close", () => conversation.listeners.delete(res));
          return;
        }
        if (req.method !== "POST") return json(res, 405, { code: "refused" });
        const body = await readBody(req);
        if (!PROTOCOLS.includes(body.protocol))
          return json(res, 409, { code: "update-required" });
        if (route[2] === "messages") {
          if (
            typeof body.clientMessageId !== "string" ||
            !body.clientMessageId ||
            typeof body.content !== "string" ||
            !body.content.trim()
          )
            return json(res, 400, { code: "refused" });
          const previous = conversation.receipts.get(body.clientMessageId);
          if (previous && !isDeepStrictEqual(previous.request, body))
            return json(res, 409, { code: "refused" });
          if (!previous) {
            conversation.protocol = body.protocol;
            conversation.receipts.set(body.clientMessageId, {
              request: body,
              result: answerMessage(conversation, body),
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
          json(res, error?.status ?? 500, {
            code: error?.code ?? "unavailable",
          });
        else res.end();
      }
    },
    async close() {
      shutdown.abort();
      for (const conversation of conversations.values())
        for (const res of conversation.listeners) res.end();
      await Promise.all(pending);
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
  server.listen(3001, "127.0.0.1", () =>
    console.log("Chat server: http://127.0.0.1:3001"),
  );
}
