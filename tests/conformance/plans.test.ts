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
