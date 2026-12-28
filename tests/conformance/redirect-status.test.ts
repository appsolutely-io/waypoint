import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance, type HttpResult } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
import {
  FORM_SCENARIOS,
  REPLY_STOP_SCENARIO,
} from "../../src/conformance/scenarios";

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

type Target =
  | "metadata"
  | "list"
  | "blocks"
  | "refetch"
  | "stop-view"
  | "held"
  | "draft"
  | "final"
  | "confirm"
  | "heartbeat"
  | "policy";
const checks: Record<Target, string> = {
  metadata: FORM_SCENARIOS.refetch,
  list: FORM_SCENARIOS.filtering,
  blocks: "blocks and fallback",
  refetch: "drop then refetch",
  "stop-view": REPLY_STOP_SCENARIO,
  held: REPLY_STOP_SCENARIO,
  draft: "plan run",
  final: "plan run",
  confirm: "plan run",
  heartbeat: "plan run",
  policy: FORM_SCENARIOS.sensitive,
};

async function redirectProbe(
  target: Target,
  fault: "foreign" | "invalid" | "same" | "closed" = "foreign",
) {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  let forwarded = 0;
  const foreign = await serve((_request, response) => {
    forwarded++;
    response.end();
  });
  let answer: (() => Promise<HttpResult>) | undefined;
  const proxy = await serve((request, response) => {
    if (request.url === "/answer") {
      void answer!().then((value) => {
        response.writeHead(value.status, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify(value.body));
      });
    } else if (fault === "closed") request.socket.destroy();
    else {
      response.writeHead(302, {
        Location:
          fault === "same"
            ? "/answer"
            : fault === "invalid"
              ? "http://["
              : foreign.url + "/login",
      });
      response.end();
    }
  });
  const redirected = sameOriginRequest(proxy.url);
  const conversations = new Map<string, boolean>();
  let message = "",
    reply = "",
    phase = "draft",
    mode = "",
    hits = 0;
  try {
    const result = await runConformance({
      baseUrl: host.url,
      stream: sameOriginStream(host.url),
      clientIdDeadlineMs: 400,
      clientIdPollMs: 2,
      runTimeoutMs: 30000,
      request: async (path, init, options) => {
        const sent = init?.body
          ? (JSON.parse(init.body) as {
              planScenario?: string;
              clientMessageId?: string;
              clientReplyId?: string;
              kind?: string;
              mode?: string;
              parentConversationId?: string;
            })
          : undefined;
        const method = init?.method ?? "GET";
        if (sent?.planScenario) {
          mode = sent.planScenario;
          phase = "draft";
        }
        if (sent?.clientMessageId) message = sent.clientMessageId;
        if (sent?.clientReplyId) reply = sent.clientReplyId;
        const conversation = /^\/conversations\/([^/?]+)$/.exec(path)?.[1];
        const get = method === "GET";
        const selected =
          (target === "metadata" &&
            get &&
            !!conversation &&
            conversations.get(conversation) === true &&
            !reply.startsWith("form-fill")) ||
          (target === "list" &&
            get &&
            path.startsWith("/conversations?subject=")) ||
          (target === "blocks" &&
            get &&
            !!conversation &&
            message.startsWith("blocks-a")) ||
          (target === "refetch" &&
            get &&
            !!conversation &&
            message.startsWith("drop-a")) ||
          (target === "stop-view" &&
            get &&
            !!conversation &&
            reply.startsWith("stop-a-reply-2")) ||
          (target === "held" &&
            get &&
            !!conversation &&
            message.startsWith("stop-a-") &&
            !reply.startsWith("stop-a-")) ||
          (target === "draft" &&
            get &&
            path === "/plans/plan-a" &&
            mode === "run" &&
            phase === "draft") ||
          (target === "final" &&
            get &&
            path === "/plans/plan-a" &&
            mode === "run" &&
            phase === "final") ||
          (target === "confirm" &&
            sent?.kind === "confirm" &&
            reply.startsWith("confirm-a") &&
            mode === "run") ||
          (target === "heartbeat" &&
            path.endsWith("/heartbeat") &&
            mode === "run") ||
          (target === "policy" &&
            sent?.kind === "form-fill" &&
            reply.startsWith("forbidden"));
        if (selected && hits === 0) {
          hits++;
          answer = () => real(path, init, options);
          return redirected(path, init, options);
        }
        const value = await real(path, init, options);
        if (path === "/conversations" && method === "POST") {
          const id = (value.body as { id?: string } | null)?.id;
          if (id)
            conversations.set(
              id,
              sent?.mode === "form-fill" && !sent.parentConversationId,
            );
        }
        if (sent?.kind === "plan.values") phase = "final";
        return value;
      },
    });
    expect(hits).toBe(1);
    expect(forwarded).toBe(0);
    expect(result.scenarios).toContain(checks[target]);
    return result;
  } finally {
    await proxy.close();
    await foreign.close();
    await host.close();
  }
}

for (const target of Object.keys(checks) as Target[])
  it(`keeps a refused cross-origin redirect definite for ${target}`, async () => {
    const result = await redirectProbe(target);
    expect(result.failures).toContain(checks[target]);
  });

it("keeps an invalid redirect Location definite", async () => {
  const result = await redirectProbe("metadata", "invalid");
  expect(result.failures).toContain(checks.metadata);
});

for (const fault of ["same", "closed"] as const)
  it(`preserves ${fault} redirect transport recovery`, async () => {
    const result = await redirectProbe("metadata", fault);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

for (const kind of [
  "foreign",
  "protocol",
  "credentials",
  "loop",
  "invalid",
] as const)
  it(`keeps the received status and error for a refused ${kind} redirect`, async () => {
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
      expect((error as { receivedStatus?: number }).receivedStatus).toBe(302);
      expect(foreignHits).toBe(0);
    } finally {
      await source.close();
      await other.close();
    }
  });
