import type { ConformanceStream, HttpRequest } from "./index";
import { isStreamPath } from "./conversation-path";

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;
function checkedBase(baseUrl: string): string {
  if (baseUrl.includes("?") || baseUrl.includes("#"))
    throw new Error("Conformance base URL must have no query or fragment");
  return baseUrl.replace(/\/+$/, "");
}
const BODY_HEADERS = [
  "content-encoding",
  "content-language",
  "content-location",
  "content-type",
  "content-length",
];

async function* text(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield decoder.decode(value, { stream: true });
  }
}
/**
 * The SSE stream at a path of the base URL. A redirect is refused, so the
 * headers reach no other origin.
 */
export function sameOriginStream(baseUrl: string): ConformanceStream {
  const base = checkedBase(baseUrl);
  return async (path, init) => {
    const response = await fetch(new URL(base + path), {
      headers: { ...init.headers, Accept: "text/event-stream" },
      // The runner's signal is a standard AbortSignal.
      signal: init.signal as AbortSignal,
      redirect: "error",
    });
    if (!response.ok || !response.body || !isEventStream(response)) {
      await response.body?.cancel();
      throw new Error("Conformance stream unavailable");
    }
    return text(response.body);
  };
}
function isEventStream(response: Response): boolean {
  const mediaType = response.headers.get("content-type")?.split(";")[0];
  return mediaType?.trim().toLowerCase() === "text/event-stream";
}
// Empty or unreadable bodies keep the received status and read as null.
// A live event stream has no end, so close it without reading; a success
// on a stream path does the same even when the host mislabels its type.
async function bodyOf(response: Response, path: string): Promise<unknown> {
  if (isEventStream(response) || (response.ok && isStreamPath(path))) {
    await response.body?.cancel();
    return null;
  }
  if (response.ok) return response.json().catch(() => null);
  const text = await response.text().catch(() => "");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
export function sameOriginRequest(baseUrl: string): HttpRequest {
  const baseAddress = checkedBase(baseUrl);
  const base = new URL(baseAddress);
  // Escapes are compared in one letter case, as RFC 3986 makes them equal.
  // An escaped unreserved character is not decoded: such a prefix reads as
  // outside the base path, where the path first asked for decides.
  const upperEscapes = (value: string) =>
    value.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());
  const prefix = upperEscapes(base.pathname.replace(/\/+$/, ""));
  // A hop's path as the runner would have written it, so a redirected
  // answer is judged by where it finally came from. A hop outside the base
  // path, or to the base path itself, names no runner path.
  const pathOf = (url: URL) => {
    const pathname = upperEscapes(url.pathname);
    if (!pathname.startsWith(prefix + "/")) return undefined;
    const rest = pathname.slice(prefix.length).replace(/^\/+/, "/");
    return rest === "/" ? undefined : rest + url.search;
  };
  return async (path, init, options) => {
    let url = new URL(baseAddress + path);
    let method = init?.method ?? "GET";
    let body = init?.body;
    const headers = new Headers(init?.headers);
    for (let redirects = 0; ; redirects++) {
      if (
        url.origin !== base.origin ||
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        throw Object.assign(new Error("Conformance redirect refused"), {
          refusedRedirect: true,
        });
      const response = await fetch(url, {
        method,
        headers,
        body,
        // The runner's signal is a standard AbortSignal.
        signal: options?.signal as AbortSignal | undefined,
        redirect: "manual",
      });
      const location = response.headers.get("Location");
      if (!REDIRECTS.has(response.status) || location === null)
        return {
          status: response.status,
          body: await bodyOf(response, pathOf(url) ?? path).catch(() => null),
        };
      let next: URL;
      try {
        next = new URL(location, url);
        // Validate every hop before forwarding its credentials or request body.
        if (
          redirects === MAX_REDIRECTS ||
          next.origin !== base.origin ||
          !["http:", "https:"].includes(next.protocol) ||
          next.username ||
          next.password
        )
          throw new Error("Conformance redirect refused");
      } catch (error) {
        const fault = Object.assign(error as Error, {
          refusedRedirect: true,
        });
        // A cleanup failure must not replace the refused redirect.
        await response.body?.cancel().catch(() => undefined);
        throw fault;
      }
      if (
        ((response.status === 301 || response.status === 302) &&
          method === "POST") ||
        (response.status === 303 && method !== "GET" && method !== "HEAD")
      ) {
        method = "GET";
        body = undefined;
        for (const name of BODY_HEADERS) headers.delete(name);
      }
      await response.body?.cancel();
      url = next;
    }
  };
}
