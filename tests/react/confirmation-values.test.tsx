// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import {
  createWaypointClient,
  type TransportEvent,
} from "../../src/core/client";
import {
  WaypointChat,
  PlanDiagram,
  WaypointProvider,
} from "../../src/react/index";
import { antdPrimitives } from "../../src/skin-antd/index";
import type {
  ConfirmationRecord,
  PlanRecord,
} from "../../src/protocol/generated";
import { config } from "../support/client";
import { fresh, recordOf } from "../support/host-plans";
import {
  presentationLabels,
  presentationRecord,
  titles,
  valuedItems,
} from "../support/plan-presentation";

const clients = new Set<ReturnType<typeof createWaypointClient>>();
afterEach(() => {
  cleanup();
  for (const client of clients) client.dispose();
  clients.clear();
});
const cases: {
  name: string;
  items: ConfirmationRecord["items"];
  retained: boolean;
}[] = [
  { name: "labels only", items: [{ label: "Update entries" }], retained: true },
  { name: "all values", items: valuedItems, retained: false },
  {
    name: "mixed items",
    items: [valuedItems[0]!, { label: "Update summary" }],
    retained: true,
  },
  {
    name: "before only",
    items: valuedItems.map(({ label, before }) => ({ label, before })),
    retained: false,
  },
  {
    name: "after only",
    items: valuedItems.map(({ label, after }) => ({ label, after })),
    retained: false,
  },
  {
    name: "empty before",
    items: [{ label: "Clear heading", before: "" }],
    retained: false,
  },
  {
    name: "empty after",
    items: [{ label: "Clear heading", after: "" }],
    retained: false,
  },
  { name: "no items", items: [], retained: true },
];

async function open(
  trigger: "read" | "stream",
  record: PlanRecord,
  primitives?: typeof antdPrimitives,
) {
  let current = record;
  let listener!: (event: TransportEvent) => void;
  let sequence = 0;
  const read = vi.fn(async () => structuredClone(current));
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      subscribe: (_id, callback) => {
        listener = callback;
        return () => {};
      },
    },
    plans: { read, request: async () => {}, heartbeat: async () => {} },
  });
  clients.add(client);
  await client.ready;
  const view = render(
    <WaypointChat
      client={client}
      primitives={primitives}
      planLabels={presentationLabels}
    />,
  );
  const deliver = async (next: PlanRecord) => {
    current = next;
    const calls = read.mock.calls.length;
    await act(async () => {
      if (trigger === "read") await client.readPlan(next.id);
      else {
        if (next.plan.kind !== "immediate" || next.plan.stage !== "final")
          throw new Error("A final immediate plan is required");
        listener({
          type: "frame",
          frame: {
            protocol: "1.0",
            type: "plan.final",
            sequence: ++sequence,
            messageId: "reply-a",
            plan: next.plan,
          },
        });
      }
    });
    await waitFor(() => expect(read.mock.calls.length).toBe(calls + 1));
    await waitFor(() => expect(client.getSnapshot().plan).toEqual(next));
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await waitFor(() =>
      expect(
        view.container.querySelectorAll('[data-part="stepRow"]'),
      ).toHaveLength(2),
    );
  };
  await deliver(record);
  const panel = () => view.container.querySelector<HTMLElement>("[data-plan]")!;
  const steps = () => [
    ...panel().querySelectorAll<HTMLElement>('[data-part="stepRow"]'),
  ];
  return { client, view, deliver, panel, steps };
}

function expectSteps(rows: HTMLElement[], retained: boolean): void {
  rows.forEach((row, index) => {
    for (const value of titles[index]!) {
      if (retained) expect(row.textContent).toContain(value);
      else expect(row.textContent).not.toContain(value);
    }
  });
}

describe.each(["read", "stream"] as const)(
  "confirmation values through %s",
  (trigger) => {
    describe.each(["neutral", "antd"] as const)("%s controls", (skin) => {
      const primitives = skin === "antd" ? antdPrimitives : undefined;
      it.each(cases)("$name", async ({ items, retained }) => {
        const { panel, steps } = await open(
          trigger,
          presentationRecord(items),
          primitives,
        );
        await within(panel()).findByRole("button", { name: "Apply updates" });
        expectSteps(steps(), retained);
        const confirmation = panel().querySelector<HTMLElement>(
          "[data-confirmation]",
        )!;
        for (const item of items) {
          expect(confirmation.textContent).toContain(item.label);
          for (const value of [item.before, item.after])
            if (value !== undefined && value !== "")
              expect(confirmation.textContent).toContain(value);
        }
        if (items.some((item) => item.before === "" || item.after === "")) {
          expect(confirmation.querySelector("dd")?.textContent).toBe("");
        }
      });
      it("replaces the displayed confirmation in both directions", async () => {
        const record = presentationRecord();
        const { panel, steps, deliver } = await open(
          trigger,
          record,
          primitives,
        );
        await within(panel()).findByRole("button", { name: "Apply updates" });
        expectSteps(steps(), false);
        const labels = presentationRecord([
          { label: "Review the revised proposal" },
        ]);
        labels.confirmation!.token = "replacement-labels";
        labels.confirmation!.revision++;
        await deliver(labels);
        await within(panel()).findByText("Review the revised proposal");
        expectSteps(steps(), true);
        const values = presentationRecord();
        values.confirmation!.token = "replacement-values";
        values.confirmation!.revision += 2;
        await deliver(values);
        await waitFor(() =>
          expect(
            within(panel()).queryByText("Review the revised proposal"),
          ).toBeNull(),
        );
        expectSteps(steps(), false);
      });
      it("shows labels, values and execution facts without internal identifiers", async () => {
        const record = presentationRecord();
        record.state = "running";
        record.outcomes = [
          { stepId: "internal-step-0", status: 200, attributed: true },
          {
            stepId: "internal-step-1",
            status: 400,
            attributed: false,
            reason: "The document changed",
            retryable: false,
          },
        ];
        const { panel, steps } = await open(trigger, record, primitives);
        expectSteps(steps(), true);
        const [first, second] = steps();
        for (const [row, index] of [
          [first!, 1],
          [second!, 2],
        ] as const) {
          expect(within(row).getByText(`Document ${index}`).textContent).toBe(
            `Document ${index}`,
          );
          expect(within(row).getByText("Heading").tagName).toBe("DT");
        }
        for (const text of [
          "Low risk",
          "Undo restores the previous values",
          "Status: Done",
        ])
          expect(first!.textContent).toContain(text);
        for (const text of [
          "Sensitive",
          "Cannot be undone",
          "Verification required",
          "Status: Failed",
          "The document changed",
          "It cannot be tried again",
        ])
          expect(second!.textContent).toContain(text);
        for (const id of [
          record.id,
          record.confirmation!.token,
          "plan-digest",
          "internal-step",
          "internal-resource",
          "internal-operation",
          "internal-row",
          "internal-field",
          "request-a",
        ])
          expect(panel().textContent).not.toContain(id);
      });
    });
    it("keeps values without confirmation and uses neutral names without labels", async () => {
      const record = presentationRecord();
      delete record.confirmation;
      const { client, view, panel, steps } = await open(trigger, record);
      view.rerender(<WaypointChat client={client} />);
      await waitFor(() =>
        expect(steps()[0]!.textContent).toContain("Change 1"),
      );
      expectSteps(steps(), true);
      expect(steps()[0]!.textContent).toContain("Value 1");
      expect(panel().textContent).not.toContain("internal-");
      expect(
        within(panel()).queryByRole("button", { name: "Apply updates" }),
      ).toBeNull();
    });
    it("keeps values in a read-only initial review", async () => {
      const record = presentationRecord();
      const protectedRecord = recordOf(fresh());
      record.id = protectedRecord.id;
      record.recovery = {
        ...protectedRecord.recovery!,
        conversationId: "conversation-a",
      };
      record.confirmation = {
        ...record.confirmation!,
        planId: record.id,
        revision: record.recovery.revision,
      };
      const { panel, steps } = await open(trigger, record);
      await within(panel()).findByText(
        "Update the app to control this plan. Its recorded status is shown here.",
      );
      expectSteps(steps(), true);
      expect(
        within(panel()).queryByRole("button", { name: "Apply updates" }),
      ).toBeNull();
    });
  },
);

it("a standalone diagram keeps values unless its caller explicitly shows them elsewhere", async () => {
  const client = createWaypointClient(config());
  clients.add(client);
  await client.ready;
  const record = presentationRecord();
  const view = render(
    <WaypointProvider client={client}>
      <PlanDiagram record={record} />
    </WaypointProvider>,
  );
  await waitFor(() =>
    expect(view.container.textContent).toContain(titles[0][0]),
  );
  expect(view.container.textContent).toContain(titles[0][1]);
});
