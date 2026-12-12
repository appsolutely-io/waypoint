// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { WaypointChatProps } from "../../src/react/index";
import type { PlanRecord } from "../../src/protocol/generated";
import { config } from "../support/client";
import { presentationRecord, valuedItems } from "../support/plan-presentation";

const modules = {
  steps: {
    hold: undefined as Promise<void> | undefined,
    broken: false,
    fail: 0,
  },
  confirmation: {
    hold: undefined as Promise<void> | undefined,
    broken: false,
    fail: 0,
  },
};
const dispose: (() => void)[] = [];
beforeEach(() => {
  vi.resetModules();
  for (const state of Object.values(modules)) {
    state.hold = undefined;
    state.broken = false;
    state.fail = 0;
  }
  vi.doMock("../../src/react/blocks", async (original) => {
    await modules.steps.hold;
    if (modules.steps.fail-- > 0) throw new Error("Steps load failed");
    const actual = await original<typeof import("../../src/react/blocks")>();
    return {
      ...actual,
      PlanSteps: (props: Parameters<typeof actual.PlanSteps>[0]) => {
        if (modules.steps.broken) throw new Error("Steps renderer failed");
        return <actual.PlanSteps {...props} />;
      },
    };
  });
  vi.doMock("../../src/react/confirmation-view", async (original) => {
    await modules.confirmation.hold;
    if (modules.confirmation.fail-- > 0)
      throw new Error("Confirmation load failed");
    const actual =
      await original<typeof import("../../src/react/confirmation-view")>();
    return {
      ...actual,
      default: (props: Parameters<typeof actual.default>[0]) => {
        if (modules.confirmation.broken)
          throw new Error("Confirmation renderer failed");
        return <actual.default {...props} />;
      },
    };
  });
});
afterEach(() => {
  cleanup();
  dispose.splice(0).forEach((stop) => stop());
  vi.restoreAllMocks();
});
function hold(part: keyof typeof modules): () => void {
  let release!: () => void;
  modules[part].hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  return release;
}
async function open(
  record = presentationRecord([{ label: "Update documents" }]),
  props: Partial<WaypointChatProps> = {},
) {
  const { createWaypointClient } = await import("../../src/core/client");
  const { WaypointChat } = await import("../../src/react/index");
  let current = record;
  const client = createWaypointClient(
    config({
      plans: {
        read: async () => structuredClone(current),
        request: async () => {},
        heartbeat: async () => {},
      },
    }),
  );
  dispose.push(() => client.dispose());
  await client.ready;
  await client.readPlan(record.id);
  const confirm = vi.spyOn(client, "confirmPlan").mockResolvedValue();
  const view = render(<WaypointChat client={client} {...props} />);
  const deliver = async (next: PlanRecord) => {
    current = next;
    await act(async () => {
      await client.readPlan(next.id);
    });
  };
  const panel = () =>
    within(view.container.querySelector<HTMLElement>("[data-plan]")!);
  return { client, confirm, view, panel, deliver, WaypointChat };
}
const applyName = "Apply updates";

it.each(
  [
    [],
    [{ label: "Update documents" }],
    [valuedItems[0]!, { label: "Update summary" }],
  ].map((items) => ({ items })),
)(
  "keeps Apply inert until the current steps render: $items",
  async ({ items }) => {
    const release = hold("steps");
    const { panel, confirm } = await open(presentationRecord(items));
    const apply = await panel().findByRole(
      "button",
      { name: applyName },
      { timeout: 10000 },
    );
    expect(apply.getAttribute("aria-disabled")).toBe("true");
    const reason = document.getElementById(
      apply.getAttribute("aria-describedby")!,
    );
    expect(reason?.textContent).toMatch(/changes.*shown|values.*shown/i);
    fireEvent.click(apply);
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    await waitFor(() => expect(apply.getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(apply);
    expect(confirm).toHaveBeenCalledTimes(1);
  },
);
it.each(
  [valuedItems, [{ label: "Clear", before: "" }]].map((items) => ({ items })),
)(
  "allows a complete confirmation while steps load: $items",
  async ({ items }) => {
    const release = hold("steps");
    const { panel, confirm } = await open(presentationRecord(items));
    const apply = await panel().findByRole(
      "button",
      { name: applyName },
      { timeout: 10000 },
    );
    expect(apply.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(apply);
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
  },
);
it.each(["steps", "confirmation"] as const)(
  "contains a throwing %s renderer and recovers locally",
  async (part) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    modules[part].broken = true;
    const { panel, view, confirm } = await open();
    const retry = await panel().findByRole("button", {
      name: "Retry",
    });
    expect(view.container.querySelector("textarea")).toBeTruthy();
    expect(
      view.container.querySelector('[data-part="transcript"]'),
    ).toBeTruthy();
    if (part === "steps") {
      const apply = await panel().findByRole(
        "button",
        { name: applyName },
        { timeout: 10000 },
      );
      expect(apply.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(apply);
      expect(confirm).not.toHaveBeenCalled();
    } else
      expect(
        view.container.querySelectorAll('[data-part="stepRow"]'),
      ).toHaveLength(2);
    retry.focus();
    modules[part].broken = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(panel().queryByRole("button", { name: "Retry" })).toBeNull(),
    );
    expect(
      view.container
        .querySelector("[data-plan]")
        ?.contains(document.activeElement),
    ).toBe(true);
    await waitFor(() =>
      expect(
        panel()
          .getByRole("button", { name: applyName })
          .getAttribute("aria-disabled"),
      ).toBeNull(),
    );
  },
);
it("rechecks step visibility when a press happens in the same commit as a renderer failure", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { useLayoutEffect } = await import("react");
  let press = false;
  function Button({
    onPress,
    children,
    ...props
  }: import("../../src/react/ui").ButtonProps) {
    useLayoutEffect(() => {
      if (press && children === applyName) onPress?.();
    });
    return (
      <button {...props} onClick={onPress}>
        {children}
      </button>
    );
  }
  const { panel, view, client, confirm, WaypointChat } = await open(undefined, {
    primitives: { button: Button },
  });
  await panel().findByRole("button", { name: applyName }, { timeout: 10000 });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  press = true;
  modules.steps.broken = true;
  view.rerender(
    <WaypointChat client={client} primitives={{ button: Button }} />,
  );
  expect(confirm).not.toHaveBeenCalled();
});
it.each(["slot", "part"] as const)(
  "leaves value presentation to a host step %s",
  async (kind) => {
    const release = hold("steps");
    const own = () => <p>Host values</p>;
    const props =
      kind === "slot"
        ? { slots: { stepRow: own } }
        : { parts: { planNode: own } };
    const { panel, confirm } = await open(undefined, props);
    const apply = await panel().findByRole(
      "button",
      { name: applyName },
      { timeout: 10000 },
    );
    expect(apply.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(apply);
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
  },
);
it("does not require nonexistent values once empty steps render", async () => {
  const record = presentationRecord([{ label: "Update documents" }]);
  if (record.plan.kind === "immediate")
    record.plan.steps.forEach((step) => {
      step.fields = [];
      delete step.before;
      delete step.after;
    });
  const { panel } = await open(record);
  await waitFor(() =>
    expect(
      panel()
        .getByRole("button", { name: applyName })
        .getAttribute("aria-disabled"),
    ).toBeNull(),
  );
});
it("announces each consecutive replacement once and leaves unrelated renders silent", async () => {
  const { panel, deliver, view, client, WaypointChat } = await open();
  await panel().findByRole("button", { name: applyName }, { timeout: 10000 });
  const notices: string[] = [];
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        const text = node.textContent ?? "";
        if (text.includes("This plan changed")) notices.push(text);
      }
    }
  });
  observer.observe(view.container.querySelector("[data-confirmation]")!, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  for (let revision = 1; revision <= 3; revision++) {
    const next = presentationRecord([{ label: `Update ${revision}` }]);
    next.confirmation!.token = `new-confirmation-${revision}`;
    next.confirmation!.revision += revision;
    await deliver(next);
    await waitFor(() => expect(notices).toHaveLength(revision));
  }
  view.rerender(<WaypointChat client={client} colorScheme="dark" />);
  await act(async () => {});
  expect(notices).toHaveLength(3);
  observer.disconnect();
});
it.each(["plan", "conversation", "client", "unmount"] as const)(
  "ignores a confirmation load completing after a %s change",
  async (change) => {
    const release = hold("confirmation");
    const { view, client, deliver, WaypointChat } = await open();
    if (change === "plan") {
      const next = presentationRecord();
      next.state = "completed";
      await deliver(next);
    } else if (change === "conversation") {
      await act(async () => {
        await client.switchConversation("conversation-b");
      });
    } else if (change === "client") {
      const other = await open(presentationRecord());
      other.view.unmount();
      view.rerender(<WaypointChat client={other.client} />);
    } else view.unmount();
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(document.activeElement).toBe(outside);
    if (change !== "client")
      expect(view.container.querySelector("[data-confirmation]")).toBeNull();
    outside.remove();
  },
);

it.each(["steps", "confirmation"] as const)(
  "a pending %s Retry never hands focus to a replacement plan",
  async (part) => {
    modules[part].fail = 1;
    const { panel, view, client } = await open();
    const retry = await panel().findByRole("button", { name: "Retry" });
    const release = hold(part);
    retry.focus();
    fireEvent.click(retry);
    const other = presentationRecord();
    other.id = "other-plan";
    delete other.confirmation;
    act(() => client.setPlan(other));
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(
      view.container
        .querySelector("[data-plan]")
        ?.contains(document.activeElement),
    ).toBe(false);
  },
);
