import { conversationPath, noteRefusedId } from "./conversation-path";
import type {
  HttpRequest,
  ConformanceResult,
  ConformanceAuthOptions,
} from "./index";
import { authenticateSession, authFailure } from "./auth";
import type { PlanRecord, ImmediatePlan } from "../protocol/generated";
import { createPlanRunner } from "../core/runner";
import { PLAN_SCENARIOS } from "./scenarios";
import { allUnchanged, readAvailable, refusalUnchanged } from "./observe";
import { createConformanceRun, type ConformanceRun } from "./run-context";

function itemFields(body: unknown): { title: unknown; version: unknown } {
  const value = body as {
    rows?: { a?: { title?: unknown } };
    versions?: { a?: unknown };
  } | null;
  return { title: value?.rows?.a?.title, version: value?.versions?.a };
}

export async function runPlanConformance(
  rawRequest: HttpRequest,
  options?: ConformanceAuthOptions,
): Promise<ConformanceResult> {
  return runPlanSuite(rawRequest, options, { protocol: "1.0" });
}
/**
 * The plan checks as a client that negotiated `protocol`, bound to
 * `agreementId` when the host issued one; the test script carries
 * neither.
 */
export async function runPlanSuite(
  rawRequest: HttpRequest,
  options: ConformanceAuthOptions | undefined,
  binding: { protocol: string; agreementId?: string },
  context: ConformanceRun = createConformanceRun(),
): Promise<ConformanceResult> {
  const failures: string[] = [];
  const scenarios: string[] = [];
  const session = await authenticateSession(rawRequest, options);
  if (!session) return authFailure();
  const { request } = session;
  const headers =
    binding.agreementId === undefined
      ? session.headers
      : { ...session.headers, "Waypoint-Agreement": binding.agreementId };
  const post = (path: string, body: unknown) =>
    request(path, {
      method: "POST",
      headers,
      body: JSON.stringify({ protocol: binding.protocol, ...(body as object) }),
    });
  for (const [mode, name] of Object.entries(PLAN_SCENARIOS)) {
    scenarios.push(name);
    try {
      await request("/__conformance/script", {
        method: "POST",
        headers: session.headers,
        body: JSON.stringify({ protocol: "1.0", planScenario: mode }),
      });
      const created = await post("/conversations", { title: "Plan" });
      const id = (created.body as { id: string }).id;
      const replies = conversationPath(id, "replies");
      const refusedSteps = new Set<string>();
      let observedEffect = false;
      const read = async (id: string): Promise<PlanRecord> => {
        const result = await request(`/plans/${id}`, { headers });
        if (result.status !== 200) throw new Error("Unreadable plan");
        const record = result.body as PlanRecord;
        if (
          id === "plan-a" &&
          refusedSteps.size > 0 &&
          (record?.state === "completed" ||
            record?.state === "undoing" ||
            record?.undoPlanId !== undefined ||
            (Array.isArray(record?.outcomes) &&
              record.outcomes.some(
                (outcome) =>
                  refusedSteps.has(outcome?.stepId) &&
                  typeof outcome?.status === "number" &&
                  outcome.status >= 200 &&
                  outcome.status < 300,
              )))
        )
          observedEffect = true;
        return record;
      };
      const draft = await read("plan-a");
      if (draft.plan.kind !== "immediate" || draft.plan.stage !== "draft")
        throw new Error("Missing draft");
      const values = await request("/items/a", { headers });
      const { title: beforeTitle, version: beforeVersion } = itemFields(
        values.body,
      );
      if (
        values.status !== 200 ||
        typeof beforeTitle !== "string" ||
        typeof beforeVersion !== "string"
      )
        throw new Error("Unreadable item baseline");
      await post(replies, {
        kind: "plan.values",
        clientReplyId: context.id(`values-a-${mode}`),
        planId: "plan-a",
        steps: [{ stepId: "step-a", ...(values.body as object) }],
      });
      const final = await read("plan-a");
      const plan = final.plan as ImmediatePlan;
      if (plan.stage !== "final" || !plan.digest)
        throw new Error("Missing final");
      // The host issues the confirmation the user approves; only its
      // single-use token confirms.
      const token = final.confirmation?.token;
      if (!token) throw new Error("Missing confirmation record");
      const confirmWith = (clientReplyId: string, extra: object) =>
        post(replies, {
          kind: "confirm",
          clientReplyId: context.id(`${clientReplyId}-${mode}`),
          planId: "plan-a",
          digest: plan.digest,
          ...extra,
        });
      const sameItem = async (): Promise<boolean | undefined> => {
        const item = await request("/items/a", { headers });
        if (item.status !== 200) return undefined;
        const { title, version } = itemFields(item.body);
        if (typeof title === "string" && title !== beforeTitle) return false;
        if (typeof version === "string" && version !== beforeVersion)
          return false;
        return typeof title === "string" && typeof version === "string"
          ? true
          : undefined;
      };
      const unchanged = (expected: PlanRecord) =>
        refusalUnchanged(
          () =>
            allUnchanged([
              async () => {
                const current = await read("plan-a");
                const sameState =
                  typeof current?.state === "string"
                    ? current.state === expected.state
                    : undefined;
                const sameOutcomes = Array.isArray(current?.outcomes)
                  ? JSON.stringify(current.outcomes) ===
                    JSON.stringify(expected.outcomes)
                  : undefined;
                if (sameState === false || sameOutcomes === false) return false;
                return sameState === undefined || sameOutcomes === undefined
                  ? undefined
                  : true;
              },
              sameItem,
            ]),
          context,
        );
      for (const [id, extra] of [
        ["no-token", {}],
        ["wrong-token", { confirmationToken: `${token}x` }],
      ] as const)
        if ((await confirmWith(id, extra)).status !== 409)
          throw new Error("Confirmation without its token accepted");
      if (!(await unchanged(final)))
        throw new Error("Invalid confirmation changed the plan");
      if (
        (await confirmWith("confirm-a", { confirmationToken: token }))
          .status !== 200
      )
        throw new Error("Confirmation refused");
      const confirmed = await readAvailable(() => read("plan-a"), context);
      if (!confirmed) throw new Error("Unreadable confirmed plan");
      if (
        (await confirmWith("confirm-b", { confirmationToken: token }))
          .status !== 409
      )
        throw new Error("Confirmation token used twice");
      if (!(await unchanged(confirmed)))
        throw new Error("Reused confirmation changed the plan");
      const runner = createPlanRunner({
        read,
        heartbeat: async (id) => {
          await post(`/plans/${id}/heartbeat`, {});
        },
        request: async (canonical, context) => {
          const result = await request(canonical.path, {
            method: canonical.method,
            headers: { ...headers, ...context.headers },
            body: canonical.body,
          });
          if (result.status >= 400 && result.status < 500)
            refusedSteps.add(context.stepId);
          if (result.status >= 400) throw new Error("Step refused");
        },
      });
      try {
        await runner.run("plan-a", plan.digest);
        if (mode === "run" && (await read("plan-a")).state !== "completed")
          throw new Error("Not completed");
        if (
          mode === "refuse" &&
          !(await refusalUnchanged(
            () =>
              allUnchanged([
                async () => {
                  if (observedEffect || refusedSteps.size === 0) return false;
                  const current = await read("plan-a").catch(() => undefined);
                  if (observedEffect) return false;
                  return typeof current?.state === "string" &&
                    Array.isArray(current?.outcomes)
                    ? true
                    : undefined;
                },
                sameItem,
              ]),
            context,
          ))
        )
          throw new Error("Refused step changed the plan or item");
        if (mode === "run") {
          await post("/plans/plan-a/stop", {});
          await runner.run(
            "undo-a",
            ((await read("undo-a")).plan as ImmediatePlan).digest,
          );
          const restored = await request("/items/a", { headers });
          if (JSON.stringify(restored.body).includes("After"))
            throw new Error("Not restored");
        }
      } finally {
        runner.dispose();
      }
    } catch (error) {
      failures.push(name);
      noteRefusedId(error, failures);
    }
  }
  return { passed: failures.length === 0, failures, scenarios, skipped: [] };
}
