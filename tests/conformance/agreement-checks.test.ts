import { FAST } from "../support/conformance";
import { expect, it } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createFixtureServer } from "../../fixtures/server/index";
import {
  runConformance,
  type ConformanceStream,
  type HttpInit,
} from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";

interface Sent {
  path: string;
  init?: HttpInit;
  status: number;
  body: unknown;
}
const fetchRequest =
  (url: string, sent: Sent[] = []) =>
  async (path: string, init?: HttpInit) => {
    // Recorded in the order the runner issues them.
    const entry: Sent = { path, init, status: 0, body: undefined };
    sent.push(entry);
    const response = await fetch(url + path, init);
    entry.status = response.status;
    entry.body = await response.json();
    return { status: entry.status, body: entry.body };
  };
const bodyOf = (init?: HttpInit) =>
  JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
const agreementOf = (init?: HttpInit) => init?.headers?.["waypoint-agreement"];

it("sends every request after negotiation as the negotiated client", async () => {
  const host = await createFixtureServer({ testMode: true });
  const sent: Sent[] = [];
  const opened: string[] = [];
  const stream = sameOriginStream(host.url);
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "admin-host",
      request: fetchRequest(host.url, sent),
      stream: ((path, init) => {
        opened.push(path);
        return stream(path, init);
      }) as ConformanceStream,
      clientIdDeadlineMs: 1000,
      clientIdPollMs: 50,
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
    const first = sent.findIndex((r) => r.path === "/negotiate");
    const peer = sent[first]!.body as {
      protocol: string;
      agreementId: string;
    };
    expect(peer.protocol).toBe("1.2");
    expect(peer.agreementId).toEqual(expect.any(String));
    // Negotiation itself never carries an agreement.
    for (const r of sent.filter((r) => r.path === "/negotiate"))
      expect(agreementOf(r.init)).toBeUndefined();
    // Nor does the test script, which speaks protocol 1.0.
    const scripts = sent.filter((r) => r.path === "/__conformance/script");
    expect(scripts.length).toBeGreaterThan(0);
    for (const r of scripts) {
      expect(agreementOf(r.init)).toBeUndefined();
      expect(bodyOf(r.init).protocol).toBe("1.0");
    }
    // Everything after the first negotiation but negotiation and the test
    // endpoints is bound: to the issued agreement, or, in the agreement
    // checks, to the id they present on purpose.
    const after = sent
      .slice(first + 1)
      .filter(
        (r) => r.path !== "/negotiate" && !r.path.startsWith("/__conformance/"),
      );
    expect(after.some((r) => r.path.startsWith("/plans/"))).toBe(true);
    expect(after.some((r) => bodyOf(r.init).mode === "form-fill")).toBe(true);
    const unbound = after.filter(
      (r) =>
        agreementOf(r.init) === undefined &&
        !r.path.includes("waypointAgreement="),
    );
    expect(unbound.map((r) => r.path)).toEqual([]);
    // Every protocol body after it carries the negotiated protocol.
    const protocols = after
      .filter(
        (r) =>
          r.init?.method === "POST" &&
          /^\/(conversations|plans)\b/.test(r.path),
      )
      .map((r) => `${r.path} ${String(bodyOf(r.init).protocol)}`);
    expect(protocols.length).toBeGreaterThan(0);
    expect(
      protocols.filter((entry) => !entry.endsWith(` ${peer.protocol}`)),
    ).toEqual([]);
    // The stream is bound as an EventSource client binds it: in the query.
    expect(opened.length).toBeGreaterThan(0);
    for (const path of opened)
      expect(path).toMatch(
        new RegExp(`/stream\\?waypointAgreement=${peer.agreementId}$`),
      );
  } finally {
    await host.close();
  }
});

it("keeps unbound 1.0 traffic as a separately named compatibility check", async () => {
  const host = await createFixtureServer({ testMode: true });
  const sent: Sent[] = [];
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      request: fetchRequest(host.url, sent),
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
    expect(result.scenarios).toContain("unbound 1.0 compatibility");
    const unbound = sent.filter(
      (r) =>
        r.path.endsWith("/messages") &&
        bodyOf(r.init).protocol === "1.0" &&
        agreementOf(r.init) === undefined,
    );
    expect(unbound.length).toBeGreaterThan(0);
  } finally {
    await host.close();
  }
});

it("a 1.0-only host that refuses unbound traffic fails only the compatibility check", async () => {
  const host = await createFixtureServer({ testMode: true, protocol: "1.0" });
  try {
    const request = fetchRequest(host.url);
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      request: async (path, init) =>
        /^\/conversations/.test(path) &&
        !agreementOf(init) &&
        !path.includes("waypointAgreement=")
          ? { status: 409, body: { code: "agreement-expired", id: "test" } }
          : request(path, init),
    });
    expect(result.failures).toEqual(["unbound 1.0 compatibility"]);
  } finally {
    await host.close();
  }
});

// A malformed id is refused on every bound route, so a host that takes it
// for an unknown one fails each route's check.
for (const [fault, expected] of [
  [
    "malformed-agreement",
    [
      "agreement malformed id",
      "agreement bound stream",
      "agreement bound replies",
    ],
  ],
  ["unbound-stream", ["agreement bound stream"]],
  ["unbound-replies", ["agreement bound replies"]],
] as const)
  it(`a host with fault ${fault} fails ${expected.join(", ")}`, async () => {
    const host = await createFixtureServer({ testMode: true, fault });
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "app-host",
        request: fetchRequest(host.url),
        stream: sameOriginStream(host.url),
        clientIdDeadlineMs: 1000,
        clientIdPollMs: 50,
      });
      expect(result.scenarios).toEqual(expect.arrayContaining([...expected]));
      expect(result.failures).toEqual([...expected]);
    } finally {
      await host.close();
    }
  });

it("a host that issues agreements passes every agreement check", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      request: fetchRequest(host.url),
      stream: sameOriginStream(host.url),
      clientIdDeadlineMs: 1000,
      clientIdPollMs: 50,
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
    expect(result.scenarios).toEqual(
      expect.arrayContaining([
        "agreement binding",
        "agreement malformed id",
        "agreement bound stream",
        "agreement bound replies",
      ]),
    );
  } finally {
    await host.close();
  }
});

it("a host that refuses with an empty 400 body still passes the agreement checks", async () => {
  const host = await createFixtureServer({ testMode: true });
  // Forwards to the fixture, dropping the body of every 400 that refuses a
  // malformed agreement id; other refusals keep the problem codes their
  // checks need.
  const proxy = createServer((request, response) => {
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
      const upstream = await fetch(host.url + request.url, {
        method: request.method,
        headers,
        ...(chunks.length && { body: Buffer.concat(chunks) }),
      });
      const text = await upstream.text();
      response.statusCode = upstream.status;
      const setCookie = upstream.headers.get("set-cookie");
      if (setCookie) response.setHeader("Set-Cookie", setCookie);
      const malformed = /conformance(\/|%2F)malformed/i.test(
        `${request.headers["waypoint-agreement"] ?? ""} ${request.url}`,
      );
      if (upstream.status === 400 && malformed) response.end();
      else {
        response.setHeader("Content-Type", "application/json");
        response.end(text);
      }
    })();
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: url,
      profile: "app-host",
      request: sameOriginRequest(url),
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
    expect(result.scenarios).toEqual(
      expect.arrayContaining([
        "agreement malformed id",
        "agreement bound stream",
        "agreement bound replies",
      ]),
    );
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await host.close();
  }
});

it("a host that opens the stream under an unknown agreement fails the stream check, not the request limit", async () => {
  const host = await createFixtureServer({
    testMode: true,
    fault: "unbound-stream",
  });
  const request = sameOriginRequest(host.url);
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      requestTimeoutMs: 3000,
      // Asked as an EventSource asks, the host answers its stream route
      // with a live 200 SSE stream whatever the agreement.
      request: (path, init, options) =>
        request(
          path,
          path.includes("/stream")
            ? {
                ...init,
                headers: { ...init?.headers, accept: "text/event-stream" },
              }
            : init,
          options,
        ),
    });
    expect(result.failures).toEqual(["agreement bound stream"]);
  } finally {
    await host.close();
  }
});

for (const contentType of ["Text/Event-Stream", undefined])
  it(`a host that opens the stream with ${contentType === undefined ? "no content type" : "an upper-case content type"} fails the stream check, not the request limit`, async () => {
    const host = await createFixtureServer({ testMode: true });
    // Answers every stream request with a live 200 that never ends, under
    // any agreement; everything else goes to the fixture.
    const proxy = createServer((request, response) => {
      if (/^\/conversations\/[^/]+\/stream(\?|$)/.test(request.url ?? "")) {
        response.writeHead(
          200,
          contentType === undefined ? {} : { "Content-Type": contentType },
        );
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
        const upstream = await fetch(host.url + request.url, {
          method: request.method,
          headers,
          ...(chunks.length && { body: Buffer.concat(chunks) }),
        });
        response.statusCode = upstream.status;
        const setCookie = upstream.headers.get("set-cookie");
        if (setCookie) response.setHeader("Set-Cookie", setCookie);
        response.setHeader("Content-Type", "application/json");
        response.end(await upstream.text());
      })();
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: url,
        profile: "app-host",
        requestTimeoutMs: 3000,
        request: sameOriginRequest(url),
      });
      expect(result.failures).toEqual(["agreement bound stream"]);
    } finally {
      proxy.closeAllConnections();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      await host.close();
    }
  });

for (const [observation, status, answer, failure, skipped] of [
  [2, 200, null, "agreement keeps its answer", false],
  [3, 200, null, "agreement keeps its answer", false],
  [4, 200, null, "reply stop", false],
  [4, 200, undefined, "reply stop", false],
  [4, 200, false, "reply stop", false],
  [4, 200, "", "reply stop", false],
  [4, 200, 0, "reply stop", false],
  [4, 200, [], "reply stop", false],
  [4, 200, {}, undefined, false],
  [4, 403, null, undefined, true],
] as const)
  it(`judges negotiation observation ${observation} with ${status} and ${JSON.stringify(answer)}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const request = sameOriginRequest(host.url);
    let observations = 0;
    let hits = 0;
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "app-host",
        request: async (path, init, options) => {
          const body = bodyOf(init);
          const offer = body.offer as { capabilities?: string[] } | undefined;
          if (
            path === "/negotiate" &&
            offer?.capabilities &&
            !offer.capabilities.includes("reply-stop") &&
            ++observations === observation
          ) {
            hits++;
            return { status, body: answer };
          }
          return request(path, init, options);
        },
      });
      expect(hits).toBe(1);
      expect(result.failures).toEqual(failure ? [failure] : []);
      expect((result.skipped ?? []).includes("reply stop")).toBe(skipped);
    } finally {
      await host.close();
    }
  });
