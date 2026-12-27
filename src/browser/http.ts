import type { HttpRequest } from "../conformance/index";
import { sameOriginStream } from "../conformance/http";
import type { StreamPort } from "../core/transports";

const STREAM_RETRY_MS = 1000;

export interface BrowserHttp {
  request: HttpRequest;
  stream: StreamPort;
}

export function createBrowserHttp(baseUrl: string): BrowserHttp {
  const resolve = (path: string): URL => {
    const refuse = (): never => {
      throw new Error("Browser URL refused");
    };
    let base: URL;
    try {
      base = new URL(baseUrl, globalThis.location?.href);
    } catch {
      return refuse();
    }
    if (
      !["http:", "https:"].includes(base.protocol) ||
      /^[^:]+:\/\/[^/?#]*@/.test(base.href) ||
      base.search ||
      base.hash ||
      !path.startsWith("/") ||
      path.startsWith("//") ||
      path.includes("\\")
    )
      return refuse();
    base.pathname = base.pathname.replace(/\/+$/, "") + "/";
    const url = new URL(path.slice(1), base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname))
      return refuse();
    return url;
  };
  return {
    async request(path, init, options) {
      const response = await fetch(resolve(path), {
        ...init,
        signal: options?.signal as AbortSignal | undefined,
        credentials: "same-origin",
        redirect: "error",
      });
      const eventStream =
        response.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() === "text/event-stream";
      if (
        eventStream ||
        (response.ok &&
          /\/stream$/.test(new URL(response.url || resolve(path)).pathname))
      ) {
        await response.body?.cancel();
        return { status: response.status, body: null };
      }
      if (response.ok)
        return {
          status: response.status,
          body: (await response.json()) as unknown,
        };
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        /* Empty refusals need no JSON payload. */
      }
      return { status: response.status, body };
    },
    stream: {
      subscribe(path, onChunk, onStatus) {
        let stopped = false;
        let controller: AbortController | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const connect = async (): Promise<void> => {
          const attempt = new AbortController();
          controller = attempt;
          try {
            const url = resolve(path);
            const chunks = await sameOriginStream(url.origin)(
              url.pathname + url.search,
              {
                headers: {},
                signal: attempt.signal,
              },
            );
            if (stopped) return;
            onStatus("open");
            for await (const chunk of chunks) {
              if (stopped) return;
              onChunk(chunk);
            }
          } catch {
            // Unbound clients rely on their adapter to reopen a dropped stream.
          } finally {
            attempt.abort();
          }
          if (stopped) return;
          onStatus("reconnecting");
          if (!stopped)
            timer = setTimeout(() => {
              void connect();
            }, STREAM_RETRY_MS);
        };
        onStatus("connecting");
        void connect();
        return () => {
          stopped = true;
          clearTimeout(timer);
          controller?.abort();
        };
      },
    },
  };
}
