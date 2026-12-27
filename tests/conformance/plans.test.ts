import { it, expect } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runPlanConformance } from "../../src/conformance/plans";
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
      const result = await runPlanConformance(async (path, init) => {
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
      expect(result.failures).toEqual(["plan refuse"]);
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

for (const fault of [
  "confirmation",
  "reused-token",
  "step-outcome",
  "step-item",
  "step-version",
] as const)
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
          fault === "confirmation" &&
          String(sent?.clientReplyId).startsWith("no-token-")
        ) {
          visibleAt = Date.now() + 30;
          waiting = true;
        }
        if (
          fault === "confirmation" &&
          String(sent?.clientReplyId).startsWith("confirm-a-")
        )
          waiting = false;
        if (
          fault === "reused-token" &&
          String(sent?.clientReplyId).startsWith("confirm-b-")
        ) {
          visibleAt = Date.now() + 30;
          waiting = true;
        }
        if (
          mode === "refuse" &&
          path === "/items/a" &&
          init?.method === "PATCH"
        ) {
          visibleAt = Date.now() + 30;
          waiting = true;
        }
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (
          waiting &&
          Date.now() >= visibleAt &&
          (init?.method ?? "GET") === "GET"
        ) {
          if (path === "/plans/plan-a" && fault === "confirmation")
            body.state = "running";
          if (
            path === "/plans/plan-a" &&
            (fault === "step-outcome" || fault === "reused-token")
          )
            body.outcomes = [{ stepId: "step-a", status: 200 }];
          if (path === "/items/a" && fault === "step-item")
            body.rows.a.title = "After";
          if (path === "/items/a" && fault === "step-version")
            body.versions.a = "changed-after-refusal";
        }
        return { status: response.status, body };
      });
      if (fault === "step-version") expect(result.failures).toEqual([]);
      else
        expect(result.failures).toContain(
          fault === "step-outcome" || fault === "step-item"
            ? "plan refuse"
            : "plan run",
        );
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

for (const phase of ["confirmation", "reused-token"] as const)
  it(`preserves a known ${phase} violation when the item read fails`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let armed = false;
    let shown = false;
    let failed = false;
    try {
      const result = await runPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          armed = false;
          shown = false;
          failed = false;
        }
        if (
          String(sent?.clientReplyId).startsWith(
            phase === "confirmation" ? "wrong-token-" : "confirm-b-",
          )
        )
          armed = true;
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (
          armed &&
          path === "/plans/plan-a" &&
          (init?.method ?? "GET") === "GET" &&
          !shown
        ) {
          shown = true;
          body.state = phase === "confirmation" ? "running" : "completed";
        }
        if (armed && shown && path === "/items/a" && !failed) {
          failed = true;
          return { status: 503, body };
        }
        return { status: response.status, body };
      });
      expect(shown).toBe(true);
      expect(result.failures).toContain("plan run");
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

for (const phase of ["confirmation", "reused-token", "step"] as const)
  it(`checks a known item violation even with an unreadable ${phase} plan read`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let armed = false;
    let reads = 0;
    let mode = "";
    let unavailable = false;
    const target = phase === "step" ? 2 : 1;
    try {
      const result = await runPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          mode = sent.planScenario;
          armed = false;
          reads = 0;
        }
        if (
          phase !== "step" &&
          String(sent?.clientReplyId).startsWith(
            phase === "confirmation" ? "wrong-token-" : "confirm-b-",
          )
        )
          armed = true;
        if (
          phase === "step" &&
          mode === "refuse" &&
          path === "/items/a" &&
          init?.method === "PATCH"
        )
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
          return { status: 503, body };
        }
        if (
          armed &&
          reads === target &&
          path === "/items/a" &&
          (init?.method ?? "GET") === "GET"
        )
          body.rows.a.title = "After";
        return { status: response.status, body };
      });
      expect(unavailable).toBe(true);
      expect(result.failures).toContain(
        phase === "step" ? "plan refuse" : "plan run",
      );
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
    try {
      const result = await runPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          mode = sent.planScenario;
          first = true;
          refused = false;
        }
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (mode === "refuse" && path === "/items/a") {
          if (init?.method === "PATCH") refused = true;
          else if ((init?.method ?? "GET") === "GET") {
            if (
              first ||
              observation === "never-clean" ||
              (refused && observation === "reappears")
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
