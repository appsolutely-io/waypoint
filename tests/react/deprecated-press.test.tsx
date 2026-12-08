// @vitest-environment jsdom
// A press of an action id no plan view offers any more: a one-time
// development warning, and nothing sent. Every test imports React, the hook
// and the client afresh, so React is one instance and nothing has been
// reported yet, whatever an earlier test did.
import { afterEach, expect, it, vi } from "vitest";
import type { WaypointClient } from "../../src/core/client";
import { config } from "../support/client";
import { recordOf, stoppedReadback } from "../support/host-plans";

let client: WaypointClient | undefined;
let cleanup: (() => void) | undefined;

afterEach(() => {
  client?.dispose();
  client = undefined;
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function fresh(withPlan: boolean) {
  vi.resetModules();
  const testing = await import("@testing-library/react");
  const { usePlanView } = await import("../../src/react/recovery");
  const { createWaypointClient } = await import("../../src/core/client");
  cleanup = testing.cleanup;
  // The record's conversation, on a host that serves protected recovery, so
  // a readback plan has a view.
  const base = config({ conversationId: "c" });
  const created = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities: [
          "plans",
          "flows",
          "widgets",
          "plan-recovery",
          "plan-leave",
          "plan-keep",
        ],
      }),
    },
  });
  client = created;
  await created.ready;
  if (withPlan) created.setPlan(recordOf(stoppedReadback()));
  const calls = [
    vi.spyOn(created, "checkIntentStatus"),
    vi.spyOn(created, "leavePlan"),
    vi.spyOn(created, "keepChanges"),
    vi.spyOn(created, "stopPlan"),
  ];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { result } = testing.renderHook(() => usePlanView(created));
  return { act: testing.act, result, calls, warn };
}

const warning = (id: string) =>
  new RegExp(`^waypoint: usePlanView\\(\\)\\.press\\("${id}"\\) is deprecated`);

it("CK-AD1 a deprecated press warns once in development and does nothing", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const { act, result, calls, warn } = await fresh(true);
  const pending = result.current.view?.pending;
  expect(result.current.view).not.toBeNull();
  act(() => {
    result.current.press("undoSelected");
    result.current.press("undoSelected");
    result.current.press("continue");
  });
  expect(warn).toHaveBeenCalledTimes(2);
  expect(warn.mock.calls[0]![0]).toMatch(warning("undoSelected"));
  expect(warn.mock.calls[1]![0]).toMatch(warning("continue"));
  for (const call of calls) expect(call).not.toHaveBeenCalled();
  expect(result.current.view?.pending).toEqual(pending);
  expect(result.current.sheet).toBeNull();
});

it("CK-AD1b a deprecated press warns even with no plan", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const { act, result, calls, warn } = await fresh(false);
  act(() => result.current.press("continue"));
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toMatch(warning("continue"));
  for (const call of calls) expect(call).not.toHaveBeenCalled();
});

it("CK-AD2 a deprecated press is silent in production", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const { act, result, calls, warn } = await fresh(true);
  act(() => result.current.press("continue"));
  expect(warn).not.toHaveBeenCalled();
  for (const call of calls) expect(call).not.toHaveBeenCalled();
});
