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
import {
  readAvailable,
  refusalUnchanged,
  refusalStatus,
  requestRefusal,
  waitFor,
} from "./observe";
import {
  CONFORMANCE_TIMING,
  createConformanceRun,
  type ConformanceRun,
} from "./run-context";

function pending(state: unknown, confirmed = true): boolean {
  return (
    state === "proposed" || (confirmed && state === "awaiting-confirmation")
  );
}

function containsAfter(body: unknown): boolean {
  return JSON.stringify(body).includes("After");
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
  const skipped = new Set<string>();
  const session = await authenticateSession(rawRequest, options);
  if (!session) return authFailure();
  let queue = Promise.resolve();
  const request: HttpRequest = (...args) => {
    const pending = queue.then(() => {
      if (context.signal?.aborted) throw new Error("Run aborted");
      return session.request(...args);
    });
    queue = pending.then(
      () => {},
      () => {},
    );
    return pending;
  };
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
      let unknownStep = false;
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
                  outcome.attributed === true &&
                  typeof outcome?.status === "number" &&
                  outcome.status >= 200 &&
                  outcome.status < 300,
              )))
        )
          observedEffect = true;
        return record;
      };
      const reference = async (
        confirmed = false,
      ): Promise<PlanRecord | undefined> => {
        let last: PlanRecord | undefined;
        const known = await readAvailable(async () => {
          const current = await read("plan-a");
          if (!pending(current.state, confirmed)) return current;
          last = current;
          return undefined;
        }, context);
        return (
          known ??
          (!context.signal?.aborted && last?.state === "proposed"
            ? last
            : undefined)
        );
      };
      const draft = await read("plan-a");
      if (draft.plan.kind !== "immediate" || draft.plan.stage !== "draft")
        throw new Error("Missing draft");
      let cleanItem = false;
      let baselineSeen = false;
      let itemMissing = false;
      const readItem = async (): Promise<
        { body: unknown; unchanged: boolean } | false | undefined
      > => {
        if (itemMissing) return false;
        const item = await request("/items/a", { headers });
        if (baselineSeen && [404, 410].includes(item.status)) {
          itemMissing = true;
          return false;
        }
        if (item.status !== 200) return undefined;
        const after = containsAfter(item.body);
        baselineSeen = true;
        const unchanged = !cleanItem || !after;
        if (!after) cleanItem = true;
        return { body: item.body, unchanged };
      };
      const values = await readAvailable(readItem, context);
      if (!values) throw new Error("Unreadable item baseline");
      const originalCleanItem = cleanItem;
      await post(replies, {
        kind: "plan.values",
        clientReplyId: context.id(`values-a-${mode}`),
        planId: "plan-a",
        steps: [{ stepId: "step-a", ...(values.body as object) }],
      });
      const final = await reference();
      if (!final) throw new Error("Unreadable final plan");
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
      const itemUnchanged = async (): Promise<boolean> => {
        let changed = false;
        let inspectable = true;
        const same = await refusalUnchanged(async () => {
          const item = await readItem();
          if (item === undefined) return undefined;
          if (item === false || !cleanItem) {
            inspectable = false;
            return true;
          }
          if (!item.unchanged) changed = true;
          return item.unchanged;
        }, context);
        if (changed || context.signal?.aborted) return false;
        if (!same || !inspectable) skipped.add("plan refuse item");
        return true;
      };
      const unchanged = async (expected: PlanRecord): Promise<boolean> => {
        return (
          (await refusalUnchanged(async () => {
            const current = await read("plan-a");
            const sameState =
              typeof current?.state === "string"
                ? current.state === expected.state
                : undefined;
            if (sameState === false && pending(current.state)) return undefined;
            const sameOutcomes = Array.isArray(current?.outcomes)
              ? JSON.stringify(current.outcomes) ===
                JSON.stringify(expected.outcomes)
              : undefined;
            if (sameState === false || sameOutcomes === false) return false;
            return sameState === undefined || sameOutcomes === undefined
              ? undefined
              : true;
          }, context)) && (await itemUnchanged())
        );
      };
      for (const [id, extra] of [
        ["no-token", {}],
        ["wrong-token", { confirmationToken: `${token}x` }],
      ] as const) {
        const refused = await requestRefusal(
          () => confirmWith(id, extra),
          context,
        );
        if (!refused || refused.status !== 409)
          throw new Error("Confirmation without its token accepted");
      }
      if (!(await unchanged(final)))
        throw new Error("Invalid confirmation changed the plan");
      if (
        (await confirmWith("confirm-a", { confirmationToken: token }))
          .status !== 200
      )
        throw new Error("Confirmation refused");
      const confirmed = await reference(true);
      if (!confirmed) throw new Error("Unreadable confirmed plan");
      const heartbeat = async (id: string): Promise<void> => {
        await post(`/plans/${id}/heartbeat`, {});
      };
      let posted = Date.now();
      await heartbeat("plan-a");
      let active = true;
      let renewalFailed = false;
      let wait: ReturnType<typeof waitFor> | undefined;
      const renewing = (async () => {
        const interval = Math.min(
          context.deadlineMs,
          CONFORMANCE_TIMING.deadlineMs,
        );
        while (active && !context.signal?.aborted) {
          wait = waitFor(Math.max(0, posted + interval - Date.now()), context);
          await wait.promise;
          if (!active || context.signal?.aborted) break;
          posted = Date.now();
          await heartbeat("plan-a");
        }
      })().catch(() => {
        renewalFailed = true;
      });
      try {
        const reused = await requestRefusal(
          () => confirmWith("confirm-b", { confirmationToken: token }),
          context,
        );
        if (!reused || reused.status !== 409)
          throw new Error("Confirmation token used twice");
        if (!(await unchanged(confirmed)))
          throw new Error("Reused confirmation changed the plan");
      } finally {
        active = false;
        wait?.cancel();
        await renewing;
      }
      if (renewalFailed) throw new Error("Heartbeat failed");
      const runner = createPlanRunner({
        read,
        heartbeat,
        request: async (canonical, context) => {
          const result = await request(canonical.path, {
            method: canonical.method,
            headers: { ...headers, ...context.headers },
            body: canonical.body,
          }).catch(() => undefined);
          const refused = refusalStatus(result?.status);
          if (refused === undefined) unknownStep = true;
          if (refused === true) refusedSteps.add(context.stepId);
          if (!result || result.status >= 400) throw new Error("Step refused");
        },
      });
      try {
        await runner.run("plan-a", plan.digest);
        if (mode === "refuse" && unknownStep) {
          failures.push("plan refuse: step refusal unknown");
          continue;
        }
        if (mode === "run" && (await read("plan-a")).state !== "completed")
          throw new Error("Not completed");
        if (mode === "refuse") {
          if (
            !(await refusalUnchanged(async () => {
              if (observedEffect || refusedSteps.size === 0) return false;
              const current = await read("plan-a").catch(() => undefined);
              if (observedEffect) return false;
              return typeof current?.state === "string" &&
                Array.isArray(current?.outcomes)
                ? true
                : undefined;
            }, context)) ||
            !(await itemUnchanged())
          )
            throw new Error("Refused step changed the plan or item");
        }
        if (mode === "run") {
          await post("/plans/plan-a/stop", {});
          await runner.run(
            "undo-a",
            ((await read("undo-a")).plan as ImmediatePlan).digest,
          );
          const restored = originalCleanItem
            ? await readAvailable(async () => {
                const item = await request("/items/a", { headers });
                return item.status === 200
                  ? !containsAfter(item.body)
                  : undefined;
              }, context)
            : undefined;
          if (restored === undefined) skipped.add("plan undo item");
          else if (!restored) throw new Error("Not restored");
        }
      } finally {
        runner.dispose();
      }
    } catch (error) {
      failures.push(name);
      noteRefusedId(error, failures);
    }
  }
  return {
    passed: failures.length === 0,
    failures,
    scenarios,
    skipped: [...skipped],
  };
}
