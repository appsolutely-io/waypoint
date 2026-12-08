import { describe, expect, it } from "vitest";
import { adoptedEntry, gateDecision } from "../../src/core/plan-gate";
import type { PlanRecord } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { reorder } from "../support/reorder";

const record = (body: string) => {
  const plan = structuredClone(samples.PlanRecord) as PlanRecord;
  (
    plan.plan as { steps: { request: { body: string } }[] }
  ).steps[0]!.request.body = body;
  // The gate reads only the generation, revision and conversation.
  plan.recovery = {
    profile: "plan-recovery-v1",
    phase: "initial-review",
    generation: "g1",
    revision: 3,
    conversationId: "c",
  } as unknown as PlanRecord["recovery"];
  return plan;
};

describe("the protected plan gate compares an equal revision by content", () => {
  it("GATE-1 an equal-revision record with its keys in another order is ignored and the first-received bytes stay; a step body in another byte order is an error", () => {
    const first = record('{"a":1,"b":2}');
    const entry = adoptedEntry(first);
    const firstBytes = JSON.stringify(first);
    expect(entry.bytes).toBe(firstBytes);
    const reordered = reorder(first);
    expect(JSON.stringify(reordered)).not.toBe(firstBytes);
    expect(gateDecision(reordered, entry, "c")).toBe("ignore");
    expect(entry.bytes).toBe(firstBytes);
    expect(JSON.stringify(entry.record)).toBe(firstBytes);
    expect(gateDecision(record('{"b":2,"a":1}'), entry, "c")).toBe("error");
  });
});
