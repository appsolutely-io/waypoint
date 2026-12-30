// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import type { PlanRecord } from "../../src/protocol/generated";
import { WaypointChat } from "../../src/react/index";
import { english } from "../../src/react/i18n";
import samples from "../protocol/samples.json";
import { config, deferred } from "../support/client";

const clients: WaypointClient[] = [];
afterEach(async () => {
  cleanup();
  for (const client of clients.splice(0)) client.dispose();
  await vi.dynamicImportSettled();
});
const alert = () => document.querySelector<HTMLElement>('main [role="alert"]')!;

it("shows one reload alongside a plan notice when the conversation becomes unavailable", async () => {
  const base = config();
  const read = vi.fn(base.transport.read);
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, read },
  });
  clients.push(client);
  await client.ready;
  client.report({ code: "refused", id: "active-plan" });
  render(<WaypointChat client={client} />);
  const reloadButtons = () =>
    within(alert()).getAllByRole("button", { name: english["chat.reload"] });
  expect(reloadButtons()).toHaveLength(1);

  read.mockRejectedValueOnce(new ConversationReadError("conversation-a", 404));
  await act(async () => {
    await client.refresh();
    client.report({ code: "refused", id: "active-plan" });
  });
  expect(alert().textContent).toContain(
    english["chat.conversationUnavailable"],
  );
  expect(alert().textContent).toContain(english["chat.planBusy"]);
  expect(reloadButtons()).toHaveLength(1);
});

it("shows the protected completion after a newer running read settles", async () => {
  const base = config();
  const offer = structuredClone(samples.PlanRecord) as PlanRecord;
  offer.state = "awaiting-confirmation";
  offer.recovery = {
    ...samples.RecoveryView,
    revision: offer.confirmation!.revision,
    phase: "initial-review",
  };
  delete offer.recovery.executionId;
  const running: PlanRecord = {
    ...offer,
    state: "running",
    recovery: { ...samples.RecoveryView },
  };
  delete running.confirmation;
  const completed: PlanRecord = {
    ...running,
    state: "completed",
    outcomes: [{ stepId: "step-a", attributed: true, status: 200 }],
    recovery: { ...samples.RecoveryView, revision: 5, phase: "completed" },
  };
  const result = deferred<PlanRecord>();
  const readingProof = deferred<void>();
  const read = vi
    .fn(async () => running)
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce(running)
    .mockImplementationOnce(() => {
      readingProof.resolve();
      return result.promise;
    });
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities: ["plans", "plan-recovery"],
      }),
      send: async (reply) => ({
        id: reply.clientReplyId,
        acceptance: samples.ExecutionAcceptance,
      }),
    },
    plans: {
      read,
      request: async () => {},
      heartbeat: async () => {},
      intent: async () => {
        throw new Error("Unexpected intent");
      },
    },
  });
  clients.push(client);
  await client.ready;
  client.setPlan(offer);
  const run = client.confirmPlan();
  await readingProof.promise;
  read.mockResolvedValueOnce({
    ...running,
    recovery: { ...samples.RecoveryView, revision: 4 },
  });
  await client.readPlan(running.id);
  const view = render(<WaypointChat client={client} />);
  const panel = within(view.getByRole("complementary"));
  expect(
    await panel.findByRole("heading", { name: /the plan is running now/i }),
  ).toBeDefined();
  await act(async () => {
    result.resolve(completed);
    await run;
  });
  expect(
    panel.queryByRole("heading", { name: "Completed" }),
    "panel after proof",
  ).not.toBeNull();
});

for (const [code, id, english, chinese] of [
  [
    "refused",
    "active-plan",
    "Your confirmation was accepted, but this window was still finishing work on another plan, so it didn't start the plan you confirmed. Check that plan's current state.",
    "确认已被接受，但当时此窗口还有另一项计划的工作尚未处理完，因此没有开始执行你确认的计划。请查看该计划目前的状态。",
  ],
  [
    "stopped",
    "plan-stopped-here",
    "Your confirmation was sent. This window didn't run the plan this time because it had already stopped work on it. Check its current state or ask for a new plan.",
    "确认已发送。此窗口此前已停止处理你确认的计划，因此这次没有执行该计划。请查看计划的当前状态，或请求新计划。",
  ],
] as const) {
  it.each([
    ["en", english, "Reload conversation", "Retry"],
    ["zh-Hans", chinese, "重新加载对话", "重试"],
  ] as const)(
    `${id} reloads the conversation and never resends (%s)`,
    async (locale, sentence, reload, retry) => {
      const base = config();
      const read = vi.fn(base.transport.read);
      const send = vi.fn(base.transport.send);
      const writes = vi.fn(async () => {});
      const plan = structuredClone(samples.PlanRecord) as PlanRecord;
      const readPlan = vi.fn(async () => plan);
      const client = createWaypointClient({
        ...base,
        transport: { ...base.transport, read, send },
        plans: { read: readPlan, request: writes, heartbeat: async () => {} },
      });
      clients.push(client);
      await client.ready;
      client.setPlan(plan);
      const selected = client.getSnapshot().plan;
      client.report({ code, id });
      render(<WaypointChat client={client} locale={locale} />);
      expect(alert().textContent).toContain(sentence);
      expect(within(alert()).queryByRole("button", { name: retry })).toBeNull();
      const conversation = client.getSnapshot().conversation!;
      read.mockClear();
      read.mockResolvedValueOnce({ ...conversation, title: "Updated" });
      await act(async () =>
        fireEvent.click(within(alert()).getByRole("button", { name: reload })),
      );
      expect(client.getSnapshot().conversation?.title).toBe("Updated");
      expect(alert().textContent).toContain(sentence);
      read.mockRejectedValueOnce(new Error("offline"));
      await act(async () =>
        fireEvent.click(within(alert()).getByRole("button", { name: reload })),
      );
      expect(client.getSnapshot().problem).toEqual({
        code: "unavailable",
        id: "conversation-read",
      });
      expect(alert().textContent).not.toContain(sentence);
      await act(async () =>
        fireEvent.click(within(alert()).getByRole("button", { name: retry })),
      );
      expect(client.getSnapshot().problem).toBeNull();
      expect(alert().textContent).toBe("");
      expect(read).toHaveBeenCalledTimes(3);
      expect(client.getSnapshot().plan).toBe(selected);
      expect(send).not.toHaveBeenCalled();
      expect(readPlan).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
    },
  );
}
