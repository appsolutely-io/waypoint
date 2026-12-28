import { createServer, type RequestListener } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance, type HttpResult } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
import type { HttpRequest } from "../../src/conformance/index";

async function serve(listener: RequestListener) {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface RequestExpectation {
  key: string;
  occurrence: number;
  label: string;
  expected: {
    passed: boolean;
    source: "base" | "not sent on base" | "documented difference";
    baseFailures?: string[];
    failures: string[];
    contract?: string;
    check: string;
    skipped: string[];
    scenarioCount: number;
    lastScenario: string | null;
  }[];
}
const inventory = JSON.parse(
  readFileSync(
    new URL("../support/conformance-redirects.json", import.meta.url),
    "utf8",
  ),
) as RequestExpectation[];

type Fault = "foreign" | "same" | "closed" | "plain";
async function requestProbe(
  selected: Pick<RequestExpectation, "key" | "occurrence"> | undefined,
  executed: boolean,
  fault: Fault = "foreign",
) {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  const stream = sameOriginStream(host.url);
  let hits = 0,
    applied = 0,
    forwarded = 0,
    open = 0;
  let answer: (() => Promise<HttpResult>) | undefined;
  const foreign = await serve((_request, response) => {
    forwarded++;
    response.end();
  });
  const proxy = await serve((request, response) => {
    if (request.url === "/answer") {
      void answer!().then((value) => {
        response.writeHead(value.status, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify(value.body));
      });
    } else if (fault === "closed") request.socket.destroy();
    else if (fault === "plain") {
      response.writeHead(302);
      response.end();
    } else {
      const hop =
        request.url === "/hop-one"
          ? "/hop-two"
          : request.url === "/hop-two"
            ? "/answer"
            : "/hop-one";
      response.writeHead(fault === "same" ? 307 : 302, {
        Location: fault === "same" ? hop : foreign.url + "/login",
      });
      response.end();
    }
  });
  const redirected = sameOriginRequest(proxy.url);
  const paths = new Map<string, string>();
  const counts = new Map<string, number>();
  const trace: { key: string; occurrence: number }[] = [];
  let lastWrite = "";
  const select = (
    path: string,
    method: string,
    body?: string,
    port = "request",
  ) => {
    const stable = path
      .replace(/\/conversations\/[^/?]+/g, (value) => {
        if (!paths.has(value))
          paths.set(value, `/conversations/conversation-${paths.size + 1}`);
        return paths.get(value)!;
      })
      .replace(/\?.*$/, "?query");
    const sent = body ? (JSON.parse(body) as Record<string, unknown>) : {};
    const fields: Record<string, unknown> = {};
    for (const key of [
      "kind",
      "title",
      "mode",
      "planScenario",
      "clientCreationId",
      "clientMessageId",
      "clientReplyId",
    ])
      if (sent[key] !== undefined)
        fields[key] =
          typeof sent[key] === "string"
            ? String(sent[key]).replace(/-[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/, "")
            : sent[key];
    if (method !== "GET") lastWrite = JSON.stringify([stable, fields]);
    const key = JSON.stringify([port, method, stable, fields, lastWrite]);
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    trace.push({ key, occurrence });
    return key === selected?.key && occurrence === selected.occurrence;
  };
  const request: HttpRequest = async (path, init, options) => {
    open++;
    try {
      if (select(path, init?.method ?? "GET", init?.body)) {
        hits++;
        answer = () => real(path, init, options);
        if (executed) {
          await answer();
          applied++;
        }
        return await redirected(path, init, options);
      }
      return await real(path, init, options);
    } finally {
      open--;
    }
  };
  try {
    const result = await runConformance({
      baseUrl: host.url,
      request,
      clientIdDeadlineMs: 400,
      clientIdPollMs: 2,
      runTimeoutMs: 30000,
      attachmentReference: () => ({
        id: "file-a",
        name: "a.txt",
        mediaType: "text/plain",
        size: 1,
      }),
      stream: async (path, init) => {
        if (select(path, "GET", undefined, "stream")) {
          hits++;
          if (executed) {
            const controller = new AbortController();
            try {
              await stream(path, { ...init, signal: controller.signal });
              applied++;
            } finally {
              controller.abort();
            }
          }
          return sameOriginStream(proxy.url)(path, init);
        }
        return stream(path, init);
      },
    });
    expect(open).toBe(0);
    expect(forwarded).toBe(0);
    if (selected) {
      expect(hits).toBe(1);
      expect(applied).toBe(executed ? 1 : 0);
    }
    return { result, trace };
  } finally {
    await proxy.close();
    await foreign.close();
    await host.close();
  }
}

it("derives the redirect inventory from all enabled suite requests", async () => {
  expect(new Set(inventory.map((row) => row.label)).size).toBe(
    inventory.length,
  );
  const { result, trace } = await requestProbe(undefined, false);
  expect(result.failures).toEqual([]);
  expect(result.skipped).toEqual([]);
  for (const row of inventory)
    expect(trace).toContainEqual({ key: row.key, occurrence: row.occurrence });
  for (const row of trace)
    expect(inventory).toContainEqual(expect.objectContaining({ key: row.key }));
});

for (const row of inventory)
  for (const [index, executed] of [false, true].entries()) {
    const expected = row.expected[index]!;
    it(`${expected.source === "not sent on base" ? "uses the documented result, not sent on base" : expected.passed ? "preserves base PASS" : "fails its own check"} for ${row.label}, host ${executed ? "executed" : "did not execute"}`, async () => {
      const { result } = await requestProbe(row, executed);
      if (expected.passed) {
        expect(result.failures).toEqual([]);
        expect(result.passed).toBe(true);
      } else {
        expect(result.passed).toBe(false);
      }
      expect(result.failures).toEqual(expected.failures);
      expect(result.skipped).toEqual(expected.skipped);
      expect(result.scenarios).toHaveLength(expected.scenarioCount);
      expect(result.scenarios.at(-1) ?? null).toBe(expected.lastScenario);
    });
  }

const metadata = inventory.find(
  (row) => row.expected[0]?.check === "form mode survives refetch",
)!;
for (const fault of ["same", "closed"] as const)
  it(`preserves ${fault === "same" ? "three relative same-origin hops" : "one closed connection"}`, async () => {
    const { result } = await requestProbe(metadata, false, fault);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });
it("keeps a plain 302 without Location under its existing status rule", async () => {
  const { result } = await requestProbe(metadata, false, "plain");
  expect(result.failures).toContain("form mode survives refetch");
});

for (const kind of [
  "foreign",
  "protocol",
  "credentials",
  "loop",
  "invalid",
] as const)
  it(`marks the error independently of the received status for a refused ${kind} redirect`, async () => {
    let foreignHits = 0;
    const other = await serve((_request, response) => {
      foreignHits++;
      response.end();
    });
    const source = await serve((_request, response) => {
      response.writeHead(302, {
        Location:
          kind === "foreign"
            ? other.url
            : kind === "protocol"
              ? "ftp://example.test/login"
              : kind === "credentials"
                ? "http://test:test@127.0.0.1/login"
                : kind === "invalid"
                  ? "http://["
                  : "/again",
      });
      response.end();
    });
    try {
      let error: unknown;
      try {
        await sameOriginRequest(source.url)("/start", {
          method: "POST",
          headers: {
            Authorization: "test-only",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: "must stay at the source" }),
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        kind === "invalid" ? "Invalid URL" : "Conformance redirect refused",
      );
      expect((error as { refusedRedirect?: boolean }).refusedRedirect).toBe(
        true,
      );
      expect(
        (error as { receivedStatus?: number }).receivedStatus,
      ).toBeUndefined();
      expect(foreignHits).toBe(0);
    } finally {
      await source.close();
      await other.close();
    }
  });

for (const executed of [false, true])
  it(`retains the unknown refusal reason after a redirected canonical step, executed ${executed}`, async () => {
    const row = inventory.find(
      (value) =>
        value.key.startsWith(
          '["request","PATCH","/items/a",{"title":"After"}',
        ) && value.occurrence === 1,
    )!;
    const { result } = await requestProbe(row, executed);
    expect(result.failures).toEqual(["plan refuse: step refusal unknown"]);
  });
it("retains completed run effects after an executed redirected canonical step", async () => {
  const row = inventory.find(
    (value) =>
      value.key.startsWith('["request","PATCH","/items/a",{"title":"After"}') &&
      value.occurrence === 0,
  )!;
  const { result } = await requestProbe(row, true);
  expect(result.failures).toEqual([]);
  expect(result.passed).toBe(true);
});

for (const rejects of [false, true])
  it(`cancels a refused redirect without replacing its error, cancel rejects ${rejects}`, async () => {
    let cancellations = 0;
    const response = new Response(
      new ReadableStream({
        cancel() {
          cancellations++;
          if (rejects) return Promise.reject(new Error("cancel rejected"));
        },
      }),
      { status: 302, headers: { Location: "http://127.0.0.1:9/login" } },
    );
    const mocked = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    let fault: unknown;
    try {
      try {
        await sameOriginRequest("http://127.0.0.1:8")("/start");
      } catch (error) {
        fault = error;
      }
      expect(cancellations).toBe(1);
      expect(fault).toHaveProperty("refusedRedirect", true);
      expect(fault).toHaveProperty("message", "Conformance redirect refused");
      expect(fault).not.toHaveProperty("receivedStatus");
      expect(mocked).toHaveBeenCalledTimes(1);
    } finally {
      mocked.mockRestore();
    }
  });
