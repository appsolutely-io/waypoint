import type { HttpRequest } from "../conformance/index";
import { isStreamPath } from "../conformance/conversation-path";
import type { StreamPort } from "../core/transports";

const SECOND_MS = 1000;
const STREAM_RETRY_MS = SECOND_MS;
const MAX_RETRY_MS = 30 * SECOND_MS;
const CENTURY_YEARS = 100;
const OBSOLETE_DATE_HORIZON_YEARS = 50;
const MAX_TIMER_MS = 2147483647;
const EVENT_STREAM = "text/event-stream";
const COOKIE_CREDENTIALS = "same-origin";
const RATE_LIMITED_STATUS = 429;
const HTTP_DATE =
  /^(?:[a-z]{3}, \d{2} [a-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT|[a-z]+, \d{2}-[a-z]{3}-\d{2} \d{2}:\d{2}:\d{2} GMT|[a-z]{3} [a-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4})$/i;

function contentType(response: Response): string | undefined {
  return response.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
}

function retryAfter(response: Response): number | undefined {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  if (!HTTP_DATE.test(value)) return undefined;
  const date = new Date(/GMT$/i.test(value) ? value : `${value} GMT`);
  if (!Number.isFinite(date.getTime())) return undefined;
  if (/^[a-z]+, \d{2}-[a-z]{3}-\d{2} /i.test(value)) {
    // RFC 9110 gives obsolete two-digit years a rolling fifty-year horizon.
    const horizon = new Date();
    horizon.setUTCFullYear(
      horizon.getUTCFullYear() + OBSOLETE_DATE_HORIZON_YEARS,
    );
    const year = date.getUTCFullYear();
    date.setUTCFullYear(
      year +
        Math.floor((horizon.getUTCFullYear() - year) / CENTURY_YEARS) *
          CENTURY_YEARS,
    );
    if (date > horizon)
      date.setUTCFullYear(date.getUTCFullYear() - CENTURY_YEARS);
  }
  return Math.max(0, Math.ceil((date.getTime() - Date.now()) / SECOND_MS));
}

export interface BrowserHttp {
  request: HttpRequest;
  stream: StreamPort;
}

/** In a browser, baseUrl must use the page's origin because credentials are same-origin. */
export function createBrowserHttp(baseUrl: string): BrowserHttp {
  let requestsStarted = 0;
  let lastSuccess = 0;
  const successes = new Set<(started: number) => void>();
  const resolve = (path: string): URL => {
    const refuse = (): never => {
      throw new Error("Browser URL refused");
    };
    let base: URL;
    const page = globalThis.location?.href;
    try {
      base = new URL(baseUrl, page);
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
    if (page && base.origin !== new URL(page).origin)
      throw new Error(
        "Browser base must use the page origin because cookies are same-origin",
      );
    base.pathname = base.pathname.replace(/\/+$/, "") + "/";
    const url = new URL(path.slice(1), base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname))
      return refuse();
    return url;
  };
  return {
    async request(path, init, options) {
      const started = ++requestsStarted;
      const signal = options?.signal as AbortSignal | undefined;
      const response = await fetch(resolve(path), {
        ...init,
        signal,
        credentials: COOKIE_CREDENTIALS,
        redirect: "error",
      });
      const html = response.ok && contentType(response) === "text/html";
      if (html) {
        let text = "";
        try {
          text = await response.text();
        } catch {
          // A cut HTML body has no readable content to identify a foreign answer.
        }
        signal?.throwIfAborted();
        if (text) throw new Error("Unexpected HTML response");
      }
      if (response.ok) {
        lastSuccess = Math.max(lastSuccess, started);
        for (const recover of successes) recover(started);
      }
      let body: unknown = null;
      try {
        if (!html) {
          if (
            contentType(response) === EVENT_STREAM ||
            (response.ok && isStreamPath(path))
          )
            await response.body?.cancel();
          else body = (await response.json()) as unknown;
        }
      } catch {
        // A received status still describes delivery when its body is unreadable.
      }
      signal?.throwIfAborted();
      const seconds = response.ok ? undefined : retryAfter(response);
      if (
        seconds !== undefined &&
        body !== null &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        !Object.hasOwn(body, "retryAfter")
      )
        body = { ...body, retryAfter: seconds };
      return { status: response.status, body };
    },
    stream: {
      subscribe(path, onChunk, onStatus) {
        const url = resolve(path);
        let stopped = false;
        let controller: AbortController | undefined;
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let backoff = STREAM_RETRY_MS;
        let running = false;
        let refusedAt: number | undefined;
        let serverDeadline = 0;
        const notify = (status: Parameters<typeof onStatus>[0]): void => {
          try {
            onStatus(status);
          } catch (error) {
            queueMicrotask(() => {
              throw error;
            });
          }
        };
        const schedule = (delay: number): void => {
          let left = delay;
          const wait = (): void => {
            if (stopped) return;
            const step = Math.min(left, MAX_TIMER_MS);
            timer = setTimeout(() => {
              left -= step;
              if (stopped) return;
              if (left <= 0) void connect();
              else wait();
            }, step);
          };
          wait();
        };
        const connect = async (recovering = false): Promise<void> => {
          if (stopped || running) return;
          running = true;
          clearTimeout(timer);
          timer = undefined;
          refusedAt = undefined;
          const sentAt = requestsStarted;
          const attempt = new AbortController();
          controller = attempt;
          let retry: number | undefined;
          try {
            const response = await fetch(url, {
              headers: { Accept: EVENT_STREAM },
              signal: attempt.signal,
              credentials: COOKIE_CREDENTIALS,
              redirect: "manual",
              cache: "no-store",
            });
            if (stopped) {
              await response.body?.cancel();
              return;
            }
            if (
              response.status !== 200 ||
              contentType(response) !== EVENT_STREAM
            ) {
              void response.body?.cancel().catch(() => {});
              if (
                response.status !== RATE_LIMITED_STATUS &&
                response.status !== 408 &&
                !(response.status >= 500 && response.status <= 599)
              ) {
                if (
                  response.status === 401 ||
                  response.status === 403 ||
                  (response.status >= 300 && response.status < 400) ||
                  response.type === "opaqueredirect"
                )
                  refusedAt = sentAt;
                if (!recovering) notify("unavailable");
                return;
              }
              if (
                response.status === RATE_LIMITED_STATUS ||
                response.status === 503
              )
                retry = retryAfter(response);
            } else {
              backoff = STREAM_RETRY_MS;
              if (recovering) notify("reconnecting");
              if (stopped) {
                await response.body?.cancel();
                return;
              }
              notify("open");
              if (stopped) {
                await response.body?.cancel();
                return;
              }
              reader = response.body?.getReader();
              if (reader) {
                const decoder = new TextDecoder();
                for (;;) {
                  const part = await reader.read();
                  if (stopped) return;
                  if (part.done) {
                    const last = decoder.decode();
                    if (last) onChunk(last);
                    break;
                  }
                  const chunk = decoder.decode(part.value, { stream: true });
                  if (chunk) onChunk(chunk);
                }
              }
            }
          } catch {
            // Unbound clients rely on their adapter to reopen a dropped stream.
          } finally {
            reader?.releaseLock();
            reader = undefined;
            attempt.abort();
            running = false;
            if (refusedAt !== undefined && lastSuccess > refusedAt)
              void connect(true);
          }
          if (stopped) return;
          const delay = Math.max(
            backoff * (0.5 + Math.random() / 2),
            (retry ?? 0) * SECOND_MS,
          );
          serverDeadline =
            retry === undefined ? 0 : Date.now() + retry * SECOND_MS;
          backoff = Math.min(backoff * 2, MAX_RETRY_MS);
          if (!stopped) schedule(delay);
          notify("reconnecting");
        };
        const recover = (started: number): void => {
          if (refusedAt !== undefined && started > refusedAt)
            void connect(true);
        };
        const wake = (): void => {
          if (timer !== undefined && Date.now() >= serverDeadline)
            void connect();
        };
        const visible = (): void => {
          if (document.visibilityState === "visible") wake();
        };
        successes.add(recover);
        if (typeof window !== "undefined")
          window.addEventListener("online", wake);
        if (typeof document !== "undefined")
          document.addEventListener("visibilitychange", visible);
        queueMicrotask(() => {
          if (stopped) return;
          notify("connecting");
          void connect();
        });
        return () => {
          stopped = true;
          successes.delete(recover);
          if (typeof window !== "undefined")
            window.removeEventListener("online", wake);
          if (typeof document !== "undefined")
            document.removeEventListener("visibilitychange", visible);
          clearTimeout(timer);
          controller?.abort();
          void reader?.cancel().catch(() => {});
        };
      },
    },
  };
}
