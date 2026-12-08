// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import {
  act,
  render,
  renderHook,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { usePlanView } from "../../src/hooks/index";
import { WaypointChat } from "../../src/react/index";
import { createWaypointClient } from "../../src/core/client";
import { config, createManualClock } from "../support/client";
import samples from "../protocol/samples.json";
import type { PlanRecord } from "../../src/protocol/generated";
it("a changed plan explains the refusal and offers fresh confirmation", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  client.setPlan(record);
  client.report({ code: "plan-changed", id: record.id });
  try {
    const view = render(<WaypointChat client={client} />);
    expect(view.getByRole("alert").textContent).toBe(
      "The plan changed; confirm again.",
    );
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-action="confirm"]'),
      ).not.toBeNull(),
    );
    const confirm = view.container.querySelector('[data-action="confirm"]')!;
    expect(confirm.getAttribute("aria-disabled")).toBeNull();
  } finally {
    cleanup();
    client.dispose();
  }
});

it("keeps rendered Confirm disabled after the client clock steps backwards", async () => {
  const manual = createManualClock(100);
  const base = config();
  const send = vi.fn(base.transport.send);
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: { ...base.transport, send },
  });
  try {
    await client.ready;
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    record.confirmation!.expiresAt = new Date(200).toISOString();
    client.setPlan(record);
    const rendered = render(<WaypointChat client={client} />);
    const confirm = () =>
      rendered.container.querySelector('[data-action="confirm"]')!;
    await waitFor(() => expect(confirm()).not.toBeNull());
    expect(confirm().getAttribute("aria-disabled")).toBeNull();
    await act(() => manual.advance(100));
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    await act(() => manual.advance(-150));
    rendered.rerender(<WaypointChat client={client} />);
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    expect(manual.pending()).toBe(0);
    expect(send).not.toHaveBeenCalled();
  } finally {
    cleanup();
    client.dispose();
  }
});

it.each([
  { wall: 300, injected: 100, available: true },
  { wall: 100, injected: 300, available: false },
  { wall: 100, injected: 200, available: false },
])(
  "confirmation availability follows injected time $injected instead of wall time $wall",
  async ({ wall, injected, available }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(wall);
    const manual = createManualClock(injected);
    const base = config();
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
    });
    try {
      await client.ready;
      const record = structuredClone(samples.PlanRecord) as PlanRecord;
      record.state = "awaiting-confirmation";
      record.confirmation!.expiresAt = new Date(200).toISOString();
      client.setPlan(record);
      const { result } = renderHook(() => usePlanView(client));
      const confirm = result.current.view!.actions.find(
        (entry) => entry.id === "confirm",
      );
      expect(confirm).toBeDefined();
      expect(confirm!.available).toBe(available);
      if (!available)
        expect(confirm!.reasonKey).toBe("chat.confirmation.expired");
    } finally {
      cleanup();
      client.dispose();
      vi.useRealTimers();
    }
  },
);
