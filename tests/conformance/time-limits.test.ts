import { FAST } from "../support/conformance";
import { expect, it, vi } from "vitest";
import { runConformance as runLoadedConformance } from "../../src/conformance/run";
import { createServer, type ServerResponse } from "node:http";
import { createFixtureServer } from "../../fixtures/server/index";
import {
  runConformance,
  type HttpInit,
  type HttpRequestOptions,
} from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";

const fetchRequest = (url: string) => async (path: string, init?: HttpInit) => {
  const response = await fetch(url + path, init);
  return { status: response.status, body: await response.json() };
};

it("ends a request the host never answers at the request limit, aborting it", async () => {
  const host = await createFixtureServer({ testMode: true });
  const signals: (HttpRequestOptions["signal"] | undefined)[] = [];
  const request = fetchRequest(host.url);
  try {
    // Long enough for the fixture's answers on a loaded machine.
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      requestTimeoutMs: 2000,
      request: (path, init, options) => {
        if (path !== "/negotiate") return request(path, init);
        signals.push(options?.signal);
        // Never settles, and ignores its signal.
        return new Promise(() => {});
      },
    });
    expect(result.passed).toBe(false);
    expect(result.failures).toEqual(
      expect.arrayContaining(["negotiation", "request time limit"]),
    );
    // Negotiation failed, so nothing after it ran.
    expect(result.scenarios).not.toContain("optimistic replay");
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
  } finally {
    await host.close();
  }
});

it("ends the run at the run limit with what it found so far", async () => {
  const host = await createFixtureServer({ testMode: true });
  const request = fetchRequest(host.url);
  const inFlight: (HttpRequestOptions["signal"] | undefined)[] = [];
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      runTimeoutMs: 1500,
      requestTimeoutMs: 60000,
      request: async (path, init, options) => {
        if (path !== "/negotiate") {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return request(path, init);
        }
        // Held, inside the request limit, until the runner aborts it.
        inFlight.push(options?.signal);
        return new Promise(() => {});
      },
    });
    expect(result.passed).toBe(false);
    expect(result.failures).toContain("run time limit");
    expect(result.failures).not.toContain("request time limit");
    expect(result.scenarios).toContain("negotiation");
    expect(inFlight).toHaveLength(1);
    expect(inFlight[0]?.aborted).toBe(true);
  } finally {
    await host.close();
  }
});

it.each([
  { requestTimeoutMs: 0 },
  { requestTimeoutMs: Number.NaN },
  { runTimeoutMs: -1 },
  { runTimeoutMs: Number.POSITIVE_INFINITY },
])(
  "time limits that are not finite numbers above zero fail before any request (%j)",
  async (limits) => {
    let requests = 0;
    const result = await runConformance({
      ...FAST,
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
  },
);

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
      { method: "POST", body: "{}" },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toThrow();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("opens a conversation stream that never ends without waiting for its body", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      requestTimeoutMs: 3000,
      // A host that answers its stream route with SSE whatever the client
      // accepts: the body only ends when the request is aborted.
      request: async (path, init, options) => {
        const response = await fetch(host.url + path, {
          ...init,
          headers: {
            ...init?.headers,
            ...(path.includes("/stream") && { accept: "text/event-stream" }),
          },
          signal: options?.signal as AbortSignal | undefined,
        });
        return { status: response.status, body: await response.json() };
      },
      stream: sameOriginStream(host.url),
      clientIdDeadlineMs: 1000,
      clientIdPollMs: 50,
    });
    expect(result.failures).not.toContain("request time limit");
    expect(result.passed, result.failures.join(", ")).toBe(true);
  } finally {
    await host.close();
  }
});

for (const phase of ["first create", "negotiate", "stop"] as const)
  it(`snapshots only prior findings when ${phase} never answers`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const request = fetchRequest(host.url);
    const runTimeoutMs = 60000;
    let blocked = false;
    let endRun = () => {};
    const real = globalThis.setTimeout;
    // The run limit passes once the request is reached, however slow the way.
    const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: () => void,
      ms?: number,
    ) => {
      if (ms === runTimeoutMs) endRun = callback;
      return real(callback, ms);
    }) as typeof setTimeout);
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "app-host",
        runTimeoutMs,
        requestTimeoutMs: 120000,
        clientIdPollMs: 5,
        clientIdDeadlineMs: 100,
        request: async (path, init) => {
          const sent = init?.body
            ? (JSON.parse(init.body) as {
                title?: string;
                kind?: string;
                clientReplyId?: string;
              })
            : undefined;
          if (
            (phase === "first create" && sent?.title === "Compatibility") ||
            (phase === "negotiate" && path === "/negotiate") ||
            (phase === "stop" &&
              sent?.kind === "stop" &&
              sent.clientReplyId?.startsWith("stop-a"))
          ) {
            blocked = true;
            real(endRun, 20);
            return new Promise(() => {});
          }
          const answer = await request(path, init);
          if (phase === "stop" && sent?.title === "Compatibility")
            answer.status = 500;
          if (phase === "stop" && path === "/negotiate")
            answer.body.capabilities = answer.body.capabilities.filter(
              (name: string) => name === "reply-stop",
            );
          return answer;
        },
      });
      expect(blocked).toBe(true);
      expect(result.failures).toEqual(
        phase === "stop"
          ? ["unbound 1.0 compatibility", "run time limit"]
          : ["run time limit"],
      );
      if (phase === "first create") {
        expect(result.scenarios).toEqual(["unbound 1.0 compatibility"]);
        expect(result.skipped).toEqual([]);
      } else if (phase === "negotiate") {
        expect(result.scenarios).toEqual([
          "unbound 1.0 compatibility",
          "negotiation",
        ]);
        expect(result.skipped).toEqual([]);
      } else expect(result.scenarios.at(-1)).toBe("reply stop");
      const snapshot = structuredClone(result);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(result).toEqual(snapshot);
    } finally {
      timers.mockRestore();
      await host.close();
    }
  });

it("the default run limit allows ten minutes before ending an unfinished run", async () => {
  vi.useFakeTimers();
  try {
    let returned = false;
    const pending = runLoadedConformance({
      baseUrl: "https://example.test",
      requestTimeoutMs: 900000,
      request: () => new Promise(() => {}),
    }).then((result) => {
      returned = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(599999);
    expect(returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.failures).toEqual(["run time limit"]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
