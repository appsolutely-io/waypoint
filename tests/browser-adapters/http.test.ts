import { afterEach, expect, it, vi } from "vitest";
import { createBrowserHttp } from "../../src/browser/http";
import { createSseTransport } from "../../src/core/transports";
import {
  createWaypointClient,
  createMemoryStorage,
} from "../../src/core/client";
import { createBrowserPlatform } from "../../src/browser/platform";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("preserves HTTP refusals and caller cancellation under the base path", async () => {
  const fetcher = vi.fn(
    async () => new Response('{"code":"refused"}', { status: 409 }),
  );
  vi.stubGlobal("fetch", fetcher);
  const { request } = createBrowserHttp("https://example.test/api/");
  const controller = new AbortController();
  expect(
    await request(
      "/messages",
      { method: "POST", body: "{}" },
      { signal: controller.signal },
    ),
  ).toEqual({ status: 409, body: { code: "refused" } });
  expect(fetcher).toHaveBeenCalledWith(
    new URL("https://example.test/api/messages"),
    expect.objectContaining({
      redirect: "error",
      credentials: "same-origin",
      signal: controller.signal,
    }),
  );
});

it("returns null for empty refusals and closes event-stream answers", async () => {
  const cancel = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(
        new Response(new ReadableStream({ cancel }), {
          headers: { "Content-Type": "text/event-stream" },
        }),
      ),
  );
  const { request } = createBrowserHttp("https://example.test");
  expect(await request("/bad")).toEqual({ status: 400, body: null });
  expect(await request("/conversations/chat/stream")).toEqual({
    status: 200,
    body: null,
  });
  expect(cancel).toHaveBeenCalledOnce();
});

it("resolves a relative base at call time without reading browser state during construction", async () => {
  vi.stubGlobal("location", undefined);
  const adapter = createBrowserHttp("/api");
  vi.stubGlobal("location", { href: "https://example.test/chat" });
  const fetcher = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  await adapter.request("/negotiate");
  expect(fetcher).toHaveBeenCalledWith(
    new URL("https://example.test/api/negotiate"),
    expect.anything(),
  );
});

it.each([
  "//other.test/x",
  "/../private",
  "/%2e%2e/private",
  "/\\other.test/x",
])("rejects an escaped request path %s before fetch", async (path) => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(
    createBrowserHttp("https://example.test/api").request(path),
  ).rejects.toThrow("Browser URL refused");
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not accept credentials or non-HTTP base URLs", async () => {
  for (const base of [
    "file:///tmp/example",
    "https://user:secret@example.test",
  ]) {
    await expect(createBrowserHttp(base).request("/x")).rejects.toThrow(
      "Browser URL refused",
    );
  }
});

it("keeps SSE framing across chunks and aborts the fetch when unsubscribed", async () => {
  const frame = {
    protocol: "1.0",
    sequence: 1,
    type: "text.delta",
    messageId: "reply",
    text: "hello",
  };
  let stopped!: AbortSignal;
  let cancel!: () => void;
  const cancelled = new Promise<void>((resolve) => {
    cancel = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: URL, init: RequestInit) => {
      stopped = init.signal as AbortSignal;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const bytes = new TextEncoder().encode(
              `data: ${JSON.stringify(frame)}\n\n`,
            );
            controller.enqueue(bytes.slice(0, 10));
            controller.enqueue(bytes.slice(10));
            stopped.addEventListener(
              "abort",
              () => {
                controller.close();
                cancel();
              },
              { once: true },
            );
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }),
  );
  const events: unknown[] = [];
  let received!: () => void;
  const delivered = new Promise<void>((resolve) => {
    received = resolve;
  });
  const { request, stream } = createBrowserHttp("https://example.test/api");
  const stop = createSseTransport(request, stream).subscribe(
    "chat",
    (event) => {
      events.push(event);
      if (event.type === "frame") received();
    },
  );
  await delivered;
  stop();
  stop();
  await cancelled;
  expect(stopped.aborted).toBe(true);
  expect(events).toContainEqual({ type: "frame", frame });
  expect(events).not.toContainEqual({ type: "status", status: "unavailable" });
});

it("reconnects a failed stream and cancels retries on unsubscribe", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
  vi.stubGlobal("fetch", fetcher);
  const status = vi.fn();
  const { stream } = createBrowserHttp("https://example.test");
  const stop = stream.subscribe("/stream", vi.fn(), status);
  await vi.advanceTimersByTimeAsync(0);
  expect(status.mock.calls.map(([value]) => value)).toEqual([
    "connecting",
    "reconnecting",
  ]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetcher).toHaveBeenCalledTimes(2);
  stop();
  stop();
  await vi.advanceTimersByTimeAsync(10000);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

function retryClock(): void {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
}

it.each([
  [200, "text/html"],
  [200, undefined],
  [204, undefined],
  [201, "text/event-stream"],
  [302, "text/event-stream"],
  [400, "application/json"],
  [401, "text/html"],
  [403, undefined],
  [404, "text/event-stream"],
] as const)(
  "stops a permanent SSE response %s with type %s",
  async (status, type) => {
    retryClock();
    const fetcher = vi.fn(
      async () =>
        new Response(status === 204 ? null : "", {
          status,
          headers: type ? { "Content-Type": type } : {},
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    const statuses = vi.fn();
    const stop = createBrowserHttp("https://example.test").stream.subscribe(
      "/conversations/chat/stream",
      vi.fn(),
      statuses,
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(statuses.mock.calls.map(([value]) => value)).toEqual([
        "connecting",
        "unavailable",
      ]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  },
);

it("opens only a valid event-stream media type and resets backoff after opening", async () => {
  retryClock();
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("network"))
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValueOnce(
      new Response("", {
        headers: { "Content-Type": "Text/Event-Stream; charset=utf-8" },
      }),
    )
    .mockRejectedValue(new TypeError("network"));
  vi.stubGlobal("fetch", fetcher);
  const statuses = vi.fn();
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/conversations/chat/stream",
    vi.fn(),
    statuses,
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(statuses).toHaveBeenCalledWith("open");
    await vi.advanceTimersByTimeAsync(499);
    expect(fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(4);
  } finally {
    stop();
  }
});

it.each([429, 503])(
  "honours seconds and HTTP-date Retry-After for SSE %s",
  async (status) => {
    for (const form of ["seconds", "date"]) {
      retryClock();
      vi.setSystemTime(0);
      const header =
        form === "seconds" ? "60" : new Date(Date.now() + 60000).toUTCString();
      const fetcher = vi.fn(
        async () =>
          new Response("", { status, headers: { "Retry-After": header } }),
      );
      vi.stubGlobal("fetch", fetcher);
      const stop = createBrowserHttp("https://example.test").stream.subscribe(
        "/stream",
        vi.fn(),
        vi.fn(),
      );
      try {
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(1000);
        expect(fetcher).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(58999);
        expect(fetcher).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1);
        expect(fetcher).toHaveBeenCalledTimes(2);
      } finally {
        stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    }
  },
);

it.each([429, 500, 502, 503, 504])(
  "backs off transient SSE %s with bounded jitter",
  async (status) => {
    retryClock();
    const fetcher = vi.fn(
      async () =>
        new Response("", { status, headers: { "Retry-After": "1.5" } }),
    );
    vi.stubGlobal("fetch", fetcher);
    const stop = createBrowserHttp("https://example.test").stream.subscribe(
      "/stream",
      vi.fn(),
      vi.fn(),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      let calls = 1;
      for (const wait of [500, 1000, 2000, 4000, 8000, 15000, 15000]) {
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(fetcher).toHaveBeenCalledTimes(calls);
        await vi.advanceTimersByTimeAsync(1);
        expect(fetcher).toHaveBeenCalledTimes(++calls);
      }
    } finally {
      stop();
    }
  },
);

it("does not overflow a long server-requested retry timer", async () => {
  retryClock();
  const seconds = 2147484;
  const fetcher = vi.fn(
    async () =>
      new Response("", {
        status: 503,
        headers: { "Retry-After": String(seconds) },
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1001);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it.each([
  ['{"status":429}', "60", { status: 429, retryAfter: 60 }],
  ['{"status":429,"retryAfter":0}', "60", { status: 429, retryAfter: 0 }],
  ['{"status":429,"retryAfter":null}', "60", { status: 429, retryAfter: null }],
  ["[]", "60", []],
  ["null", "60", null],
  ['"refused"', "60", "refused"],
  ['{"status":429}', "-1", { status: 429 }],
  ['{"status":429}', "1.5", { status: 429 }],
] as const)(
  "merges Retry-After only into an object refusal %s / %s",
  async (body, header, expected) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(body, {
            status: 429,
            headers: { "Retry-After": header },
          }),
      ),
    );
    expect(
      (await createBrowserHttp("https://example.test").request("/messages"))
        .body,
    ).toEqual(expected);
  },
);

it("rounds HTTP-date Retry-After up to the core's integer seconds", async () => {
  retryClock();
  vi.setSystemTime(100);
  const header = new Date(Date.now() + 60000).toUTCString();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response('{"status":429}', {
          status: 429,
          headers: { "Retry-After": header },
        }),
    ),
  );
  expect(
    (await createBrowserHttp("https://example.test").request("/messages")).body,
  ).toEqual({ status: 429, retryAfter: 60 });
});

it("reads the conversation named stream and classifies the requested path", async () => {
  const response = new Response('{"id":"stream"}');
  Object.defineProperty(response, "url", {
    value: "https://example.test/conversations/chat/stream",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
  expect(
    (
      await createBrowserHttp("https://example.test").request(
        "/conversations/stream",
      )
    ).body,
  ).toEqual({ id: "stream" });
});

it("refuses another browser origin with a cookie explanation before fetch", async () => {
  vi.stubGlobal("location", { href: "https://page.test/chat" });
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const adapter = createBrowserHttp("https://other.test");
  await expect(adapter.request("/negotiate")).rejects.toThrow(
    /origin.*cookie|cookie.*origin/i,
  );
  expect(() => adapter.stream.subscribe("/stream", vi.fn(), vi.fn())).toThrow(
    /origin.*cookie|cookie.*origin/i,
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it("allows an absolute base without a browser location", async () => {
  vi.stubGlobal("location", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}")),
  );
  expect(
    (await createBrowserHttp("https://other.test").request("/negotiate"))
      .status,
  ).toBe(200);
});

it("lets an unbound client explicitly recover the same conversation after sign-in", async () => {
  let signedIn = false;
  let subscriptions = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/negotiate"))
        return new Response(
          JSON.stringify({ protocol: "1.2", capabilities: [] }),
        );
      if (url.pathname.endsWith("/stream")) {
        subscriptions++;
        return signedIn
          ? new Response(new ReadableStream<Uint8Array>(), {
              headers: { "Content-Type": "text/event-stream" },
            })
          : new Response(null, { status: 204 });
      }
      return new Response(
        JSON.stringify({
          protocol: "1.2",
          id: "chat",
          title: "Chat",
          messages: [],
        }),
      );
    }),
  );
  const http = createBrowserHttp("https://example.test");
  const client = createWaypointClient({
    accountId: "account",
    conversationId: "chat",
    platform: createBrowserPlatform(),
    storage: createMemoryStorage(),
    transport: createSseTransport(http.request, http.stream),
  });
  try {
    await client.ready;
    await vi.waitFor(() =>
      expect(client.getSnapshot().status).toBe("unavailable"),
    );
    await client.refresh();
    expect(subscriptions).toBe(1);
    signedIn = true;
    await client.switchConversation("chat");
    await vi.waitFor(() => expect(client.getSnapshot().status).toBe("open"));
    expect(subscriptions).toBe(2);
  } finally {
    client.dispose();
  }
});

it("stops a real HTTP redirect without following or retrying", async () => {
  let requests = 0;
  let followed = 0;
  const server = createServer((req, res) => {
    requests++;
    if (req.url === "/target") followed++;
    res.writeHead(302, { Location: "/target" });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No server address");
  const statuses = vi.fn();
  const stop = createBrowserHttp(
    `http://127.0.0.1:${address.port}`,
  ).stream.subscribe("/stream", vi.fn(), statuses);
  try {
    await vi.waitFor(() =>
      expect(statuses).toHaveBeenCalledWith("unavailable"),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 1100));
    expect(requests).toBe(1);
    expect(followed).toBe(0);
  } finally {
    stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.each(["Etc/GMT+10", "Etc/GMT-8"])(
  "parses asctime Retry-After in UTC under %s",
  async (zone) => {
    vi.stubEnv("TZ", zone);
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const [weekday, day, month, year, time] = new Date(Date.now() + 60000)
      .toUTCString()
      .split(" ");
    const header = `${weekday!.slice(0, -1)} ${month} ${day} ${time} ${year}`;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response('{"status":503}', {
            status: 503,
            headers: { "Retry-After": header },
          }),
      ),
    );
    expect(
      (await createBrowserHttp("https://example.test").request("/messages"))
        .body,
    ).toEqual({ status: 503, retryAfter: 60 });
  },
);

it.each([
  [429, "zero"],
  [429, "past"],
  [503, "zero"],
  [503, "past"],
] as const)(
  "floors Retry-After on %s / %s at the attempt backoff",
  async (status, form) => {
    const header = form === "zero" ? "0" : new Date(0).toUTCString();
    retryClock();
    vi.setSystemTime(100000);
    const fetcher = vi.fn(
      async () =>
        new Response("", { status, headers: { "Retry-After": header } }),
    );
    vi.stubGlobal("fetch", fetcher);
    const stop = createBrowserHttp("https://example.test").stream.subscribe(
      "/stream",
      vi.fn(),
      vi.fn(),
    );
    try {
      await vi.advanceTimersByTimeAsync(499);
      expect(fetcher).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(999);
      expect(fetcher).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(3);
    } finally {
      stop();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it.each([401, 403])(
  "recovers a real unbound client with refresh after stream %s",
  async (status) => {
    const { createChatHandler } =
      await import("../../examples/getting-started/server.mjs");
    let signedIn = false;
    let attempts = 0;
    const service = createChatHandler({
      reply: () => ({ content: "Recovered reply" }),
    });
    const server = createServer((req, res) => {
      if (req.url?.endsWith("/stream")) {
        attempts++;
        if (!signedIn) {
          res.writeHead(status);
          res.end();
          return;
        }
      }
      void service.handle(req, res);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const http = createBrowserHttp(`http://127.0.0.1:${address.port}`);
    const client = createWaypointClient({
      accountId: "account",
      conversationId: "getting-started",
      platform: createBrowserPlatform(),
      storage: createMemoryStorage(),
      transport: createSseTransport(http.request, http.stream),
    });
    try {
      await client.ready;
      await vi.waitFor(() =>
        expect(client.getSnapshot().status).toBe("unavailable"),
      );
      signedIn = true;
      await client.refresh();
      await vi.waitFor(() => expect(client.getSnapshot().status).toBe("open"), {
        timeout: 1000,
      });
      expect(attempts).toBe(2);
      await client.setDraft("After sign-in");
      expect(await client.send()).toBe(true);
      await vi.waitFor(() =>
        expect(client.getSnapshot().conversation?.messages).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              role: "assistant",
              content: "Recovered reply",
              status: "completed",
            }),
          ]),
        ),
      );
    } finally {
      client.dispose();
      await service.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it("does not let reconnect reads loop a repeatedly refused stream", async () => {
  retryClock();
  let attempts = 0;
  const http = createBrowserHttp("https://example.test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      if (url.pathname === "/stream") {
        attempts++;
        return new Response("", { status: 401 });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      return new Response("{}");
    }),
  );
  const reads: Promise<unknown>[] = [];
  const stop = http.stream.subscribe("/stream", vi.fn(), (status) => {
    if (status === "reconnecting") reads.push(http.request("/conversation"));
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    const explicit = http.request("/conversation");
    await vi.advanceTimersByTimeAsync(10);
    await explicit;
    await vi.advanceTimersByTimeAsync(10000);
    await Promise.all(reads);
    expect(attempts).toBe(2);
  } finally {
    stop();
  }
});

it("does not reopen from a read started before refusal or overlap successful reads", async () => {
  let finishRead!: () => void;
  let finishStream!: () => void;
  let attempts = 0;
  const http = createBrowserHttp("https://example.test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      if (url.pathname === "/early")
        await new Promise<void>((resolve) => {
          finishRead = resolve;
        });
      if (url.pathname === "/stream") {
        if (++attempts > 1)
          await new Promise<void>((resolve) => {
            finishStream = resolve;
          });
        return new Response("", { status: 403 });
      }
      return new Response("{}");
    }),
  );
  const early = http.request("/early");
  const statuses = vi.fn();
  const stop = http.stream.subscribe("/stream", vi.fn(), statuses);
  try {
    await vi.waitFor(() =>
      expect(statuses).toHaveBeenCalledWith("unavailable"),
    );
    finishRead();
    await early;
    expect(attempts).toBe(1);
    await Promise.all([http.request("/late"), http.request("/late")]);
    expect(attempts).toBe(2);
    finishStream();
    await vi.waitFor(() =>
      expect(
        statuses.mock.calls.filter(([s]) => s === "unavailable"),
      ).toHaveLength(1),
    );
    await Promise.resolve();
    expect(attempts).toBe(2);
  } finally {
    finishStream?.();
    stop();
  }
});

it.each([204, 404, 200])(
  "successful requests cannot reopen terminal response %s",
  async (status) => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => {
        if (url.pathname !== "/stream") return new Response("{}");
        attempts++;
        return new Response(status === 204 ? null : "", { status });
      }),
    );
    const http = createBrowserHttp("https://example.test");
    const statuses = vi.fn();
    const stop = http.stream.subscribe("/stream", vi.fn(), statuses);
    try {
      await vi.waitFor(() =>
        expect(statuses).toHaveBeenCalledWith("unavailable"),
      );
      await http.request("/read");
      expect(attempts).toBe(1);
    } finally {
      stop();
    }
  },
);

it.each(["online", "visibilitychange"])(
  "shortens only plain backoff on %s and removes listeners",
  async (event) => {
    for (const header of [undefined, "60"]) {
      retryClock();
      const windowTarget = new EventTarget();
      const documentTarget = Object.assign(new EventTarget(), {
        visibilityState: "visible",
      });
      vi.stubGlobal("window", windowTarget);
      vi.stubGlobal("document", documentTarget);
      const target = event === "online" ? windowTarget : documentTarget;
      const remove = vi.spyOn(target, "removeEventListener");
      const fetcher = vi.fn(
        async () =>
          new Response("", {
            status: 503,
            headers: header === undefined ? {} : { "Retry-After": header },
          }),
      );
      vi.stubGlobal("fetch", fetcher);
      const stop = createBrowserHttp("https://example.test").stream.subscribe(
        "/stream",
        vi.fn(),
        vi.fn(),
      );
      await vi.advanceTimersByTimeAsync(0);
      target.dispatchEvent(new Event(event));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(header === undefined ? 2 : 1);
      stop();
      expect(remove).toHaveBeenCalled();
      target.dispatchEvent(new Event(event));
      await vi.advanceTimersByTimeAsync(60000);
      expect(fetcher).toHaveBeenCalledTimes(header === undefined ? 2 : 1);
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it("decodes a multi-byte character split inside its UTF-8 bytes", async () => {
  const bytes = new TextEncoder().encode("data: \u96ea\n\n");
  const split = new TextEncoder().encode("data: ").length + 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.slice(0, split));
              controller.enqueue(bytes.slice(split));
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
    ),
  );
  const chunks: string[] = [];
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    (chunk) => chunks.push(chunk),
    vi.fn(),
  );
  try {
    await vi.waitFor(() => expect(chunks.join("")).toBe("data: \u96ea\n\n"));
  } finally {
    stop();
  }
});

it("accepts the two-digit RFC 850 year with its rolling horizon", async () => {
  retryClock();
  vi.setSystemTime(Date.UTC(2050, 0, 1));
  const date = new Date(Date.now() + 60000);
  const [, number, month, year, time] = date.toUTCString().split(" ");
  const weekday = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    timeZone: "UTC",
  }).format(date);
  const header = `${weekday}, ${number}-${month}-${year!.slice(-2)} ${time} GMT`;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response('{"code":"unavailable"}', {
          status: 503,
          headers: { "Retry-After": header },
        }),
    ),
  );
  expect(
    (await createBrowserHttp("https://example.test").request("/read")).body,
  ).toEqual({ code: "unavailable", retryAfter: 60 });
});

it("ignores Retry-After on 502 and uses attempt backoff", async () => {
  retryClock();
  const fetcher = vi.fn(
    async () =>
      new Response("", { status: 502, headers: { "Retry-After": "60" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.advanceTimersByTimeAsync(499);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it("keeps a real unbound client stopped when stream auth is repeatedly refused", async () => {
  const { createChatHandler } =
    await import("../../examples/getting-started/server.mjs");
  let attempts = 0;
  let reads = 0;
  const service = createChatHandler();
  const server = createServer((req, res) => {
    if (req.url?.endsWith("/stream")) {
      attempts++;
      res.writeHead(401);
      res.end();
    } else void service.handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  const http = createBrowserHttp(`http://127.0.0.1:${address.port}`);
  const request: typeof http.request = async (path, init, options) => {
    const result = await http.request(path, init, options);
    if (path === "/conversations/getting-started") reads++;
    return result;
  };
  const client = createWaypointClient({
    accountId: "account",
    conversationId: "getting-started",
    platform: createBrowserPlatform(),
    storage: createMemoryStorage(),
    transport: createSseTransport(request, http.stream),
  });
  try {
    await client.ready;
    await vi.waitFor(() =>
      expect(client.getSnapshot().status).toBe("unavailable"),
    );
    await client.refresh();
    await vi.waitFor(() => expect(attempts).toBe(2));
    await vi.waitFor(() => expect(reads).toBe(2));
    await vi.waitFor(() =>
      expect(client.getSnapshot().status).toBe("unavailable"),
    );
    await client.refresh();
    await vi.waitFor(() => expect(attempts).toBe(3));
    await vi.waitFor(() => expect(reads).toBe(3));
    await vi.waitFor(() =>
      expect(client.getSnapshot().status).toBe("unavailable"),
    );
    expect(attempts).toBe(3);
  } finally {
    client.dispose();
    await service.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it.each(
  [2, 3].flatMap((count) =>
    (["refused", "retryable", "network"] as const).map((mode) => ({
      count,
      mode,
    })),
  ),
)(
  "bounds shared-adapter recovery for $count real clients after $mode answers",
  async ({ count, mode }) => {
    const { createChatHandler } =
      await import("../../examples/getting-started/server.mjs");
    let signedIn = false;
    let transient = false;
    let attempts = 0;
    let reads = 0;
    const service = createChatHandler({
      reply: (message) => ({
        content: `Shared recovery reply: ${message.content}`,
      }),
    });
    const server = createServer((req, res) => {
      if (req.url?.endsWith("/stream")) {
        attempts++;
        if (!signedIn) {
          if (transient) {
            transient = false;
            if (mode === "network") {
              req.socket.destroy();
              return;
            }
            res.writeHead(503);
            res.end();
            return;
          }
          res.writeHead(403);
          res.end();
          return;
        }
      }
      if (req.method === "GET") {
        reads++;
        setTimeout(() => {
          void service.handle(req, res);
        }, 10);
      } else void service.handle(req, res);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const http = createBrowserHttp(`http://127.0.0.1:${address.port}`);
    let successfulRequests = 0;
    const request: typeof http.request = async (...args) => {
      const result = await http.request(...args);
      if (result.status >= 200 && result.status < 300) successfulRequests++;
      return result;
    };
    const clients = Array.from({ length: count }, (_, index) =>
      String(index),
    ).map((accountId) =>
      createWaypointClient({
        accountId,
        conversationId: "getting-started",
        platform: createBrowserPlatform(),
        storage: createMemoryStorage(),
        transport: createSseTransport(request, http.stream),
      }),
    );
    const wait = (ms: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, ms));
    try {
      await Promise.all(clients.map((client) => client.ready));
      await vi.waitFor(() =>
        expect(clients.map((client) => client.getSnapshot().status)).toEqual(
          Array(count).fill("unavailable"),
        ),
      );
      await wait(100);
      const initial = attempts;
      transient = mode !== "refused";
      await clients[0]!.switchConversation("getting-started");
      await wait(1100);
      expect(attempts - initial).toBeLessThanOrEqual(count * 4);
      let before = attempts;
      await clients[0]!.refresh();
      await wait(200);
      expect(attempts - before).toBeLessThanOrEqual(count);
      before = attempts;
      const successesBeforeSend = successfulRequests;
      await clients[0]!.setDraft("While signed out");
      expect(await clients[0]!.send()).toBe(true);
      await wait(200);
      expect(attempts - before).toBeLessThanOrEqual(
        count * (successfulRequests - successesBeforeSend),
      );
      before = attempts;
      const readsBefore = reads;
      await wait(200);
      expect(attempts).toBe(before);
      expect(reads).toBe(readsBefore);
      signedIn = true;
      await clients[0]!.refresh();
      await vi.waitFor(() =>
        expect(clients.map((client) => client.getSnapshot().status)).toEqual(
          Array(count).fill("open"),
        ),
      );
      await vi.waitFor(() =>
        expect(clients[0]!.getSnapshot().sending).toBe(false),
      );
      await vi.waitFor(() => {
        for (const client of clients)
          expect(client.getSnapshot().conversation?.messages).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                role: "assistant",
                content: "Shared recovery reply: While signed out",
                status: "completed",
              }),
            ]),
          );
      });
      await clients[0]!.setDraft("After sign-in");
      expect(await clients[0]!.send()).toBe(true);
      await vi.waitFor(() => {
        for (const client of clients)
          expect(client.getSnapshot().conversation?.messages).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                role: "user",
                content: "After sign-in",
              }),
              expect.objectContaining({
                role: "assistant",
                content: "Shared recovery reply: After sign-in",
                status: "completed",
              }),
            ]),
          );
      });
    } finally {
      clients.forEach((client) => client.dispose());
      await service.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it("reports accepted recovery statuses before chunks and honors cancellation between statuses", async () => {
  let attempts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      if (url.pathname !== "/stream") return new Response("{}");
      if (++attempts === 1) return new Response("", { status: 401 });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: accepted\n\n"));
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }),
  );
  const http = createBrowserHttp("https://example.test");
  const events: string[] = [];
  const stop = http.stream.subscribe(
    "/stream",
    (chunk) => events.push(chunk),
    (status) => events.push(status),
  );
  await vi.waitFor(() => expect(events).toContain("unavailable"));
  await http.request("/read");
  await vi.waitFor(() => expect(events).toContain("data: accepted\n\n"));
  expect(events).toEqual([
    "connecting",
    "unavailable",
    "reconnecting",
    "open",
    "data: accepted\n\n",
  ]);
  stop();
  attempts = 0;
  const chunks = vi.fn();
  const statuses: string[] = [];
  const cancel = http.stream.subscribe("/stream", chunks, (status) => {
    statuses.push(status);
    if (status === "reconnecting") cancel();
  });
  await vi.waitFor(() => expect(statuses).toContain("unavailable"));
  await http.request("/read");
  await Promise.resolve();
  expect(statuses).toEqual(["connecting", "unavailable", "reconnecting"]);
  expect(chunks).not.toHaveBeenCalled();
  cancel();
});

it.each([500, 2147486000])(
  "counts down a %s ms wait when the wall clock moves backward",
  async (delay) => {
    retryClock();
    vi.setSystemTime(0);
    const fetcher = vi.fn(
      async () =>
        new Response("", {
          status: 503,
          headers: delay > 1000 ? { "Retry-After": String(delay / 1000) } : {},
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    const stop = createBrowserHttp("https://example.test").stream.subscribe(
      "/stream",
      vi.fn(),
      vi.fn(),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      vi.setSystemTime(-3600000);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(fetcher).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  },
);

it.each(["online", "visibilitychange"])(
  "wakes an expired server wait on %s after sleep",
  async (event) => {
    retryClock();
    vi.setSystemTime(0);
    const windowTarget = new EventTarget();
    const documentTarget = Object.assign(new EventTarget(), {
      visibilityState: "visible",
    });
    vi.stubGlobal("window", windowTarget);
    vi.stubGlobal("document", documentTarget);
    const target = event === "online" ? windowTarget : documentTarget;
    const fetcher = vi.fn(
      async () =>
        new Response("", { status: 503, headers: { "Retry-After": "60" } }),
    );
    vi.stubGlobal("fetch", fetcher);
    const stop = createBrowserHttp("https://example.test").stream.subscribe(
      "/stream",
      vi.fn(),
      vi.fn(),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      target.dispatchEvent(new Event(event));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(1);
      vi.setSystemTime(61000);
      target.dispatchEvent(new Event(event));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  },
);

it.each(["redirect", "opaque"])(
  "silently retries a stopped %s only after a later successful request",
  async (shape) => {
    const fetcher = vi.fn(async (url: URL) => {
      if (url.pathname !== "/stream") return new Response("{}");
      const response = new Response("", { status: 302 });
      if (shape === "opaque") {
        Object.defineProperty(response, "status", { value: 0 });
        Object.defineProperty(response, "type", { value: "opaqueredirect" });
      }
      return response;
    });
    vi.stubGlobal("fetch", fetcher);
    const http = createBrowserHttp("https://example.test");
    const status = vi.fn();
    const stop = http.stream.subscribe("/stream", vi.fn(), status);
    try {
      await vi.waitFor(() =>
        expect(status).toHaveBeenCalledWith("unavailable"),
      );
      await http.request("/read");
      await Promise.resolve();
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(status.mock.calls.map(([value]) => value)).toEqual([
        "connecting",
        "unavailable",
      ]);
      expect(
        fetcher.mock.calls.filter(([url]) => url.pathname === "/stream"),
      ).toHaveLength(2);
      expect(fetcher).toHaveBeenCalledWith(
        expect.any(URL),
        expect.objectContaining({ redirect: "manual" }),
      );
    } finally {
      stop();
    }
  },
);

it("retries a temporary 408 with ordinary backoff", async () => {
  retryClock();
  const fetcher = vi.fn(
    async () =>
      new Response("", { status: 408, headers: { "Retry-After": "60" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.advanceTimersByTimeAsync(499);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it.each([401, 500])(
  "does not grant recovery after an HTTP request fails with %s",
  async (status) => {
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => {
        if (url.pathname === "/stream") {
          attempts++;
          return new Response("", { status: 401 });
        }
        return new Response("{}", { status });
      }),
    );
    const http = createBrowserHttp("https://example.test");
    const statuses = vi.fn();
    const stop = http.stream.subscribe("/stream", vi.fn(), statuses);
    try {
      await vi.waitFor(() =>
        expect(statuses).toHaveBeenCalledWith("unavailable"),
      );
      await http.request("/read");
      await Promise.resolve();
      expect(attempts).toBe(1);
    } finally {
      stop();
    }
  },
);

it("does not shorten a plain wait when the page becomes hidden", async () => {
  retryClock();
  const target = Object.assign(new EventTarget(), {
    visibilityState: "hidden",
  });
  vi.stubGlobal("document", target);
  const fetcher = vi.fn(async () => new Response("", { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.advanceTimersByTimeAsync(0);
    target.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it.each([0, 1, 60])(
  "keeps only the server deadline during long backoff: %s",
  async (seconds) => {
    for (const event of ["online", "visibilitychange"]) {
      retryClock();
      vi.setSystemTime(0);
      const windowTarget = new EventTarget();
      const documentTarget = Object.assign(new EventTarget(), {
        visibilityState: "visible",
      });
      vi.stubGlobal("window", windowTarget);
      vi.stubGlobal("document", documentTarget);
      const target = event === "online" ? windowTarget : documentTarget;
      const fetcher = vi.fn(
        async () =>
          new Response("", {
            status: 503,
            headers:
              fetcher.mock.calls.length >= 6
                ? { "Retry-After": String(seconds) }
                : {},
          }),
      );
      vi.stubGlobal("fetch", fetcher);
      const stop = createBrowserHttp("https://example.test").stream.subscribe(
        "/stream",
        vi.fn(),
        vi.fn(),
      );
      try {
        await vi.advanceTimersByTimeAsync(15500);
        expect(fetcher).toHaveBeenCalledTimes(6);
        const now = Date.now();
        if (seconds > 0) {
          vi.setSystemTime(now + seconds * 1000 - 1);
          target.dispatchEvent(new Event(event));
          await vi.advanceTimersByTimeAsync(0);
          expect(fetcher).toHaveBeenCalledTimes(6);
        }
        vi.setSystemTime(now + seconds * 1000);
        target.dispatchEvent(new Event(event));
        await vi.advanceTimersByTimeAsync(0);
        expect(fetcher).toHaveBeenCalledTimes(7);
      } finally {
        stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    }
  },
);

it.each([1, 2])(
  "remembers %s successful reads before an unanswered attempt refuses",
  async (count) => {
    let refuse!: () => void;
    let attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) => {
        if (url.pathname !== "/stream") return new Response("{}");
        if (++attempts === 1)
          await new Promise<void>((resolve) => {
            refuse = resolve;
          });
        return new Response("", { status: 403 });
      }),
    );
    const http = createBrowserHttp("https://example.test");
    const status = vi.fn();
    const stop = http.stream.subscribe("/stream", vi.fn(), status);
    try {
      await vi.waitFor(() => expect(attempts).toBe(1));
      await Promise.all(
        Array.from({ length: count }, () => http.request("/signin")),
      );
      expect(attempts).toBe(1);
      refuse();
      await vi.waitFor(() => expect(attempts).toBe(2));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(attempts).toBe(2);
      expect(status.mock.calls.map(([value]) => value)).toEqual([
        "connecting",
        "unavailable",
      ]);
    } finally {
      refuse();
      stop();
    }
  },
);

it.each([2, 3])(
  "recovers %s real clients when sign-in precedes pending refusals",
  async (count) => {
    const { createChatHandler } =
      await import("../../examples/getting-started/server.mjs");
    const service = createChatHandler({
      reply: (message) => ({ content: `Pending recovery: ${message.content}` }),
    });
    let signedIn = false;
    let attempts = 0;
    const held: import("node:http").ServerResponse[] = [];
    const server = createServer((req, res) => {
      if (req.url?.endsWith("/stream")) {
        attempts++;
        if (!signedIn) {
          held.push(res);
          return;
        }
      }
      void service.handle(req, res);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    const http = createBrowserHttp(`http://127.0.0.1:${address.port}`);
    const clients = Array.from({ length: count }, (_, index) =>
      createWaypointClient({
        accountId: String(index),
        conversationId: "getting-started",
        platform: createBrowserPlatform(),
        storage: createMemoryStorage(),
        transport: createSseTransport(http.request, http.stream),
      }),
    );
    try {
      await Promise.all(clients.map((client) => client.ready));
      await vi.waitFor(() => expect(held).toHaveLength(count));
      signedIn = true;
      await http.request("/conversations/getting-started");
      for (const res of held) {
        res.writeHead(403);
        res.end();
      }
      await vi.waitFor(() =>
        expect(clients.map((client) => client.getSnapshot().status)).toEqual(
          Array(count).fill("open"),
        ),
      );
      expect(attempts).toBe(count * 2);
      await clients[0]!.setDraft("After pending sign-in");
      expect(await clients[0]!.send()).toBe(true);
      await vi.waitFor(() => {
        for (const client of clients)
          expect(client.getSnapshot().conversation?.messages).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                role: "assistant",
                content: "Pending recovery: After pending sign-in",
                status: "completed",
              }),
            ]),
          );
      });
      expect(attempts).toBe(count * 2);
    } finally {
      clients.forEach((client) => client.dispose());
      await service.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it("cancels an old backoff timer before a browser wake starts a server wait", async () => {
  retryClock();
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  const fetcher = vi.fn(
    async () =>
      new Response("", {
        status: 503,
        headers: fetcher.mock.calls.length > 1 ? { "Retry-After": "60" } : {},
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.advanceTimersByTimeAsync(100);
    target.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(400);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(59599);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    stop();
  }
});

it("unregisters the exact request-recovery callback on unsubscribe", async () => {
  const add = vi.spyOn(Set.prototype, "add");
  const remove = vi.spyOn(Set.prototype, "delete");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 403 })),
  );
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    vi.fn(),
  );
  const index = add.mock.calls.findIndex(
    ([value]) => typeof value === "function" && value.name === "recover",
  );
  expect(index).toBeGreaterThanOrEqual(0);
  const callback = add.mock.calls[index]![0];
  const registrations = add.mock.contexts[index];
  stop();
  expect(
    remove.mock.calls.some(
      ([value], call) =>
        value === callback && remove.mock.contexts[call] === registrations,
    ),
  ).toBe(true);
  if (!(registrations instanceof Set)) throw new Error("Missing recovery set");
  expect(registrations.has(callback)).toBe(false);
});

it("retries after a reconnecting callback throws once", () => {
  const script = `
    import { createBrowserHttp } from ${JSON.stringify(new URL("../../src/browser/http.ts", import.meta.url).href)};
    let attempts = 0;
    let thrown = 0;
    Math.random = () => 0;
    process.on("uncaughtException", (error) => {
      if (error instanceof Error && error.message === "expected callback failure") thrown++;
      else { console.error("Unexpected rejection"); process.exitCode = 1; }
    });
    globalThis.fetch = async () => ++attempts === 1
      ? new Response(null, { status: 503 })
      : new Response(new ReadableStream(), { headers: { "Content-Type": "text/event-stream" } });
    const deadline = setTimeout(() => {
      stop();
      console.log(JSON.stringify({ attempts, thrown, opened: false }));
    }, 1200);
    const stop = createBrowserHttp("https://example.test").stream.subscribe("/stream", () => {}, (status) => {
      if (status === "reconnecting" && thrown === 0) throw new Error("expected callback failure");
      if (status === "open") {
        stop();
        clearTimeout(deadline);
        console.log(JSON.stringify({ attempts, thrown, opened: true }));
      }
    });
  `;
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url).href,
      "--input-type=module",
      "-e",
      script,
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout), result.stderr).toEqual({
    attempts: 2,
    thrown: 1,
    opened: true,
  });
});

it.each(["204", "401", "remembered", "connecting", "open", "reconnecting"])(
  "keeps stream policy when the %s status callback throws",
  (scenario) => {
    const script = `
      import { createBrowserHttp } from ${JSON.stringify(new URL("../../src/browser/http.ts", import.meta.url).href)};
      const scenario = ${JSON.stringify(scenario)};
      let attempts = 0, errors = 0, raised = false, opened = false, chunks = 0;
      let release;
      const statuses = [];
      Math.random = () => 0;
      process.on("uncaughtException", (error) => {
        if (error.message === "status observation failed") errors++;
        else { console.error(error); process.exitCode = 1; }
      });
      globalThis.fetch = async (url) => {
        if (!String(url).endsWith("/stream")) return new Response("{}");
        attempts++;
        if (scenario === "204") return new Response(null, { status: 204 });
        if (scenario === "remembered" && attempts === 1)
          return new Promise(resolve => { release = () => resolve(new Response(null, { status: 401 })); });
        if (scenario === "remembered") return new Response(null, { status: 429, headers: { "Retry-After": "2" } });
        if (scenario === "401") return new Response(null, { status: attempts === 1 ? 401 : 204 });
        if (scenario === "reconnecting" && attempts === 1) return new Response(null, { status: 503 });
        return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("piece")); } }), { headers: { "Content-Type": "text/event-stream" } });
      };
      const adapter = createBrowserHttp("https://example.test");
      const stop = adapter.stream.subscribe("/stream", () => { chunks++; }, (status) => {
        statuses.push(status);
        if (status === "open") opened = true;
        const target = ["204", "401", "remembered"].includes(scenario) ? "unavailable" : scenario;
        if (status === target && !raised) { raised = true; throw new Error("status observation failed"); }
      });
      if (scenario === "remembered") setTimeout(async () => { await adapter.request("/read"); release(); }, 30);
      if (scenario === "401") setTimeout(() => { void adapter.request("/read"); }, 30);
      setTimeout(() => {
        stop();
        console.log(JSON.stringify({ attempts, errors, opened, chunks }));
      }, 1100);
    `;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url).href,
        "--input-type=module",
        "-e",
        script,
      ],
      { encoding: "utf8", timeout: 5000 },
    );
    expect(result.status, result.stderr).toBe(0);
    const streaming = ["connecting", "open", "reconnecting"].includes(scenario);
    expect(JSON.parse(result.stdout), result.stderr).toEqual({
      attempts: ["401", "remembered", "reconnecting"].includes(scenario)
        ? 2
        : 1,
      errors: 1,
      opened: streaming,
      chunks: streaming ? 1 : 0,
    });
  },
);

it("allows unsubscribe in the first connecting callback before fetch", async () => {
  const fetcher = vi.fn();
  const statuses: string[] = [];
  vi.stubGlobal("fetch", fetcher);
  let stop = (): void => {};
  stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    (status) => {
      statuses.push(status);
      stop();
    },
  );
  await Promise.resolve();
  expect(statuses).toEqual(["connecting"]);
  expect(fetcher).not.toHaveBeenCalled();
});

it("suppresses the initial notification after immediate unsubscribe", async () => {
  const status = vi.fn();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    status,
  );
  stop();
  await Promise.resolve();
  expect(status).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it("clears the scheduled retry when reconnecting unsubscribes", async () => {
  retryClock();
  const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  let stop = (): void => {};
  stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    (status) => {
      if (status === "reconnecting") stop();
    },
  );
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("requests event streams without an HTTP cache", async () => {
  const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetcher);
  const stop = createBrowserHttp("https://example.test").stream.subscribe(
    "/stream",
    vi.fn(),
    vi.fn(),
  );
  try {
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    expect(fetcher).toHaveBeenCalledWith(
      new URL("https://example.test/stream"),
      expect.objectContaining({ cache: "no-store" }),
    );
  } finally {
    stop();
  }
});

it("does not reuse a successful request after an accepted stream closes", async () => {
  retryClock();
  let attempts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      if (url.pathname === "/conversation") return new Response("{}");
      const attempt = ++attempts;
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
      return attempt === 1
        ? new Response(null, { status: 401 })
        : new Response(
            new ReadableStream({
              start(controller) {
                controller.close();
              },
            }),
            {
              headers: { "Content-Type": "text/event-stream" },
            },
          );
    }),
  );
  const status = vi.fn();
  const http = createBrowserHttp("https://example.test");
  const stop = http.stream.subscribe("/stream", vi.fn(), status);
  try {
    await vi.advanceTimersByTimeAsync(1);
    expect(status).toHaveBeenLastCalledWith("unavailable");
    await http.request("/conversation");
    await vi.advanceTimersByTimeAsync(250);
    expect(status).toHaveBeenCalledWith("open");
    expect(attempts).toBe(2);
  } finally {
    stop();
    await vi.advanceTimersByTimeAsync(1);
  }
});

it("closes a throwing chunk attempt before reopening and leaves none after unsubscribe", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const live = new Set<import("node:http").ServerResponse>();
  const previous: number[] = [];
  let attempts = 0;
  let chunks = 0;
  const server = createServer((_req, res) => {
    previous.push(live.size);
    attempts++;
    live.add(res);
    res.on("close", () => live.delete(res));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(": chunk\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  let stop = (): void => {};
  try {
    stop = createBrowserHttp(
      `http://127.0.0.1:${address.port}`,
    ).stream.subscribe(
      "/stream",
      () => {
        chunks++;
        throw new Error("Chunk observer failed");
      },
      (status) => {
        if (status === "open" && attempts === 3) stop();
      },
    );
    await vi.waitFor(() => expect(attempts).toBe(3), { timeout: 4000 });
    expect(previous).toEqual([0, 0, 0]);
    expect(chunks).toBe(2);
    await vi.waitFor(() => expect(live.size).toBe(0));
  } finally {
    stop();
    const closed = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    server.closeAllConnections();
    await closed;
  }
});

it.each([200, 201, 202])(
  "does not enrich a successful object body with Retry-After: %s",
  async (status) => {
    const body = { status: 429, id: "application-result" };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify(body), {
            status,
            headers: {
              "Content-Type": "application/json",
              "Retry-After": "60",
            },
          }),
      ),
    );
    const { request } = createBrowserHttp("https://example.test");
    await expect(request("/result")).resolves.toEqual({ status, body });
  },
);
