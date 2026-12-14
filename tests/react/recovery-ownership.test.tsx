// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createWaypointClient } from "../../src/core/client";
import { WaypointProvider, RecoveryPanel } from "../../src/react/ui";
import { planView, type PlanViewInput } from "../../src/react/plan-view";
import { config } from "../support/client";
import { TestChat } from "../support/chat-focus";
import { recordOf, stoppedReadback } from "../support/host-plans";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});
it.each([false, true])(
  "a recovery press keeps its focus only with the same provider client (replace=%s)",
  async (replace) => {
    const first = createWaypointClient(config());
    const next = createWaypointClient(config());
    stops.push(
      () => first.dispose(),
      () => next.dispose(),
    );
    await Promise.all([first.ready, next.ready]);
    const base: PlanViewInput = {
      plan: recordOf(stoppedReadback()),
      capabilities: ["plan-recovery", "plan-leave", "plan-keep"],
      conversationUnavailable: false,
      overlay: undefined,
      notice: null,
      alert: null,
      keepReview: {
        review: "forward-only",
        remaining: 1,
        acknowledgment: {} as never,
      },
      pending: [],
      now: 0,
      conversationId: "c",
    };
    const onPress = vi.fn();
    const tree = (client = first, alerted = false) => (
      <WaypointProvider client={client}>
        <TestChat>
          <RecoveryPanel
            view={planView(
              alerted
                ? {
                    ...base,
                    overlay: {
                      planId: "p",
                      kind: "leave",
                      request: {} as never,
                      producer: "user",
                      delivery: "uncertain",
                      ownRun: false,
                      lastProblem: {
                        key: "leaveUnconfirmed",
                        cause: "timeout",
                      },
                    },
                    alert: { serial: 1, action: "checkStatus" },
                  }
                : base,
            )!}
            onPress={onPress}
          />
        </TestChat>
      </WaypointProvider>
    );
    const view = render(tree());
    await waitFor(() =>
      expect(document.querySelector('[data-action="leave"]')).not.toBeNull(),
    );
    const leave = document.querySelector<HTMLElement>('[data-action="leave"]')!;
    leave.focus();
    fireEvent.click(leave);
    expect(onPress).toHaveBeenCalledWith("leave");
    view.rerender(tree(replace ? next : first, true));
    const status = document.querySelector<HTMLElement>(
      '[data-action="status"]',
    )!;
    expect(status).not.toBeNull();
    if (replace) {
      expect(leave.isConnected).toBe(false);
      expect(document.activeElement).not.toBe(status);
      expect(document.activeElement).toBe(document.body);
    } else expect(document.activeElement).toBe(status);
    expect(screen.getByTestId("chat").contains(status)).toBe(true);
    expect(onPress).toHaveBeenCalledTimes(1);
  },
);
