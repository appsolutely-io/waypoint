import { afterEach, expect, it, vi } from "vitest";
import { createBrowserHttp } from "../../src/browser/http";
import { createSseTransport } from "../../src/core/transports";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
