import { expect, it } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
import type { PlanRecord } from "../../src/protocol/generated";
import {
  FORM_SCENARIOS,
  REPLY_STOP_SCENARIO,
} from "../../src/conformance/scenarios";

type Target =
  | "metadata"
  | "list"
  | "fill-root"
  | "fill-child"
  | "blocks"
  | "refetch"
  | "stop-view"
  | "draft"
  | "final"
  | "prerun"
  | "completed"
  | "undo";
const scenarios: Record<Target, string> = {
  metadata: FORM_SCENARIOS.refetch,
  list: FORM_SCENARIOS.filtering,
  "fill-root": FORM_SCENARIOS.validation,
  "fill-child": FORM_SCENARIOS.child,
  blocks: "blocks and fallback",
  refetch: "drop then refetch",
  "stop-view": REPLY_STOP_SCENARIO,
  draft: "plan run",
  final: "plan run",
  prerun: "plan run",
  completed: "plan run",
  undo: "plan run",
};
async function readProbe(
  target: Target,
  status: number,
  keep = false,
  mode = "run",
) {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  const ids = new Map<string, { form: boolean; child: boolean }>();
  let message = "",
    reply = "",
    fill = "",
    phase = "draft",
    planMode = "",
    completedReads = 0,
    hits = 0;
  try {
    const result = await runConformance({
      baseUrl: host.url,
      stream: sameOriginStream(host.url),
      clientIdDeadlineMs: 1000,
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
          planMode = sent.planScenario;
          phase = "draft";
          completedReads = 0;
        }
        if (sent?.clientMessageId) message = sent.clientMessageId;
        if (sent?.clientReplyId) reply = sent.clientReplyId;
        const answer = await real(path, init, options);
        if (path === "/conversations" && method === "POST") {
          const id = (answer.body as { id?: string } | null)?.id;
          if (id)
            ids.set(id, {
              form: sent?.mode === "form-fill",
              child: !!sent?.parentConversationId,
            });
        }
        if (sent?.kind === "form-fill") fill = reply;
        if (sent?.kind === "plan.values") phase = "final";
        if (sent?.kind === "confirm" && answer.status === 200)
          phase = "confirmed";
        if (method === "PATCH" && path === "/items/a") phase = "patched";
        if (path === "/plans/plan-a/stop") phase = "undo";
        if (method !== "GET") return answer;
        if (
          path === "/plans/plan-a" &&
          (answer.body as PlanRecord | null)?.state === "completed"
        )
          completedReads++;
        const conversationId = /^\/conversations\/([^/?]+)$/.exec(path)?.[1];
        const info = conversationId ? ids.get(conversationId) : undefined;
        const matched = {
          metadata: info?.form && !info.child && !fill,
          list: path.startsWith("/conversations?subject="),
          "fill-root":
            info?.form && !info.child && fill.startsWith("form-fill-root"),
          "fill-child":
            info?.form && info.child && fill.startsWith("form-fill-child"),
          blocks: conversationId && message.startsWith("blocks-a"),
          refetch: conversationId && message.startsWith("drop-a"),
          "stop-view": conversationId && reply.startsWith("stop-a-reply-2"),
          draft: path === "/plans/plan-a" && phase === "draft",
          final: path === "/plans/plan-a" && phase === "final",
          prerun: path === "/plans/plan-a" && phase === "confirmed",
          completed: path === "/plans/plan-a" && completedReads === 2,
          undo: path === "/plans/undo-a",
        }[target];
        if (
          matched &&
          (!["draft", "final", "prerun", "completed", "undo"].includes(
            target,
          ) ||
            planMode === mode) &&
          hits === 0
        ) {
          hits++;
          return { status, body: keep ? answer.body : null };
        }
        return answer;
      },
    });
    expect(hits).toBe(1);
    return result;
  } finally {
    await host.close();
  }
}

for (const target of [
  "metadata",
  "list",
  "stop-view",
  "draft",
  "final",
  "completed",
  "blocks",
  "refetch",
] as const)
  for (const status of [403, 404, 302])
    it(`ends ${target} on a definite ${status} read`, async () => {
      const result = await readProbe(target, status);
      if (target === "draft" && status === 404)
        expect(result.passed).toBe(true);
      else expect(result.failures).toContain(scenarios[target]);
    });

for (const target of [
  "metadata",
  "list",
  "stop-view",
  "draft",
  "final",
  "completed",
  "blocks",
  "refetch",
] as const)
  for (const status of [503, 200])
    it(`recovers ${target} after an unreadable ${status} read`, async () => {
      const result = await readProbe(target, status);
      expect(result.passed).toBe(true);
    });

for (const target of [
  "metadata",
  "fill-root",
  "fill-child",
  "blocks",
  "refetch",
] as const)
  for (const status of [403, 404, 302])
    it(`keeps the existing ${target} body verdict with status ${status}`, async () => {
      const result = await readProbe(target, status, true);
      expect(result.passed).toBe(true);
    });

for (const mode of ["run", "refuse"])
  for (const status of [403, 404, 302])
    it(`ends ${mode} pre-run on definite ${status}`, async () => {
      const result = await readProbe("prerun", status, false, mode);
      expect(result.failures).toContain(`plan ${mode}: unreadable plan record`);
    });

it("keeps a just-created unread Undo plan pending after one 404", async () => {
  const result = await readProbe("undo", 404);
  expect(result.passed).toBe(true);
});

for (const status of [403, 302])
  it(`ends Undo before running on a definite ${status}`, async () => {
    const result = await readProbe("undo", status);
    expect(result.failures).toContain("plan run: unreadable plan record");
  });
