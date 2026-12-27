import { FAST, useFastConformance } from "../support/conformance";
import { it, expect, vi } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runPlanConformance, runPlanSuite } from "../../src/conformance/plans";
import { createConformanceRun } from "../../src/conformance/run-context";
import { runConformance } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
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
          visibleAt = Date.now() + FAST.clientIdPollMs / 2;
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
          visibleAt = Date.now() + FAST.clientIdPollMs / 2;
          waiting = true;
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
          if (path === "/plans/plan-a" && fault === "confirmation")
            body.state = "running";
          if (
            path === "/plans/plan-a" &&
            (fault === "step-outcome" || fault === "reused-token")
          )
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
    let changed = false;
    let shown = false;
    const target = phase === "step" ? 2 : 1;
    try {
      const result = await runPlanConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (path === "/__conformance/script") {
          mode = sent.planScenario;
          armed = false;
          reads = 0;
          changed = false;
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
        return { status: response.status, body: await response.json() };
      },
    });
    expect(result.failures).toEqual([]);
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

for (const target of [
  "confirmation run",
  "confirmation refuse",
  "step refuse",
] as const)
  for (const fault of [
    "403",
    "500",
    "503 then clean",
    "503 then After",
    "After then unreadable",
    "plan changed",
    "plan unreadable",
  ] as const)
    it(`handles ${fault} item inspection after refused ${target}`, async () => {
      const host = await createFixtureServer({ testMode: true });
      let mode = "";
      let armed = false;
      let reads = 0;
      let totalReads = 0;
      const step = target === "step refuse";
      const selected = target === "confirmation run" ? "run" : "refuse";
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
            if (!step && String(sent?.clientReplyId).startsWith("confirm-a-"))
              armed = false;
            if (
              mode === selected &&
              (step
                ? path === "/items/a" && method === "PATCH"
                : String(sent?.clientReplyId).startsWith("wrong-token-"))
            )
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
              if (
                fault === "503 then After" ||
                fault === "After then unreadable"
              )
                body.rows.a.title = "After";
            }
            return { status: response.status, body };
          },
          undefined,
          { protocol: "1.0" },
          createConformanceRun({ pollMs: 5, deadlineMs: 50 }),
        );
        const passes = ["403", "500", "503 then clean"].includes(fault);
        expect(result.failures).toEqual(passes ? [] : ["plan " + selected]);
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

for (const target of [
  "confirmation run",
  "confirmation refuse",
  "step",
] as const)
  for (const fault of [
    429,
    503,
    "plan changed",
    "item changed",
    "clean",
  ] as const)
    it(`isolates ${fault} plan evidence from item reads after refused ${target}`, async () => {
      const host = await createFixtureServer({ testMode: true });
      const selected = target === "confirmation run" ? "run" : "refuse";
      let mode = "";
      let armed = false;
      let inspected = 0;
      let planReads = 0;
      let pendingReadback = target === "step";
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
              pendingReadback = target === "step";
            }
            if (
              mode === selected &&
              (target === "step"
                ? path === "/items/a" && method === "PATCH"
                : String(sent?.clientReplyId).startsWith("confirm-b-"))
            )
              armed = true;
            if (target !== "step" && method === "PATCH") armed = false;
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
            ? ["plan " + selected]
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

it("keeps HTTP request calls sequential throughout a complete run", async () => {
  const host = await createFixtureServer({ testMode: true });
  const send = sameOriginRequest(host.url);
  let open = 0;
  let maximum = 0;
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      request: async (...args) => {
        open++;
        maximum = Math.max(maximum, open);
        try {
          return await send(...args);
        } finally {
          open--;
        }
      },
      stream: sameOriginStream(host.url),
      clientIdDeadlineMs: 100,
      clientIdPollMs: 5,
    });
    expect(result.failures).toEqual([]);
    expect(result.scenarios).toEqual(
      expect.arrayContaining(["optimistic replay", "plan run", "plan refuse"]),
    );
    expect(maximum).toBe(1);
    expect(open).toBe(0);
  } finally {
    await host.close();
  }
});

for (const stale of [1, 2, "forever"] as const)
  it(`waits for a confirmed plan after ${stale} stale reads`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let awaiting: unknown;
    let accepted = false;
    let reads = 0;
    let staleReads = 0;
    let reused = 0;
    try {
      const result = await runPlanSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const method = init?.method ?? "GET";
          if (path === "/__conformance/script") {
            awaiting = undefined;
            accepted = false;
            reads = 0;
          }
          if (String(sent?.clientReplyId).startsWith("confirm-b-")) reused++;
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          if (
            String(sent?.clientReplyId).startsWith("confirm-a-") &&
            response.status === 200
          )
            accepted = true;
          if (path === "/plans/plan-a" && method === "GET") {
            if (!accepted && body.state === "awaiting-confirmation")
              awaiting = structuredClone(body);
            if (
              accepted &&
              awaiting !== undefined &&
              (stale === "forever" || reads++ < stale)
            ) {
              staleReads++;
              return { status: 200, body: awaiting };
            }
          }
          return { status: response.status, body };
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ pollMs: 5, deadlineMs: 200 }),
      );
      expect(result.failures).toEqual(
        stale === "forever" ? ["plan run", "plan refuse"] : [],
      );
      expect(reused).toBe(stale === "forever" ? 0 : 2);
      if (stale === "forever") expect(staleReads).toBeGreaterThan(1);
      else expect(staleReads).toBe(stale * 2);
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
  const timer = setTimeout(() => controller.abort(), 1800);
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
        if (armed && path === "/items/a" && (init?.method ?? "GET") === "GET")
          return { status: 500, body: {} };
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
    expect(result.failures).toEqual([]);
    expect(result.skipped).toContain("plan refuse item");
    expect(controller.signal.aborted).toBe(false);
  } finally {
    clearTimeout(timer);
    await host.close();
  }
});

for (const stale of [1, 2, "forever"] as const)
  it(`waits for a final plan after ${stale} proposed reads`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const real = sameOriginRequest(host.url);
    const references: number[] = [];
    let armed = false;
    let reads = 0;
    try {
      const result = await runPlanSuite(
        async (path, init, options) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (sent?.planScenario) {
            armed = false;
            reads = 0;
          }
          if (String(sent?.clientReplyId).startsWith("no-token-"))
            references.push(reads);
          const answer = await real(path, init, options);
          if (sent?.kind === "plan.values") armed = true;
          if (sent?.kind === "confirm" && answer.status === 200) armed = false;
          const record = answer.body as { state?: string };
          if (
            armed &&
            path === "/plans/plan-a" &&
            record?.state === "awaiting-confirmation"
          ) {
            reads++;
            if (stale === "forever" || reads <= stale)
              record.state = "proposed";
          }
          return answer;
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({ deadlineMs: 60, pollMs: 5 }),
      );
      expect(result.failures).toEqual([]);
      expect(references).toHaveLength(2);
      for (const count of references)
        expect(count).toBeGreaterThan(stale === "forever" ? 1 : stale);
    } finally {
      await host.close();
    }
  });

for (const outcome of ["healthy", "reused-change", "abort"] as const)
  it(`renews confirmed plans without overlapping requests for ${outcome}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const real = sameOriginRequest(host.url);
    const controller = new AbortController();
    let confirmedAt = 0,
      lastBeat = 0,
      changed = false,
      open = 0,
      maximum = 0,
      beats = 0;
    const gaps: number[] = [];
    try {
      const result = await runPlanSuite(
        async (path, init, options) => {
          open++;
          maximum = Math.max(maximum, open);
          try {
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            if (sent?.planScenario) {
              confirmedAt = 0;
              lastBeat = 0;
              changed = false;
            }
            if (confirmedAt)
              await new Promise((resolve) => setTimeout(resolve, 12));
            const answer = await real(path, init, options);
            if (sent?.kind === "confirm" && answer.status === 200)
              confirmedAt = lastBeat = Date.now();
            if (confirmedAt && path === "/plans/plan-a/heartbeat") {
              gaps.push(Date.now() - lastBeat);
              lastBeat = Date.now();
              beats++;
              if (outcome === "abort") controller.abort();
            }
            if (
              confirmedAt &&
              String(sent?.clientReplyId).startsWith("confirm-b-") &&
              outcome === "reused-change"
            )
              changed = true;
            const record = answer.body as { state?: string };
            if (
              path === "/plans/plan-a" &&
              record?.state === "running" &&
              (changed || (confirmedAt && Date.now() - lastBeat > 110))
            )
              record.state = "needs-attention";
            return answer;
          } finally {
            open--;
          }
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({
          deadlineMs: 80,
          pollMs: 70,
          signal: controller.signal,
        }),
      );
      expect(maximum).toBe(1);
      expect(open).toBe(0);
      expect(beats).toBeGreaterThan(0);
      expect(gaps.every((gap) => gap <= 110)).toBe(true);
      if (outcome === "healthy") expect(result.failures).toEqual([]);
      else expect(result.failures).toContain("plan run");
      const ended = beats;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(beats).toBe(ended);
      if (outcome === "abort") expect(controller.signal.aborted).toBe(true);
    } finally {
      await host.close();
    }
  });

for (const reply of [500, "reject"] as const)
  it(`uses the runner heartbeat adapter semantics for ${reply}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const real = sameOriginRequest(host.url);
    let reused = false,
      step = false,
      beats = 0;
    const beforeReuse: number[] = [];
    try {
      const result = await runPlanSuite(
        async (path, init, options) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (sent?.planScenario) {
            reused = false;
            step = false;
            beats = 0;
          }
          if (String(sent?.clientReplyId).startsWith("confirm-b-")) {
            beforeReuse.push(beats);
            reused = true;
          }
          if (init?.method === "PATCH") step = true;
          if (path === "/plans/plan-a/heartbeat") {
            beats++;
            if (reply === "reject" && reused && !step)
              throw new Error("Heartbeat transport refused");
            if (reply === 500) return { status: 500, body: {} };
          }
          return real(path, init, options);
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({
          deadlineMs: reply === 500 ? 300 : 40,
          pollMs: 25,
        }),
      );
      expect(beforeReuse).toEqual([1, 1]);
      expect(result.failures).toEqual(
        reply === 500 ? [] : ["plan run", "plan refuse"],
      );
    } finally {
      await host.close();
    }
  });

for (const lag of [1, 3, "forever"] as const)
  for (const latency of [0, 25])
    it(`waits through ${lag} proposed reads after confirmation with ${latency} ms requests`, async () => {
      const host = await createFixtureServer({ testMode: true });
      const real = sameOriginRequest(host.url);
      let confirmed = false;
      let reads = 0;
      let before = 0;
      let injected = 0;
      const beforeReuse: number[] = [];
      try {
        const result = await runPlanSuite(
          async (path, init, options) => {
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            if (sent?.planScenario) {
              confirmed = false;
              reads = 0;
              before = 0;
            }
            if (String(sent?.clientReplyId).startsWith("confirm-b-"))
              beforeReuse.push(reads);
            if (latency)
              await new Promise((resolve) => setTimeout(resolve, latency));
            const answer = await real(path, init, options);
            if (sent?.kind === "confirm" && answer.status === 200)
              confirmed = true;
            const record = answer.body as { state?: string };
            if (path === "/plans/plan-a" && (init?.method ?? "GET") === "GET") {
              if (confirmed) reads++;
              if (
                !confirmed &&
                record?.state === "awaiting-confirmation" &&
                before++ === 0
              )
                record.state = "proposed";
              if (
                confirmed &&
                record?.state === "running" &&
                (lag === "forever" || reads <= lag)
              ) {
                record.state = "proposed";
                injected++;
              }
            }
            return answer;
          },
          undefined,
          { protocol: "1.0" },
          createConformanceRun({ deadlineMs: 200, pollMs: 5 }),
        );
        expect(result.failures).toEqual(
          lag === "forever" ? ["plan run", "plan refuse"] : [],
        );
        expect(beforeReuse).toHaveLength(2);
        for (const count of beforeReuse) {
          if (lag === "forever") expect(count).toBeGreaterThan(1);
          else expect(count).toBe(lag + 1);
        }
        if (lag !== "forever") expect(injected).toBe(lag * 2);
      } finally {
        await host.close();
      }
    });

for (const latency of [0, 60])
  it(`queues renewal behind a read longer than its interval with ${latency} ms requests`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const real = sameOriginRequest(host.url);
    const controller = new AbortController();
    let reused = false,
      step = false,
      delayed = false,
      open = 0,
      maximum = 0;
    let longReads = 0;
    let beatsDuringRead = 0;
    let afterStop = 0;
    let completed = false;
    try {
      const result = await runPlanSuite(
        async (path, init, options) => {
          if (controller.signal.aborted) afterStop++;
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (sent?.planScenario === "refuse") {
            controller.abort();
            return { status: 200, body: {} };
          }
          open++;
          maximum = Math.max(maximum, open);
          try {
            if (latency)
              await new Promise((resolve) => setTimeout(resolve, latency));
            if (String(sent?.clientReplyId).startsWith("confirm-b-"))
              reused = true;
            if (init?.method === "PATCH") step = true;
            if (path === "/plans/plan-a/heartbeat" && delayed)
              beatsDuringRead++;
            if (reused && !step && path === "/plans/plan-a" && !delayed) {
              delayed = true;
              longReads++;
              try {
                await new Promise((resolve) => setTimeout(resolve, 120));
              } finally {
                delayed = false;
              }
              reused = false;
            }
            const answer = await real(path, init, options);
            if (
              path === "/plans/undo-a" &&
              (answer.body as { state?: string })?.state === "completed"
            )
              completed = true;
            return answer;
          } finally {
            open--;
          }
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({
          deadlineMs: 50,
          pollMs: 5,
          signal: controller.signal,
        }),
      );
      expect(maximum).toBe(1);
      expect(beatsDuringRead).toBe(0);
      expect(longReads).toBe(1);
      expect(open).toBe(0);
      expect(completed).toBe(true);
      expect(controller.signal.aborted).toBe(true);
      expect(afterStop).toBe(0);
      expect(result.failures).toEqual(["plan refuse"]);
    } finally {
      await host.close();
    }
  });

it("preserves a pre-run renewal failure when later heartbeats recover", async () => {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  let reused = false,
    failed = false;
  let injected = 0,
    recovered = 0;
  try {
    const result = await runPlanSuite(
      async (path, init, options) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (sent?.planScenario) {
          reused = false;
          failed = false;
        }
        if (String(sent?.clientReplyId).startsWith("confirm-b-")) reused = true;
        if (path === "/plans/plan-a/heartbeat" && reused) {
          if (!failed) {
            failed = true;
            injected++;
            throw new Error("Pre-run renewal refused");
          }
          recovered++;
        }
        return real(path, init, options);
      },
      undefined,
      { protocol: "1.0" },
      createConformanceRun({ deadlineMs: 40, pollMs: 25 }),
    );
    expect(result.failures).toEqual(["plan run", "plan refuse"]);
    expect(injected).toBe(2);
    expect(recovered).toBe(0);
  } finally {
    await host.close();
  }
});

for (const [phase, earlier] of [
  ["before acceptance", "proposed"],
  ["after acceptance", "proposed"],
  ["after acceptance", "awaiting-confirmation"],
] as const)
  for (const observation of [
    "once",
    "persistent",
    "changed-state",
    "changed-outcomes",
  ] as const)
    it(`judges ${observation} ${earlier} evidence ${phase} against its reference`, async () => {
      const host = await createFixtureServer({ testMode: true });
      const real = sameOriginRequest(host.url);
      let armed = false;
      let reads = 0;
      const observed: number[] = [];
      try {
        const result = await runPlanSuite(
          async (path, init, options) => {
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            if (sent?.planScenario) {
              if (armed) observed.push(reads);
              armed = false;
              reads = 0;
            }
            if (
              String(sent?.clientReplyId).startsWith(
                phase === "before acceptance" ? "wrong-token-" : "confirm-b-",
              )
            )
              armed = true;
            if (
              (phase === "before acceptance" &&
                String(sent?.clientReplyId).startsWith("confirm-a-")) ||
              init?.method === "PATCH"
            ) {
              if (armed) observed.push(reads);
              armed = false;
            }
            const answer = await real(path, init, options);
            if (armed && path === "/plans/plan-a") {
              reads++;
              const record = answer.body as {
                state: string;
                outcomes: unknown[];
              };
              if (observation === "persistent" || reads === 1) {
                if (observation === "changed-state") record.state = "cancelled";
                else if (observation !== "changed-outcomes")
                  record.state = earlier;
                record.outcomes = [{ stepId: "older-step", status: 409 }];
              }
            }
            return answer;
          },
          undefined,
          { protocol: "1.0" },
          createConformanceRun({ deadlineMs: 60, pollMs: 5 }),
        );
        if (armed) observed.push(reads);
        expect(observed).toHaveLength(2);
        if (observation.startsWith("changed")) expect(observed).toEqual([1, 1]);
        else for (const count of observed) expect(count).toBeGreaterThan(1);
        expect(result.failures).toEqual(
          observation === "once" ? [] : ["plan run", "plan refuse"],
        );
      } finally {
        await host.close();
      }
    });

for (const phase of ["final", "confirmed"] as const)
  it(`ends an abort while the ${phase} reference is proposed`, async () => {
    const timers = vi.spyOn(globalThis, "setTimeout");
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    let clearedAtAbort = false;
    const controller = new AbortController();
    let final = false;
    let accepted = false;
    let pending = false;
    let afterAbort = 0;
    const trace: string[] = [];
    try {
      const result = runPlanSuite(
        async (path, init) => {
          if (controller.signal.aborted) afterAbort++;
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          trace.push(
            `${init?.method ?? "GET"} ${path}${sent?.kind ? " " + sent.kind : ""}`,
          );
          if (path === "/__conformance/session")
            return { status: 200, body: { headers: {} } };
          if (path === "/conversations")
            return { status: 200, body: { id: "chat" } };
          if (sent?.kind === "plan.values") final = true;
          if (sent?.kind === "confirm") {
            if (String(sent.clientReplyId).startsWith("confirm-a-")) {
              accepted = true;
              return { status: 200, body: {} };
            }
            return { status: 409, body: {} };
          }
          if (path === "/plans/plan-a") {
            const target = final && (phase === "final" || accepted);
            if (target) {
              pending = true;
              setTimeout(() => {
                controller.abort();
                const waits = timers.mock.calls.flatMap((args, index) =>
                  args[1] === 10
                    ? [
                        timers.mock.results[index]?.value as ReturnType<
                          typeof setTimeout
                        >,
                      ]
                    : [],
                );
                clearedAtAbort =
                  waits.length > 0 &&
                  waits.every((timer) =>
                    cleared.mock.calls.some(([id]) => id === timer),
                  );
              }, 0);
            }
            return {
              status: 200,
              body: {
                state: target || !final ? "proposed" : "awaiting-confirmation",
                plan: {
                  kind: "immediate",
                  stage: final ? "final" : "draft",
                  digest: "digest",
                },
                confirmation: { token: "token" },
                outcomes: [],
              },
            };
          }
          return { status: 200, body: {} };
        },
        undefined,
        { protocol: "1.0" },
        createConformanceRun({
          deadlineMs: 100,
          pollMs: 10,
          signal: controller.signal,
        }),
      );
      expect(await result).toEqual({
        passed: false,
        failures: ["plan run", "plan refuse"],
        scenarios: ["plan run", "plan refuse"],
        skipped: [],
      });
      expect(controller.signal.aborted).toBe(true);
      expect(pending).toBe(true);
      expect(afterAbort).toBe(0);
      expect(trace).toEqual([
        "POST /__conformance/session",
        "POST /__conformance/script",
        "POST /conversations",
        "GET /plans/plan-a",
        "GET /items/a",
        "POST /conversations/chat/replies plan.values",
        "GET /plans/plan-a",
        ...(phase === "confirmed"
          ? [
              "POST /conversations/chat/replies confirm",
              "POST /conversations/chat/replies confirm",
              "GET /plans/plan-a",
              "GET /plans/plan-a",
              "GET /items/a",
              "GET /items/a",
              "POST /conversations/chat/replies confirm",
              "GET /plans/plan-a",
            ]
          : []),
      ]);
      expect(timers.mock.calls.filter((args) => args[1] === 10)).toHaveLength(
        phase === "final" ? 1 : 3,
      );
      expect(clearedAtAbort).toBe(true);
    } finally {
      timers.mockRestore();
      cleared.mockRestore();
    }
  });

useFastConformance();
