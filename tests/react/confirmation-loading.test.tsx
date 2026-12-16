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
import type { ButtonProps, WaypointChatProps } from "../../src/react/index";
import type { PlanRecord } from "../../src/protocol/generated";
import { config } from "../support/client";
import {
  presentationRecord,
  valuedItems,
  titles,
} from "../support/plan-presentation";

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
const queryTestTimeout = 30000;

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
    try {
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
      await waitFor(() =>
        expect(apply.getAttribute("aria-disabled")).toBeNull(),
      );
      fireEvent.click(apply);
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
    }
  },
  queryTestTimeout,
);
it.each(
  [valuedItems, [{ label: "Clear", before: "" }]].map((items) => ({ items })),
)(
  "allows a complete confirmation while steps load: $items",
  async ({ items }) => {
    const release = hold("steps");
    try {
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
    } finally {
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
    }
  },
  queryTestTimeout,
);
it.each(["steps", "confirmation"] as const)(
  "contains a throwing %s renderer and recovers locally",
  async (part) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    modules[part].broken = true;
    const { panel, view, confirm } = await open();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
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
      await waitFor(() =>
        expect(
          view.container.querySelectorAll('[data-part="stepRow"]'),
        ).toHaveLength(2),
      );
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
  queryTestTimeout,
);
it(
  "rechecks step visibility when a press happens in the same commit as a renderer failure",
  async () => {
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
    const { panel, view, client, confirm, WaypointChat } = await open(
      undefined,
      {
        primitives: { button: Button },
      },
    );
    const apply = await panel().findByRole(
      "button",
      { name: applyName },
      { timeout: 10000 },
    );
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await waitFor(() => expect(apply.getAttribute("aria-disabled")).toBeNull());
    press = true;
    modules.steps.broken = true;
    view.rerender(
      <WaypointChat client={client} primitives={{ button: Button }} />,
    );
    expect(confirm).not.toHaveBeenCalled();
  },
  queryTestTimeout,
);
it.each(["slot", "part"] as const)(
  "leaves value presentation to a host step %s",
  async (kind) => {
    const release = hold("steps");
    try {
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
    } finally {
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
    }
  },
  queryTestTimeout,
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
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await waitFor(() =>
    expect(
      panel()
        .getByRole("button", { name: applyName })
        .getAttribute("aria-disabled"),
    ).toBeNull(),
  );
});
it(
  "announces each consecutive replacement once and leaves unrelated renders silent",
  async () => {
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
  },
  queryTestTimeout,
);
it.each(["plan", "conversation", "atomic", "client", "unmount"] as const)(
  "a held Retry does not apply to the confirmation that replaces it after a %s change",
  async (change) => {
    modules.confirmation.fail = 1;
    const { view, client, panel, WaypointChat } = await open();
    const subscriptions = new Set<() => void>();
    let held = false;
    const subscribe = client.subscribe;
    vi.spyOn(client, "subscribe").mockImplementation((listener) => {
      subscriptions.add(listener);
      const off = subscribe(() => {
        if (!held) listener();
      });
      return () => {
        subscriptions.delete(listener);
        off();
      };
    });
    view.rerender(<WaypointChat client={client} colorScheme="dark" />);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const retry = await panel().findByRole("button", { name: "Retry" });
    const release = hold("confirmation");
    try {
      retry.focus();
      fireEvent.click(retry);
      expect(document.activeElement).toBe(retry);
      const next = presentationRecord();
      next.confirmation!.token = "replacement-owner";
      next.confirmation!.heading = "Replacement owner changes";
      if (change === "plan") {
        next.id = "replacement-plan";
        next.confirmation!.planId = next.id;
        act(() => client.setPlan(next));
      } else if (change === "conversation") {
        next.confirmation!.conversationId = "conversation-b";
        // Publish the new view together so retirement cannot rely on an intermediate empty plan.
        held = true;
        await act(async () => {
          await client.switchConversation("conversation-b");
          client.setPlan(next);
          held = false;
          subscriptions.forEach((listener) => listener());
        });
      } else if (change === "atomic") {
        act(() => {
          held = true;
          client.setPlan(next);
          const snapshot = client.getSnapshot();
          vi.spyOn(client, "getSnapshot").mockReturnValue({
            ...snapshot,
            pendingRestoration: {
              ids: snapshot.pendingRestoration?.ids ?? [],
              visit: (snapshot.pendingRestoration?.visit ?? 0) + 1,
            },
          });
          held = false;
          subscriptions.forEach((listener) => listener());
        });
        expect(retry.isConnected).toBe(true);
        expect(document.activeElement).toBe(retry);
      } else if (change === "client") {
        const { createWaypointClient } = await import("../../src/core/client");
        const replacement = createWaypointClient(config());
        dispose.push(() => replacement.dispose());
        await replacement.ready;
        replacement.setPlan(next);
        view.rerender(<WaypointChat client={replacement} />);
      } else {
        expect(subscriptions.size).toBeGreaterThan(0);
        view.unmount();
        expect(subscriptions.size).toBe(0);
      }
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
      if (change === "unmount")
        expect(view.container.childNodes).toHaveLength(0);
      else {
        await panel().findByText("Replacement owner changes");
        expect(
          view.container.querySelector("[data-confirmation]")?.textContent,
        ).not.toContain("Update documents");
      }
      expect(
        view.container
          .querySelector("[data-plan]")
          ?.contains(document.activeElement) ?? false,
      ).toBe(change === "atomic");
    } finally {
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
    }
  },
);

it("a shared chunk Retry preserves focus in another current plan", async () => {
  modules.confirmation.fail = 1;
  const first = await open();
  const firstRetry = await first
    .panel()
    .findByRole("button", { name: "Retry" });
  const second = await open();
  const secondRetry = await second
    .panel()
    .findByRole("button", { name: "Retry" });
  firstRetry.focus();
  expect(document.activeElement).toBe(firstRetry);
  await act(async () => {
    fireEvent.click(secondRetry);
    await vi.dynamicImportSettled();
  });
  expect(firstRetry.isConnected).toBe(false);
  expect(
    first.view.container
      .querySelector("[data-plan]")
      ?.contains(document.activeElement),
  ).toBe(true);
});

it("a retained confirmation Retry stays usable when only the restoration stamp changes", async () => {
  modules.confirmation.fail = 1;
  const { defaults } = await import("../../src/react/ui");
  let captured: (() => void) | undefined;
  function HostButton(props: ButtonProps) {
    if (props.children === "Retry") captured = props.onPress;
    return <defaults.button {...props} />;
  }
  const primitives = { button: HostButton };
  const { view, client, panel, WaypointChat } = await open(undefined, {
    primitives,
  });
  const retry = await panel().findByRole("button", { name: "Retry" });
  const retired = captured!;
  expect(retired).toBeTypeOf("function");
  retry.focus();
  const snapshot = client.getSnapshot();
  vi.spyOn(client, "getSnapshot").mockReturnValue({
    ...snapshot,
    pendingRestoration: {
      ids: snapshot.pendingRestoration?.ids ?? [],
      visit: (snapshot.pendingRestoration?.visit ?? 0) + 1,
    },
  });
  view.rerender(<WaypointChat client={client} primitives={primitives} />);
  expect(panel().getByRole("button", { name: "Retry" })).toBe(retry);
  expect(document.activeElement).toBe(retry);
  const release = hold("confirmation");
  try {
    act(() => retired());
    expect(retry.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
  } finally {
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
  }
});

it.each(["steps", "confirmation"] as const)(
  "a pending %s Retry never hands focus to a replacement plan",
  async (part) => {
    modules[part].fail = 1;
    const { panel, view, client } = await open();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const retry = await panel().findByRole("button", { name: "Retry" });
    const release = hold(part);
    try {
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
      await waitFor(() =>
        expect(
          view.container.querySelectorAll('[data-part="stepRow"]'),
        ).toHaveLength(2),
      );
      expect(
        view.container
          .querySelector("[data-plan]")
          ?.contains(document.activeElement),
      ).toBe(false);
    } finally {
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
    }
  },
);

it.each(["loading", "failed", "threw"] as const)(
  "keeps step values while a complete confirmation is %s",
  async (state) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const release = state === "loading" ? hold("confirmation") : () => {};
    modules.confirmation.fail = state === "failed" ? 1 : 0;
    modules.confirmation.broken = state === "threw";
    try {
      const { view, panel } = await open(presentationRecord());
      if (state !== "loading")
        await act(async () => {
          await vi.dynamicImportSettled();
        });
      await waitFor(() =>
        expect(
          view.container.querySelectorAll('[data-part="stepRow"]'),
        ).toHaveLength(2),
      );
      if (state !== "loading")
        await panel().findByRole("button", { name: "Retry" });
      const steps = view.container.querySelector("[data-plan-values]")!;
      for (const pair of titles)
        for (const value of pair) expect(steps.textContent).toContain(value);
      expect(view.container.querySelector("[data-confirmation]")).toBeNull();
    } finally {
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
    }
  },
);
it("a complete confirmation arriving and failing keeps the focused step link", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const release = hold("confirmation");
  try {
    const { view, panel, client, WaypointChat } =
      await open(presentationRecord());
    const link = await panel().findAllByRole("link");
    link[0]!.focus();
    expect(
      view.container.querySelector("[data-plan-values]")!.textContent,
    ).toContain(titles[0][0]);
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(document.activeElement).toBe(link[0]);
    expect(
      view.container.querySelector("[data-plan-values]")!.textContent,
    ).not.toContain(titles[0][0]);
    modules.confirmation.broken = true;
    view.rerender(<WaypointChat client={client} />);
    await panel().findByRole("button", { name: "Retry" });
    await waitFor(() =>
      expect(
        view.container.querySelector("[data-plan-values]")!.textContent,
      ).toContain(titles[0][0]),
    );
    expect(document.activeElement).toBe(link[0]);
  } finally {
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
  }
});
it("replacing an announced confirmation retains the focused Refresh node", async () => {
  const { panel, deliver } = await open(presentationRecord());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await panel().findByRole("button", { name: applyName });
  const next = presentationRecord();
  next.confirmation!.token = "replacement-first";
  await deliver(next);
  const refresh = await panel().findByRole("button", { name: "Refresh" });
  refresh.focus();
  next.confirmation!.token = "replacement-second";
  await deliver(next);
  expect(panel().getByRole("button", { name: "Refresh" })).toBe(refresh);
  expect(document.activeElement).toBe(refresh);
});
it.each(["loading", "failed", "shown"] as const)(
  "a client replacement retires a %s confirmation without carrying readiness or focus",
  async (state) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const release = state === "loading" ? hold("confirmation") : () => {};
    modules.confirmation.fail = state === "failed" ? 1 : 0;
    let observer: MutationObserver | undefined;
    try {
      const earlier = presentationRecord();
      earlier.confirmation!.heading = "Earlier changes";
      const { panel, view, confirm, WaypointChat } = await open(earlier);
      await waitFor(() =>
        expect(
          view.container.querySelectorAll('[data-part="stepRow"]'),
        ).toHaveLength(2),
      );
      if (state !== "loading")
        await act(async () => {
          await vi.dynamicImportSettled();
        });
      const oldControl =
        state === "loading"
          ? view.container.querySelector<HTMLElement>(
              '[data-part="confirmation"] [tabindex="-1"]',
            )!
          : state === "failed"
            ? panel().getByRole("button", { name: "Retry" })
            : panel().getByRole("button", { name: applyName });
      if (state === "shown")
        expect(oldControl.getAttribute("aria-disabled")).toBeNull();
      act(() => oldControl.focus());
      expect(document.activeElement).toBe(oldControl);
      const { createWaypointClient } = await import("../../src/core/client");
      const replacement = createWaypointClient(config());
      dispose.push(() => replacement.dispose());
      await replacement.ready;
      const currentConfirm = vi
        .spyOn(replacement, "confirmPlan")
        .mockResolvedValue();
      const said: string[] = [];
      observer = new MutationObserver(() => {
        for (const status of view.container.querySelectorAll(
          "[data-confirmation] [role=status]",
        ))
          if (status.textContent) said.push(status.textContent);
      });
      observer.observe(view.container, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      view.rerender(<WaypointChat client={replacement} />);
      expect(view.container.querySelector("[data-plan]")).toBeNull();
      const composer = within(view.container).getByRole("textbox", {
        name: "Message",
      });
      expect(composer.matches(":disabled")).toBe(false);
      expect(document.activeElement === composer).toBe(true);
      expect(oldControl.isConnected).toBe(false);
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
      expect(view.container.querySelector("[data-confirmation]")).toBeNull();
      modules.steps.broken = true;
      const current = presentationRecord([{ label: "Current item" }]);
      current.confirmation!.heading = "Current changes";
      current.confirmation!.token = "current-token";
      act(() => replacement.setPlan(current));
      if (state === "failed") {
        const confirmation = within(
          view.container.querySelector<HTMLElement>(
            '[data-part="confirmation"]',
          )!,
        );
        fireEvent.click(confirmation.getByRole("button", { name: "Retry" }));
      }
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      const apply = await panel().findByRole("button", { name: applyName });
      expect(apply.getAttribute("aria-disabled")).toBe("true");
      expect(view.container.querySelector("[data-plan-values]")).toBeNull();
      expect(panel().getByText("Current changes")).toBeTruthy();
      expect(view.container.textContent).not.toContain("Earlier changes");
      expect(document.activeElement === composer).toBe(true);
      fireEvent.click(apply);
      expect(currentConfirm).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
      expect(said).toEqual([]);
    } finally {
      observer?.disconnect();
      await act(async () => {
        release();
        await vi.dynamicImportSettled();
      });
    }
  },
  queryTestTimeout,
);

it(
  "direct client replacement retires a failed renderer with the same plan and token",
  async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    modules.confirmation.broken = true;
    const earlier = presentationRecord();
    const { client, view, panel, confirm, WaypointChat } = await open(earlier);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(panel().getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(view.container.querySelector("[data-confirmation]")).toBeNull();
    const { createWaypointClient } = await import("../../src/core/client");
    const current = structuredClone(earlier);
    current.confirmation!.heading = "Current renderer works";
    const replacement = createWaypointClient(
      config({
        plans: {
          read: async () => structuredClone(current),
          request: async () => {},
          heartbeat: async () => {},
        },
      }),
    );
    dispose.push(() => replacement.dispose());
    await replacement.ready;
    await replacement.readPlan(current.id);
    expect(replacement.getSnapshot().plan!.id).toBe(
      client.getSnapshot().plan!.id,
    );
    expect(replacement.getSnapshot().plan!.confirmation!.token).toBe(
      client.getSnapshot().plan!.confirmation!.token,
    );
    const currentConfirm = vi
      .spyOn(replacement, "confirmPlan")
      .mockResolvedValue();
    modules.confirmation.broken = false;
    view.rerender(<WaypointChat client={replacement} />);
    expect(view.container.querySelector("[data-plan]")).not.toBeNull();
    const apply = panel().getByRole("button", { name: applyName });
    expect(panel().getByText("Current renderer works")).toBeTruthy();
    expect(apply.getAttribute("aria-disabled")).toBeNull();
    expect(panel().queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(apply);
    expect(currentConfirm).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  },
  queryTestTimeout,
);

it.each(["slot", "part"] as const)(
  "keeps host confirmation %s suppression behavior",
  async (kind) => {
    const own = () => <p>Host confirmation values</p>;
    const props =
      kind === "slot"
        ? { slots: { confirmation: own } }
        : { parts: { confirmation: own } };
    const { view, panel } = await open(presentationRecord(), props);
    await panel().findByText("Host confirmation values");
    await waitFor(() =>
      expect(
        view.container.querySelectorAll('[data-part="stepRow"]'),
      ).toHaveLength(2),
    );
    expect(
      view.container.querySelector("[data-plan-values]")!.textContent,
    ).not.toContain(titles[0][0]);
  },
);
