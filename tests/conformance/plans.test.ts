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
