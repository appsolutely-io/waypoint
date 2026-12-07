import { expect, it } from "vitest";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import { sameOriginRequest } from "../../src/conformance/http";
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
    })();
  });
  try {
    const result = await runConformance({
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
