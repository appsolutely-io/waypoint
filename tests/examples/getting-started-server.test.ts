import { afterEach, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import {
  createWaypointClient,
  createMemoryStorage,
} from "../../src/core/client";
import { createSseTransport } from "../../src/core/transports";
import { createBrowserHttp } from "../../src/browser/http";
import { createBrowserPlatform } from "../../src/browser/platform";
import { once } from "node:events";
import {
  createChatHandler,
  CONVERSATION_ID,
} from "../../examples/getting-started/server.mjs";
import type { Message, Block, Problem } from "../../src/protocol/generated";
import { runConformance } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";

type Turn = { content?: string; blocks?: Block[]; problem?: Problem };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
});

async function start(
  reply?: (message: Message) => Turn | AsyncIterable<string> | Promise<Turn>,
  scripted = false,
) {
  let turns: Turn[] = [];
  const service = createChatHandler({
    reply: reply ?? (() => turns.shift() ?? { content: "Reply" }),
  });
  const streams = new Set<ServerResponse>();
  const server: Server = createServer((req, res) => {
    if (req.url?.endsWith("/stream")) {
      streams.add(res);
      res.once("close", () => streams.delete(res));
    }
    void (async () => {
      if (scripted && req.url?.startsWith("/__conformance/")) {
        let text = "";
        for await (const chunk of req) text += String(chunk);
        if (req.url === "/__conformance/script")
          turns = (JSON.parse(text) as { turns: Turn[] }).turns;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify(
            req.url === "/__conformance/session" ? { headers: {} } : {},
          ),
        );
      } else await service.handle(req, res);
    })().catch(() => {
      res.writeHead(500);
      res.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No server address");
  cleanups.push(async () => {
    await service.close();
    const closed = new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    server.closeAllConnections();
    await closed;
  });
  return { url: `http://127.0.0.1:${address.port}`, streams };
}

it("has a fixed conversation and stores a complete reply before acknowledging", async () => {
  const host = await start((message) => ({
    content: `Echo: ${message.content}`,
  }));
  const request = sameOriginRequest(host.url);
  const path = `/conversations/${CONVERSATION_ID}`;
  expect((await request(path)).status).toBe(200);
  const post = {
    method: "POST",
    body: JSON.stringify({
      protocol: "1.2",
      clientMessageId: "a",
      content: "Hello",
    }),
  };
  const first = await request(path + "/messages", post);
  expect(first.status).toBe(200);
  const read = await request(path);
  expect(
    (read.body as { messages: Message[] }).messages.map(
      (message) => message.content,
    ),
  ).toEqual(["Hello", "Echo: Hello"]);
  expect(await request(path + "/messages", post)).toEqual(first);
  expect(
    (
      await request(path + "/messages", {
        ...post,
        body: JSON.stringify({
          protocol: "1.2",
          clientMessageId: "a",
          content: "Changed",
        }),
      })
    ).status,
  ).toBe(409);
  expect(
    (await request("/__conformance/session", { method: "POST" })).status,
  ).toBe(404);
});

it("streams separate assistant pieces and retains their final text for reads", async () => {
  let next!: () => void;
  const gate = new Promise<void>((resolve) => {
    next = resolve;
  });
  const host = await start(() =>
    (async function* () {
      yield "First ";
      await gate;
      yield "second";
    })(),
  );
  const request = sameOriginRequest(host.url);
  const controller = new AbortController();
  const path = `/conversations/${CONVERSATION_ID}`;
  const stream = await sameOriginStream(host.url)(path + "/stream", {
    headers: {},
    signal: controller.signal,
  });
  const frames: Record<string, unknown>[] = [];
  let first!: () => void;
  let ended!: () => void;
  const started = new Promise<void>((resolve) => {
    first = resolve;
  });
  const completed = new Promise<void>((resolve) => {
    ended = resolve;
  });
  const reading = (async () => {
    let buffer = "";
    for await (const chunk of stream) {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const frame = JSON.parse(
          buffer.slice(0, end).replace(/^data: /, ""),
        ) as Record<string, unknown>;
        buffer = buffer.slice(end + 2);
        frames.push(frame);
        if (frame.text === "First ") first();
        if (frame.role === "assistant" || frame.type === "message.end") {
          if (
            frame.type === "message.end" &&
            frames.some((value) => value.text === "second")
          ) {
            ended();
            return;
          }
        }
      }
    }
  })();
  try {
    await request(path + "/messages", {
      method: "POST",
      body: JSON.stringify({
        protocol: "1.2",
        clientMessageId: "stream",
        content: "Hello",
      }),
    });
    await started;
    expect(frames.some((frame) => frame.text === "second")).toBe(false);
    next();
    await completed;
    expect((await request(path)).body).toMatchObject({
      messages: [
        { clientMessageId: "stream" },
        { content: "First second", status: "completed" },
      ],
    });
    const sequences = frames.map((frame) => frame.sequence as number);
    expect(sequences).toEqual([...new Set(sequences)].sort((a, b) => a - b));
  } finally {
    next();
    controller.abort();
    await reading.catch(() => {});
  }
});

it("rejects malformed and over-limit bodies without mutating a conversation", async () => {
  const host = await start();
  const path = `${host.url}/conversations/${CONVERSATION_ID}/messages`;
  expect((await fetch(path, { method: "POST", body: "{" })).status).toBe(400);
  expect(
    (await fetch(path, { method: "POST", body: "x".repeat(70000) })).status,
  ).toBe(413);
  expect(
    (
      await fetch(path, {
        method: "POST",
        body: JSON.stringify({ protocol: "1.2", content: "Missing id" }),
      })
    ).status,
  ).toBe(400);
});

it("passes the real app-host conformance suite through an external script wrapper", async () => {
  const host = await start(undefined, true);
  const result = await runConformance({
    baseUrl: host.url,
    profile: "app-host",
    request: sameOriginRequest(host.url),
    stream: sameOriginStream(host.url),
  });
  expect(result.failures).toEqual([]);
  expect(result.passed).toBe(true);
  for (const scenario of [
    "negotiation",
    "unbound 1.0 compatibility",
    "optimistic replay",
    "closed failures",
    "blocks and fallback",
    "drop then refetch",
    "one answer per card",
    "client message ids",
  ])
    expect(result.scenarios).toContain(scenario);
  expect(result.skipped?.length).toBeGreaterThan(0);
}, 20000);

it("answers a top-level buttons block once and replays the accepted answer", async () => {
  const host = await start(() => ({
    blocks: [
      {
        type: "buttons",
        id: "choice",
        fallback: "Choose",
        body: {
          actions: [
            { id: "yes", label: "Yes" },
            { id: "no", label: "No" },
          ],
        },
      },
    ],
  }));
  const request = sameOriginRequest(host.url);
  const path = `/conversations/${CONVERSATION_ID}`;
  await request(path + "/messages", {
    method: "POST",
    body: JSON.stringify({
      protocol: "1.2",
      clientMessageId: "card",
      content: "Choose",
    }),
  });
  const answer = {
    protocol: "1.2",
    kind: "action",
    clientReplyId: "answer",
    blockId: "choice",
    actionId: "yes",
  };
  const post = (value: unknown) =>
    request(path + "/replies", { method: "POST", body: JSON.stringify(value) });
  const first = await post(answer);
  expect(first.status).toBe(200);
  expect(await post(answer)).toEqual(first);
  expect(
    (await post({ ...answer, clientReplyId: "other", actionId: "no" })).status,
  ).toBe(409);
  expect((await request(path)).body).toMatchObject({
    messages: [
      {},
      {
        blocks: [
          {
            answered: true,
            answer: { clientReplyId: "answer", actionId: "yes" },
          },
        ],
      },
    ],
  });
});

it("allows a failed callback to recover under the same message id and joins concurrent replay", async () => {
  let calls = 0;
  const host = await start(async () => {
    calls++;
    if (calls === 1) throw new Error("Temporary failure");
    await Promise.resolve();
    return { content: "Recovered" };
  });
  const request = sameOriginRequest(host.url);
  const path = `/conversations/${CONVERSATION_ID}`;
  const post = () =>
    request(path + "/messages", {
      method: "POST",
      body: JSON.stringify({
        protocol: "1.2",
        clientMessageId: "retry",
        content: "Hello",
      }),
    });
  expect((await post()).status).toBeGreaterThanOrEqual(500);
  const [a, b] = await Promise.all([post(), post()]);
  expect(a.status).toBe(200);
  expect(b).toEqual(a);
  expect(calls).toBe(2);
  expect((await request(path)).body).toMatchObject({
    messages: [{ clientMessageId: "retry" }, { content: "Recovered" }],
  });
});

it("recovers an unbound real client after the server closes its SSE connection", async () => {
  const host = await start();
  const http = createBrowserHttp(host.url);
  let open = 0;
  let opened!: () => void;
  let reopened!: () => void;
  const initial = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const recovered = new Promise<void>((resolve) => {
    reopened = resolve;
  });
  const client = createWaypointClient({
    accountId: "demo",
    conversationId: CONVERSATION_ID,
    platform: createBrowserPlatform(),
    storage: createMemoryStorage(),
    transport: createSseTransport(http.request, {
      subscribe(path, chunk, status) {
        return http.stream.subscribe(path, chunk, (value) => {
          status(value);
          if (value === "open") {
            if (++open === 1) opened();
            else reopened();
          }
        });
      },
    }),
  });
  try {
    await client.ready;
    await initial;
    expect(host.streams.size).toBe(1);
    for (const response of host.streams) response.end();
    await recovered;
    const reply = new Promise<void>((resolve) => {
      const stop = client.subscribe(() => {
        if (
          client
            .getSnapshot()
            .conversation?.messages.some(
              (message) =>
                message.role === "assistant" && message.status === "completed",
            )
        ) {
          stop();
          resolve();
        }
      });
    });
    await client.setDraft("After reconnect");
    expect(await client.send()).toBe(true);
    await reply;
    expect(open).toBe(2);
  } finally {
    client.dispose();
  }
});
