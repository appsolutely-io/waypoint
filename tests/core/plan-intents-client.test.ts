import { it, expect, describe, vi, afterEach } from "vitest";
import { protectedHost, until } from "../support/protected";
import { reorder } from "../support/reorder";
import { platform } from "../support/client";
import type { PlanRecord } from "../../src/protocol/generated";

const truth = (record: PlanRecord) =>
  Object.fromEntries(
    (record.recovery?.steps ?? []).map((step) => [step.stepId, step.truth]),
  );

describe("client delivery of terminal intents", () => {
  it("diagnoses a contained intent adapter rejection once and keeps editing available", async () => {
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = new Error("intent adapter");
    const h = await protectedHost();
    let client: Awaited<ReturnType<typeof h.open>> | undefined;
    try {
      client = await h.open({
        intent: async () => {
          throw original;
        },
      });
      await client.declinePlan();
      expect(diagnostics.mock.calls).toEqual([
        ["Waypoint plans.intent failed", original],
      ]);
      await client.setDraft("usable");
      expect(client.getSnapshot().draft).toBe("usable");
    } finally {
      client?.dispose();
      await h.close();
      diagnostics.mockRestore();
    }
  });
  it("a confirmed protected plan runs under its private acceptance to completion", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      await client.confirmPlan();
      const record = await h.read();
      expect(record.recovery?.phase).toBe("completed");
      expect(truth(record)).toEqual({ "step-a": "done", "step-b": "done" });
      // The private acceptance never reaches the public snapshot.
      expect(JSON.stringify(client.getSnapshot())).not.toContain("fence");
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("Stop while the acceptance response is held targets the generation and nothing runs", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      await h.control({
        operation: "hold",
        boundary: "confirm-response:plan-p",
      });
      const confirming = client.confirmPlan();
      await until(
        async () => (await h.read()).recovery?.phase === "forward-active",
      );
      client.stopPlan();
      await until(async () => (await h.read()).recovery?.phase === "readback");
      await h.control({
        operation: "release",
        boundary: "confirm-response:plan-p",
      });
      await confirming;
      const record = await h.read();
      expect(record.recovery?.winner).toEqual({ kind: "stop", cause: "user" });
      // The handoff was inhibited: the runner never started (no renewal)
      // and no step was ever admitted.
      expect(h.calls.some((call) => call.path.endsWith("/heartbeat"))).toBe(
        false,
      );
      expect(truth(record)).toEqual({
        "step-a": "not-done",
        "step-b": "not-done",
      });
      expect(
        h.calls.some((call) => call.path.startsWith("/protected-items")),
      ).toBe(false);
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("a Stop still on its way keeps the arriving acceptance from starting the run", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      await h.control({
        operation: "hold",
        boundary: "confirm-response:plan-p",
      });
      await h.control({ operation: "hold", boundary: "intent:plan-p" });
      const confirming = client.confirmPlan();
      await until(
        async () => (await h.read()).recovery?.phase === "forward-active",
      );
      // Stop is pressed; its intent is held before the host sees it.
      client.stopPlan();
      await h.control({
        operation: "release",
        boundary: "confirm-response:plan-p",
      });
      await confirming;
      // The execution is live on the host, but this window never runs it.
      expect((await h.read()).recovery?.phase).toBe("forward-active");
      expect(h.calls.some((call) => call.path.endsWith("/heartbeat"))).toBe(
        false,
      );
      expect(
        h.calls.some((call) => call.path.startsWith("/protected-items")),
      ).toBe(false);
      await h.control({ operation: "release", boundary: "intent:plan-p" });
      await until(async () => (await h.read()).recovery?.phase === "readback");
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("Stop before a held confirmation closes the generation and the confirmation is refused", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      await h.control({ operation: "hold", boundary: "confirm:plan-p" });
      const confirming = client.confirmPlan();
      client.stopPlan();
      await until(async () => (await h.read()).recovery?.phase === "cancelled");
      await h.control({ operation: "release", boundary: "confirm:plan-p" });
      await confirming;
      const record = await h.read();
      expect(record.recovery?.phase).toBe("cancelled");
      expect(record.recovery?.executionId).toBeUndefined();
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("Stop during a held step commit fences the execution; the step stays unknown, the next not done", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      await h.control({ operation: "hold", boundary: "commit:plan-p" });
      const running = client.confirmPlan();
      await until(
        async () =>
          (
            (await h.control({ operation: "admitted", stepId: "step-a" }))
              .body as { admitted: boolean }
          ).admitted,
      );
      client.setPlan(await h.read());
      client.stopPlan();
      await until(async () => (await h.read()).recovery?.phase === "readback");
      await h.control({ operation: "release", boundary: "commit:plan-p" });
      await running;
      const record = await h.read();
      expect(truth(record)).toEqual({
        "step-a": "unknown",
        "step-b": "not-done",
      });
      expect(record.recovery?.winner?.kind).toBe("stop");
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("an observer window stops another window's run without any acceptance of its own", async () => {
    const h = await protectedHost();
    try {
      const owner = await h.open();
      await h.control({ operation: "hold", boundary: "commit:plan-p" });
      const running = owner.confirmPlan();
      await until(
        async () =>
          (
            (await h.control({ operation: "admitted", stepId: "step-a" }))
              .body as { admitted: boolean }
          ).admitted,
      );
      const observer = await h.open();
      expect(observer.getSnapshot().plan?.recovery?.phase).toBe(
        "forward-active",
      );
      observer.stopPlan();
      await until(async () => (await h.read()).recovery?.phase === "readback");
      await h.control({ operation: "release", boundary: "commit:plan-p" });
      await running;
      expect(truth(await h.read())["step-b"]).toBe("not-done");
      owner.dispose();
      observer.dispose();
    } finally {
      await h.close();
    }
  });
  it("Stop on a completed plan resolves the settled target and changes no facts", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      await client.confirmPlan();
      client.setPlan(await h.read());
      const before = await h.read();
      client.stopPlan();
      await until(async () => (await h.read()).recovery?.winner !== undefined);
      const after = await h.read();
      expect(after.recovery?.phase).toBe("completed");
      expect(truth(after)).toEqual(truth(before));
      expect(h.calls.filter((call) => call.path.endsWith("/stop"))).toEqual([]);
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("a step failure submits the automatic Stop with its cause before reading every step", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open({
        request: async () => {
          throw new Error("refused");
        },
      });
      await client.confirmPlan();
      const record = await h.read();
      expect(record.recovery?.winner).toEqual({
        kind: "stop",
        cause: "step-failed",
      });
      expect(client.getSnapshot().plan?.recovery?.phase).toBe("readback");
      client.dispose();
    } finally {
      await h.close();
    }
  });
  for (const failure of ["step-up", "shape"] as const)
    it(`an accepted ${failure} exception submits Stop before factual read-back`, async () => {
      const h = await protectedHost();
      let client: Awaited<ReturnType<typeof h.open>> | undefined;
      try {
        let writes = 0;
        let stopping = false;
        const events: string[] = [];
        client = await h.open({
          read: async (id) => {
            const record = await h.read(id);
            if (stopping) events.push("read-back");
            if (
              record.recovery?.phase === "forward-active" &&
              record.plan.kind === "immediate" &&
              record.plan.stage === "final"
            ) {
              if (failure === "step-up") {
                record.plan.steps[0]!.stepUp = true;
                record.plan.stepUpCount = 1;
              } else record.plan.steps[0]!.request = undefined;
            }
            return record;
          },
          stepUp: async () => {
            throw new Error("adapter rejected");
          },
          request: async () => {
            writes++;
          },
          intent: async (request) => {
            stopping = true;
            events.push(`stop:${request.cause}`);
            return (
              await h.post(`/plans/${request.planId}/safety-control`, request)
            ).body as never;
          },
        });
        await client.confirmPlan();
        const record = await h.read();
        expect(record.recovery?.winner).toEqual({
          kind: "stop",
          cause: failure === "step-up" ? "step-up-failed" : "plan-changed",
        });
        expect(events[0]).toBe(`stop:${record.recovery!.winner!.cause}`);
        expect(events.slice(1)).toContain("read-back");
        expect(client.getSnapshot().plan?.recovery?.phase).toBe("readback");
        expect(truth(record)).toEqual({
          "step-a": "not-done",
          "step-b": "not-done",
        });
        await client.confirmPlan();
        expect(writes).toBe(0);
        expect(
          h.calls.filter((call) => call.path.endsWith("/safety-control")),
        ).toHaveLength(1);
        expect(h.calls.some((call) => /\/(stop|undo)$/.test(call.path))).toBe(
          false,
        );
      } finally {
        client?.dispose();
        await h.close();
      }
    });
  it("Decline is an initial Cancel on the intent route, never a normal reply", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      await client.declinePlan();
      const record = await h.read();
      expect(record.recovery?.phase).toBe("cancelled");
      expect(record.recovery?.winner?.kind).toBe("cancel-initial");
      expect(
        h.calls.some(
          (call) =>
            call.path.endsWith("/replies") && call.body?.includes("decline"),
        ),
      ).toBe(false);
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("Stop on each seeded left phase keeps the Leave winner", async () => {
    for (const phase of ["left-known", "left-unconfirmed", "left-reopened"]) {
      const h = await protectedHost();
      try {
        await h.control({ operation: "seed-left", phase });
        const client = await h.open();
        client.stopPlan();
        await until(async () => (await h.read()).recovery!.slots.stop > 0);
        const record = await h.read();
        expect(record.recovery?.phase).toBe(phase);
        expect(record.recovery?.winner?.kind).toBe("leave");
        client.dispose();
      } finally {
        await h.close();
      }
    }
  });
});

describe("acceptance handoff", () => {
  it("a confirmation acknowledged without a private acceptance starts no protected run", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open({}, { stripAcceptance: true });
      await client.confirmPlan();
      expect((await h.read()).recovery?.phase).toBe("forward-active");
      expect(client.getSnapshot().problem).toMatchObject({ code: "in-doubt" });
      expect(
        h.calls.some((call) => call.path.startsWith("/protected-items")),
      ).toBe(false);
      client.dispose();
    } finally {
      await h.close();
    }
  });
});

describe("the intent chunk", () => {
  afterEach(() => {
    vi.doUnmock("../../src/core/intent");
    vi.resetModules();
  });
  it("a failed load reports a fixed retryable problem, keeps the local Stop and sends no intent", async () => {
    const h = await protectedHost();
    try {
      vi.resetModules();
      vi.doMock("../../src/core/intent", () => {
        throw new Error("chunk unavailable");
      });
      const { createWaypointClient } = await import("../../src/core/client");
      const { createSseTransport } = await import("../../src/core/transports");
      const { platform } = await import("../support/client");
      let intents = 0;
      const client = createWaypointClient({
        accountId: "account-a",
        conversationId: h.conversation,
        platform,
        transport: createSseTransport(h.request, { subscribe: () => () => {} }),
        plans: {
          read: () => h.read(),
          heartbeat: async () => {},
          request: async () => {},
          intent: async () => {
            intents++;
            throw new Error("unexpected");
          },
        },
      });
      await client.ready;
      client.setPlan(await h.read());
      client.stopPlan();
      await until(() => client.getSnapshot().problem?.id === "intent-load");
      expect(client.getSnapshot().problem).toEqual({
        code: "retryable",
        id: "intent-load",
      });
      expect(intents).toBe(0);
      // The local Stop holds: confirmation is refused locally.
      await client.confirmPlan();
      expect((await h.read()).recovery?.phase).toBe("initial-review");
      client.dispose();
    } finally {
      await h.close();
    }
  });
});

describe("legacy plans", () => {
  it("a plan without a recovery record stops locally and sends no intent", async () => {
    const h = await protectedHost();
    try {
      let intents = 0;
      const client = await h.open({
        intent: async () => {
          intents++;
          throw new Error("unexpected");
        },
      });
      client.setPlan({
        protocol: "1.0",
        id: "plan-legacy",
        state: "awaiting-confirmation",
        outcomes: [],
        plan: (await h.read()).plan,
      });
      client.stopPlan();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(intents).toBe(0);
      await client.declinePlan();
      expect(client.getSnapshot().problem?.id).toBe("plan-decline");
      client.dispose();
    } finally {
      await h.close();
    }
  });
});

describe("the recovery record gate", () => {
  it("adopts higher revisions, ignores lower and identical ones, and refuses conflicting or foreign records", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      const current = client.getSnapshot().plan!;
      const at = (
        change: Partial<NonNullable<PlanRecord["recovery"]>>,
        extra: Partial<PlanRecord> = {},
      ) => ({
        ...structuredClone(current),
        ...extra,
        recovery: { ...current.recovery!, ...change },
      });
      // Equal revision, same bytes: no-op.
      client.setPlan(structuredClone(current));
      expect(client.getSnapshot().problem).toBeNull();
      // Lower revision: ignored.
      client.setPlan(
        at({ revision: current.recovery!.revision - 1, phase: "cancelled" }),
      );
      expect(client.getSnapshot().plan?.recovery?.phase).toBe("initial-review");
      expect(client.getSnapshot().problem).toBeNull();
      // Equal revision, different record: peer error, stored kept.
      client.setPlan(at({ phase: "cancelled" }));
      expect(client.getSnapshot().problem).toEqual({
        code: "invalid-plan",
        id: "plan-p",
      });
      expect(client.getSnapshot().plan?.recovery?.phase).toBe("initial-review");
      // Another conversation or generation: peer error. (A phase or
      // profile this client lacks is shown read-only instead.)
      for (const change of [
        { revision: 99, conversationId: "other" },
        { revision: 99, generation: "other" },
      ]) {
        client.report({ code: "refused", id: "reset" });
        client.setPlan(at(change));
        expect(client.getSnapshot().problem, JSON.stringify(change)).toEqual({
          code: "invalid-plan",
          id: "plan-p",
        });
        expect(client.getSnapshot().plan?.recovery?.revision).toBe(
          current.recovery!.revision,
        );
      }
      // Higher revision: adopted.
      client.setPlan(
        at({ revision: current.recovery!.revision + 1, phase: "cancelled" }),
      );
      expect(client.getSnapshot().plan?.recovery?.phase).toBe("cancelled");
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("an equal-revision record whose keys arrive in another order is kept as first received; a step body in another byte order is a peer error", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      const shown = client.getSnapshot().plan!;
      const first = structuredClone(shown);
      first.recovery!.revision = shown.recovery!.revision + 1;
      (
        first.plan as { steps: { request: { body: string } }[] }
      ).steps[0]!.request.body = '{"a":1,"b":2}';
      client.setPlan(first);
      expect(client.getSnapshot().problem).toBeNull();
      const reordered = reorder(first);
      expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(first));
      client.setPlan(reordered);
      expect(client.getSnapshot().problem).toBeNull();
      expect(JSON.stringify(client.getSnapshot().plan)).toBe(
        JSON.stringify(first),
      );
      const changed = structuredClone(first);
      (
        changed.plan as { steps: { request: { body: string } }[] }
      ).steps[0]!.request.body = '{"b":2,"a":1}';
      client.setPlan(changed);
      expect(client.getSnapshot().problem).toEqual({
        code: "invalid-plan",
        id: "plan-p",
      });
      expect(JSON.stringify(client.getSnapshot().plan)).toBe(
        JSON.stringify(first),
      );
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("a recovery record without the negotiated capability is shown read-only", async () => {
    const h = await protectedHost();
    try {
      // No intent port: plan recovery is not offered, so not negotiated.
      const client = await h.open({ intent: undefined });
      expect(client.getSnapshot().plan?.id).toBe("plan-p");
      expect(client.getSnapshot().problem).toBeNull();
      client.dispose();
    } finally {
      await h.close();
    }
  });
});

describe("the safety-control route", () => {
  it("needs authentication and CSRF but not an agreement, and refuses a foreign target with nothing changed", async () => {
    const h = await protectedHost();
    try {
      const record = await h.read();
      const intent = {
        kind: "stop",
        planId: "plan-p",
        target: { type: "generation", id: record.recovery!.generation },
        capturedRound: record.recovery!.round,
        expectedSlotVersion: 0,
        correlation: "route-1",
        cause: "user",
      };
      const raw = await fetch(`${h.host.url}/plans/plan-p/safety-control`, {
        method: "POST",
        body: JSON.stringify(intent),
      });
      expect(raw.status).toBe(401);
      const foreign = await h.post("/plans/plan-p/safety-control", {
        ...intent,
        target: { type: "execution", id: "other.e1" },
      });
      expect((foreign.body as { result: string }).result).toBe(
        "invalid-target",
      );
      expect((await h.read()).recovery?.revision).toBe(
        record.recovery!.revision,
      );
      const expired = await h.request("/plans/plan-p/safety-control", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Waypoint-Agreement": "gone",
        },
        body: JSON.stringify(intent),
      });
      expect((expired.body as { result: string }).result).toBe("applied");
      expect((await h.post("/plans/plan-p/stop", {})).status).toBe(409);
    } finally {
      await h.close();
    }
  });
  it("two intents arriving together are serialized: one winner, the other resolved against it", async () => {
    const h = await protectedHost();
    try {
      const client = await h.open();
      await client.confirmPlan();
      const record = await h.read();
      const base = {
        planId: "plan-p",
        target: { type: "generation", id: record.recovery!.generation },
        capturedRound: record.recovery!.round,
        expectedSlotVersion: 0,
        cause: "user",
      };
      const [stop, cancel] = await Promise.all([
        h.post("/plans/plan-p/safety-control", {
          ...base,
          kind: "stop",
          correlation: "s",
        }),
        h.post("/plans/plan-p/safety-control", {
          ...base,
          kind: "cancel-initial",
          correlation: "c",
        }),
      ]);
      const results = [stop.body, cancel.body] as { result: string }[];
      expect(results.filter((r) => r.result === "applied")).toHaveLength(1);
      expect((await h.read()).recovery?.winner).toBeDefined();
      client.dispose();
    } finally {
      await h.close();
    }
  });
});

describe("sign-in retry during a successful read", () => {
  const subscriber = "Waypoint subscribe failed";
  const intentFailed = "Waypoint plans.intent failed";
  it("keeps a successful read loaded when its subscriber throws during the authenticated intent retry", async () => {
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await protectedHost();
    let client: Awaited<ReturnType<typeof h.open>> | undefined;
    try {
      let intents = 0;
      let first = true;
      const refused = Object.assign(new Error("401"), { status: 401 });
      client = await h.open({
        intent: async (intent) => {
          intents++;
          if (first) {
            first = false;
            throw refused;
          }
          return (
            await h.post(`/plans/${intent.planId}/safety-control`, intent)
          ).body as never;
        },
      });
      await client.declinePlan();
      expect(
        client.getSnapshot().intentOverlays["plan-p"]?.lastProblem?.cause,
      ).toBe("sign-in");
      expect(intents).toBe(1);
      const original = new Error("read retry subscriber");
      const off = client.subscribe(() => {
        off();
        throw original;
      });
      const result = await client.refresh();
      expect(result).toMatchObject({ kind: "loaded" });
      expect(client.getSnapshot().problem?.id).not.toBe("conversation-read");
      await until(() => intents === 2);
      await until(
        () => client!.getSnapshot().intentOverlays["plan-p"] === undefined,
      );
      expect(diagnostics.mock.calls).toEqual([
        [intentFailed, refused],
        [subscriber, original],
      ]);
    } finally {
      client?.dispose();
      await h.close();
      diagnostics.mockRestore();
    }
  });

  it("still delivers the other waiting intent when a subscriber throws during the retry", async () => {
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await protectedHost();
    let client: Awaited<ReturnType<typeof h.open>> | undefined;
    try {
      await h.post("/__conformance/protected", {
        operation: "create",
        planId: "plan-q",
        rows: ["a"],
        conversationId: h.conversation,
      });
      const calls: Record<string, number> = {};
      const seen = new Set<string>();
      const refused: Record<string, Error> = {};
      client = await h.open({
        intent: async (intent) => {
          calls[intent.planId] = (calls[intent.planId] ?? 0) + 1;
          if (!seen.has(intent.planId)) {
            seen.add(intent.planId);
            refused[intent.planId] = Object.assign(
              new Error(`401 ${intent.planId}`),
              { status: 401 },
            );
            throw refused[intent.planId];
          }
          return (
            await h.post(`/plans/${intent.planId}/safety-control`, intent)
          ).body as never;
        },
      });
      await client.declinePlan();
      client.setPlan(await h.read("plan-q"));
      client.stopPlan();
      await until(
        () =>
          client!.getSnapshot().intentOverlays["plan-q"]?.lastProblem?.cause ===
          "sign-in",
      );
      const original = new Error("two intents subscriber");
      const off = client.subscribe(() => {
        off();
        throw original;
      });
      const result = await client.refresh();
      expect(result).toMatchObject({ kind: "loaded" });
      expect(client.getSnapshot().problem?.id).not.toBe("conversation-read");
      await until(
        () =>
          calls["plan-p"] === 2 &&
          calls["plan-q"] === 2 &&
          client!.getSnapshot().intentOverlays["plan-p"] === undefined &&
          client!.getSnapshot().intentOverlays["plan-q"] === undefined,
      );
      expect(diagnostics.mock.calls).toEqual([
        [intentFailed, refused["plan-p"]],
        [intentFailed, refused["plan-q"]],
        [subscriber, original],
      ]);
    } finally {
      client?.dispose();
      await h.close();
      diagnostics.mockRestore();
    }
  });

  it("keeps a successful read loaded when the retried intent adapter throws synchronously", async () => {
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await protectedHost();
    let client: Awaited<ReturnType<typeof h.open>> | undefined;
    try {
      await h.post("/__conformance/protected", {
        operation: "create",
        planId: "plan-q",
        rows: ["a"],
        conversationId: h.conversation,
      });
      const calls: Record<string, number> = {};
      const seen = new Set<string>();
      const refused: Record<string, Error> = {};
      const sync = new Error("synchronous intent adapter");
      client = await h.open({
        intent: (intent) => {
          calls[intent.planId] = (calls[intent.planId] ?? 0) + 1;
          if (!seen.has(intent.planId)) {
            seen.add(intent.planId);
            refused[intent.planId] = Object.assign(
              new Error(`401 ${intent.planId}`),
              { status: 401 },
            );
            return Promise.reject(refused[intent.planId]);
          }
          if (intent.planId === "plan-p") throw sync;
          return h
            .post(`/plans/${intent.planId}/safety-control`, intent)
            .then((reply) => reply.body as never);
        },
      });
      await client.declinePlan();
      client.setPlan(await h.read("plan-q"));
      client.stopPlan();
      await until(
        () =>
          client!.getSnapshot().intentOverlays["plan-q"]?.lastProblem?.cause ===
          "sign-in",
      );
      // A press that joins plan-p's retry while it is being sent is a waiter
      // on that attempt.
      let waiter: Promise<void> | undefined;
      const watch = client.subscribe(() => {
        if (
          waiter ||
          client!.getSnapshot().intentOverlays["plan-p"]?.delivery !== "sending"
        )
          return;
        watch();
        waiter = client!.declinePlan();
      });
      const result = await client.refresh();
      expect(result).toMatchObject({ kind: "loaded" });
      expect(client.getSnapshot().problem?.id).not.toBe("conversation-read");
      // The throw ends that attempt at once, as a rejection with no status
      // does: no sending overlay is left behind and its waiter is settled.
      await until(
        () =>
          client!.getSnapshot().intentOverlays["plan-p"]?.delivery !==
          "sending",
        1000,
      );
      expect(waiter).toBeDefined();
      expect(
        await Promise.race([
          waiter!.then(() => "settled"),
          new Promise((resolve) => setTimeout(() => resolve("pending"), 1000)),
        ]),
      ).toBe("settled");
      await until(
        () =>
          calls["plan-q"] === 2 &&
          client!.getSnapshot().intentOverlays["plan-q"] === undefined,
      );
      expect(calls["plan-p"]).toBe(2);
      expect(diagnostics.mock.calls).toEqual([
        [intentFailed, refused["plan-p"]],
        [intentFailed, refused["plan-q"]],
        [intentFailed, sync],
      ]);
    } finally {
      client?.dispose();
      await h.close();
      diagnostics.mockRestore();
    }
  });

  for (const callback of ["clock.now", "online"] as const)
    it(`keeps a successful read loaded when platform.${callback} throws as the intent retry starts`, async () => {
      const diagnostics = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const h = await protectedHost();
      let client: Awaited<ReturnType<typeof h.open>> | undefined;
      const limit = Error.stackTraceLimit;
      try {
        let intents = 0;
        let first = true;
        const refused = Object.assign(new Error("401"), { status: 401 });
        client = await h.open({
          intent: async (intent) => {
            intents++;
            if (first) {
              first = false;
              throw refused;
            }
            return (
              await h.post(`/plans/${intent.planId}/safety-control`, intent)
            ).body as never;
          },
        });
        await client.declinePlan();
        expect(
          client.getSnapshot().intentOverlays["plan-p"]?.lastProblem?.cause,
        ).toBe("sign-in");
        const failure = new Error(`platform ${callback}`);
        // Only the read's own retry of waiting intents fails: the platform
        // callback is armed for calls made from the machine's
        // `authenticated` entry.
        Error.stackTraceLimit = 80;
        const real =
          callback === "online" ? platform.online : platform.clock.now;
        const throwing = () => {
          if (/authenticated/.test(new Error().stack ?? "")) throw failure;
          return real();
        };
        const spy =
          callback === "online"
            ? vi.spyOn(platform, "online").mockImplementation(throwing as never)
            : vi
                .spyOn(platform.clock, "now")
                .mockImplementation(throwing as never);
        const result = await client.refresh();
        spy.mockRestore();
        expect(result).toMatchObject({ kind: "loaded" });
        expect(client.getSnapshot().problem?.id).not.toBe("conversation-read");
        expect(
          diagnostics.mock.calls.filter(
            (call) => call[0] === `Waypoint platform.${callback} failed`,
          ),
        ).toEqual([[`Waypoint platform.${callback} failed`, failure]]);
        // The retry did not start and was not used up: the intent still waits
        // for sign-in, and the next successful read retries it.
        expect(intents).toBe(1);
        expect(
          client.getSnapshot().intentOverlays["plan-p"]?.lastProblem?.cause,
        ).toBe("sign-in");
        await client.refresh();
        await until(() => intents === 2);
        await until(
          () => client!.getSnapshot().intentOverlays["plan-p"] === undefined,
        );
      } finally {
        Error.stackTraceLimit = limit;
        client?.dispose();
        await h.close();
        diagnostics.mockRestore();
      }
    });

  for (const callback of ["clock.now", "online"] as const)
    it(`keeps a successful read loaded when platform.${callback} throws only on a later call of the retry`, async () => {
      const diagnostics = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const h = await protectedHost();
      let client: Awaited<ReturnType<typeof h.open>> | undefined;
      const limit = Error.stackTraceLimit;
      try {
        let intents = 0;
        let first = true;
        const refused = Object.assign(new Error("401"), { status: 401 });
        client = await h.open({
          intent: async (intent) => {
            intents++;
            if (first) {
              first = false;
              throw refused;
            }
            return (
              await h.post(`/plans/${intent.planId}/safety-control`, intent)
            ).body as never;
          },
        });
        await client.declinePlan();
        const failure = new Error(`platform ${callback}`);
        // The retry's own readings fail after the pre-check passed; the
        // client's publication readings are not the retry's and stay real.
        Error.stackTraceLimit = 80;
        const real =
          callback === "online" ? platform.online : platform.clock.now;
        const reading = () => {
          const stack = new Error().stack ?? "";
          if (/at attempt \(/.test(stack) && !/update/.test(stack))
            throw failure;
          return real();
        };
        const spy =
          callback === "online"
            ? vi.spyOn(platform, "online").mockImplementation(reading as never)
            : vi
                .spyOn(platform.clock, "now")
                .mockImplementation(reading as never);
        const result = await client.refresh();
        spy.mockRestore();
        expect(result).toMatchObject({ kind: "loaded" });
        expect(client.getSnapshot().problem?.id).not.toBe("conversation-read");
        // The retry used the readings it took first: it was sent and settled.
        await until(() => intents === 2);
        await until(
          () => client!.getSnapshot().intentOverlays["plan-p"] === undefined,
        );
        expect(
          diagnostics.mock.calls.filter(
            (call) => call[0] === `Waypoint platform.${callback} failed`,
          ),
        ).toEqual([]);
      } finally {
        Error.stackTraceLimit = limit;
        client?.dispose();
        await h.close();
        diagnostics.mockRestore();
      }
    });

  it("completes a nested client call when its subscriber throws during retry", async () => {
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await protectedHost();
    let client: Awaited<ReturnType<typeof h.open>> | undefined;
    try {
      let first = true;
      const refused = Object.assign(new Error("401"), { status: 401 });
      client = await h.open({
        intent: async (intent) => {
          if (first) {
            first = false;
            throw refused;
          }
          return (
            await h.post(`/plans/${intent.planId}/safety-control`, intent)
          ).body as never;
        },
      });
      await client.declinePlan();
      const nestedFailure = new Error("nested call subscriber");
      let nested: Promise<unknown> | undefined;
      let armed = false;
      const sending = () =>
        client!.getSnapshot().intentOverlays["plan-p"]?.delivery === "sending";
      const caller = client.subscribe(() => {
        if (nested || !sending()) return;
        caller();
        // A user's own call made from inside a subscriber; the second
        // subscriber fails only for the publication this call makes.
        armed = true;
        try {
          nested = client!.setDraft("nested").then(
            () => "resolved",
            (error: unknown) => error,
          );
        } finally {
          armed = false;
        }
      });
      client.subscribe(() => {
        if (armed) throw nestedFailure;
      });
      const result = await client.refresh();
      expect(result).toMatchObject({ kind: "loaded" });
      expect(client.getSnapshot().problem?.id).not.toBe("conversation-read");
      expect(await nested).toBe("resolved");
      expect(client.getSnapshot().draft).toBe("nested");
      await until(
        () => client!.getSnapshot().intentOverlays["plan-p"] === undefined,
      );
    } finally {
      client?.dispose();
      await h.close();
      diagnostics.mockRestore();
    }
  });

  it("a subscriber error does not fail the user's own press", async () => {
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await protectedHost();
    let client: Awaited<ReturnType<typeof h.open>> | undefined;
    try {
      client = await h.open();
      await until(() => {
        const review = client!.keepChangesReview();
        return !("disabled" in review) || review.disabled !== "loading";
      });
      const original = new Error("press subscriber");
      const off = client.subscribe(() => {
        off();
        throw original;
      });
      await expect(client.declinePlan()).resolves.toBeUndefined();
      expect(diagnostics.mock.calls).toEqual([[subscriber, original]]);
      await client.setDraft("usable");
      expect(client.getSnapshot().draft).toBe("usable");
    } finally {
      client?.dispose();
      await h.close();
      diagnostics.mockRestore();
    }
  });
});
