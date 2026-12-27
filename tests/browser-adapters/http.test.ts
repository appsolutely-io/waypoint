import { afterEach, expect, it, vi } from "vitest";
import { createBrowserHttp } from "../../src/browser/http";
import { createSseTransport } from "../../src/core/transports";
import {
  createWaypointClient,
  createMemoryStorage,
} from "../../src/core/client";
import { createBrowserPlatform } from "../../src/browser/platform";
import { createServer } from "node:http";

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
  [408, undefined],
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
