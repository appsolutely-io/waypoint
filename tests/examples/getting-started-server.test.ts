import { afterEach, expect, it, vi } from "vitest";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  createWaypointClient,
  createMemoryStorage,
} from "../../src/core/client";
import { createSseTransport } from "../../src/core/transports";
import { createBrowserHttp } from "../../src/browser/http";
import { createBrowserPlatform } from "../../src/browser/platform";
import { once, getEventListeners } from "node:events";
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createServer as createViteServer } from "vite";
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

import Ajv2020 from "ajv/dist/2020.js";
import schema from "../../src/protocol/schema.json";

const validator = new Ajv2020({ strict: false, allErrors: true });
validator.addSchema(schema);
const wireErrors: string[] = [];
function checkWire(
  name: "Problem" | "Conversation" | "Frame",
  value: unknown,
): void {
  const valid = validator.getSchema(
    `https://waypoint.example/schema#/$defs/${name}`,
  )!;
  if (!valid(value))
    wireErrors.push(`${name}: ${JSON.stringify(valid.errors)}`);
}
function observeWire(req: IncomingMessage, res: ServerResponse): void {
  let body = "";
  const streaming = (): boolean =>
    req.url?.endsWith("/stream") === true && res.statusCode === 200;
  const inspect = (chunk: unknown): void => {
    if (chunk === undefined || chunk === null || typeof chunk === "function")
      return;
    body += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    if (!streaming()) return;
    let end: number;
    while ((end = body.indexOf("\n\n")) >= 0) {
      const packet = body.slice(0, end);
      body = body.slice(end + 2);
      const data = packet
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) checkWire("Frame", JSON.parse(data));
    }
  };
  const write = res.write;
  vi.spyOn(res, "write").mockImplementation(
    (chunk: unknown, ...args: unknown[]) => {
      inspect(chunk);
      return Reflect.apply(write, res, [chunk, ...args]) as boolean;
    },
  );
  const end = res.end;
  vi.spyOn(res, "end").mockImplementation(
    (chunk: unknown, ...args: unknown[]) => {
      inspect(chunk);
      if (!streaming() && body) {
        const value = JSON.parse(body) as unknown;
        if (res.statusCode >= 400) checkWire("Problem", value);
        else if (
          (req.method === "GET" &&
            /^\/conversations\/[^/]+$/.test(req.url ?? "")) ||
          (req.method === "POST" && req.url === "/conversations")
        )
          checkWire("Conversation", value);
      }
      return Reflect.apply(end, res, [chunk, ...args]) as ServerResponse;
    },
  );
}

type Turn = { content?: string; blocks?: Block[]; problem?: Problem };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.restoreAllMocks();
  expect(wireErrors.splice(0)).toEqual([]);
});

async function start(
  reply?: (
    message: Message,
    context: { signal: AbortSignal },
  ) => Turn | AsyncIterable<string> | Promise<Turn | AsyncIterable<string>>,
  scripted = false,
  allowedHosts: readonly string[] = [],
  allowedOrigins: readonly string[] = [],
  port = 0,
) {
  let turns: Turn[] = [];
  const service = createChatHandler({
    allowedHosts,
    allowedOrigins,
    reply: reply ?? (() => turns.shift() ?? { content: "Reply" }),
  });
  const streams = new Set<ServerResponse>();
  const server: Server = createServer((req, res) => {
    observeWire(req, res);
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
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No server address");
  cleanups.push(async () => {
    await service.close();
    if (!server.listening) return;
    const closed = new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    server.closeAllConnections();
    await closed;
  });
  return { url: `http://127.0.0.1:${address.port}`, streams, service, server };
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
    headers: { "Content-Type": "application/json" },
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
    (
      await request("/__conformance/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      })
    ).status,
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
        const packet = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (packet.startsWith(":")) continue;
        const frame = JSON.parse(packet.replace(/^data: /, "")) as Record<
          string,
          unknown
        >;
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
      headers: { "Content-Type": "application/json" },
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
  expect(
    (
      await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "x".repeat(70000),
      })
    ).status,
  ).toBe(413);
  expect(
    (
      await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
    headers: { "Content-Type": "application/json" },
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
    request(path + "/replies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
    });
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
      headers: { "Content-Type": "application/json" },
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

async function raw(
  host: { url: string },
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      host.url,
      { path, method: body === undefined ? "GET" : "POST", headers },
      (res) => {
        let text = "";
        res.on("data", (chunk: Buffer) => {
          text += chunk.toString();
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode!,
            body: JSON.parse(text) as unknown,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
const messagePath = `/conversations/${CONVERSATION_ID}/messages`;
const jsonHeaders = { "Content-Type": "application/json" };
const input = (id: string, protocol = "1.2") =>
  JSON.stringify({ protocol, clientMessageId: id, content: id });

it("admits loopback or allowed hosts and only matching origins", async () => {
  const host = await start(undefined, false, ["chat.test"]);
  for (const Host of ["localhost", "127.0.0.1", "[::1]", "chat.test"]) {
    expect(
      (await raw(host, `/conversations/${CONVERSATION_ID}`, { Host })).status,
    ).toBe(200);
    expect(
      (
        await raw(host, `/conversations/${CONVERSATION_ID}`, {
          Host,
          Origin: `http://${Host}`,
        })
      ).status,
    ).toBe(200);
  }
  expect(
    (
      await raw(host, `/conversations/${CONVERSATION_ID}`, {
        Host: "evil.test",
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await raw(
        host,
        messagePath,
        { ...jsonHeaders, Host: "localhost", Origin: "https://evil.test" },
        input("cross-site"),
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await raw(
        host,
        messagePath,
        { ...jsonHeaders, Host: "localhost", Origin: "null" },
        input("opaque"),
      )
    ).status,
  ).toBe(403);
});

it.each([
  ["localhost:80", "https://localhost:80", 200],
  ["localhost:443", "https://localhost:443", 200],
  ["localhost", "https://localhost:443", 200],
  ["localhost:80", "http://localhost", 200],
  ["localhost:80", "https://localhost", 403],
  ["localhost:81", "https://localhost:80", 403],
] as const)(
  "normalizes matching Origin ports %s / %s",
  async (Host, Origin, status) => {
    const host = await start();
    expect(
      (await raw(host, `/conversations/${CONVERSATION_ID}`, { Host, Origin }))
        .status,
    ).toBe(status);
  },
);

it("requires JSON POSTs and accepts parameterized JSON", async () => {
  const host = await start();
  for (const type of ["text/plain", "application/x-www-form-urlencoded"]) {
    expect(
      (await raw(host, messagePath, { "Content-Type": type }, input(type)))
        .status,
    ).toBe(415);
  }
  expect(
    (
      await raw(
        host,
        messagePath,
        { "Content-Type": "Application/JSON; charset=utf-8" },
        input("json"),
      )
    ).status,
  ).toBe(200);
});

it.each([
  ["/negotiate", { supported: ["1.2"] }],
  ["/negotiate", { protocol: null, supported: ["1.2"] }],
  ["/negotiate", { protocol: 0, supported: ["1.2"] }],
  ["/negotiate", { protocol: {}, supported: ["1.2"] }],
  ["/negotiate", { protocol: [], supported: ["1.2"] }],
  ["/negotiate", { protocol: "", supported: ["1.2"] }],
  ["/negotiate", { protocol: "1.0", supported: 5 }],
  ["/negotiate", { protocol: "1.0", supported: "1.2" }],
  ["/negotiate", { protocol: "1.0", supported: [null] }],
  [
    "/negotiate",
    { protocol: "1.0", supported: ["1.2"], offer: { capabilities: 5 } },
  ],
  [
    "/negotiate",
    { protocol: "1.0", supported: ["1.2"], offer: { capabilities: [null] } },
  ],
  ["/conversations", { protocol: { value: "1.2" } }],
  ["/conversations", { protocol: "unknown" }],
  ["/conversations", { protocol: "1.2", title: 5 }],
  [messagePath, { protocol: null, clientMessageId: "a", content: "a" }],
] as const)("rejects malformed wire input at %s: %j", async (path, body) => {
  const host = await start();
  expect(
    (await raw(host, path, jsonHeaders, JSON.stringify(body))).status,
  ).toBe(400);
});

it.each([{ supported: [] }, { supported: ["unknown"] }])(
  "refuses negotiation with no supported version overlap: $supported",
  async ({ supported }) => {
    const host = await start();
    const result = await raw(
      host,
      "/negotiate",
      jsonHeaders,
      JSON.stringify({ protocol: "1.0", supported }),
    );
    expect(result.status).toBe(409);
    expect(result.body).toEqual({
      code: "update-required",
      id: expect.any(String),
    });
  },
);

it.each([
  "/conversations/%ZZ",
  "//",
  "http://other.test/conversations/x",
  "/conversations/../negotiate",
  "/conversations\\x",
])("rejects a malformed request target %s", async (path) => {
  const host = await start();
  const result = await raw(host, path, {});
  expect(result).toEqual({
    status: 400,
    body: { code: "refused", id: expect.any(String) },
  });
});

it("bounds conversations and titles without changing existing data", async () => {
  const host = await start();
  expect(
    (
      await raw(
        host,
        "/conversations",
        jsonHeaders,
        JSON.stringify({ protocol: "1.2", title: "x".repeat(121) }),
      )
    ).status,
  ).toBe(400);
  for (let index = 1; index < 16; index++)
    expect(
      (
        await raw(
          host,
          "/conversations",
          jsonHeaders,
          JSON.stringify({ protocol: "1.2", title: "x".repeat(120) }),
        )
      ).status,
    ).toBe(200);
  expect(
    (
      await raw(
        host,
        "/conversations",
        jsonHeaders,
        JSON.stringify({ protocol: "1.2" }),
      )
    ).status,
  ).toBe(429);
  expect(
    (await raw(host, `/conversations/${CONVERSATION_ID}`, {})).status,
  ).toBe(200);
});

it("reserves both message slots during a pending reply and preserves replay at capacity", async () => {
  let hold = false;
  let held = false;
  let release!: (turn: Turn) => void;
  const host = await start(() => {
    if (hold && !held) {
      held = true;
      return new Promise<Turn>((resolve) => {
        release = resolve;
      });
    }
    return { content: "Reply" };
  });
  for (let index = 0; index < 31; index++)
    expect(
      (await raw(host, messagePath, jsonHeaders, input(String(index)))).status,
    ).toBe(200);
  hold = true;
  const last = raw(host, messagePath, jsonHeaders, input("last"));
  try {
    await vi.waitFor(() => expect(held).toBe(true));
    expect(
      (await raw(host, messagePath, jsonHeaders, input("overflow"))).status,
    ).toBe(429);
    const replay = raw(host, messagePath, jsonHeaders, input("last"));
    release({ content: "Final" });
    const accepted = await last;
    expect(accepted.status).toBe(200);
    expect(await replay).toEqual(accepted);
    expect(await raw(host, messagePath, jsonHeaders, input("last"))).toEqual(
      accepted,
    );
    const result = await raw(host, `/conversations/${CONVERSATION_ID}`, {});
    const messages = (result.body as { messages: Message[] }).messages;
    expect(messages).toHaveLength(64);
    expect(messages[0]?.content).toBe("0");
    expect(messages.at(-1)?.content).toBe("Final");
  } finally {
    release?.({ content: "Final" });
    await last;
  }
});

it("admits the final message pairs after a reply failure and a stopped reader", async () => {
  let entered!: () => void;
  const admitted = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const host = await start((message) => {
    if (message.clientMessageId === "failed-before-final")
      throw new Error("Reply unavailable");
    if (message.clientMessageId === "final-second") entered();
    return { content: "Reply" };
  });
  for (let index = 0; index < 30; index++)
    expect(
      (await raw(host, messagePath, jsonHeaders, input(String(index)))).status,
    ).toBe(200);
  expect(
    (await raw(host, messagePath, jsonHeaders, input("failed-before-final")))
      .status,
  ).toBe(503);
  const req = httpRequest(
    `${host.url}/conversations/${CONVERSATION_ID}/stream`,
  );
  const response = new Promise<IncomingMessage>((resolve) =>
    req.on("response", (res) => {
      res.pause();
      resolve(res);
    }),
  );
  req.on("error", () => {});
  req.end();
  const paused = await response;
  const stream = [...host.streams][0]!;
  stream.write(`: ${"x".repeat(8 * 1024 * 1024)}\n\n`);
  const first = raw(host, messagePath, jsonHeaders, input("final-first"));
  let second: ReturnType<typeof raw> | undefined;
  try {
    second = raw(host, messagePath, jsonHeaders, input("final-second"));
    expect(
      await Promise.race([admitted.then(() => true), second.then(() => false)]),
    ).toBe(true);
    paused.resume();
    const results = await Promise.all([first, second]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(
      (await raw(host, messagePath, jsonHeaders, input("overflow"))).status,
    ).toBe(429);
    expect(
      await raw(host, messagePath, jsonHeaders, input("final-first")),
    ).toEqual(results[0]);
    const read = await raw(host, `/conversations/${CONVERSATION_ID}`, {});
    const messages = (read.body as { messages: Message[] }).messages;
    expect(messages).toHaveLength(64);
    expect(
      messages
        .filter((message) => message.role === "user")
        .slice(-2)
        .map((message) => message.clientMessageId),
    ).toEqual(["final-first", "final-second"]);
  } finally {
    paused.resume();
    await Promise.all([first, second]);
    paused.destroy();
    req.destroy();
  }
});

it("locks protocol for stored and pending messages and lets an empty conversation choose", async () => {
  let release!: (turn: Turn) => void;
  let held = false;
  const host = await start(() => {
    if (!held) {
      held = true;
      return new Promise<Turn>((resolve) => {
        release = resolve;
      });
    }
    return { content: "Reply" };
  });
  const first = raw(host, messagePath, jsonHeaders, input("first", "1.0"));
  try {
    await vi.waitFor(() => expect(held).toBe(true));
    expect(
      await raw(host, messagePath, jsonHeaders, input("different")),
    ).toEqual({
      status: 409,
      body: { code: "update-required", id: expect.any(String) },
    });
    release({ content: "First" });
    expect((await first).status).toBe(200);
    expect(
      await raw(host, messagePath, jsonHeaders, input("different")),
    ).toEqual({
      status: 409,
      body: { code: "update-required", id: expect.any(String) },
    });
    expect(
      (await raw(host, `/conversations/${CONVERSATION_ID}`, {})).body,
    ).toMatchObject({ protocol: "1.0" });
  } finally {
    release?.({ content: "First" });
    await first;
  }
});

it("bounds simultaneous streams", async () => {
  const host = await start();
  const responses: Response[] = [];
  try {
    for (let index = 0; index < 4; index++) {
      const response = await fetch(
        `${host.url}/conversations/${CONVERSATION_ID}/stream`,
      );
      expect(response.status).toBe(200);
      responses.push(response);
    }
    expect(
      (await fetch(`${host.url}/conversations/${CONVERSATION_ID}/stream`))
        .status,
    ).toBe(429);
  } finally {
    await Promise.all(responses.map((response) => response.body?.cancel()));
  }
});

it("does not expose foreign thrown codes", async () => {
  const host = await start(() => {
    throw { status: 418, code: "private-provider-code" };
  });
  expect(
    await raw(host, messagePath, jsonHeaders, input("foreign")),
  ).toMatchObject({ status: 503, body: { code: "unavailable" } });
});

it("closes while the reply factory hangs and removes its abort listener", async () => {
  let signal: AbortSignal | undefined;
  const host = await start((_message, context) => {
    signal = context.signal;
    return new Promise<Turn>(() => {});
  });
  const controller = new AbortController();
  const pending = fetch(host.url + messagePath, {
    method: "POST",
    headers: jsonHeaders,
    body: input("hanging"),
    signal: controller.signal,
  });
  try {
    await vi.waitFor(() => expect(signal).toBeDefined());
    await host.service.close();
    expect(signal?.aborted).toBe(true);
    await vi.waitFor(async () => expect((await pending).status).toBe(503));
    expect(getEventListeners(signal!, "abort")).toHaveLength(0);
  } finally {
    controller.abort();
    await pending.catch(() => {});
  }
});

it("uses one abort listener through stream pieces and removes it on completion", async () => {
  let signal: AbortSignal | undefined;
  const counts: number[] = [];
  const host = await start((_message, context) => {
    signal = context.signal;
    return (async function* () {
      for (let index = 0; index < 3; index++) {
        counts.push(getEventListeners(context.signal, "abort").length);
        yield "piece";
      }
    })();
  });
  expect(
    (await raw(host, messagePath, jsonHeaders, input("listeners"))).status,
  ).toBe(200);
  await vi.waitFor(async () =>
    expect(
      (await raw(host, `/conversations/${CONVERSATION_ID}`, {})).body,
    ).toMatchObject({ messages: [{}, { status: "completed" }] }),
  );
  expect(counts).toEqual([1, 1, 1]);
  expect(getEventListeners(signal!, "abort")).toHaveLength(0);
});

it("admits Vite's object proxy without changeOrigin", async () => {
  const host = await start();
  const vite = await createViteServer({
    configFile: false,
    root: process.cwd(),
    cacheDir: ".api-temp/getting-started-proxy",
    envFile: false,
    server: {
      host: "127.0.0.1",
      port: 0,
      proxy: { "/api": { target: host.url, rewrite: (path) => path.slice(4) } },
    },
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: "silent",
  });
  try {
    await vite.listen();
    const base = vite.resolvedUrls?.local[0];
    if (!base) throw new Error("No proxy address");
    expect(
      (
        await fetch(new URL("api" + messagePath, base), {
          method: "POST",
          headers: { ...jsonHeaders, Origin: new URL(base).origin },
          body: input("proxy"),
        })
      ).status,
    ).toBe(200);
  } finally {
    await vite.close();
  }
});

it("maps a foreign request-stream exception to unavailable", async () => {
  const service = createChatHandler();
  const req = {
    headers: { host: "localhost", ...jsonHeaders },
    method: "POST",
    url: "/negotiate",
    async *[Symbol.asyncIterator]() {
      throw { status: 418, code: "private-provider-code" };
    },
  } as unknown as IncomingMessage;
  req.headers["content-type"] = "application/json";
  const writeHead = vi.fn();
  const end = vi.fn();
  try {
    await service.handle(req, {
      writeHead,
      end,
      headersSent: false,
    } as unknown as ServerResponse);
    expect(writeHead).toHaveBeenCalledWith(503, expect.any(Object));
    expect(JSON.parse(end.mock.calls[0]![0] as string)).toEqual({
      code: "unavailable",
      id: expect.any(String),
    });
  } finally {
    await service.close();
  }
});

it("closes a backlogged reader within the backlog-plus-frame bound and preserves messages", async () => {
  const reply = "x".repeat(262144);
  const host = await start(() => ({ content: reply }));
  const req = httpRequest(
    `${host.url}/conversations/${CONVERSATION_ID}/stream`,
  );
  const response = new Promise<IncomingMessage>((resolve) =>
    req.on("response", (res) => {
      res.pause();
      resolve(res);
    }),
  );
  req.on("error", () => {});
  req.end();
  const paused = await response;
  expect(host.streams.size).toBe(1);
  const stream = [...host.streams][0]!;
  const write = vi.mocked(stream.write).getMockImplementation()!;
  let peak = 0;
  let largestFrame = 0;
  vi.spyOn(stream, "write").mockImplementation(
    (chunk: unknown, ...args: unknown[]) => {
      largestFrame = Math.max(
        largestFrame,
        Buffer.byteLength(Buffer.isBuffer(chunk) ? chunk : String(chunk)),
      );
      const result = Reflect.apply(write, stream, [chunk, ...args]) as boolean;
      peak = Math.max(peak, stream.writableLength);
      return result;
    },
  );
  try {
    for (let index = 0; index < 32 && !stream.destroyed; index++) {
      expect(
        (await raw(host, messagePath, jsonHeaders, input(`stalled-${index}`)))
          .status,
      ).toBe(200);
    }
    await vi.waitFor(() => expect(stream.destroyed).toBe(true));
    expect(peak).toBeGreaterThan(1024 * 1024);
    expect(peak).toBeLessThanOrEqual(1024 * 1024 + largestFrame);
    expect(
      (await raw(host, `/conversations/${CONVERSATION_ID}`, {})).body,
    ).toMatchObject({
      messages: expect.arrayContaining([
        expect.objectContaining({ role: "assistant", content: reply }),
      ]),
    });
  } finally {
    paused.destroy();
    req.destroy();
  }
});

it("bounds cached refusals even when no message was accepted", async () => {
  const host = await start(() => ({
    problem: { code: "refused", id: "example" },
  }));
  for (let index = 0; index < 64; index++)
    expect(
      (await raw(host, messagePath, jsonHeaders, input(String(index)))).status,
    ).toBe(409);
  expect(
    (await raw(host, messagePath, jsonHeaders, input("overflow"))).status,
  ).toBe(429);
});
it("closes while a reply iterator hangs", async () => {
  let signal: AbortSignal | undefined;
  const host = await start((_message, context) => {
    signal = context.signal;
    return (async function* () {
      await new Promise<void>(() => {});
      yield "unreachable";
    })();
  });
  expect(
    (await raw(host, messagePath, jsonHeaders, input("iterator"))).status,
  ).toBe(200);
  await host.service.close();
  expect(getEventListeners(signal!, "abort")).toHaveLength(0);
});

async function proxy(host: { url: string }, short = false) {
  const reservation = createServer();
  await new Promise<void>((resolve) =>
    reservation.listen(0, "127.0.0.1", resolve),
  );
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("No proxy port");
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  const vite = await createViteServer({
    configFile: false,
    envFile: false,
    root: process.cwd(),
    cacheDir: ".api-temp/getting-started-proxy",
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      host: "127.0.0.1",
      port: address.port,
      strictPort: true,
      proxy: short
        ? { "/conversations": host.url }
        : { "/api": { target: host.url, rewrite: (path) => path.slice(4) } },
    },
  });
  await vite.listen();
  cleanups.push(async () => {
    await vite.close();
  });
  const base = vite.resolvedUrls?.local[0];
  if (!base) throw new Error("No proxy address");
  return new URL(base).origin;
}

it("opens an idle stream through a real proxy before and after server restart", async () => {
  const host = await start();
  const origin = await proxy(host);
  const read = async () => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 700);
    try {
      const response = await fetch(
        `${origin}/api/conversations/${CONVERSATION_ID}/stream`,
        { signal: abort.signal },
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain(
        ": open\n\n",
      );
      await reader.cancel();
      reader.releaseLock();
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  };
  await read();
  await host.service.close();
  host.server.closeAllConnections();
  await new Promise<void>((resolve) => host.server.close(() => resolve()));
  await start(undefined, false, [], [], Number(new URL(host.url).port));
  await read();
});

it("refuses the short string proxy with one origin hint and admits its exact allowedOrigin", async () => {
  const hints = vi.spyOn(console, "warn").mockImplementation(() => {});
  const host = await start();
  const origin = await proxy(host, true);
  const post = () =>
    fetch(origin + messagePath, {
      method: "POST",
      headers: { ...jsonHeaders, Origin: origin },
      body: input("string-proxy"),
    });
  expect((await post()).status).toBe(403);
  expect((await post()).status).toBe(403);
  const originHints = hints.mock.calls.filter(
    ([value]) => typeof value === "string" && value.includes("allowedOrigins"),
  );
  expect(originHints).toHaveLength(1);
  const hint = originHints[0]![0] as string;
  expect(hint).toContain(JSON.stringify(origin));
  expect(hint).toContain(JSON.stringify(new URL(host.url).host));
  expect(hint).toMatch(/object.*changeOrigin/);
  expect(hint).toContain("allowedOrigins");
  await host.service.close();
  host.server.closeAllConnections();
  await new Promise<void>((resolve) => host.server.close(() => resolve()));
  const allowed = await start(
    undefined,
    false,
    [],
    [origin],
    Number(new URL(host.url).port),
  );
  expect((await post()).status).toBe(200);
  expect(
    (
      await raw(
        allowed,
        messagePath,
        { ...jsonHeaders, Origin: "http://localhost:9" },
        input("other-origin"),
      )
    ).status,
  ).toBe(403);
});

it("bounds remembered origin hints without trusting other loopback origins", async () => {
  const hints = vi.spyOn(console, "warn").mockImplementation(() => {});
  const host = await start(undefined, false, [], ["https://page.test"]);
  for (let index = 0; index < 40; index++) {
    expect(
      (
        await raw(
          host,
          messagePath,
          { ...jsonHeaders, Origin: `http://localhost:${10000 + index}` },
          input("origin"),
        )
      ).status,
    ).toBe(403);
  }
  expect(hints).toHaveBeenCalledTimes(32);
  await raw(
    host,
    messagePath,
    { ...jsonHeaders, Origin: "http://localhost:10000" },
    input("again"),
  );
  expect(hints).toHaveBeenCalledTimes(32);
  expect(
    (
      await raw(
        host,
        messagePath,
        { ...jsonHeaders, Origin: "https://page.test" },
        input("allowed"),
      )
    ).status,
  ).toBe(200);
});

it("writes millisecond createdAt on both schema-valid messages", async () => {
  const host = await start();
  const before = Date.now();
  expect(
    (await raw(host, messagePath, jsonHeaders, input("timestamps"))).status,
  ).toBe(200);
  const read = await raw(host, `/conversations/${CONVERSATION_ID}`, {});
  const messages = (read.body as { messages: Message[] }).messages;
  expect(messages).toHaveLength(2);
  for (const message of messages) {
    expect(message.createdAt).toBeGreaterThanOrEqual(before);
    expect(message.createdAt).toBeLessThanOrEqual(Date.now());
  }
});

it.each([
  "largest input",
  "large reply",
  "same-tick frames",
  "concurrent replies",
  "immediate iterator",
])("keeps a reading stream for %s", async (kind) => {
  const overhead = Buffer.byteLength(
    JSON.stringify({ protocol: "1.2", clientMessageId: "large", content: "" }),
  );
  const content =
    kind === "largest input" ? "x".repeat(65536 - overhead) : "hello";
  const replyText = "y".repeat(70000);
  const host = await start(() =>
    kind === "immediate iterator"
      ? (async function* () {
          for (let index = 0; index < 20; index++) yield replyText;
        })()
      : {
          content: replyText,
          blocks:
            kind === "same-tick frames"
              ? Array.from({ length: 4 }, (_, index) => ({
                  type: "markdown",
                  id: String(index),
                  fallback: "x".repeat(35000),
                  body: { text: "x".repeat(35000) },
                }))
              : [],
        },
  );
  const abort = new AbortController();
  const response = await fetch(
    `${host.url}/conversations/${CONVERSATION_ID}/stream`,
    { signal: abort.signal },
  );
  let text = "";
  let buffer = "";
  let ended = 0;
  const expectedReplies = kind === "concurrent replies" ? 3 : 1;
  let blocks = 0;
  const roles = new Map<string, string>();
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const reading = (async () => {
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) return;
        const chunk = decoder.decode(part.value, { stream: true });
        text += chunk;
        buffer += chunk;
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const packet = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (packet.startsWith(":")) continue;
          const frame = JSON.parse(packet.replace(/^data: /, "")) as {
            type: string;
            messageId: string;
            role?: string;
          };
          if (frame.role) roles.set(frame.messageId, frame.role);
          if (frame.type === "block") blocks++;
          if (
            frame.type === "message.end" &&
            roles.get(frame.messageId) === "assistant"
          ) {
            if (++ended === expectedReplies) return;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  })();
  reading.catch(() => {});
  try {
    const body = JSON.stringify({
      protocol: "1.2",
      clientMessageId: "large",
      content,
    });
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(65536);
    if (kind === "concurrent replies") {
      const results = await Promise.all(
        Array.from({ length: expectedReplies }, (_, index) =>
          raw(
            host,
            messagePath,
            jsonHeaders,
            JSON.stringify({
              protocol: "1.2",
              clientMessageId: `concurrent-${index}`,
              content,
            }),
          ),
        ),
      );
      expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
    } else
      expect((await raw(host, messagePath, jsonHeaders, body)).status).toBe(
        200,
      );
    await vi.waitFor(() => expect(ended).toBe(expectedReplies), {
      timeout: 3000,
    });
    if (kind === "immediate iterator")
      expect(text.split(replyText)).toHaveLength(21);
    expect(text).toContain(replyText);
    expect(blocks).toBe(kind === "same-tick frames" ? 4 : 0);
    if (kind === "largest input") expect(Buffer.byteLength(body)).toBe(65536);
  } finally {
    abort.abort();
    await reading.catch(() => {});
  }
});

it("returns schema-valid full capacity and method/path problems", async () => {
  const host = await start();
  expect((await raw(host, "/missing", {})).status).toBe(404);
  expect((await raw(host, messagePath, {})).status).toBe(405);
  for (let index = 0; index < 32; index++)
    await raw(host, messagePath, jsonHeaders, input(String(index)));
  expect(
    (await raw(host, messagePath, jsonHeaders, input("full"))).body,
  ).toMatchObject({ code: "full", id: expect.any(String) });
});

it("returns 413 and closes a finite oversized upload reliably", async () => {
  const host = await start();
  for (const size of [70000, 3000000]) {
    const response = await fetch(host.url + messagePath, {
      method: "POST",
      headers: jsonHeaders,
      body: "x".repeat(size),
    });
    expect(response.status).toBe(413);
    expect(response.headers.get("connection")).toBe("close");
    checkWire("Problem", await response.json());
  }
});

it("returns 413 within a bounded drain time when an oversized sender never finishes", async () => {
  const host = await start();
  const req = httpRequest(host.url, {
    path: messagePath,
    method: "POST",
    headers: jsonHeaders,
  });
  req.on("error", () => {});
  const response = new Promise<IncomingMessage>((resolve) =>
    req.on("response", resolve),
  );
  req.write("x".repeat(70000));
  const began = Date.now();
  try {
    const result = await response;
    expect(result.statusCode).toBe(413);
    expect(Date.now() - began).toBeLessThan(1500);
    let body = "";
    for await (const chunk of result) body += String(chunk);
    checkWire("Problem", JSON.parse(body));
    expect(result.headers.connection).toBe("close");
  } finally {
    req.destroy();
  }
});

it("returns the stream place when four subscriptions close", async () => {
  const host = await start();
  for (let index = 0; index < 4; index++) {
    const response = await fetch(
      `${host.url}/conversations/${CONVERSATION_ID}/stream`,
    );
    expect(response.status).toBe(200);
    await response.body?.cancel();
  }
  await vi.waitFor(() => expect(host.streams.size).toBe(0));
  const fifth = await fetch(
    `${host.url}/conversations/${CONVERSATION_ID}/stream`,
  );
  try {
    expect(fifth.status).toBe(200);
  } finally {
    await fifth.body?.cancel();
  }
});

it("returns the reply iterator so the generator finally runs on close", async () => {
  let finalized = false;
  const host = await start(() =>
    (async function* () {
      try {
        for (;;) yield "piece";
      } finally {
        finalized = true;
      }
    })(),
  );
  expect(
    (await raw(host, messagePath, jsonHeaders, input("return"))).status,
  ).toBe(200);
  await host.service.close();
  await vi.waitFor(() => expect(finalized).toBe(true));
});

it("does not let a stopped reader delay another conversation", async () => {
  const host = await start(() => ({ content: "Reply" }));
  const abort = new AbortController();
  const response = await fetch(
    `${host.url}/conversations/${CONVERSATION_ID}/stream`,
    { signal: abort.signal },
  );
  const blocked = [...host.streams][0]!;
  blocked.cork();
  blocked.write(`: ${"x".repeat(2 * 1024 * 1024)}\n\n`);
  const pending = raw(host, messagePath, jsonHeaders, input("blocked"));
  const created = await raw(
    host,
    "/conversations",
    jsonHeaders,
    JSON.stringify({ protocol: "1.2" }),
  );
  const id = (created.body as { id: string }).id;
  const other = await fetch(`${host.url}/conversations/${id}/stream`, {
    signal: abort.signal,
  });
  const reader = other.body!.getReader();
  const received = (async () => {
    let text = "";
    while (!text.includes('"status":"completed"')) {
      const part = await reader.read();
      if (part.done) break;
      text += new TextDecoder().decode(part.value);
    }
    return text;
  })();
  received.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = Promise.all([
      raw(
        host,
        `/conversations/${id}/messages`,
        jsonHeaders,
        input("independent"),
      ),
      received,
    ]);
    expect(
      await Promise.race([
        result.then(
          ([post, text]) => post.status === 200 && text.includes("Reply"),
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 500);
        }),
      ]),
    ).toBe(true);
  } finally {
    clearTimeout(timer);
    blocked.destroy();
    abort.abort();
    await response.body?.cancel().catch(() => {});
    await received.catch(() => {});
    await pending;
  }
});

it.each([0, 1, 2])(
  "does not duplicate reply pieces when a real client joins at frame %s",
  async (joinAt) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const host = await start(() =>
      (async function* () {
        await gate;
        yield "Hello";
        yield " brave";
        yield " world";
      })(),
    );
    const abort = new AbortController();
    const response = await fetch(
      `${host.url}/conversations/${CONVERSATION_ID}/stream`,
      { signal: abort.signal },
    );
    const stream = [...host.streams][0]!;
    let armed = false;
    let frames = 0;
    let client: ReturnType<typeof createWaypointClient> | undefined;
    const observed: string[] = [];
    try {
      expect(
        (await raw(host, messagePath, jsonHeaders, input("joining"))).status,
      ).toBe(200);
      Object.defineProperty(stream, "writableLength", {
        configurable: true,
        get() {
          const joining = armed && frames++ === joinAt;
          if (joining) {
            armed = false;
            const http = createBrowserHttp(host.url);
            client = createWaypointClient({
              accountId: "joining",
              conversationId: CONVERSATION_ID,
              platform: createBrowserPlatform(),
              storage: createMemoryStorage(),
              transport: createSseTransport(http.request, http.stream),
            });
            client.subscribe(() => {
              const message = client!
                .getSnapshot()
                .conversation?.messages.find(
                  (value) => value.role === "assistant",
                );
              if (message) observed.push(message.content);
            });
          }
          return joining ? 70000 : 0;
        },
      });
      armed = true;
      release();
      await vi.waitFor(() => expect(client).toBeDefined(), { timeout: 4000 });
      await client!.ready;
      await vi.waitFor(
        () => {
          const assistant = client!
            .getSnapshot()
            .conversation?.messages.find(
              (message) => message.role === "assistant",
            );
          expect(assistant?.status).toBe("completed");
          expect(assistant?.content).toBe("Hello brave world");
        },
        { timeout: 4000 },
      );
      expect(
        observed.filter((text) => !"Hello brave world".startsWith(text)),
      ).toEqual([]);
    } finally {
      release();
      delete (stream as unknown as Record<string, unknown>).writableLength;
      await client?.dispose();
      abort.abort();
      await response.body?.cancel().catch(() => {});
    }
  },
);

it("never shows a user piece twice when joining behind a stopped reader", async () => {
  const host = await start(() =>
    (async function* () {
      yield "Reply";
    })(),
  );
  const abort = new AbortController();
  const response = await fetch(
    `${host.url}/conversations/${CONVERSATION_ID}/stream`,
    { signal: abort.signal },
  );
  const blocked = [...host.streams][0]!;
  blocked.cork();
  blocked.write(`: ${"x".repeat(2 * 1024 * 1024)}\n\n`);
  const held = raw(host, messagePath, jsonHeaders, input("held"));
  const created = await raw(
    host,
    "/conversations",
    jsonHeaders,
    JSON.stringify({ protocol: "1.2" }),
  );
  const id = (created.body as { id: string }).id;
  const post = raw(
    host,
    `/conversations/${id}/messages`,
    jsonHeaders,
    JSON.stringify({
      protocol: "1.2",
      clientMessageId: "joining",
      content: "Hello",
    }),
  );
  await vi.waitFor(async () =>
    expect((await raw(host, `/conversations/${id}`, {})).body).toMatchObject({
      messages: [{ content: "Hello" }, {}],
    }),
  );
  const http = createBrowserHttp(host.url);
  const client = createWaypointClient({
    accountId: "joining",
    conversationId: id,
    platform: createBrowserPlatform(),
    storage: createMemoryStorage(),
    transport: createSseTransport(http.request, http.stream),
  });
  const observed: string[] = [];
  client.subscribe(() => {
    for (const message of client.getSnapshot().conversation?.messages ?? [])
      if (message.role === "user") observed.push(message.content);
  });
  try {
    await client.ready;
    await vi.waitFor(() =>
      expect(
        client
          .getSnapshot()
          .conversation?.messages.find(
            (message) => message.role === "assistant",
          )?.status,
      ).toBe("completed"),
    );
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.filter((text) => text !== "Hello")).toEqual([]);
    expect((await post).status).toBe(200);
  } finally {
    await client.dispose();
    blocked.destroy();
    abort.abort();
    await response.body?.cancel().catch(() => {});
    await Promise.all([held, post]);
  }
});

it("prints bounded once-per-value Host and Origin refusal hints", async () => {
  const hints = vi.spyOn(console, "warn").mockImplementation(() => {});
  const diagnostics = (): string[] =>
    hints.mock.calls
      .map(([value]) => String(value))
      .filter((value) => /^(Host|Origin) /.test(value));
  const host = await start();
  for (let index = 0; index < 40; index++) {
    const Host = index === 0 ? 'phone-"quoted".test' : `phone-${index}.test`;
    for (let repeat = 0; repeat < 2; repeat++)
      expect(
        (await raw(host, `/conversations/${CONVERSATION_ID}`, { Host })).status,
      ).toBe(403);
    expect(
      (
        await raw(host, `/conversations/${CONVERSATION_ID}`, {
          Origin: `https://page-${index}.test`,
        })
      ).status,
    ).toBe(403);
    if (index === 0) expect(diagnostics()).toHaveLength(2);
  }
  expect(diagnostics()).toHaveLength(64);
  const hostHint = diagnostics().find((value) =>
    value.includes("allowedHosts"),
  );
  expect(hostHint).toContain(JSON.stringify('phone-"quoted".test'));
  expect(hostHint).toContain("allowedHosts");
});

it.each(["server.mjs", "request.mjs", "start.mjs"])(
  "keeps package type imports in declarations rather than unchecked %s",
  (file) => {
    const source = readFileSync(
      new URL(`../../examples/getting-started/${file}`, import.meta.url),
      "utf8",
    );
    expect(/import\s*\(\s*["']@appsolutely-io\/waypoint/.test(source)).toBe(
      false,
    );
  },
);

it.each(["extensionless", "eval", "stdin"])(
  "imports the handler without listening from %s",
  (mode) => {
    const dir = mkdtempSync(join(tmpdir(), "chat-import-"));
    const moduleUrl = new URL(
      "../../examples/getting-started/server.mjs",
      import.meta.url,
    ).href;
    const script = `import(${JSON.stringify(moduleUrl)}).then(() => { if (process.getActiveResourcesInfo().includes("TCPServerWrap")) throw new Error("Unexpected listener"); console.log("handler imported"); });`;
    try {
      writeFileSync(join(dir, "entry.js"), script);
      const args =
        mode === "extensionless"
          ? [join(dir, "entry")]
          : mode === "eval"
            ? ["-e", script, "not-an-entry-file"]
            : ["--input-type=module", "-"];
      const result = spawnSync(process.execPath, args, {
        input: mode === "stdin" ? script : undefined,
        encoding: "utf8",
        timeout: 5000,
      });
      expect(result.status, result.stderr || String(result.error ?? "")).toBe(
        0,
      );
      expect(result.stdout).toContain("handler imported");
    } finally {
      rmSync(dir, { recursive: true });
    }
  },
);

it("runs the server directly through a symlinked folder on its assigned port", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-example-"));
  const link = join(dir, "example");
  symlinkSync(
    fileURLToPath(new URL("../../examples/getting-started", import.meta.url)),
    link,
    "dir",
  );
  const child = spawn(process.execPath, [join(link, "start.mjs")], {
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  let stdout = "";
  child.stderr.on("data", (data: Buffer) => {
    stderr += data.toString();
  });
  try {
    const base = await new Promise<string>((resolve, reject) => {
      const fail = (message: string): void => {
        clearTimeout(timer);
        reject(new Error(`${message}\n${stderr}`));
      };
      const timer = setTimeout(
        () => fail("Server did not print readiness"),
        5000,
      );
      child.stdout.on("data", (data: Buffer) => {
        stdout += data.toString();
        const match = /Chat server: (http:\/\/127\.0\.0\.1:\d+)\r?\n/.exec(
          stdout,
        );
        if (match) {
          clearTimeout(timer);
          resolve(match[1]!);
        }
      });
      child.once("error", (error) => fail(error.message));
      child.once("exit", (code) =>
        fail(`Server exited before readiness: ${code}`),
      );
    });
    expect(new URL(base).port).not.toBe("3001");
    const response = await fetch(`${base}/conversations/getting-started`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: CONVERSATION_ID });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    rmSync(dir, { recursive: true });
  }
});

it("counts non-ASCII frame backlog in bytes before closing the reader", async () => {
  const reply = "雪".repeat(400000);
  const host = await start(() => ({ content: reply }));
  const req = httpRequest(
    `${host.url}/conversations/${CONVERSATION_ID}/stream`,
  );
  req.on("error", () => {});
  const received = new Promise<IncomingMessage>((resolve) =>
    req.on("response", (res) => {
      res.pause();
      resolve(res);
    }),
  );
  req.end();
  const paused = await received;
  const stream = [...host.streams][0]!;
  stream.cork();
  const write = vi.mocked(stream.write).getMockImplementation()!;
  const chunks: unknown[] = [];
  let peak = 0;
  let largest = 0;
  vi.spyOn(stream, "write").mockImplementation(
    (chunk: unknown, ...args: unknown[]) => {
      chunks.push(chunk);
      largest = Math.max(
        largest,
        Buffer.byteLength(Buffer.isBuffer(chunk) ? chunk : String(chunk)),
      );
      const result = Reflect.apply(write, stream, [chunk, ...args]) as boolean;
      peak = Math.max(peak, stream.writableLength);
      return result;
    },
  );
  try {
    expect(
      (await raw(host, messagePath, jsonHeaders, input("unicode-backlog")))
        .status,
    ).toBe(200);
    expect(chunks.length).toBeGreaterThan(0);
    expect(stream.destroyed).toBe(true);
    expect(peak).toBeGreaterThan(1024 * 1024);
    expect(peak).toBeLessThanOrEqual(1024 * 1024 + largest);
    expect(chunks.every((chunk) => Buffer.isBuffer(chunk))).toBe(true);
    const response = await fetch(
      `${host.url}/conversations/${CONVERSATION_ID}`,
    );
    const conversation = (await response.json()) as { messages: Message[] };
    const assistant = conversation.messages.find(
      (message) => message.role === "assistant",
    );
    expect(assistant?.content === reply).toBe(true);
  } finally {
    stream.uncork();
    paused.destroy();
    req.destroy();
  }
});

it.each([
  "https://phone.test",
  "phone.test/path",
  "phone.test?x",
  "person@phone.test",
  "phone.test#x",
])("rejects malformed allowedHosts at construction: %s", (value) => {
  expect(() => createChatHandler({ allowedHosts: [value] })).toThrow(
    /allowedHosts/,
  );
});

it.each(["phone.test", "PHONE.test", "phone.test:3001", "[::1]", "[::1]:3001"])(
  "accepts an allowed Host authority: %s",
  async (value) => {
    const service = createChatHandler({ allowedHosts: [value] });
    await service.close();
  },
);

it("escapes DEL and C1 controls and gives malformed Hosts a corrective hint", async () => {
  const hints = vi.spyOn(console, "warn").mockImplementation(() => {});
  const host = await start();
  expect(
    (await raw(host, `/conversations/${CONVERSATION_ID}`, { Host: "bad/host" }))
      .status,
  ).toBe(403);
  const malformed = hints.mock.calls
    .map(([value]) => String(value))
    .find((value) => value.startsWith("Host "));
  expect(malformed).toContain("malformed");
  expect(malformed).not.toContain("allowedHosts");
  for (const code of [0x7f, 0x85, 0x9f]) {
    const received = `https://page${String.fromCharCode(code)}.test`;
    const response = { headersSent: false, writeHead: vi.fn(), end: vi.fn() };
    await host.service.handle(
      {
        method: "GET",
        url: `/conversations/${CONVERSATION_ID}`,
        headers: { host: "localhost", origin: received },
      } as unknown as IncomingMessage,
      response as unknown as ServerResponse,
    );
    const text = String(hints.mock.calls.at(-1)?.[0]);
    expect(text.includes(String.fromCharCode(code))).toBe(false);
    expect(text).toContain(`\\u${code.toString(16).padStart(4, "0")}`);
    expect(response.writeHead).toHaveBeenCalledWith(403, expect.any(Object));
  }
});

it.each(["null", "file:///chat", "not an origin"])(
  "gives an HTTP page remedy for unusable Origin %s",
  async (Origin) => {
    const hints = vi.spyOn(console, "warn").mockImplementation(() => {});
    const host = await start();
    expect(
      (await raw(host, `/conversations/${CONVERSATION_ID}`, { Origin })).status,
    ).toBe(403);
    const hint = hints.mock.calls
      .map(([value]) => String(value))
      .find((value) => value.startsWith("Origin "));
    expect(hint).toMatch(/open.*http.*https/);
    expect(hint).not.toContain("allowedOrigins");
  },
);

it.each(["not an origin", "null", "file:///chat", "https://page.test/path"])(
  "names allowedOrigins when rejecting invalid configuration %s",
  (value) => {
    expect(() => createChatHandler({ allowedOrigins: [value] })).toThrow(
      "allowedOrigins must contain exact HTTP(S) origins",
    );
  },
);

it("yields provider pieces to I/O while pacing only the demo echo", () => {
  const script = `
    import { createRequire, syncBuiltinESMExports } from "node:module";
    import { createServer } from "node:http";
    const timers = createRequire(import.meta.url)("node:timers/promises");
    const nativeImmediate = timers.setImmediate;
    let pauses = 0, yields = 0;
    timers.setTimeout = async (ms) => { if (ms === 40) pauses++; };
    timers.setImmediate = (...args) => { yields++; return nativeImmediate(...args); };
    syncBuiltinESMExports();
    const { createChatHandler, CONVERSATION_ID } = await import(${JSON.stringify(new URL("../../examples/getting-started/server.mjs", import.meta.url).href)});
    async function run(reply) {
      const service = createChatHandler(reply ? { reply } : {});
      const server = createServer((req, res) => { void service.handle(req, res); });
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      const url = "http://127.0.0.1:" + server.address().port + "/conversations/" + CONVERSATION_ID;
      pauses = yields = 0;
      try {
        const response = await fetch(url + "/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ protocol: "1.2", clientMessageId: "provider", content: "hello world" }) });
        if (!response.ok) throw new Error("Message refused");
        for (let i = 0; i < 200; i++) {
          const conversation = await (await fetch(url)).json();
          if (conversation.messages.at(-1)?.status === "completed") return { pauses, yields };
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        throw new Error("Reply did not complete");
      } finally {
        await service.close();
        const closed = new Promise(resolve => server.close(resolve));
        server.closeAllConnections();
        await closed;
      }
    }
    const provider = await run(async function* () { yield "a"; yield "b"; yield "c"; });
    const echo = await run();
    console.log(JSON.stringify({ provider, echo }));
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 5000 },
  );
  expect(result.status, result.stderr).toBe(0);
  const value = JSON.parse(result.stdout) as {
    provider: { pauses: number; yields: number };
    echo: { pauses: number; yields: number };
  };
  expect(value.provider).toEqual({ pauses: 0, yields: 3 });
  expect(value.echo.pauses).toBeGreaterThan(0);
  expect(value.echo.yields).toBe(value.echo.pauses);
});

it.each([
  [undefined, 3001],
  ["", 3001],
  [" ", 3001],
  ["\t", 3001],
  ["0", 0],
  ["4321", 4321],
] as const)(
  "uses the intended listen port for PORT=%s without binding it",
  (value, expected) => {
    const script = `
      import { createRequire, syncBuiltinESMExports } from "node:module";
      const http = createRequire(import.meta.url)("node:http");
      const ports = [];
      http.createServer = () => ({
        listen(port, _host, ready) { ports.push(port); ready(); },
        address() { return { port: ports.at(-1) }; },
      });
      syncBuiltinESMExports();
      ${value === undefined ? "delete process.env.PORT;" : `process.env.PORT = ${JSON.stringify(value)};`}
      await import(${JSON.stringify(new URL("../../examples/getting-started/start.mjs", import.meta.url).href)});
      console.log(JSON.stringify(ports));
    `;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { encoding: "utf8", timeout: 5000 },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim().split("\n").at(-1)!)).toEqual([
      expected,
    ]);
  },
);

it.each(["*", "*.example.test", "example.test:*"])(
  "requires an exact allowedHost instead of %s",
  (host) => {
    expect(() => createChatHandler({ allowedHosts: [host] })).toThrow(
      "allowedHosts must contain exact host authorities without a scheme or path",
    );
  },
);
