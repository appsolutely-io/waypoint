import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createBrowserHttp } from "../../src/browser/http";
import {
  createWaypointClient,
  ConversationReadError,
} from "../../src/core/client";
import {
  createHttpTransport,
  createHttpConversationSource,
} from "../../src/core/transports";
import type {
  Conversation,
  PlanIntentReply,
  PlanRecord,
} from "../../src/protocol/generated";
import { config, deferred } from "../support/client";
import samples from "../protocol/samples.json";
import { protectedHost } from "../support/protected";

const stream = { subscribe: () => () => {} };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(["send", "cut-send", "stop", "confirm"] as const)(
  "a nonempty HTML %s answer stays in doubt through a real server",
  async (action) => {
    let replyId: string | undefined;
    const conversation: Conversation = {
      protocol: "1.1",
      id: "conversation-a",
      title: "Chat",
      messages: [
        {
          id: "answer",
          role: "assistant",
          content: "Still writing",
          blocks: [],
          createdAt: 0,
          status: "writing",
        },
      ],
    };
    const server = createServer(async (request, response) => {
      let text = "";
      for await (const chunk of request) text += String(chunk);
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/negotiate")
        response.end(
          JSON.stringify({
            protocol: "1.1",
            capabilities: ["plans", "reply-stop"],
            agreementId: "binding",
          }),
        );
      else if (request.method === "POST") {
        const reply = JSON.parse(text) as { clientReplyId: string };
        replyId = reply.clientReplyId;
        response.setHeader("Content-Type", "Text/HTML; charset=utf-8");
        if (action === "cut-send") {
          response.setHeader("Content-Length", "128");
          response.flushHeaders();
          response.write("<html>Sign");
          setTimeout(() => response.destroy(), 20);
        } else response.end("<html>Sign in</html>");
      } else response.end(JSON.stringify(conversation));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test server address");
    const client = createWaypointClient(
      config({
        transport: createHttpTransport(
          createBrowserHttp(`http://127.0.0.1:${address.port}`).request,
          stream,
        ),
      }),
    );
    try {
      await client.ready;
      if (action === "send" || action === "cut-send") {
        await client.setDraft("Keep this message");
        await client.send();
        await vi.waitFor(() =>
          expect(client.getSnapshot().pending[0]?.failure?.code).toBe(
            "in-doubt",
          ),
        );
        expect(client.getSnapshot().pending[0]?.content).toBe(
          "Keep this message",
        );
      } else {
        if (action === "stop") await client.stopReply();
        else {
          const plan = structuredClone(samples.PlanRecord) as PlanRecord;
          plan.state = "awaiting-confirmation";
          client.setPlan(plan);
          await client.confirmPlan();
        }
        expect(client.getSnapshot().problem).toEqual({
          code: "in-doubt",
          id: replyId,
        });
      }
      expect(replyId).toEqual(expect.any(String));
      expect(client.getSnapshot().conversation?.messages[0]?.content).toBe(
        "Still writing",
      );
    } finally {
      client.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

it.each(
  [
    "Application/JSON; charset=utf-8",
    "Application/Problem+JSON; charset=utf-8",
    "text/html",
    "application/xhtml+xml",
    "text/plain",
    undefined,
  ].flatMap((type) =>
    (["json", "empty", "invalid", "cut", "aborted", 204, 205] as const).map(
      (body) => ({ type, body }),
    ),
  ),
)(
  "ordinary HTTP body $body with type $type has the same outcome through a real server and client",
  async ({ type, body }) => {
    const jsonType = type?.toLowerCase().includes("json") === true;
    const delivered =
      body === "json" ||
      body === "empty" ||
      typeof body === "number" ||
      (jsonType && body !== "aborted");
    const reason = new Error("caller cancelled");
    let abortRead: (() => void) | undefined;
    let accepted = false;
    let streamReads = 0;
    const conversation: Conversation = {
      protocol: "1.1",
      id: "conversation-a",
      title: "Chat",
      messages: [],
    };
    const server = createServer(async (request, response) => {
      for await (const chunk of request) void chunk;
      if (request.url === "/stream") {
        streamReads++;
        response.statusCode = 401;
        response.end();
      } else if (request.url === "/negotiate") {
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            protocol: "1.1",
            capabilities: [],
            agreementId: "binding",
          }),
        );
      } else if (request.method === "POST") {
        if (type !== undefined) response.setHeader("Content-Type", type);
        if (typeof body === "number") response.statusCode = body;
        accepted = delivered;
        if (body === "cut" || body === "aborted") {
          response.setHeader("Content-Length", "128");
          response.flushHeaders();
          response.write("<html>Sign");
          setTimeout(() => {
            if (body === "aborted") abortRead?.();
            else response.destroy();
          }, 20);
        } else
          response.end(
            body === "json"
              ? '{"id":"host"}'
              : body === "invalid"
                ? "<html>Sign in</html>"
                : undefined,
          );
      } else {
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            ...conversation,
            messages: accepted
              ? [
                  {
                    id: "host",
                    role: "user",
                    content: "Keep this message",
                    blocks: [],
                    createdAt: 0,
                  },
                ]
              : [],
          }),
        );
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test server address");
    const http = createBrowserHttp(`http://127.0.0.1:${address.port}`);
    const statuses = vi.fn();
    const stop = http.stream.subscribe("/stream", vi.fn(), statuses);
    let dispose: (() => void) | undefined;
    try {
      await vi.waitFor(() =>
        expect(statuses).toHaveBeenCalledWith("unavailable"),
      );
      const controller = new AbortController();
      abortRead = () => controller.abort(reason);
      const pending = http.request(
        "/probe",
        { method: "POST", body: "{}" },
        { signal: controller.signal },
      );
      if (delivered)
        await expect(pending).resolves.toEqual({
          status: typeof body === "number" ? body : 200,
          body: body === "json" ? { id: "host" } : null,
        });
      else if (body === "aborted") await expect(pending).rejects.toBe(reason);
      else await expect(pending).rejects.toBeInstanceOf(Error);
      if (delivered) await vi.waitFor(() => expect(streamReads).toBe(2));
      else {
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(streamReads).toBe(1);
      }
      stop();
      accepted = false;
      const client = createWaypointClient(
        config({
          transport: createHttpTransport(async (path, init, options) => {
            if (body !== "aborted") return http.request(path, init, options);
            const controller = new AbortController();
            abortRead = () => controller.abort(reason);
            return http.request(path, init, { signal: controller.signal });
          }, stream),
        }),
      );
      dispose = () => client.dispose();
      await client.ready;
      await client.setDraft("Keep this message");
      await client.send();
      if (delivered) {
        await vi.waitFor(() =>
          expect(client.getSnapshot().conversation?.messages[0]?.content).toBe(
            "Keep this message",
          ),
        );
        expect(client.getSnapshot().pending).toEqual([]);
      } else {
        await vi.waitFor(() =>
          expect(client.getSnapshot().pending[0]?.failure?.code).toBe(
            "in-doubt",
          ),
        );
        expect(client.getSnapshot().pending[0]?.content).toBe(
          "Keep this message",
        );
      }
    } finally {
      stop();
      dispose?.();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

it.each([204, "empty", "invalid", "empty-html"] as const)(
  "a real client keeps accepted sends and Stops with a %s body",
  async (answer) => {
    let accepted = false;
    let reads = 0;
    let sends = 0;
    const server = createServer((req, res) => {
      res.setHeader(
        "Content-Type",
        req.method === "POST" &&
          req.url !== "/negotiate" &&
          answer === "empty-html"
          ? "text/html"
          : "application/json",
      );
      if (req.url === "/negotiate") {
        res.end(
          JSON.stringify({
            protocol: "1.1",
            capabilities: ["reply-stop"],
            agreementId: "binding",
          }),
        );
      } else if (req.method === "POST") {
        accepted = true;
        sends++;
        res.statusCode = answer === 204 ? 204 : 200;
        res.end(answer === "invalid" ? "not JSON" : undefined);
      } else {
        reads++;
        res.end(
          JSON.stringify({
            protocol: "1.1",
            id: "conversation-a",
            title: "Chat",
            messages: accepted
              ? [
                  {
                    id: "u",
                    role: "user",
                    content: "Question",
                    blocks: [],
                    createdAt: 0,
                  },
                  {
                    id: "a",
                    role: "assistant",
                    content: "Answer",
                    blocks: [],
                    createdAt: 1,
                    status: "writing",
                  },
                ]
              : [],
          }),
        );
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test server address");
    const http = createBrowserHttp(`http://127.0.0.1:${address.port}`);
    const client = createWaypointClient(
      config({ transport: createHttpTransport(http.request, stream) }),
    );
    try {
      await client.ready;
      await client.setDraft("Question");
      expect(await client.send()).toBe(true);
      await vi.waitFor(() =>
        expect(
          client.getSnapshot().pending.some((row) => row.failure === null),
        ).toBe(false),
      );
      expect(client.getSnapshot().pending).toEqual([]);
      expect(client.getSnapshot().problem).toBeNull();
      await vi.waitFor(() =>
        expect(client.getSnapshot().conversation?.messages[0]?.content).toBe(
          "Question",
        ),
      );
      await client.stopReply();
      expect(client.getSnapshot().problem).toBeNull();
      expect(sends).toBe(2);
      expect(reads).toBe(3);
    } finally {
      client.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

it.each([200, 204, 400, 503])(
  "preserves status %s when an ordinary body is empty, invalid or unreadable",
  async (status) => {
    const http = createBrowserHttp("https://example.test");
    for (const kind of ["empty", "invalid", "unreadable"] as const) {
      if (status === 204 && kind !== "empty") continue;
      const response = new Response(
        kind === "empty"
          ? null
          : kind === "invalid"
            ? "{"
            : new ReadableStream({
                start(controller) {
                  controller.error(new Error("body read failed"));
                },
              }),
        { status, headers: { "Content-Type": "application/json" } },
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response),
      );
      await expect(http.request("/read")).resolves.toEqual({
        status,
        body: null,
      });
    }
  },
);

it("preserves a received event-stream status even when cancellation fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            cancel() {
              throw new Error("cancel failed");
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    ),
  );
  await expect(
    createBrowserHttp("https://example.test").request("/read"),
  ).resolves.toEqual({ status: 200, body: null });
});

it("still rejects a request with no response", async () => {
  const failure = new TypeError("network unavailable");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw failure;
    }),
  );
  await expect(
    createBrowserHttp("https://example.test").request("/read"),
  ).rejects.toBe(failure);
});

it.each(["ordinary", "stream"] as const)(
  "still rejects caller cancellation during a %s body",
  async (kind) => {
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    const response = new Response("{}", {
      headers: kind === "stream" ? { "Content-Type": "text/event-stream" } : {},
    });
    if (kind === "ordinary")
      vi.spyOn(response, "text").mockImplementation(async () => {
        controller.abort(reason);
        throw reason;
      });
    else
      vi.spyOn(response.body!, "cancel").mockImplementation(async () => {
        controller.abort(reason);
        throw reason;
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response),
    );
    await expect(
      createBrowserHttp("https://example.test").request("/read", undefined, {
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
  },
);

it("turns a null conversation read into a failed read and keeps the last conversation", async () => {
  const conversation: Conversation = {
    protocol: "1.0",
    id: "conversation-a",
    title: "Chat",
    messages: [],
  };
  let empty = false;
  const transport = createHttpTransport(
    async (path) => ({
      status: 200,
      body:
        path === "/negotiate"
          ? { protocol: "1.0", capabilities: [] }
          : empty
            ? null
            : conversation,
    }),
    stream,
  );
  const client = createWaypointClient(config({ transport }));
  try {
    await client.ready;
    const before = client.getSnapshot().conversation;
    empty = true;
    await expect(transport.read("conversation-a")).rejects.toBeInstanceOf(
      ConversationReadError,
    );
    expect((await client.refresh()).kind).toBe("unavailable");
    expect(client.getSnapshot().conversation).toBe(before);
    expect(client.getSnapshot().problem).toMatchObject({
      code: "unavailable",
      id: "conversation-read",
    });
  } finally {
    client.dispose();
  }
});

it.each(
  [200, 204, 503].flatMap((status) =>
    ["negotiation", "creation"].map((operation) => ({ status, operation })),
  ),
)(
  "missing required HTTP data rejects with a descriptive Error: $operation/$status",
  async ({ status, operation }) => {
    const request = async () => ({ status, body: null });
    const pending =
      operation === "negotiation"
        ? createHttpTransport(request, stream).negotiate(["1.0"])
        : createHttpConversationSource(request).create({
            protocol: "1.0",
            title: "Chat",
          });
    await expect(pending).rejects.toBeInstanceOf(Error);
    await expect(pending).rejects.toMatchObject({
      message:
        operation === "negotiation"
          ? "Negotiation unavailable"
          : "Conversation creation unavailable",
    });
  },
);

it("rejects null conversation list data with a descriptive Error", async () => {
  const source = createHttpConversationSource(async () => ({
    status: 200,
    body: null,
  }));
  const pending = source.list();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await expect(pending).rejects.toMatchObject({
    message: "Conversation list unavailable",
  });
});

it("a bodyless successful confirmation reads host facts without inventing acceptance data", async () => {
  let reads = 0;
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  const request = async (path: string, init?: { method?: string }) => {
    if (path === "/negotiate")
      return {
        status: 200,
        body: { protocol: "1.0", capabilities: ["plans"] },
      };
    if (init?.method === "POST") return { status: 204, body: null };
    reads++;
    return {
      status: 200,
      body: {
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        messages: [],
      },
    };
  };
  const client = createWaypointClient(
    config({ transport: createHttpTransport(request, stream) }),
  );
  try {
    await client.ready;
    client.setPlan(record);
    await expect(client.confirmPlan()).resolves.toBeUndefined();
    expect(reads).toBe(2);
    expect(client.getSnapshot().problem).toBeNull();
  } finally {
    client.dispose();
  }
});

it.each([false, true])(
  "an empty protected confirmation reports uncertainty unless stale: %s",
  async (stale) => {
    const host = await protectedHost();
    const writes = vi.fn<
      NonNullable<ReturnType<typeof config>["plans"]>["request"]
    >(async (canonical, context) => {
      const result = await host.request(canonical.path, {
        method: canonical.method,
        headers: { "Content-Type": "application/json", ...context.headers },
        body: canonical.body,
      });
      if (result.status >= 400) throw new Error("step refused");
    });
    const heartbeat = vi.fn(async () => {});
    const accepted: unknown[] = [];
    const replyIds: string[] = [];
    let cut = true;
    const request: typeof host.request = async (path, init) => {
      const response = await host.request(path, init);
      if (path.endsWith("/replies") && init?.method === "POST") {
        expect(response.status).toBe(200);
        accepted.push(response.body);
        replyIds.push(
          (JSON.parse(init.body!) as { clientReplyId: string }).clientReplyId,
        );
        if (cut) {
          if (stale) {
            const plan = await host.read();
            client.setPlan({
              ...plan,
              recovery: { ...plan.recovery!, profile: "plan-recovery-v2" },
            });
          }
          return { status: 204, body: null };
        }
      }
      return response;
    };
    const transport = createHttpTransport(request, stream);
    const read = vi.spyOn(transport, "read");
    const client = createWaypointClient(
      config({
        conversationId: host.conversation,
        transport,
        plans: {
          read: (id) => host.read(id),
          request: writes,
          heartbeat,
          intent: async (input) =>
            (await host.post(`/plans/${input.planId}/safety-control`, input))
              .body as PlanIntentReply,
        },
      }),
    );
    onTestFinished(async () => {
      client.dispose();
      await host.close();
    });
    await client.ready;
    const record = await host.read();
    client.setPlan(record);
    await expect(client.confirmPlan()).resolves.toBeUndefined();
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ acceptance: { planId: record.id } });
    expect(read).toHaveBeenCalledTimes(2);
    expect(client.getSnapshot().problem).toEqual(
      stale ? null : { code: "in-doubt", id: replyIds[0] },
    );
    expect(writes).not.toHaveBeenCalled();
    expect(heartbeat).not.toHaveBeenCalled();
    if (!stale) {
      cut = false;
      await client.confirmPlan();
      expect(replyIds).toEqual([replyIds[0], replyIds[0]]);
      expect(client.getSnapshot().problem).toBeNull();
      expect(read).toHaveBeenCalledTimes(3);
      expect(writes).toHaveBeenCalled();
      expect(heartbeat).toHaveBeenCalled();
    }
  },
);

it("a body read cancelled after headers preserves cancellation rather than returning null", async () => {
  const controller = new AbortController();
  const reading = deferred<string>();
  const response = new Response("{}");
  vi.spyOn(response, "text").mockImplementation(() => reading.promise);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
  const pending = createBrowserHttp("https://example.test").request(
    "/read",
    undefined,
    { signal: controller.signal },
  );
  const rejection = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await vi.waitFor(() => expect(response.text).toHaveBeenCalledOnce());
  controller.abort();
  reading.reject(controller.signal.reason);
  await rejection;
});

it.each([401, 503])(
  "HTTP POST refusals retain their body and negotiation keeps its sign-in mapping: %s",
  async (status) => {
    for (const body of [null, { code: "retryable", id: "host" }]) {
      const transport = createHttpTransport(
        async () => ({ status, body }),
        stream,
      );
      await expect(
        transport.send(
          {
            kind: "message",
            protocol: "1.0",
            clientReplyId: "post",
            clientMessageId: "post",
            content: "Hello",
          },
          "conversation-a",
        ),
      ).rejects.toBe(body);
      if (status === 401)
        await expect(transport.negotiate(["1.0"])).rejects.toEqual({
          code: "sign-in",
          id: "negotiation",
        });
      else if (body !== null)
        await expect(transport.negotiate(["1.0"])).rejects.toBe(body);
    }
  },
);

it.each([200, 202, 299])(
  "documents ordinary event-stream acceptance with an HTML body at status %s",
  async (status) => {
    const response = new Response("<html>Not JSON</html>", {
      status,
      headers: { "Content-Type": "text/event-stream" },
    });
    const text = vi.spyOn(response, "text");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response),
    );
    await expect(
      createBrowserHttp("https://example.test").request("/ordinary"),
    ).resolves.toEqual({ status, body: null });
    expect(text).not.toHaveBeenCalled();
    const document = readFileSync(
      new URL("../../docs/browser-adapters.md", import.meta.url),
      "utf8",
    );
    const ordinary = document
      .split("\n")
      .find((line) => line.startsWith("`createBrowserHttp(baseUrl)`"));
    expect(ordinary).toMatch(
      /ordinary-path 2xx[^.]*`text\/event-stream`[^.]*returns `null`/,
    );
  },
);
