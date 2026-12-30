// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import {
  act,
  render,
  renderHook,
  cleanup,
  waitFor,
  within,
} from "@testing-library/react";
import { usePlanView } from "../../src/hooks/index";
import { WaypointChat } from "../../src/react/index";
import { createWaypointClient } from "../../src/core/client";
import { config, createManualClock } from "../support/client";
import samples from "../protocol/samples.json";
import type { PlanRecord } from "../../src/protocol/generated";

it.each([
  [
    "en",
    "A step request for a plan failed, and this window stopped that run. The step may have taken effect, even if the plan shows it as failed or shows no result.",
  ],
  [
    "zh-Hans",
    "某项计划的一个步骤请求失败，此窗口已停止那次执行。即使计划显示该步骤失败或没有显示结果，该步骤仍可能已生效。",
  ],
] as const)(
  "renders the warning without a recovery button (%s)",
  async (locale, sentence) => {
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    delete record.confirmation;
    const client = createWaypointClient(
      config({
        plans: {
          read: async () => record,
          heartbeat: async () => {},
          request: async () => {
            throw new Error("step request failed");
          },
        },
      }),
    );
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await client.ready;
      await client.runPlan(record.id, samples.PlanRecord.plan.digest);
      const view = render(<WaypointChat client={client} locale={locale} />);
      const alert = view.container.querySelector<HTMLElement>(
        'main [role="alert"]',
      )!;
      expect(alert.textContent).toBe(sentence);
      expect(within(alert).queryByRole("button")).toBeNull();
      const problemText = vi.fn(
        (
          problem: NonNullable<
            ReturnType<typeof client.getSnapshot>["problem"]
          >,
        ) =>
          problem.code === "needs-attention" && problem.id === "plan-read"
            ? { text: sentence }
            : undefined,
      );
      view.rerender(
        <WaypointChat
          client={client}
          locale={locale}
          problemText={problemText}
        />,
      );
      expect(problemText).toHaveBeenCalledWith(
        { code: "needs-attention", id: "plan-read" },
        { answeredElsewhere: false },
      );
      expect(alert.textContent).toBe(sentence);
      expect(within(alert).queryByRole("button")).toBeNull();
    } finally {
      cleanup();
      client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["unavailable", "rate-limited"] as const)(
  "still renders Retry for a failed plan read (%s)",
  async (code) => {
    const client = createWaypointClient(
      config({
        plans: {
          read: async () => {
            if (code === "rate-limited") throw { code, retryAfter: 5 };
            throw new Error("plan read failed");
          },
          heartbeat: async () => {},
          request: async () => {},
        },
      }),
    );
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await client.ready;
      await client.readPlan("plan-a");
      expect(client.getSnapshot().problem).toMatchObject({
        code,
        id: "plan-read",
      });
      const view = render(<WaypointChat client={client} />);
      const alert = view.container.querySelector<HTMLElement>(
        'main [role="alert"]',
      )!;
      expect(within(alert).getByRole("button", { name: "Retry" })).toBeTruthy();
    } finally {
      cleanup();
      client.dispose();
      diagnostics.mockRestore();
    }
  },
);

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
