import { it, expect } from "vitest";
import {
  answers,
  buildIntent,
  type CapturedIntent,
} from "../../src/core/intent";
import type { PlanIntentReply } from "../../src/protocol/generated";
import schema from "../../src/protocol/schema.json";

const captured: CapturedIntent = {
  kind: "stop",
  planId: "plan-a",
  target: { type: "execution", id: "plan-a.e1" },
  capturedRound: 2,
  expectedSlotVersion: 1,
  correlation: "c-1",
};
const reply = (overrides: Partial<PlanIntentReply> = {}): PlanIntentReply => ({
  planId: "plan-a",
  kind: "stop",
  capturedRound: 2,
  correlation: "c-1",
  effectiveRound: 2,
  slotVersion: 2,
  result: "applied",
  keys: ["stopped"],
  phase: "readback",
  ...overrides,
});
it("builds the request from what was captured, with its cause", () => {
  expect(buildIntent(captured, "step-failed")).toEqual({
    ...captured,
    cause: "step-failed",
  });
});
it("accepts only a reply that answers this exact request", () => {
  const request = buildIntent(captured, "user");
  expect(answers(reply(), request)).toBe(true);
  for (const wrong of [
    { planId: "other" },
    { kind: "cancel-initial" as const },
    { correlation: "c-2" },
    { capturedRound: 1 },
    { result: "invented" as never },
    { keys: [1] as never },
  ])
    expect(answers(reply(wrong), request), JSON.stringify(wrong)).toBe(false);
  expect(answers(null, request)).toBe(false);
});

const invalidDetails: Record<string, unknown>[] = [
  { effectiveRound: undefined },
  ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "2", null, NaN, Infinity].flatMap(
    (value) => [{ effectiveRound: value }, { slotVersion: value }],
  ),
  { phase: "future-phase" },
  { keys: [""] },
  { keys: ["x".repeat(65)] },
  { keys: new Array<string>(1) },
  { resolvedTarget: "" },
  { requestedTargetApplied: "true" },
  { safetyApplied: 1 },
  { dispositionApplied: null },
  { forwardClosed: "false" },
  { count: -1 },
  { requestKey: "invented" },
  { replacement: { type: "unknown", id: "execution-a" } },
  { replacement: { type: "execution" } },
  { replacement: { type: "execution", id: "a", extra: true } },
  { winner: { kind: "stop" } },
  { winner: { kind: "stop", cause: "invented" } },
  { savedDisposition: { phase: "left-unconfirmed" } },
  { savedDisposition: { phase: "completed", count: 0 } },
  { savedDisposition: { phase: "left-known", count: 0.5 } },
  { finalHistory: {} },
  {
    finalHistory: {
      winner: { kind: "keep", cause: "user" },
      keptFact: { keepEffect: "unknown", actorCause: "user", round: 1 },
    },
  },
  { extra: "unrecognized" },
];
for (const result of schema.$defs.PlanIntentReply.properties.result.enum) {
  it(`validates the full schema shape of a ${result} reply`, () => {
    const request = buildIntent(captured, "user");
    expect(answers({ ...reply(), result }, request)).toBe(true);
    for (const invalid of invalidDetails)
      expect(
        answers({ ...reply(), result, ...invalid }, request),
        JSON.stringify({ result, invalid }),
      ).toBe(false);
  });
}
it("accepts a complete reply including nested disposition and final facts", () => {
  const full: PlanIntentReply = reply({
    effectiveRound: Number.MAX_SAFE_INTEGER,
    slotVersion: 0,
    resolvedTarget: "execution-a",
    requestedTargetApplied: false,
    replacement: { type: "execution", id: "execution-b" },
    winner: { kind: "leave", cause: "user" },
    safetyApplied: true,
    dispositionApplied: false,
    forwardClosed: true,
    count: 2,
    requestKey: "requestAlreadyStopped",
    savedDisposition: { phase: "left-unconfirmed", count: 2 },
    finalHistory: {
      winner: { kind: "keep", cause: "user" },
      keptFact: {
        keepEffect: "forward-closed",
        actorCause: "user",
        round: 2,
      },
      relation: "leaveCoveredByKeep",
      requestedTargetApplied: false,
      contradictedAfterSeal: ["step-a"],
    },
  });
  const request = buildIntent(captured, "user");
  expect(answers(full, request)).toBe(true);
  for (const invalid of [
    { relation: "invented" },
    { requestedTargetApplied: 1 },
    { contradictedAfterSeal: [1] },
    { contradictedAfterSeal: Array.from({ length: 257 }, () => "step-a") },
    {
      keptFact: { keepEffect: "forward-closed", actorCause: "user", round: -1 },
    },
  ])
    expect(
      answers(
        { ...full, finalHistory: { ...full.finalHistory, ...invalid } },
        request,
      ),
      JSON.stringify(invalid),
    ).toBe(false);
});
