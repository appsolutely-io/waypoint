import { expect, it } from "vitest";
import { createServer, type ServerResponse } from "node:http";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance, type HttpInit } from "../../src/conformance/index";
import { sameOriginRequest } from "../../src/conformance/http";

const fetchRequest =
  (url: string) => async (path: string, init?: HttpInit) => {
    const response = await fetch(url + path, init as RequestInit);
    return { status: response.status, body: await response.json() };
  };

it("ends a request the host never answers at the request limit, aborting it", async () => {
  const host = await createFixtureServer({ testMode: true });
  const signals: (HttpInit["signal"] | undefined)[] = [];
  const request = fetchRequest(host.url);
  try {
    const started = Date.now();
    const result = await runConformance({
      baseUrl: host.url,
      profile: "app-host",
      requestTimeoutMs: 200,
      request: (path, init) => {
        if (path !== "/negotiate") return request(path, init);
        signals.push(init?.signal);
        // Never settles, and ignores its signal.
        return new Promise(() => {});
      },
    });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.passed).toBe(false);
    expect(result.failures).toEqual(["negotiation", "request time limit"]);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
  } finally {
    await host.close();
  }
});

it("ends the run at the run limit with what it found so far", async () => {
  const host = await createFixtureServer({ testMode: true });
  const request = fetchRequest(host.url);
  const inFlight: (HttpInit["signal"] | undefined)[] = [];
  try {
    const started = Date.now();
    const result = await runConformance({
      baseUrl: host.url,
      profile: "app-host",
      runTimeoutMs: 400,
      requestTimeoutMs: 5000,
      request: async (path, init) => {
        // Each answer comes slowly, but well inside the request limit.
        inFlight.push(init?.signal);
        await new Promise((resolve) => setTimeout(resolve, 60));
        return request(path, init);
      },
    });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.passed).toBe(false);
    expect(result.failures).toContain("run time limit");
    expect(result.failures).not.toContain("request time limit");
    expect(result.scenarios).toContain("negotiation");
    expect(inFlight.at(-1)?.aborted).toBe(true);
  } finally {
    await host.close();
  }
});

it.each([
  { requestTimeoutMs: 0 },
  { requestTimeoutMs: Number.NaN },
  { runTimeoutMs: -1 },
  { runTimeoutMs: Number.POSITIVE_INFINITY },
])("time limits that are not finite numbers above zero fail before any request (%j)", async (limits) => {
  let requests = 0;
  const result = await runConformance({
    baseUrl: "http://127.0.0.1:9",
    request: async () => {
      requests++;
      return { status: 500, body: {} };
    },
    ...limits,
  });
  expect(requests).toBe(0);
  expect(result).toEqual({
    passed: false,
    failures: ["time limit bounds"],
    scenarios: [],
    skipped: [],
  });
});

it("the same-origin request forwards its signal, so a hung request can be cancelled", async () => {
  const held = new Set<ServerResponse>();
  const server = createServer((_request, response) => {
    held.add(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  try {
    const controller = new AbortController();
    const pending = sameOriginRequest(`http://127.0.0.1:${address.port}`)(
      "/negotiate",
      { method: "POST", body: "{}", signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toThrow();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
