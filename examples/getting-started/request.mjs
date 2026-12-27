import { randomUUID } from "node:crypto";

const MAX_BODY_BYTES = 65536;
const MAX_DRAIN_BYTES = MAX_BODY_BYTES;
const DRAIN_MS = 250;
const MAX_REFUSAL_HINTS = 32;
const JSON_MEDIA_TYPE = "application/json";
const ABORT_EVENT = "abort";

export class Refusal extends Error {
  constructor(status, code = "refused") {
    super(code);
    this.status = status;
    this.code = code;
  }
}

// These checks protect the local demo from other sites, malformed paths and oversized input.
export function createRequestChecks(allowedHosts, allowedOrigins) {
  const hosts = new Set(allowedHosts.map((host) => host.toLowerCase()));
  const hostUrl = (value) => {
    if (!value || /[*/\\?#@\s\u007f-\u009f]/.test(value)) throw new Error();
    return new URL(`http://${value}`);
  };
  for (const value of hosts) {
    try {
      hostUrl(value);
    } catch {
      throw new Error(
        "allowedHosts must contain exact host authorities without a scheme or path",
      );
    }
  }
  const origins = new Set(allowedOrigins);
  for (const value of origins) {
    try {
      const url = new URL(value);
      if (!["http:", "https:"].includes(url.protocol) || url.origin !== value)
        throw new Error();
    } catch {
      throw new Error("allowedOrigins must contain exact HTTP(S) origins");
    }
  }
  const hintedHosts = new Set();
  const hintedOrigins = new Set();
  const quote = (value) =>
    JSON.stringify(value)?.replace(
      /[\u007f-\u009f]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  const hint = (hinted, key, message) => {
    // Cap diagnostics so untrusted request headers cannot grow memory or flood output.
    if (hinted.has(key) || hinted.size >= MAX_REFUSAL_HINTS) return;
    hinted.add(key);
    console.warn(message);
  };
  return (req) => {
    // A real server also needs sign-in and a conversation ownership check.
    let base;
    const authority = req.headers.host;
    try {
      base = hostUrl(authority);
    } catch {
      hint(
        hintedHosts,
        authority,
        `Host ${quote(authority)} is malformed; send a valid Host authority.`,
      );
      throw new Refusal(403);
    }
    if (
      !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) &&
      !hosts.has(base.hostname) &&
      !hosts.has(authority.toLowerCase())
    ) {
      hint(
        hintedHosts,
        authority,
        `Host ${quote(authority)} refused; add the exact host to allowedHosts.`,
      );
      throw new Refusal(403);
    }
    if (req.headers.origin !== undefined) {
      const received = String(req.headers.origin);
      let message = `Origin ${quote(received)} refused; open the page from an http or https address.`;
      try {
        const origin = new URL(received);
        if (!["http:", "https:"].includes(origin.protocol)) throw new Error();
        message = `Origin ${quote(received)} refused for Host ${quote(authority)}; use the proxy object form without changeOrigin, or add the exact origin to allowedOrigins.`;
        if (
          origin.href !== origin.origin + "/" ||
          (origin.host !== new URL(`${origin.protocol}//${authority}`).host &&
            !origins.has(received))
        )
          throw new Error();
      } catch {
        hint(hintedOrigins, received, message);
        throw new Refusal(403);
      }
    }
    if (
      req.method === "POST" &&
      req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
        JSON_MEDIA_TYPE
    )
      throw new Refusal(415);
    try {
      const target = req.url;
      if (
        !target?.startsWith("/") ||
        target.startsWith("//") ||
        /[\\#\s]/.test(target)
      )
        throw new Error();
      decodeURI(target);
      const url = new URL(target, base);
      if (url.pathname !== target.split("?")[0]) throw new Error();
      return url;
    } catch {
      throw new Refusal(400);
    }
  };
}

/** @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} value */
export function json(res, status, value) {
  if (status >= 400) {
    const problem = /** @type {{ code?: string, id?: string }} */ (value);
    value = {
      ...problem,
      id:
        typeof problem.id === "string" && problem.id
          ? problem.id
          : randomUUID(),
    };
  }
  const text = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": JSON_MEDIA_TYPE,
    "Cache-Control": "no-store",
    ...(status === 413
      ? { Connection: "close", "Content-Length": Buffer.byteLength(text) }
      : {}),
  });
  if (status !== 413) return res.end(text);
  // Flush the refusal before closing an upload's socket so the client can read it.
  res.write(text);
  return new Promise((resolve) => {
    const timer = setTimeout(() => res.end(resolve), DRAIN_MS);
    res.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** @param {import('node:http').IncomingMessage} req */
export function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let drained = 0;
    let oversized = false;
    let timer;
    const chunks = [];
    const clean = () => {
      clearTimeout(timer);
      req.removeListener("data", data);
      req.removeListener("end", end);
      req.removeListener("error", fail);
      req.removeListener("aborted", aborted);
    };
    const refuse = () => {
      clean();
      req.pause();
      reject(new Refusal(413));
    };
    const fail = (error) => {
      clean();
      reject(error);
    };
    const aborted = () => fail(new Error("Request aborted"));
    const data = (chunk) => {
      if (oversized) drained += chunk.length;
      else if (size + chunk.length > MAX_BODY_BYTES) {
        oversized = true;
        drained = size + chunk.length - MAX_BODY_BYTES;
        chunks.length = 0;
        // Keep the response writable; early async-iterator exit destroys the request socket.
        timer = setTimeout(refuse, DRAIN_MS);
      } else {
        size += chunk.length;
        chunks.push(chunk);
      }
      if (oversized && drained >= MAX_DRAIN_BYTES) refuse();
    };
    const end = () => {
      if (oversized) return refuse();
      clean();
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || typeof body !== "object" || Array.isArray(body))
          throw new Error();
        resolve(body);
      } catch {
        reject(new Refusal(400));
      }
    };
    req.on("data", data);
    req.once("end", end);
    req.once("error", fail);
    req.once("aborted", aborted);
  });
}

export function replyWait(signal) {
  let cancel;
  const stop = () => cancel?.();
  signal.addEventListener(ABORT_EVENT, stop, { once: true });
  return {
    wait(work) {
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        cancel = abort;
        const finish = (settle, value) => {
          if (cancel === abort) cancel = undefined;
          settle(value);
        };
        Promise.resolve()
          .then(() => {
            if (signal.aborted) throw signal.reason;
            return work();
          })
          .then(
            (value) => finish(resolve, value),
            (error) => finish(reject, error),
          );
      });
    },
    close() {
      signal.removeEventListener(ABORT_EVENT, stop);
      cancel = undefined;
    },
  };
}
