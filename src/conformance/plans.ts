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
  unanswered,
  readStatus,
  skipOnce,
  sendAvailable,
  receivedStatus,
  refusalUnchanged,
  refusalStatus,
  requestRefusal,
} from "./observe";
import { createConformanceRun, type ConformanceRun } from "./run-context";

const NOT_RUNNING_AFTER_CONFIRMATION = "not running after confirmation";
const UNREADABLE_PLAN = "unreadable plan record";
const EXECUTION_STATES: readonly PlanRecord["state"][] = [
  "running",
  "undoing",
  "completed",
  "submitted",
  "undone",
  "needs-attention",
];
const failsForward = (cause: string | undefined): boolean =>
  cause === "renewal-refused" || cause === "attribution-missing";

function containsAfter(body: unknown): boolean {
  // Without a body nothing was seen; the read counts as unreadable.
  if (body === null) throw new Error("Unreadable item");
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
  const failures = context.progress?.failures ?? [];
  const scenarios = context.progress?.scenarios ?? [];
  const skipped = context.progress?.skipped ?? [];
  const skip = (name: string) => skipOnce(skipped, name);
  const session = await authenticateSession(rawRequest, options);
  if (!session) return authFailure();
  const { request } = session;
  const headers =
    binding.agreementId === undefined
      ? session.headers
      : { ...session.headers, "Waypoint-Agreement": binding.agreementId };
  const once = (path: string, body: unknown) =>
    request(path, {
      method: "POST",
      headers,
      body: JSON.stringify({ protocol: binding.protocol, ...(body as object) }),
    });
  const post = (path: string, body: unknown) =>
    sendAvailable(() => once(path, body), context);
  for (const [mode, name] of Object.entries(PLAN_SCENARIOS)) {
    scenarios.push(name);
    let interrupted: string | undefined;
    const expectedDigests = new Map<string, string>();
    const digestFailure = (id: string, digest: string | undefined) => {
      if (!failures.includes(name)) failures.push(name);
      failures.push(`${name}: ${id} digest ${digest ? "changed" : "missing"}`);
    };
    try {
      await request("/__conformance/script", {
        method: "POST",
        headers: session.headers,
        body: JSON.stringify({ protocol: "1.0", planScenario: mode }),
      });
      const created = await once("/conversations", { title: "Plan" });
      const id = (created.body as { id: string }).id;
      const replies = conversationPath(id, "replies");
      const refusedSteps = new Set<string>();
      let observedEffect = false;
      let unknownStep = false;
      const observed = new Set<string>();
      const read = async (id: string): Promise<PlanRecord> => {
        const result = await request(`/plans/${id}`, { headers });
        if (result.status !== 200)
          throw Object.assign(new Error(UNREADABLE_PLAN), {
            receivedStatus: result.status,
          });
        const record = result.body as PlanRecord;
        if (
          expectedDigests.has(id) &&
          record?.plan?.kind === "immediate" &&
          record.plan.stage === "final" &&
          EXECUTION_STATES.includes(record.state) &&
          record.plan.digest !== expectedDigests.get(id)
        ) {
          expectedDigests.delete(id);
          digestFailure(id, record.plan.digest);
        }
        if (record?.plan) observed.add(id);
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
      const observation = async (id: string) => {
        try {
          const value = await read(id);
          return value?.plan ? value : undefined;
        } catch (error) {
          unanswered(error);
          const status = receivedStatus(error);
          return status === undefined ||
            readStatus(status) === undefined ||
            (status === 404 && !observed.has(id))
            ? undefined
            : false;
        }
      };
      const available = async (id: string) =>
        (await readAvailable(() => observation(id), context)) || undefined;
      const draft = await available("plan-a");
      if (!draft) throw new Error("Unreadable draft");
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
      const values = await readAvailable(readItem, context, undefined, true);
      if (!values) throw new Error("Unreadable item baseline");
      const originalCleanItem = cleanItem;
      await post(replies, {
        kind: "plan.values",
        clientReplyId: context.id(`values-a-${mode}`),
        planId: "plan-a",
        steps: [{ stepId: "step-a", ...(values.body as object) }],
      });
      const final = await available("plan-a");
      if (!final) throw new Error("Unreadable final");
      const { stage, digest } = final.plan as ImmediatePlan;
      if (stage !== "final" || !digest) throw new Error("Missing final");
      // The host issues the confirmation the user approves; only its
      // single-use token confirms.
      const token = final.confirmation?.token;
      if (!token) throw new Error("No confirmation");
      const confirmWith = (clientReplyId: string, extra: object) =>
        once(replies, {
          kind: "confirm",
          clientReplyId: context.id(`${clientReplyId}-${mode}`),
          planId: "plan-a",
          digest,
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
        if (!same || !inspectable) skip("plan refuse item");
        return true;
      };
      for (const [id, extra] of [
        ["no-token", {}],
        ["wrong-token", { confirmationToken: `${token}x` }],
      ] as const) {
        const refused = await requestRefusal(
          () => confirmWith(id, extra),
          context,
        );
        if (!refused || (id === "wrong-token" && refused.status !== 409))
          throw new Error("Unconfirmed accepted");
      }
      if (
        (
          await sendAvailable(
            () => confirmWith("confirm-a", { confirmationToken: token }),
            context,
          )
        ).status !== 200
      )
        throw new Error("Confirmation refused");
      expectedDigests.set("plan-a", digest);
      const reused = await requestRefusal(
        () => confirmWith("confirm-b", { confirmationToken: token }),
        context,
      );
      if (!reused || reused.status !== 409) throw new Error("Token reused");
      const beforeRun = async (id: string) => {
        let seen: PlanRecord | undefined;
        await readAvailable(async () => {
          seen = undefined;
          const value = await observation(id);
          if (!value) return value;
          seen = value;
          return value.plan.kind === "immediate" &&
            (value.plan.stage === "draft" ||
              value.state === "awaiting-confirmation")
            ? undefined
            : value;
        }, context);
        if (!seen) throw new Error(UNREADABLE_PLAN);
        return seen;
      };
      const running = (value: PlanRecord | undefined) =>
        value?.plan.kind === "immediate" &&
        value.plan.stage === "final" &&
        value.state === "running";
      const runner = createPlanRunner({
        signal: context.signal,
        interrupted: async (_id, cause) => {
          interrupted = cause;
        },
        read,
        heartbeat: async (id) => {
          const answer = await readAvailable(async () => {
            const r = await once(`/plans/${id}/heartbeat`, {});
            if ([404, 405, 501].includes(r.status)) {
              skip("plan renewal route");
              return true;
            }
            if (refusalStatus(r.status) === undefined || r.status >= 500)
              return undefined;
            return r.status >= 200 && r.status < 300;
          }, context);
          if (answer !== true) throw new Error("Renewal refused");
        },
        request: async (canonical, context) => {
          let status: number | undefined;
          const result = await request(canonical.path, {
            method: canonical.method,
            headers: { ...headers, ...context.headers },
            body: canonical.body,
          }).catch((error: unknown) => {
            status = receivedStatus(error);
            return undefined;
          });
          const refused = refusalStatus(result?.status ?? status);
          if (refused === undefined) unknownStep = true;
          if (refused === true) refusedSteps.add(context.stepId);
          if (!result || result.status >= 400) throw new Error("Step refused");
        },
      });
      try {
        const ready = await beforeRun("plan-a");
        const ran = running(ready);
        if (ran) await runner.run("plan-a", digest);
        if (failsForward(interrupted)) throw new Error(interrupted);
        if (!ran && mode === "refuse")
          throw new Error(NOT_RUNNING_AFTER_CONFIRMATION);
        if (mode === "refuse" && unknownStep) {
          failures.push("plan refuse: step refusal unknown");
          continue;
        }
        if (mode === "run") {
          const completed = ran
            ? await readAvailable(async () => {
                const value = await observation("plan-a");
                if (value && !interrupted && value.state === "running")
                  return undefined;
                return value && value.state === "completed";
              }, context)
            : (await available("plan-a"))?.state === "completed";
          if (!completed)
            throw new Error(
              ran
                ? (interrupted ?? "Not completed")
                : NOT_RUNNING_AFTER_CONFIRMATION,
            );
        }
        if (mode === "refuse") {
          if (
            !(await refusalUnchanged(async () => {
              if (observedEffect || refusedSteps.size === 0) return false;
              const current = await read("plan-a").catch(unanswered);
              if (observedEffect) return false;
              return typeof current?.state === "string" &&
                Array.isArray(current?.outcomes)
                ? true
                : undefined;
            }, context)) ||
            !(await itemUnchanged())
          )
            throw new Error("Refusal effect");
        }
        if (mode === "run") {
          await once("/plans/plan-a/stop", {});
          interrupted = undefined;
          const undo = await beforeRun("undo-a");
          if (running(undo)) {
            const digest = (undo!.plan as ImmediatePlan).digest;
            if (digest) expectedDigests.set("undo-a", digest);
            else digestFailure("undo-a", digest);
            await runner.run("undo-a", digest);
          }
          if (interrupted === "renewal-refused") throw new Error(interrupted);
          const restored = originalCleanItem
            ? await readAvailable(
                async () => {
                  const item = await request("/items/a", { headers });
                  return item.status === 200
                    ? !containsAfter(item.body)
                    : undefined;
                },
                context,
                undefined,
                true,
              )
            : undefined;
          if (restored === undefined) skip("plan undo item");
          else if (!restored) throw new Error("Not restored");
        }
      } finally {
        runner.dispose();
      }
    } catch (error) {
      if (!failures.includes(name)) failures.push(name);
      if (interrupted && (mode === "run" || failsForward(interrupted)))
        failures.push(`${name}: ${interrupted}`);
      else if (
        error instanceof Error &&
        [NOT_RUNNING_AFTER_CONFIRMATION, UNREADABLE_PLAN].includes(
          error.message,
        )
      )
        failures.push(`${name}: ${error.message}`);
      noteRefusedId(error, failures);
    } finally {
      // A proof read can settle after the scenario has ended.
      expectedDigests.clear();
    }
  }
  return {
    passed: failures.length === 0,
    failures,
    scenarios,
    skipped,
  };
}
