import { FAST } from "../support/conformance";
import { expect, it } from "vitest";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
import {
  conversationPath,
  isStreamPath,
  streamPath,
} from "../../src/conformance/conversation-path";

const serve = async (listener: RequestListener) => {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};

it("encodes a conversation id that holds a slash or a hash as one path segment", () => {
  expect(conversationPath("a/b")).toBe("/conversations/a%2Fb");
  expect(conversationPath("a#b", "messages")).toBe(
    "/conversations/a%23b/messages",
  );
  expect(streamPath("a/b", "x")).toBe(
    "/conversations/a%2Fb/stream?waypointAgreement=x",
  );
  expect(isStreamPath(streamPath("a/b"))).toBe(true);
  expect(isStreamPath(streamPath("a#b", "x"))).toBe(true);
  expect(isStreamPath(conversationPath("a#b"))).toBe(false);
  expect(isStreamPath(conversationPath("stream"))).toBe(false);
});

it("encodes ids with a query mark, a percent sign, a space or non-ASCII letters", () => {
  for (const [id, segment] of [
    ["a?b", "a%3Fb"],
    ["a%b", "a%25b"],
    ["a b", "a%20b"],
    ["caf\u00e9", "caf%C3%A9"],
  ] as const) {
    expect(conversationPath(id)).toBe(`/conversations/${segment}`);
    expect(streamPath(id)).toBe(`/conversations/${segment}/stream`);
    expect(isStreamPath(streamPath(id, "x"))).toBe(true);
  }
});

it("recognises only a conversation's own stream path", () => {
  expect(isStreamPath("/conversations/a/stream/x")).toBe(false);
  expect(isStreamPath("/conversations/stream")).toBe(false);
  expect(isStreamPath("/messages")).toBe(false);
});

it("refuses an empty id, and an id of . or .., which a URL reads as a dot segment encoded or not", () => {
  for (const id of ["", ".", ".."]) {
    expect(() => conversationPath(id)).toThrow();
    expect(() => streamPath(id)).toThrow();
  }
  expect(conversationPath("...")).toBe("/conversations/...");
});

it("the CLI request function closes a stream answer for an id with a slash, and reads JSON for an id with a hash", async () => {
  const seen: string[] = [];
  const host = await serve((request, response) => {
    seen.push(request.url ?? "");
    if (request.url?.includes("/stream")) {
      response.writeHead(200);
      response.write(": open\n\n");
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ ok: true }));
  });
  try {
    const request = sameOriginRequest(host.url);
    const options = { signal: AbortSignal.timeout(2000) };
    expect(await request(streamPath("a/b"), undefined, options)).toEqual({
      status: 200,
      body: null,
    });
    expect(await request(conversationPath("a#b"), undefined, options)).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(seen).toEqual([
      "/conversations/a%2Fb/stream",
      "/conversations/a%23b",
    ]);
  } finally {
    await host.close();
  }
});

it("judges a redirected answer by the path it finally came from", async () => {
  const host = await serve((request, response) => {
    const url = (request.url ?? "").replace(/^\/api\/\//, "/api/");
    if (url === "/api/conversations/c/stream") {
      response.writeHead(307, { Location: "/api/conversations/c" });
      response.end();
    } else if (url === "/api/conversations/d") {
      response.writeHead(307, { Location: "/api/conversations/d/stream" });
      response.end();
    } else if (url === "/api/conversations/d/stream") {
      response.writeHead(200);
      response.write(": open\n\n");
    } else {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ id: "c" }));
    }
  });
  try {
    for (const base of ["/api", "/api/"]) {
      const request = sameOriginRequest(host.url + base);
      const options = { signal: AbortSignal.timeout(2000) };
      // A stream path sent on to a JSON endpoint is read as JSON.
      expect(await request(streamPath("c"), undefined, options)).toEqual({
        status: 200,
        body: { id: "c" },
      });
      // An ordinary path sent on to a live stream is closed, not read.
      expect(await request(conversationPath("d"), undefined, options)).toEqual({
        status: 200,
        body: null,
      });
    }
  } finally {
    await host.close();
  }
});

it("judges a redirect outside the base path by the path first asked for", async () => {
  const host = await serve((request, response) => {
    const url = request.url ?? "";
    if (url === "/api/conversations/c/stream") {
      response.writeHead(307, { Location: "/v2/conversations/c/stream" });
      response.end();
    } else if (url === "/v2/conversations/c/stream") {
      response.writeHead(200);
      response.write(": open\n\n");
    } else if (url === "/p%7e/conversations/e/stream") {
      response.writeHead(307, { Location: "/p%7E/conversations/e" });
      response.end();
    } else {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ id: "e" }));
    }
  });
  try {
    const options = { signal: AbortSignal.timeout(2000) };
    // A stream request stays a stream request outside the base path.
    expect(
      await sameOriginRequest(host.url + "/api")(
        streamPath("c"),
        undefined,
        options,
      ),
    ).toEqual({ status: 200, body: null });
    // A base path whose escapes differ only in case is still the base path.
    expect(
      await sameOriginRequest(host.url + "/p%7e")(
        streamPath("e"),
        undefined,
        options,
      ),
    ).toEqual({ status: 200, body: { id: "e" } });
  } finally {
    await host.close();
  }
});

it("a stream redirected to the base path itself fails the stream check, not the request limit", async () => {
  const host = await createFixtureServer({ testMode: true });
  // Under /api, sends every stream request on to /api/, which answers a
  // live 200 without an event-stream type; everything else goes to the
  // fixture.
  const proxy = await serve((request, response) => {
    const url = request.url ?? "";
    if (/^\/api\/+conversations\/[^/]+\/stream(\?|$)/.test(url)) {
      response.writeHead(307, { Location: "/api/" });
      response.end();
      return;
    }
    if (url === "/api/") {
      response.writeHead(200);
      response.write(": open\n\n");
      return;
    }
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const headers = Object.fromEntries(
        Object.entries(request.headers).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === "string" &&
            !["host", "connection", "content-length"].includes(entry[0]),
        ),
      );
      const upstream = await fetch(host.url + url.replace(/^\/api\/*/, "/"), {
        method: request.method,
        headers,
        ...(chunks.length && { body: Buffer.concat(chunks) }),
      });
      response.statusCode = upstream.status;
      const setCookie = upstream.headers.get("set-cookie");
      if (setCookie) response.setHeader("Set-Cookie", setCookie);
      response.setHeader("Content-Type", "application/json");
      response.end(await upstream.text());
    })().catch(() => {
      response.statusCode = 502;
      response.end();
    });
  });
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: proxy.url + "/api",
      profile: "app-host",
      requestTimeoutMs: 3000,
      request: sameOriginRequest(proxy.url + "/api"),
    });
    expect(result.failures).toEqual(["agreement bound stream"]);
  } finally {
    await proxy.close();
    await host.close();
  }
  // Runs the whole conformance suite.
}, 20000);

it("a host that names a conversation .. fails conversation id without asking another path", async () => {
  const host = await createFixtureServer({ testMode: true });
  const sent: string[] = [];
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "admin-host",
      request: async (path, init) => {
        sent.push(path);
        const response = await fetch(host.url + path, init);
        const text = await response.text();
        return {
          status: response.status,
          body: JSON.parse(text.replace(/"conversation-\d+"/g, '".."')),
        };
      },
    });
    expect(result.passed).toBe(false);
    expect(
      result.failures.filter((name) => name === "conversation id"),
    ).toHaveLength(1);
    expect(
      sent.filter(
        (path) =>
          !/^\/(conversations|negotiate|__conformance|plans|items|forms)\b/.test(
            path,
          ),
      ),
    ).toEqual([]);
    expect(sent.some((path) => path.startsWith("/conversations/.."))).toBe(
      false,
    );
  } finally {
    await host.close();
  }
  // Runs the whole conformance suite.
}, 20000);

it("runs the whole suite against a host whose conversation ids hold a slash and a hash", async () => {
  const host = await createFixtureServer({ testMode: true });
  const odd = (id: string) => `${id}/x#y`;
  // Presents every fixture conversation id as one with a slash and a hash,
  // and maps each encoded id back before forwarding.
  const proxy = await serve((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const path = (request.url ?? "").replace(
        /\/conversations\/(conversation-\d+)%2Fx%23y(?=[/?]|$)/,
        "/conversations/$1",
      );
      const headers = Object.fromEntries(
        Object.entries(request.headers).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === "string" &&
            !["host", "connection", "content-length"].includes(entry[0]),
        ),
      );
      const body = Buffer.concat(chunks)
        .toString()
        .replace(/"(conversation-\d+)\/x#y"/g, '"$1"');
      const upstream = await fetch(host.url + path, {
        method: request.method,
        headers,
        ...(chunks.length && { body }),
      });
      response.statusCode = upstream.status;
      const setCookie = upstream.headers.get("set-cookie");
      if (setCookie) response.setHeader("Set-Cookie", setCookie);
      response.setHeader("Content-Type", "application/json");
      response.end(
        (await upstream.text()).replace(
          /"(conversation-\d+)"/g,
          (_, id: string) => JSON.stringify(odd(id)),
        ),
      );
    })().catch(() => {
      // An upstream failure ends the request instead of leaving it open.
      response.statusCode = 502;
      response.end();
    });
  });
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: proxy.url,
      profile: "admin-host",
      request: sameOriginRequest(proxy.url),
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
  } finally {
    await proxy.close();
    await host.close();
  }
  // Runs the whole conformance suite.
}, 20000);

for (const prefix of ["", "/api"])
  it(`uses the same HTTP and stream paths with a trailing slash on base ${prefix || "/"}`, async () => {
    const seen: string[] = [];
    const host = await serve((request, response) => {
      seen.push(request.url ?? "");
      if (request.url?.endsWith("/stream")) {
        response.setHeader("Content-Type", "text/event-stream");
        response.end(": open\n\n");
      } else {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ ok: true }));
      }
    });
    try {
      for (const trailing of ["", "/", "///"]) {
        const base = host.url + prefix + trailing;
        expect(await sameOriginRequest(base)("/conversations/a")).toEqual({
          status: 200,
          body: { ok: true },
        });
        const controller = new AbortController();
        const stream = await sameOriginStream(base)("/conversations/a/stream", {
          headers: {},
          signal: controller.signal,
        });
        for await (const chunk of stream) expect(chunk).toBe(": open\n\n");
        controller.abort();
      }
      expect(seen).toEqual([
        `${prefix}/conversations/a`,
        `${prefix}/conversations/a/stream`,
        `${prefix}/conversations/a`,
        `${prefix}/conversations/a/stream`,
        `${prefix}/conversations/a`,
        `${prefix}/conversations/a/stream`,
      ]);
    } finally {
      await host.close();
    }
  });

for (const mediaType of [
  "application/json",
  "text/plain",
  undefined,
  "Text/Event-Stream; charset=utf-8",
])
  it(`reports drop stream availability for ${mediaType ?? "no content type"}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let streamRequests = 0;
    const proxy = await serve((_request, response) => {
      streamRequests++;
      if (mediaType) response.setHeader("Content-Type", mediaType);
      response.end(
        mediaType?.toLowerCase().startsWith("text/event-stream")
          ? ": open\n\n"
          : '{"ok":true}',
      );
    });
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "app-host",
        clientIdDeadlineMs: 500,
        clientIdPollMs: 10,
        request: async (path, init) => {
          const response = await fetch(host.url + path, init);
          return { status: response.status, body: await response.json() };
        },
        stream: sameOriginStream(proxy.url),
      });
      expect(streamRequests).toBe(2);
      expect(result.failures).toEqual([]);
      expect(result.skipped?.includes("drop then refetch stream")).toBe(
        !mediaType?.toLowerCase().startsWith("text/event-stream"),
      );
      expect(result.skipped?.includes("client message ids stream")).toBe(
        !mediaType?.toLowerCase().startsWith("text/event-stream"),
      );
    } finally {
      await proxy.close();
      await host.close();
    }
  }, 20000);
