import { FAST, useFastConformance } from "../support/conformance";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { it, expect, vi } from "vitest";
import { createManualClock, deferred } from "../support/client";
import type { PlanRecord } from "../../src/protocol/generated";
import { createFixtureServer } from "../../fixtures/server/index";
import { runPlanConformance, runPlanSuite } from "../../src/conformance/plans";
import { createConformanceRun } from "../../src/conformance/run-context";
import {
  runConformance,
  runPlanConformance as runPublicPlanConformance,
} from "../../src/conformance/index";
import type { HttpRequest } from "../../src/conformance/index";
import { runFormFillConformance } from "../../src/conformance/form-fill";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
function useProofClock() {
  const time = createManualClock();
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const handles = new Set<unknown>();
  // HTTP and independent observation intervals still use the real clock.
  const schedule = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: () => void,
    delay?: number,
    ...args: unknown[]
  ) => {
    if (delay !== 500 && delay !== 5000) return set(callback, delay, ...args);
    const handle = time.clock.setTimeout(callback, delay);
    handles.add(handle);
    return handle;
  }) as typeof setTimeout);
  const cancel = vi
    .spyOn(globalThis, "clearTimeout")
    .mockImplementation((handle) => {
      if (handles.delete(handle)) time.clock.clearTimeout(handle);
      else clear(handle);
    });
  return {
    ...time,
    restore: () => {
      schedule.mockRestore();
      cancel.mockRestore();
    },
  };
}

async function runWithMissingProof(request: HttpRequest) {
  const time = useProofClock();
  const firstRead = deferred<void>();
  let stepAnswered = false;
  try {
    const suite = runPlanConformance(async (path, init, options) => {
      const answer = await request(path, init, options);
      if (
        init?.headers?.["waypoint-step"] === "plan-a.0" &&
        answer.status < 300
      )
        stepAnswered = true;
      if (stepAnswered && path === "/plans/plan-a") {
        stepAnswered = false;
        if ((answer.body as PlanRecord | null)?.state === "running")
          firstRead.resolve();
      }
      return answer;
    });
    expect(
      await Promise.race([
        firstRead.promise.then(() => true),
        suite.then(() => false),
      ]),
    ).toBe(true);
    await time.advance(5000);
    return await suite;
  } finally {
    time.restore();
  }
}

it("runs planning values, digest confirmation, refusal and undo over HTTP", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const result = await runPlanConformance(async (path, init) => {
      const response = await fetch(host.url + path, init);
      return { status: response.status, body: await response.json() };
    });
    expect(result.failures).toEqual([]);
  } finally {
    await host.close();
  }
});

it("keeps the returned result unchanged when late Undo proof changes the digest", async () => {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  const time = useProofClock();
  const firstRead = deferred<void>();
  const held = deferred<void>();
  const late = deferred<void>();
  let written = false;
  let reads = 0;
  try {
    const suite = runPublicPlanConformance(async (path, init, options) => {
      const answer = await real(path, init, options);
      if (init?.headers?.["waypoint-step"] === "undo-a.0") written = true;
      if (!written || path !== "/plans/undo-a") return answer;
      const record = answer.body as PlanRecord;
      const body = { ...record, state: "running", outcomes: [] };
      if (++reads === 1) {
        firstRead.resolve();
        return { ...answer, body };
      }
      if (reads === 2) {
        held.resolve();
        await late.promise;
        return {
          ...answer,
          body: { ...body, plan: { ...record.plan, digest: "revised-undo" } },
        };
      }
      return { ...answer, body };
    });
    await firstRead.promise;
    await time.advance(500);
    await held.promise;
    await time.advance(4500);
    const result = await suite;
    expect(result).toMatchObject({ passed: true, failures: [] });
    late.resolve();
    await time.advance(0);
    expect(result).toMatchObject({ passed: true, failures: [] });
  } finally {
    time.restore();
    await host.close();
  }
});

it.each([
  ["run", "plan-a", "ready", "changed"],
  ["run", "plan-a", "write readback", "changed"],
  ["run", "plan-a", "completion observation", "missing"],
  ["run", "plan-a", "completion observation", "revised then completed"],
  ["run", "plan-a", "write readback", "partial"],
  ["run", "plan-a", "write readback", "non-immediate"],
  ["run", "plan-a", "ready", "unreadable and refused"],
  ["run", "plan-a", "ready", "awaiting confirmation"],
  ["run", "plan-a", "ready", "draft"],
  ["run", "plan-a", "write readback", "proposed"],
  ["run", "plan-a", "write readback", "cancelled"],
  ["run", "plan-a", "completion observation", "undoing"],
  ["run", "plan-a", "completion observation", "submitted"],
  ["run", "plan-a", "completion observation", "undone"],
  ["run", "plan-a", "write readback", "no proof"],
  ["run", "plan-a", "write readback", "undo renewal refused"],
  ["run", "plan-a", "write readback", "both plans changed"],
  ["refuse", "plan-a", "ready", "unknown step"],
  ["refuse", "plan-a", "write readback", "changed"],
  ["refuse", "plan-a", "completion observation", "missing"],
  ["run", "undo-a", "write readback", "changed"],
  ["run", "undo-a", "write readback", "missing"],
  ["run", "undo-a", "ready", "empty undo digest"],
  ["run", "undo-a", "ready", "missing undo digest"],
] as const)(
  "checks %s digest on %s %s: %s",
  async (scenario, target, point, response) => {
    const host = await createFixtureServer({ testMode: true });
    const real = sameOriginRequest(host.url);
    let selected = false;
    let accepted = false;
    let wrote = false;
    let readbacks = 0;
    let injected = 0;
    let confirmationAcceptances = 0;
    let undoWrites = 0;
    const undoDigestAbsent = response.endsWith("undo digest");
    const states: PlanRecord["state"][] = [];
    try {
      const result = await runPublicPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (sent?.planScenario) selected = sent.planScenario === scenario;
        const answer = await real(path, init);
        if (!selected) return answer;
        if (sent?.kind === "confirm" && answer.status === 200) {
          accepted = true;
          confirmationAcceptances++;
        }
        const step = init?.headers?.["waypoint-step"];
        if (step === `${target}.0`) {
          wrote = true;
          if (response === "unknown step") return { status: 401, body: null };
        }
        if (step === "undo-a.0") undoWrites++;
        if (
          response === "undo renewal refused" &&
          path === "/plans/undo-a/heartbeat"
        )
          return { status: 403, body: null };
        if ((init?.method ?? "GET") !== "GET") return answer;
        if (
          response === "both plans changed" &&
          undoWrites &&
          path === "/plans/undo-a"
        ) {
          const record = answer.body as PlanRecord;
          return {
            ...answer,
            body: {
              ...record,
              plan: { ...record.plan, digest: "revised-undo" },
            },
          };
        }
        if (path !== `/plans/${target}`) return answer;
        const record = answer.body as PlanRecord | null;
        if (record?.plan?.kind !== "immediate") return answer;
        if (!accepted && record.plan.stage === "draft")
          return {
            ...answer,
            body: {
              ...record,
              plan: { ...record.plan, digest: "draft-digest" },
            },
          };
        if (!accepted || record.plan.stage !== "final") return answer;
        if (undoDigestAbsent) {
          injected++;
          const digest = response === "empty undo digest" ? "" : undefined;
          return injected === 1
            ? {
                ...answer,
                body: { ...record, plan: { ...record.plan, digest } },
              }
            : { ...answer, body: { ...record, state: "completed" } };
        }
        if (wrote) readbacks++;
        const index =
          response === "revised then completed"
            ? 1
            : point === "completion observation"
              ? 2
              : 1;
        if (point === "ready" ? wrote : readbacks < index) return answer;
        if (response === "unreadable and refused") {
          if (injected === 0) {
            injected++;
            return { status: 200, body: null };
          }
          if (injected === 1) {
            injected++;
            return {
              status: 401,
              body: {
                ...record,
                plan: { ...record.plan, digest: "revised-digest" },
              },
            };
          }
          return answer;
        }
        if (
          injected >=
          (response === "revised then completed" ||
          response === "both plans changed"
            ? 2
            : 1)
        )
          return answer;
        let state = record.state;
        switch (response) {
          case "awaiting confirmation":
            state = "awaiting-confirmation";
            break;
          case "revised then completed":
            if (!injected) state = "awaiting-confirmation";
            break;
          case "proposed":
          case "cancelled":
          case "undoing":
          case "submitted":
          case "undone":
            state = response;
            break;
          case "no proof":
            state = "needs-attention";
        }
        states.push(state);
        injected++;
        if (response === "partial")
          return { ...answer, body: { state, outcomes: record.outcomes } };
        const { digest, ...rest } = record.plan;
        const plan =
          response === "missing"
            ? rest
            : {
                ...rest,
                digest: `${digest}-revised`,
                kind: response === "non-immediate" ? "timed" : rest.kind,
                stage: response === "draft" ? "draft" : rest.stage,
              };
        const outcomes = response === "no proof" ? [] : record.outcomes;
        return { ...answer, body: { ...record, state, plan, outcomes } };
      });
      expect(confirmationAcceptances).toBe(1);
      expect(injected).toBe(
        response === "unreadable and refused" ||
          response === "revised then completed" ||
          response === "both plans changed" ||
          undoDigestAbsent
          ? 2
          : 1,
      );
      if (response === "revised then completed")
        expect(states).toEqual(["awaiting-confirmation", "completed"]);
      if (response === "draft") expect(states).toEqual(["running"]);
      const passes = [
        "partial",
        "non-immediate",
        "unreadable and refused",
        "awaiting confirmation",
        "draft",
        "proposed",
        "cancelled",
      ].includes(response);
      const name = `plan ${scenario}`;
      const expected = passes
        ? []
        : [
            name,
            `${name}: ${target} digest ${response === "missing" || undoDigestAbsent ? "missing" : "changed"}`,
          ];
      if (response === "no proof")
        expected.push(`${name}: attribution-missing`);
      if (response === "undo renewal refused")
        expected.push(`${name}: renewal-refused`);
      if (response === "both plans changed")
        expected.push(`${name}: undo-a digest changed`);
      if (response === "unknown step")
        expected.push(`${name}: step refusal unknown`);
      expect(result.failures).toEqual(expected);
      expect(result.passed).toBe(passes);
      if (point === "ready") expect(wrote).toBe(!undoDigestAbsent);
      if (response === "both plans changed") expect(undoWrites).toBe(1);
    } finally {
      await host.close();
    }
  },
);

for (const fault of [
  "completed",
  "successful-outcome",
  "no-refusal",
  "server-error",
] as const)
  it(`detects a refusal run with ${fault}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let refusing = false;
    let refused = false;
    try {
      const run =
        fault === "no-refusal" ? runWithMissingProof : runPlanConformance;
      const result = await run(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          refusing = sent?.planScenario === "refuse";
          refused = false;
        }
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (refusing && path === "/items/a" && init?.method === "PATCH") {
          refused = true;
          if (fault === "no-refusal") return { status: 200, body };
          if (fault === "server-error") return { status: 500, body };
        }
        if (refusing && refused && path === "/plans/plan-a") {
          if (fault === "completed") body.state = "completed";
          if (fault === "successful-outcome")
            body.outcomes = body.outcomes.map(
              (outcome: { stepId: string }) => ({ ...outcome, status: 200 }),
            );
        }
        return { status: response.status, body };
      });
      expect(result.failures).toEqual(
        fault === "no-refusal"
          ? ["plan refuse", "plan refuse: attribution-missing"]
          : ["plan refuse"],
      );
    } finally {
      await host.close();
    }
  });

it("accepts a refusing host whose plan document id differs from its record id", async () => {
  const host = await createFixtureServer({ testMode: true });
  const headers: string[] = [];
  try {
    const result = await runPlanConformance(async (path, init) => {
      if (path === "/items/a" && init?.method === "PATCH")
        headers.push(
          Object.entries(init.headers ?? {}).find(
            ([name]) => name.toLowerCase() === "waypoint-step",
          )?.[1] ?? "",
        );
      const response = await fetch(host.url + path, init);
      const body = await response.json();
      if (body?.plan?.id) body.plan.id = "document-" + body.plan.id;
      return { status: response.status, body };
    });
    expect(headers).toContain("plan-a.0");
    expect(result.failures).toEqual([]);
  } finally {
    await host.close();
  }
});

for (const fault of ["step-outcome", "step-item", "step-version"] as const)
  it(`judges delayed ${fault} refusal effects`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let mode = "";
    let visibleAt = Infinity;
    let waiting = false;
    try {
      const result = await runPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          mode = sent.planScenario;
          visibleAt = Infinity;
          waiting = false;
        }
        if (
          mode === "refuse" &&
          path === "/items/a" &&
          init?.method === "PATCH"
        ) {
          visibleAt = Date.now() + FAST.clientIdPollMs / 2;
          waiting = true;
        }
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (
          waiting &&
          Date.now() >= visibleAt &&
          (init?.method ?? "GET") === "GET"
        ) {
          if (path === "/plans/plan-a" && fault === "step-outcome")
            body.outcomes = [
              { stepId: "step-a", status: 200, attributed: true },
            ];
          if (path === "/items/a" && fault === "step-item")
            body.rows.a.title = "After";
          if (path === "/items/a" && fault === "step-version")
            body.versions.a = "changed-after-refusal";
        }
        return { status: response.status, body };
      });
      if (fault === "step-version") expect(result.failures).toEqual([]);
      else expect(result.failures).toContain("plan refuse");
    } finally {
      await host.close();
    }
  }, 10000);

it("retries an unavailable item baseline for refusal observations", async () => {
  const host = await createFixtureServer({ testMode: true });
  let first = true;
  try {
    const result = await runPlanConformance(async (path, init) => {
      if (path === "/__conformance/script") first = true;
      const response = await fetch(host.url + path, init);
      const body = await response.json();
      if (first && path === "/items/a" && (init?.method ?? "GET") === "GET") {
        first = false;
        return { status: 503, body };
      }
      return { status: response.status, body };
    });
    expect(result.failures).toEqual([]);
  } finally {
    await host.close();
  }
});

for (const observation of [
  "transient",
  "violation",
  "early-violation",
] as const)
  it(`checks the first post-run refusal observation with ${observation}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let mode = "";
    let refused = false;
    let reads = 0;
    try {
      const result = await runPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          mode = sent.planScenario;
          refused = false;
          reads = 0;
        }
        if (
          mode === "refuse" &&
          path === "/items/a" &&
          init?.method === "PATCH"
        )
          refused = true;
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (
          refused &&
          path === "/plans/plan-a" &&
          (init?.method ?? "GET") === "GET" &&
          ++reads === (observation === "early-violation" ? 1 : 2)
        ) {
          if (observation === "transient") return { status: 503, body };
          body.state = "completed";
        }
        return { status: response.status, body };
      });
      expect(reads).toBeGreaterThanOrEqual(
        observation === "early-violation" ? 1 : 2,
      );
      expect(result.failures).toEqual(
        observation === "transient" ? [] : ["plan refuse"],
      );
    } finally {
      await host.close();
    }
  });

for (const field of ["title", "version"] as const)
  it(`judges item ${field} changes without requiring sibling metadata`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let armed = false;
    let shown = false;
    let mode = "";
    try {
      const result = await runPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          mode = sent.planScenario;
          armed = false;
          shown = false;
        }
        if (
          mode === "refuse" &&
          path === "/items/a" &&
          init?.method === "PATCH"
        )
          armed = true;
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (
          armed &&
          !shown &&
          path === "/items/a" &&
          (init?.method ?? "GET") === "GET"
        ) {
          shown = true;
          if (field === "title") {
            body.rows.a.title = "After";
            delete body.versions.a;
          } else {
            body.versions.a = "changed-after-refusal";
            delete body.rows.a.title;
          }
        }
        return { status: response.status, body };
      });
      expect(shown).toBe(true);
      expect(result.failures).toEqual(field === "title" ? ["plan refuse"] : []);
    } finally {
      await host.close();
    }
  });

it("checks a known item violation even with an unreadable step plan read", async () => {
  const host = await createFixtureServer({ testMode: true });
  let armed = false;
  let reads = 0;
  let mode = "";
  let unavailable = false;
  let changed = false;
  let shown = false;
  const target = 2;
  try {
    const result = await runPlanConformance(async (path, init) => {
      const sent = init?.body ? JSON.parse(init.body) : undefined;
      if (path === "/__conformance/script") {
        mode = sent.planScenario;
        armed = false;
        reads = 0;
        changed = false;
      }
      if (mode === "refuse" && path === "/items/a" && init?.method === "PATCH")
        armed = true;
      const response = await fetch(host.url + path, init);
      const body = await response.json();
      if (
        armed &&
        path === "/plans/plan-a" &&
        (init?.method ?? "GET") === "GET" &&
        ++reads === target
      ) {
        unavailable = true;
        changed = true;
        return { status: 503, body };
      }
      if (
        armed &&
        changed &&
        path === "/items/a" &&
        (init?.method ?? "GET") === "GET"
      ) {
        shown = true;
        body.rows.a.title = "After";
      }
      return { status: response.status, body };
    });
    expect(unavailable).toBe(true);
    expect(shown).toBe(true);
    expect(result.failures).toContain("plan refuse");
  } finally {
    await host.close();
  }
});

it("accepts an item whose editable field is named name", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const result = await runPlanConformance(async (path, init) => {
      const wire = init?.body?.includes('"kind":"plan.values"')
        ? { ...init, body: init.body.replace('"name":', '"title":') }
        : init;
      const response = await fetch(host.url + path, wire);
      const body = await response.json();
      if (path === "/items/a" && (init?.method ?? "GET") === "GET")
        body.rows.a = { name: body.rows.a.title };
      return { status: response.status, body };
    });
    expect(result.failures).toEqual([]);
  } finally {
    await host.close();
  }
});

it("accepts a step refused with 412 after a concurrent version change", async () => {
  const host = await createFixtureServer({ testMode: true });
  let mode = "";
  let refused = false;
  try {
    const result = await runPlanConformance(async (path, init) => {
      const sent = init?.body ? JSON.parse(init.body) : undefined;
      if (path === "/__conformance/script") {
        mode = sent.planScenario;
        refused = false;
      }
      const response = await fetch(host.url + path, init);
      const body = await response.json();
      if (mode === "refuse" && path === "/items/a") {
        if (init?.method === "PATCH") {
          refused = true;
          return { status: 412, body };
        }
        if (refused) body.versions.a = "concurrent-version";
      }
      return { status: response.status, body };
    });
    expect(refused).toBe(true);
    expect(result.failures).toEqual([]);
  } finally {
    await host.close();
  }
});

for (const observation of [
  "never-clean",
  "becomes-clean",
  "reappears",
] as const)
  it(`an initial After marker is unknown when it ${observation}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let mode = "";
    let first = true;
    let refused = false;
    let refusedReads = 0;
    try {
      const result = await runPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          mode = sent.planScenario;
          first = true;
          refused = false;
          refusedReads = 0;
        }
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (mode === "refuse" && path === "/items/a") {
          if (init?.method === "PATCH") refused = true;
          else if ((init?.method ?? "GET") === "GET") {
            if (
              first ||
              observation === "never-clean" ||
              (refused && observation === "reappears" && refusedReads++ > 0)
            )
              body.rows.a.description = "After";
            first = false;
          }
        }
        return { status: response.status, body };
      });
      expect(refused).toBe(true);
      expect(result.failures).toEqual(
        observation === "reappears" ? ["plan refuse"] : [],
      );
    } finally {
      await host.close();
    }
  });

for (const status of [401, 408, 425, 429, "no-answer"] as const)
  it(`reports canonical step ${status} as unknown without replaying it`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let refusing = false;
    let attempts = 0;
    try {
      const result = await runPlanSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (path === "/__conformance/script")
            refusing = sent.planScenario === "refuse";
          const target =
            refusing && path === "/items/a" && init?.method === "PATCH";
          if (target) attempts++;
          if (target && status === "no-answer") throw new Error("No response");
          const response = await fetch(host.url + path, init);
          return {
            status:
              target && typeof status === "number" ? status : response.status,
            body: await response.json(),
          };
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ pollMs: 10, deadlineMs: 200 }),
      );
      expect(attempts).toBe(1);
      expect(result.passed).toBe(false);
      expect(
        result.failures.some((failure) =>
          failure.includes("step refusal unknown"),
        ),
      ).toBe(true);
    } finally {
      await host.close();
    }
  });

for (const status of [404, 410])
  it(`skips a refused item that becomes HTTP ${status} without repeated item reads`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let refusing = false;
    let refused = false;
    let unavailable = 0;
    try {
      const result = await runPlanSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (path === "/__conformance/script") {
            refusing = sent.planScenario === "refuse";
            refused = false;
          }
          if (refusing && path === "/items/a" && init?.method === "PATCH")
            refused = true;
          if (
            refused &&
            path === "/items/a" &&
            (init?.method ?? "GET") === "GET"
          ) {
            unavailable++;
            return { status, body: {} };
          }
          const response = await fetch(host.url + path, init);
          return { status: response.status, body: await response.json() };
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
      );
      expect(result.failures).toEqual([]);
      expect(result.skipped).toContain("plan refuse item");
      expect(unavailable).toBe(1);
    } finally {
      await host.close();
    }
  });

it("reports an unobservable refusal item baseline in skipped", async () => {
  const host = await createFixtureServer({ testMode: true });
  let refusing = false;
  try {
    const result = await runPlanSuite(
      async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script")
          refusing = sent.planScenario === "refuse";
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (
          refusing &&
          path === "/items/a" &&
          (init?.method ?? "GET") === "GET"
        )
          body.rows.a.note = "After lunch";
        return { status: response.status, body };
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
    );
    expect(result.failures).toEqual([]);
    expect(result.skipped).toContain("plan refuse item");
  } finally {
    await host.close();
  }
});

it("skips Undo item inspection when its original baseline contains After", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const result = await runPlanSuite(
      async (path, init) => {
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (path === "/items/a" && (init?.method ?? "GET") === "GET")
          body.rows.a.note = "After lunch";
        return { status: response.status, body };
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
    );
    expect(result.failures).toEqual([]);
    expect(result.skipped).toEqual(
      expect.arrayContaining(["plan refuse item", "plan undo item"]),
    );
  } finally {
    await host.close();
  }
});

for (const attributed of [false, true])
  it(`counts a successful refused-step outcome only when attributed is ${attributed}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let refusing = false;
    let refused = false;
    try {
      const result = await runPlanSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (path === "/__conformance/script") {
            refusing = sent.planScenario === "refuse";
            refused = false;
          }
          if (refusing && path === "/items/a" && init?.method === "PATCH")
            refused = true;
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          if (refused && path === "/plans/plan-a")
            body.outcomes = [{ stepId: "step-a", status: 200, attributed }];
          return { status: response.status, body };
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
      );
      expect(result.failures).toEqual(attributed ? ["plan refuse"] : []);
    } finally {
      await host.close();
    }
  });

it("joins partial plan item coverage into the normal runner result", async () => {
  const host = await createFixtureServer({ testMode: true });
  let refusing = false;
  let refused = false;
  try {
    const { runConformance } = await import("../../src/conformance/run");
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      clientIdPollMs: 10,
      clientIdDeadlineMs: 200,
      request: async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          refusing = sent.planScenario === "refuse";
          refused = false;
        }
        if (refusing && path === "/items/a" && init?.method === "PATCH")
          refused = true;
        if (refused && path === "/items/a" && (init?.method ?? "GET") === "GET")
          return { status: 410, body: {} };
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        // Only the refusal run counts here; the others end early.
        if (path === "/negotiate") {
          body.capabilities = ["plans"];
          delete body.agreementId;
        }
        if (sent?.title === "Plan" && !refusing)
          throw new Error("Creation refused");
        return { status: response.status, body };
      },
    });
    expect(result.failures).toEqual(["plan run"]);
    expect(result.skipped).toContain("plan refuse item");
  } finally {
    await host.close();
  }
});

for (const confirmation of ["no-token", "wrong-token", "confirm-b"])
  it(`retries unknown ${confirmation} confirmation with its original envelope`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const bodies = new Map<string, string[]>();
    try {
      const result = await runPlanSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const key = sent?.clientReplyId;
          const target =
            typeof key === "string" && key.startsWith(`${confirmation}-`);
          if (target) {
            const attempts = bodies.get(key) ?? [];
            attempts.push(init?.body ?? "");
            bodies.set(key, attempts);
            if (attempts.length === 1) return { status: 429, body: {} };
          }
          const response = await fetch(host.url + path, init);
          return { status: response.status, body: await response.json() };
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ pollMs: 10, deadlineMs: 200 }),
      );
      expect(result.failures).toEqual([]);
      expect(bodies.size).toBe(2);
      for (const attempts of bodies.values()) {
        expect(attempts).toHaveLength(2);
        expect(new Set(attempts).size).toBe(1);
      }
    } finally {
      await host.close();
    }
  });

for (const status of [500, 503, 404])
  for (const availability of ["transient", "permanent"] as const)
    it(`retries ${availability} Undo item HTTP ${status} and reports missing coverage`, async () => {
      const host = await createFixtureServer({ testMode: true });
      let undo = false;
      let reads = 0;
      try {
        const result = await runPlanSuite(
          async (path, init) => {
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            if (path === "/__conformance/script" && sent.planScenario)
              undo = false;
            if (path === "/plans/undo-a") undo = true;
            if (
              undo &&
              path === "/items/a" &&
              (init?.method ?? "GET") === "GET"
            ) {
              reads++;
              if (availability === "permanent" || reads === 1)
                return { status, body: {} };
            }
            const response = await fetch(host.url + path, init);
            return { status: response.status, body: await response.json() };
          },
          undefined,
          { protocol: "1.0" },
          createConformanceRun({ pollMs: 5, deadlineMs: 50 }),
        );
        expect(result.failures).toEqual([]);
        expect(reads).toBeGreaterThan(1);
        expect(result.skipped?.includes("plan undo item")).toBe(
          availability === "permanent",
        );
      } finally {
        await host.close();
      }
    });

it("still detects an unrestored item after a transient unreadable Undo response", async () => {
  const host = await createFixtureServer({ testMode: true });
  let undo = false;
  let reads = 0;
  try {
    const result = await runPlanSuite(
      async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script" && sent.planScenario) undo = false;
        if (path === "/plans/undo-a") undo = true;
        const target =
          undo && path === "/items/a" && (init?.method ?? "GET") === "GET";
        if (target && ++reads === 1) return { status: 503, body: {} };
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (target) body.rows.a.title = "After";
        return { status: response.status, body };
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ pollMs: 5, deadlineMs: 50 }),
    );
    expect(result.failures).toEqual(["plan run"]);
    expect(reads).toBe(2);
  } finally {
    await host.close();
  }
});

it("retries a missing initial item before a readable baseline exists", async () => {
  const host = await createFixtureServer({ testMode: true });
  let reads = 0;
  try {
    const result = await runPlanSuite(
      async (path, init) => {
        if (
          path === "/items/a" &&
          (init?.method ?? "GET") === "GET" &&
          ++reads === 1
        )
          return { status: 404, body: {} };
        const response = await fetch(host.url + path, init);
        return { status: response.status, body: await response.json() };
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ pollMs: 5, deadlineMs: 100 }),
    );
    expect(result.failures).toEqual([]);
    expect(reads).toBeGreaterThan(1);
    expect(result.skipped).toEqual([]);
  } finally {
    await host.close();
  }
});

it("keeps Undo inspection skipped when an initially dirty item becomes clean", async () => {
  const host = await createFixtureServer({ testMode: true });
  let run = false;
  let initial = true;
  let undo = false;
  let undoReads = 0;
  try {
    const result = await runPlanSuite(
      async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script" && sent.planScenario) {
          run = sent.planScenario === "run";
          undo = false;
        }
        if (path === "/plans/undo-a") undo = true;
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (run && path === "/items/a" && (init?.method ?? "GET") === "GET") {
          if (initial) {
            initial = false;
            body.rows.a.note = "After lunch";
          }
          if (undo) undoReads++;
        }
        return { status: response.status, body };
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ pollMs: 5, deadlineMs: 100 }),
    );
    expect(result.failures).toEqual([]);
    expect(result.skipped).toContain("plan undo item");
    expect(undoReads).toBe(0);
  } finally {
    await host.close();
  }
});

for (const fault of [
  "403",
  "500",
  "503 then clean",
  "503 then After",
  "After then unreadable",
  "plan changed",
  "plan unreadable",
] as const)
  it(`handles ${fault} item inspection after refused step`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let mode = "";
    let armed = false;
    let reads = 0;
    let totalReads = 0;

    try {
      const result = await runPlanSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const method = init?.method ?? "GET";
          if (path === "/__conformance/script") {
            mode = sent.planScenario;
            armed = false;
            reads = 0;
          }
          if (mode === "refuse" && path === "/items/a" && method === "PATCH")
            armed = true;
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          if (armed && path === "/plans/plan-a" && method === "GET") {
            if (fault === "plan changed") body.state = "completed";
            if (fault === "plan unreadable") return { status: 503, body: {} };
          }
          if (armed && path === "/items/a" && method === "GET") {
            reads++;
            totalReads++;
            if (fault === "403" || fault === "500")
              return { status: Number(fault), body: {} };
            if (
              fault === "plan changed" ||
              fault === "plan unreadable" ||
              (fault.startsWith("503") && reads === 1) ||
              (fault === "After then unreadable" && reads > 1)
            )
              return { status: 503, body: {} };
            if (fault === "503 then After" || fault === "After then unreadable")
              body.rows.a.title = "After";
          }
          return { status: response.status, body };
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ pollMs: 5, deadlineMs: 50 }),
      );
      const passes = ["403", "500", "503 then clean"].includes(fault);
      expect(result.failures).toEqual(passes ? [] : ["plan refuse"]);
      if (fault === "403" || fault === "500") {
        expect(totalReads).toBeGreaterThan(1);
        expect(result.skipped).toContain("plan refuse item");
      }
      if (fault === "503 then clean") {
        expect(totalReads).toBeGreaterThan(1);
        expect(result.skipped).not.toContain("plan refuse item");
      }
    } finally {
      await host.close();
    }
  });

for (const fault of [
  429,
  503,
  "plan changed",
  "item changed",
  "clean",
] as const)
  it(`isolates ${fault} plan evidence from item reads after refused step`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let mode = "";
    let armed = false;
    let inspected = 0;
    let planReads = 0;
    let pendingReadback = true;
    let transientReplies = 0;
    try {
      const result = await runPlanSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const method = init?.method ?? "GET";
          if (path === "/__conformance/script") {
            mode = sent.planScenario;
            armed = false;
            planReads = 0;
            pendingReadback = true;
          }
          if (mode === "refuse" && path === "/items/a" && method === "PATCH")
            armed = true;
          if (armed && path === "/items/a" && method === "GET") inspected++;
          if (armed && path === "/plans/plan-a" && method === "GET") {
            if (pendingReadback) pendingReadback = false;
            else planReads++;
          }
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          if (armed && path === "/plans/plan-a" && method === "GET") {
            if (typeof fault === "number" && planReads === 2) {
              transientReplies++;
              return { status: fault, body: {} };
            }
            if (fault === "plan changed" && planReads === 2)
              body.state = "completed";
            if (
              fault === "item changed" &&
              planReads > 0 &&
              transientReplies === 0
            ) {
              transientReplies++;
              return { status: 503, body: {} };
            }
          }
          if (armed && path === "/items/a" && method === "GET") {
            if (fault === "item changed") body.rows.a.title = "After";
            else if (fault !== "clean") return { status: 403, body: {} };
          }
          return { status: response.status, body };
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ pollMs: 5, deadlineMs: 100 }),
      );
      expect(result.failures).toEqual(
        fault === "plan changed" || fault === "item changed"
          ? ["plan refuse"]
          : [],
      );
      if (typeof fault === "number" || fault === "item changed")
        expect(transientReplies).toBe(1);
      expect(result.skipped).toEqual(
        typeof fault === "number" ? ["plan refuse item"] : [],
      );
      if (fault === "plan changed") expect(inspected).toBe(0);
    } finally {
      await host.close();
    }
  });

for (const [part, capabilities, failures, ran] of [
  [
    "main run",
    ["client-message-ids"],
    ["closed failures"],
    ["optimistic replay", "client message ids"],
  ],
  ["reply stop", ["reply-stop"], ["closed failures"], ["reply stop"]],
  [
    "steps into forms and plans",
    ["form-fill", "plans"],
    ["form create", "closed failures", "plan run", "plan refuse"],
    ["form create", "optimistic replay", "plan run", "plan refuse"],
  ],
  ["forms", undefined, [], ["form refuses general replies"]],
  ["plans", undefined, [], ["plan run", "plan refuse"]],
] as const)
  it(`never has two requests open at once in the ${part}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const send = sameOriginRequest(host.url);
    let open = 0;
    let maximum = 0;
    const request: HttpRequest = async (path, init, options) => {
      open++;
      maximum = Math.max(maximum, open);
      try {
        const answer = await send(path, init, options);
        if (!capabilities) return answer;
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/negotiate") {
          const body = answer.body as { capabilities: string[] };
          body.capabilities = body.capabilities.filter((name) =>
            (capabilities as readonly string[]).includes(name),
          );
        }
        // Parts other cases cover end at once, so slow requests still fit.
        if (String(sent?.clientMessageId).startsWith("failure-"))
          answer.status = 200;
        if (
          part === "steps into forms and plans" &&
          ["Form fixture", "Plan"].includes(sent?.title)
        )
          return { status: 403, body: null };
        return answer;
      } finally {
        open--;
      }
    };
    try {
      const result =
        part === "forms"
          ? await runFormFillConformance(request)
          : part === "plans"
            ? await runPlanConformance(request)
            : await runConformance({
                baseUrl: host.url,
                request,
                stream: sameOriginStream(host.url),
                requestTimeoutMs: 60000,
                clientIdDeadlineMs: 5000,
                clientIdPollMs: 1,
              });
      expect(result.failures).toEqual(failures);
      expect(result.scenarios).toEqual(expect.arrayContaining([...ran]));
      expect(maximum).toBe(1);
      expect(open).toBe(0);
    } finally {
      await host.close();
    }
  });

it("does not skip item inspection when its observation is aborted", async () => {
  const host = await createFixtureServer({ testMode: true });
  const controller = new AbortController();
  let refusing = false;
  let armed = false;
  let abortedAtItem = false;
  try {
    const result = await runPlanSuite(
      async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        const method = init?.method ?? "GET";
        if (path === "/__conformance/script") {
          refusing = sent.planScenario === "refuse";
          armed = false;
        }
        if (refusing && path === "/items/a" && method === "PATCH") armed = true;
        if (armed && path === "/items/a" && method === "GET") {
          abortedAtItem = true;
          controller.abort();
          return { status: 403, body: {} };
        }
        const response = await fetch(host.url + path, init);
        return { status: response.status, body: await response.json() };
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({
        pollMs: 5,
        deadlineMs: 100,
        signal: controller.signal,
      }),
    );
    expect(abortedAtItem).toBe(true);
    expect(controller.signal.aborted).toBe(true);
    expect(result.skipped).not.toContain("plan refuse item");
    expect(result.failures).toEqual(["plan refuse"]);
  } finally {
    await host.close();
  }
});

it("starts the item deadline after the complete plan observation", async () => {
  const host = await createFixtureServer({ testMode: true });
  let refusing = false;
  let armed = false;
  let planReads = 0;
  let itemReads = 0;
  let planFinished = false;
  let itemBeforePlan = false;
  try {
    const result = await runPlanSuite(
      async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        const method = init?.method ?? "GET";
        if (path === "/__conformance/script") {
          refusing = sent.planScenario === "refuse";
          armed = false;
        }
        if (refusing && path === "/items/a" && method === "PATCH") armed = true;
        const lastPlanRead =
          armed &&
          path === "/plans/plan-a" &&
          method === "GET" &&
          ++planReads === 3;
        if (lastPlanRead)
          await new Promise((resolve) => setTimeout(resolve, 30));
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (lastPlanRead) planFinished = true;
        if (armed && path === "/items/a" && method === "GET") {
          itemBeforePlan ||= !planFinished;
          if (++itemReads === 1) return { status: 503, body: {} };
          body.rows.a.title = "After";
        }
        return { status: response.status, body };
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ pollMs: 5, deadlineMs: 20 }),
    );
    expect(planFinished).toBe(true);
    expect(itemBeforePlan).toBe(false);
    expect(itemReads).toBe(2);
    expect(result.failures).toEqual(["plan refuse"]);
    expect(result.skipped).not.toContain("plan refuse item");
  } finally {
    await host.close();
  }
});

it("shares the refusal item deadline across both observations", async () => {
  const host = await createFixtureServer({ testMode: true });
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstRead = 0;
  let readable = false;
  let refusing = false;
  let armed = false;
  try {
    const result = await runPlanSuite(
      async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          refusing = sent.planScenario === "refuse";
          armed = false;
        }
        if (refusing && path === "/items/a" && init?.method === "PATCH")
          armed = true;
        if (armed && path === "/items/a" && (init?.method ?? "GET") === "GET") {
          // Late enough that a deadline of its own would outlast the abort.
          firstRead ||= Date.now();
          timer ??= setTimeout(() => controller.abort(), 1450);
          if (readable || Date.now() - firstRead < 600)
            return { status: 500, body: {} };
          readable = true;
        }
        const response = await fetch(host.url + path, init);
        return { status: response.status, body: await response.json() };
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({
        pollMs: 5,
        deadlineMs: 1000,
        signal: controller.signal,
      }),
    );
    expect(readable).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.skipped).toContain("plan refuse item");
    expect(controller.signal.aborted).toBe(false);
  } finally {
    clearTimeout(timer);
    await host.close();
  }
});

for (const confirmation of ["no-token", "wrong-token", "confirm-b"])
  it(`fails both plan scenarios when ${confirmation} is accepted`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const real = sameOriginRequest(host.url);
    let accepted = 0;
    try {
      const result = await runPlanSuite(
        async (path, init, options) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const answer = await real(path, init, options);
          if (String(sent?.clientReplyId).startsWith(`${confirmation}-`)) {
            accepted++;
            return { status: 200, body: answer.body };
          }
          return answer;
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ deadlineMs: 100, pollMs: 5 }),
      );
      expect(accepted).toBe(2);
      expect(result.failures).toEqual(["plan run", "plan refuse"]);
    } finally {
      await host.close();
    }
  });

type Answer =
  "empty 200" | "empty 204" | "applied 204" | "broken 409" | "dropped";
// Forwards to a host over real HTTP, except where `answerOf` names an answer.
async function answeringProxy(
  target: string,
  answerOf: (
    sent: Record<string, unknown> | undefined,
    incoming: IncomingMessage,
  ) => Answer | undefined,
) {
  const proxy = createServer((incoming, outgoing) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks).toString();
      const answer = answerOf(body ? JSON.parse(body) : undefined, incoming);
      if (answer === "dropped") incoming.socket.destroy();
      else if (answer === "broken 409")
        outgoing
          .writeHead(409, {
            "Content-Type": "application/json",
            "Content-Length": 100,
          })
          .write("{", () => incoming.socket.end());
      else if (answer && answer !== "applied 204")
        outgoing.writeHead(answer === "empty 200" ? 200 : 204).end();
      if (answer && answer !== "applied 204") return;
      const headers = new Headers();
      for (const name of [
        "content-type",
        "cookie",
        "x-csrf-token",
        "waypoint-step",
        "if-match",
        "idempotency-key",
      ]) {
        const value = incoming.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      const response = await fetch(target + incoming.url, {
        method: incoming.method,
        headers,
        body: body || undefined,
      });
      const text = await response.text();
      if (answer) outgoing.writeHead(204).end();
      else
        outgoing
          .writeHead(response.status, { "Content-Type": "application/json" })
          .end(text);
    })();
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const { port } = proxy.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => proxy.close(resolve)),
  };
}

for (const confirmation of ["no-token", "confirm-b"])
  for (const first of [
    "empty 200",
    "empty 204",
    "broken 409",
    "dropped",
  ] as const)
    it(`judges a ${confirmation} confirmation answered ${first} and then 409`, async () => {
      const host = await createFixtureServer({ testMode: true });
      let sends = 0;
      let answered = false;
      const proxy = await answeringProxy(host.url, (sent) => {
        if (sent?.planScenario) answered = false;
        if (!String(sent?.clientReplyId).startsWith(`${confirmation}-`)) return;
        sends++;
        if (answered) return;
        answered = true;
        return first;
      });
      try {
        const result = await runPlanConformance(sameOriginRequest(proxy.url));
        expect(result.failures).toEqual(
          first.startsWith("empty") ? ["plan run", "plan refuse"] : [],
        );
        expect(sends).toBe(first === "dropped" ? 4 : 2);
      } finally {
        await proxy.close();
        await host.close();
      }
    });

for (const [answer, failures] of [
  ["broken 409", []],
  ["empty 200", ["plan refuse", "plan refuse: attribution-missing"]],
  ["empty 204", ["plan refuse", "plan refuse: attribution-missing"]],
  ["dropped", ["plan refuse: step refusal unknown"]],
] as const)
  it(`judges a step to refuse answered ${answer}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let mode: unknown;
    let steps = 0;
    const proxy = await answeringProxy(host.url, (sent, incoming) => {
      mode = sent?.planScenario ?? mode;
      if (mode !== "refuse" || incoming.method !== "PATCH") return;
      steps++;
      return answer;
    });
    try {
      const run = answer.startsWith("empty")
        ? runWithMissingProof
        : runPlanConformance;
      const result = await run(sameOriginRequest(proxy.url));
      expect(result.failures).toEqual(failures);
      expect(steps).toBe(1);
    } finally {
      await proxy.close();
      await host.close();
    }
  });

for (const [answer, applied, failures] of [
  ["empty 204", "never applied", ["plan run", "plan run: attribution-missing"]],
  ["applied 204", "applied", []],
] as const)
  it(`judges a plan run whose step was answered 204 and ${applied}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let mode: unknown;
    const proxy = await answeringProxy(host.url, (sent, incoming) => {
      mode = sent?.planScenario ?? mode;
      return mode === "run" && incoming.method === "PATCH" ? answer : undefined;
    });
    try {
      const run =
        answer === "empty 204" ? runWithMissingProof : runPlanConformance;
      const result = await run(sameOriginRequest(proxy.url));
      expect(result.failures).toEqual(failures);
    } finally {
      await proxy.close();
      await host.close();
    }
  });

it("accepts a schema refusal when a confirmation omits its token", async () => {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  try {
    const result = await runPlanConformance(async (path, init, options) => {
      const sent = init?.body ? JSON.parse(init.body) : undefined;
      const answer = await real(path, init, options);
      return String(sent?.clientReplyId).startsWith("no-token-")
        ? { ...answer, status: 400 }
        : answer;
    });
    expect(result.failures).toEqual([]);
  } finally {
    await host.close();
  }
});

it("starts the runner immediately after the confirmation replies", async () => {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  const traces: string[][] = [];
  let trace: string[] = [];
  let watching = false;
  let reused = false;
  let open = 0;
  let maximum = 0;
  try {
    const result = await runPlanSuite(
      async (path, init, options) => {
        open++;
        maximum = Math.max(maximum, open);
        try {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (sent?.planScenario) {
            trace = [];
            traces.push(trace);
            watching = false;
            reused = false;
          }
          if (sent?.kind === "plan.values") watching = true;
          else if (watching) {
            if (sent?.kind === "confirm") {
              const reply = [
                "no-token",
                "wrong-token",
                "confirm-a",
                "confirm-b",
              ].find((id) => String(sent.clientReplyId).startsWith(id + "-"));
              if (reply) trace.push(reply);
              if (reply === "confirm-b") reused = true;
            } else {
              trace.push(path);
              if (reused) watching = false;
            }
          }
          await Promise.resolve();
          return await real(path, init, options);
        } finally {
          open--;
        }
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ deadlineMs: 100, pollMs: 5 }),
    );
    expect(result.failures).toEqual([]);
    expect(traces).toEqual([
      [
        "/plans/plan-a",
        "no-token",
        "wrong-token",
        "confirm-a",
        "confirm-b",
        "/plans/plan-a",
      ],
      [
        "/plans/plan-a",
        "no-token",
        "wrong-token",
        "confirm-a",
        "confirm-b",
        "/plans/plan-a",
      ],
    ]);
    expect(maximum).toBe(1);
    expect(open).toBe(0);
  } finally {
    await host.close();
  }
});

for (const before of ["proposed", "awaiting-confirmation"] as const)
  for (const after of ["running", "proposed", "awaiting-confirmation"] as const)
    it(`uses one final ${before} read and waits only for a momentary awaiting-confirmation read`, async () => {
      const host = await createFixtureServer({ testMode: true });
      const real = sameOriginRequest(host.url);
      let accepted = false;
      let reused = false;
      let finalReads = 0;
      let afterReads = 0;
      let readsBeforeReuse = 0;
      let injected = 0;
      const beforeCounts: number[] = [];
      try {
        const result = await runPlanSuite(
          async (path, init, options) => {
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            if (sent?.planScenario) {
              accepted = false;
              reused = false;
              finalReads = 0;
              afterReads = 0;
            }
            if (String(sent?.clientReplyId).startsWith("no-token-"))
              beforeCounts.push(finalReads);
            if (String(sent?.clientReplyId).startsWith("confirm-b-"))
              reused = true;
            const answer = await real(path, init, options);
            if (sent?.kind === "confirm" && answer.status === 200)
              accepted = true;
            const record = answer.body as {
              state?: string;
              plan?: { stage?: string };
            };
            if (path === "/plans/plan-a" && (init?.method ?? "GET") === "GET") {
              if (
                !accepted &&
                record.plan?.stage === "final" &&
                finalReads++ === 0
              )
                record.state = before;
              if (accepted) {
                if (!reused) readsBeforeReuse++;
                if (afterReads++ === 0) {
                  record.state = after;
                  injected++;
                }
              }
            }
            return answer;
          },
          undefined,
          { protocol: "1.0" },
          createConformanceRun({ deadlineMs: 80, pollMs: 5 }),
        );
        expect(beforeCounts).toEqual([1, 1]);
        expect(readsBeforeReuse).toBe(0);
        expect(injected).toBe(2);
        expect(result.failures).toEqual(
          after === "proposed"
            ? [
                "plan run",
                "plan run: not running after confirmation",
                "plan refuse",
                "plan refuse: not running after confirmation",
              ]
            : [],
        );
      } finally {
        await host.close();
      }
    });

it("fails a plan reset by a reused confirmation before any heartbeat can repair it", async () => {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  let reset = false;
  let repaired = false;
  const resetReads: string[] = [];
  let mode = "";
  let repairBeats = 0;
  try {
    const result = await runPlanSuite(
      async (path, init, options) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (sent?.planScenario) {
          reset = repaired = false;
          mode = sent.planScenario;
        }
        const answer = await real(path, init, options);
        if (String(sent?.clientReplyId).startsWith("confirm-b-")) reset = true;
        if (reset && path === "/plans/plan-a/heartbeat") {
          repaired = true;
          repairBeats++;
        }
        const record = answer.body as { state?: string };
        if (
          reset &&
          !repaired &&
          path === "/plans/plan-a" &&
          record.state === "running"
        ) {
          resetReads.push(mode);
          record.state = "awaiting-confirmation";
        }
        return answer;
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ deadlineMs: 80, pollMs: 5 }),
    );
    expect(result.failures).toEqual([
      "plan run",
      "plan run: not running after confirmation",
      "plan refuse",
      "plan refuse: not running after confirmation",
    ]);
    expect(resetReads.length).toBeGreaterThanOrEqual(3);
    expect(resetReads.filter((mode, i) => mode !== resetReads[i - 1])).toEqual([
      "run",
      "refuse",
    ]);
    expect(repairBeats).toBe(0);
  } finally {
    await host.close();
  }
});

useFastConformance();

it.each([
  "429",
  "503",
  "missing",
  "retired",
  "terminal forward",
  "terminal undo",
  "missing undo",
  "host completed",
  "protected host completed",
] as const)(
  "judges successful plan writes with %s proof visibility",
  async (visibility) => {
    const host = await createFixtureServer({ testMode: true });
    const real = sameOriginRequest(host.url);
    const controller = new AbortController();
    const time = useProofClock();
    const firstRead = deferred<void>();
    const held = deferred<void>();
    const late = deferred<PlanRecord>();
    const undo = visibility.endsWith("undo");
    const planPath = undo ? "/plans/undo-a" : "/plans/plan-a";
    let mode: unknown;
    let written = false;
    let forwardWrites = 0;
    let hostWrites = 0;
    let conversationId = "";
    let protectedReads = 0;
    const hostCompletes = visibility.endsWith("host completed");
    const completedRead = (value: PlanRecord): PlanRecord => {
      if (visibility !== "protected host completed") return value;
      protectedReads++;
      return {
        ...value,
        recovery: {
          profile: "plan-recovery-v1",
          phase: "completed",
          generation: "example-generation",
          round: 0,
          revision: 1,
          conversationId,
          slots: {
            stop: 0,
            "cancel-initial": 0,
            "cancel-review": 0,
            leave: 0,
            keep: 0,
          },
          versions: { evidence: 0, winner: 0, decisionResolution: 0 },
        },
      };
    };
    let reads = 0;
    let renewals = 0;
    let record: PlanRecord | undefined;
    const missing = (value: PlanRecord): PlanRecord => ({
      ...value,
      state: "running",
      outcomes: [],
    });
    const timed =
      visibility === "429" ||
      visibility === "503" ||
      visibility === "missing" ||
      visibility === "retired" ||
      visibility === "missing undo";
    try {
      const suite = runPlanSuite(
        async (path, init, options) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          mode = sent?.planScenario ?? mode;
          const forward = mode === "run";
          if (forward && path.endsWith("/heartbeat")) renewals++;
          const patch = path === "/items/a" && init?.method === "PATCH";
          const canonical = init?.headers?.["waypoint-step"];
          if (forward && patch && canonical === "plan-a.0") forwardWrites++;
          if (forward && path === planPath && written) {
            reads++;
            if (!record) {
              const answer = await real(path, init, options);
              record = answer.body as PlanRecord;
              if (visibility.startsWith("terminal")) {
                if (undo) record = { ...record, state: "undone" };
                return { status: 200, body: { ...record, outcomes: [] } };
              }
              firstRead.resolve();
              return { status: 200, body: missing(record) };
            }
            if (
              (visibility === "missing" ||
                visibility === "retired" ||
                visibility === "missing undo") &&
              reads === 2
            ) {
              held.resolve();
              return { status: 200, body: await late.promise };
            }
            if (visibility === "429" && reads < 7)
              return reads === 3
                ? { status: 429, body: null }
                : { status: 200, body: missing(record) };
            if (visibility === "503" && reads <= 4) {
              await new Promise<void>((resolve) =>
                time.clock.setTimeout(resolve, 500),
              );
              if (reads === 2) return { status: 503, body: null };
              if (reads === 3) return { status: 200, body: missing(record) };
            }
            return { status: 200, body: record };
          }
          const answer = await real(path, init, options);
          if (forward && path === "/conversations")
            conversationId = (answer.body as { id: string }).id;
          if (
            forward &&
            patch &&
            canonical === (undo ? "undo-a.0" : "plan-a.0")
          )
            written = true;
          if (forward && hostCompletes && path === planPath) {
            const value = answer.body as PlanRecord;
            if (value.state === "completed")
              return { ...answer, body: completedRead(value) };
            if (
              !hostWrites &&
              value.state === "running" &&
              value.plan.kind === "immediate"
            ) {
              const step = value.plan.steps[0]!.request!;
              const applied = await real(
                step.path,
                {
                  method: step.method,
                  body: step.body,
                  headers: {
                    ...init?.headers,
                    ...step.headers,
                    "Waypoint-Step": "plan-a.0",
                  },
                },
                options,
              );
              expect(applied.status).toBe(200);
              hostWrites++;
              const completed = await real(path, init, options);
              return {
                ...completed,
                body: completedRead({
                  ...(completed.body as PlanRecord),
                  outcomes: [],
                }),
              };
            }
          }
          return answer;
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({
          deadlineMs: 100,
          pollMs: 5,
          signal: controller.signal,
        }),
      );
      if (timed) {
        expect(
          await Promise.race([
            firstRead.promise.then(() => true),
            suite.then(() => false),
          ]),
        ).toBe(true);
        if (visibility === "429" || visibility === "503") {
          await time.advance(2999);
          expect(reads).toBe(visibility === "429" ? 6 : 4);
          await time.advance(1);
          expect(reads).toBe(visibility === "429" ? 8 : 5);
        } else {
          await time.advance(500);
          await held.promise;
          if (visibility === "retired") {
            controller.abort();
            await time.advance(0);
          } else {
            await time.advance(4499);
            expect(reads).toBe(2);
            await time.advance(1);
          }
        }
        expect(time.pending()).toBe(0);
      }
      const result = await suite;
      if (visibility === "missing") {
        expect(result.failures).toEqual([
          "plan run",
          "plan run: attribution-missing",
        ]);
        expect(reads).toBe(3);
      } else if (visibility === "retired") {
        expect(result.passed).toBe(false);
        expect(reads).toBe(2);
      } else {
        expect(result.failures).toEqual([]);
      }
      if (visibility === "terminal forward") expect(reads).toBe(3);
      if (visibility === "terminal undo") expect(reads).toBe(2);
      if (hostCompletes) expect(hostWrites).toBe(1);
      if (visibility === "protected host completed")
        expect(protectedReads).toBe(2);
      expect(forwardWrites).toBe(hostCompletes ? 0 : 1);
      expect(renewals).toBe(
        hostCompletes
          ? 1
          : visibility === "missing" || visibility === "retired"
            ? 1
            : 2,
      );
      if (record) late.resolve(record);
    } finally {
      controller.abort();
      time.restore();
      await host.close();
    }
  },
);
