import { expect, it } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import {
  runConformance,
  type ConformanceStream,
  type HttpInit,
} from "../../src/conformance/index";
import { sameOriginStream } from "../../src/conformance/http";

interface Sent {
  path: string;
  init?: HttpInit;
  status: number;
  body: unknown;
}
const fetchRequest =
  (url: string, sent: Sent[] = []) =>
  async (path: string, init?: HttpInit) => {
    const response = await fetch(url + path, init);
    const body: unknown = await response.json();
    sent.push({ path, init, status: response.status, body });
    return { status: response.status, body };
  };
const bodyOf = (init?: HttpInit) =>
  JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
const agreementOf = (init?: HttpInit) => init?.headers?.["waypoint-agreement"];

it("sends ordinary checks under the negotiated protocol and agreement", async () => {
  const host = await createFixtureServer({ testMode: true });
  const sent: Sent[] = [];
  const opened: string[] = [];
  const stream = sameOriginStream(host.url);
  try {
    const result = await runConformance({
      baseUrl: host.url,
      profile: "app-host",
      request: fetchRequest(host.url, sent),
      stream: ((path, init) => {
        opened.push(path);
        return stream(path, init);
      }) as ConformanceStream,
      clientIdDeadlineMs: 1000,
      clientIdPollMs: 50,
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
    const negotiation = sent.find((r) => r.path === "/negotiate")!;
    const peer = negotiation.body as { protocol: string; agreementId: string };
    expect(peer.protocol).toBe("1.2");
    expect(peer.agreementId).toEqual(expect.any(String));
    // Negotiation itself never carries an agreement.
    expect(
      sent
        .filter((r) => r.path === "/negotiate")
        .map((r) => agreementOf(r.init)),
    ).toEqual(sent.filter((r) => r.path === "/negotiate").map(() => undefined));
    const replay = sent.filter(
      (r) =>
        r.path.endsWith("/messages") &&
        bodyOf(r.init).clientMessageId === "replay-a",
    );
    expect(replay).toHaveLength(2);
    for (const r of replay) {
      expect(bodyOf(r.init).protocol).toBe("1.2");
      expect(agreementOf(r.init)).toBe(peer.agreementId);
    }
    const reads = sent.filter(
      (r) =>
        /^\/conversations\/[^/]+$/.test(r.path) &&
        (r.init?.method ?? "GET") === "GET" &&
        agreementOf(r.init) === peer.agreementId,
    );
    expect(reads.length).toBeGreaterThan(0);
    // The stream is bound as an EventSource client binds it: in the query.
    expect(opened).toEqual([
      expect.stringMatching(
        new RegExp(`/stream\\?waypointAgreement=${peer.agreementId}$`),
      ),
    ]);
  } finally {
    await host.close();
  }
});

it("keeps unbound 1.0 traffic as a separately named compatibility check", async () => {
  const host = await createFixtureServer({ testMode: true });
  const sent: Sent[] = [];
  try {
    const result = await runConformance({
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
