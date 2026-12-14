// @vitest-environment jsdom
// The sentences for each problem load after the first render. A load that
// fails leaves the general sentence, and the next problem asks again.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PlanRecord } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { config, flush } from "../support/client";

const chunk = { asked: 0 };
const GENERAL = "The request could not be completed.";
const RETRYABLE = "Something went wrong for a moment. Try again.";
const unhandled = vi.fn();
// Each test starts as a fresh page does: no sentence loaded, none asked for.
const load = async (failures: number) => {
  vi.resetModules();
  chunk.asked = 0;
  vi.doMock("../../src/react/problem-messages", async (original) => {
    if (++chunk.asked <= failures)
      throw new Error("The problem sentences could not be loaded.");
    return await original();
  });
  return {
    ...(await import("../../src/react/index")),
    ...(await import("../../src/core/client")),
  };
};
beforeEach(() => {
  unhandled.mockClear();
  process.on("unhandledRejection", unhandled);
});
afterEach(() => {
  cleanup();
  process.off("unhandledRejection", unhandled);
});
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
const alert = () => document.querySelector('main [role="alert"]')!;

it("the next problem asks for the sentences again after a failed load", async () => {
  const { WaypointChat, createWaypointClient } = await load(2);
  const client = createWaypointClient(config());
  await client.ready;
  render(<WaypointChat client={client} />);
  await settle();
  expect(chunk.asked).toBe(1);
  expect(unhandled).not.toHaveBeenCalled();
  // A change that is not a problem asks for nothing.
  await act(() => client.setDraft("Hello"));
  await settle();
  expect(chunk.asked).toBe(1);
  act(() => client.report({ code: "retryable", id: "one" }));
  await settle();
  expect(chunk.asked).toBe(2);
  expect(alert().textContent).toContain(GENERAL);
  // Nor does a change while the problem stays.
  await act(() => client.setDraft("Hello again"));
  await settle();
  expect(chunk.asked).toBe(2);
  act(() => client.report({ code: "retryable", id: "two" }));
  await waitFor(() => expect(alert().textContent).toContain(RETRYABLE));
  expect(chunk.asked).toBe(3);
  // Loaded sentences are kept.
  act(() => client.report({ code: "retryable", id: "three" }));
  await settle();
  expect(chunk.asked).toBe(3);
  expect(unhandled).not.toHaveBeenCalled();
  client.dispose();
});

it("a message row that failed asks again without a conversation problem", async () => {
  const { WaypointChat, createWaypointClient } = await load(1);
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const at = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  const record = JSON.stringify({
    revision: 1,
    draft: "",
    pending: [
      {
        id: "row",
        content: "Not sent",
        failure: { code: "retryable", id: "row" },
        open: [],
        attachments: [],
      },
    ],
  });
  const client = createWaypointClient({
    ...config(),
    storage: {
      get: async (key: string) => {
        await held;
        return key === at ? record : null;
      },
      set: () => {},
      remove: () => {},
    },
  });
  render(<WaypointChat client={client} />);
  await settle();
  expect(chunk.asked).toBe(1);
  await act(async () => {
    release();
    await client.ready;
    await flush();
  });
  expect(client.getSnapshot().problem).toBeFalsy();
  await waitFor(() => expect(screen.getByText(RETRYABLE)).toBeTruthy());
  expect(chunk.asked).toBe(2);
  client.dispose();
});

for (const [locale, name] of [
  ["en", "Refresh"],
  ["zh-CN", "刷新"],
] as const)
  it(`Refresh has its name without the sentences (${locale})`, async () => {
    const { WaypointChat, createWaypointClient } = await load(Infinity);
    const client = createWaypointClient(config());
    await client.ready;
    render(<WaypointChat client={client} locale={locale} />);
    act(() => client.report({ code: "replaced", id: "one" }));
    await settle();
    const button = alert().querySelector("button")!;
    expect(button.textContent).toBe(name);
    client.dispose();
  });

it("a refused confirmation says the general sentence while its own is missing", async () => {
  const { WaypointChat, createWaypointClient } = await load(Infinity);
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "refused", id: "r", confirmation: { reason: "missing" } };
      },
    },
  });
  await client.ready;
  const plan = structuredClone(samples.PlanRecord) as PlanRecord;
  plan.state = "awaiting-confirmation";
  plan.confirmation = {
    ...(structuredClone(samples.ConfirmationRecord) as NonNullable<
      PlanRecord["confirmation"]
    >),
    expiresAt: new Date(base.platform.clock.now() + 600_000).toISOString(),
  };
  client.setPlan(plan);
  render(<WaypointChat client={client} />);
  const confirm = await waitFor(() => {
    const button = document.querySelector<HTMLElement>(
      '[data-confirmation] [data-action="confirm"]',
    );
    expect(button).not.toBeNull();
    return button!;
  });
  act(() => confirm.click());
  await waitFor(() =>
    expect(client.getSnapshot().confirmationRefusal).toBeTruthy(),
  );
  await settle();
  const statuses = [
    ...document.querySelectorAll('[data-confirmation] [role="status"]'),
  ].map((element) => element.textContent);
  expect(statuses).toContain(GENERAL);
  client.dispose();
});
