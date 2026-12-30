// A UI drawn from /hooks (React Native included) words a problem and the
// reply row the way the web chat does: message keys and the one action,
// never strings.
import { it, expect } from "vitest";
import {
  problemAction,
  problemView,
  replyRowView,
} from "../../src/hooks/index";
import { pendingProblem, visibleProblem } from "../../src/react/problem-view";
import { createFormatter } from "../../src/messages/index";
import en from "../../src/messages/en";
import zhHans from "../../src/messages/zh-Hans";

it("names a problem's words, its action and its details", () => {
  expect(problemView({ code: "retryable", id: "sending" })).toEqual({
    key: "chat.problem.retryable",
    action: "retry",
    code: "retryable",
    id: "sending",
  });
  expect(problemView({ code: "replaced", id: "x" })).toMatchObject({
    key: "chat.problem.replaced",
    action: "refresh",
  });
  expect(problemView({ code: "refused", id: "x" })).toEqual({
    key: "chat.problem.refused",
    code: "refused",
    id: "x",
  });
  for (const code of ["unavailable", "retryable"] as const)
    expect(problemView({ code, id: "conversation-read" }).key).toBe(
      "chat.conversationReadFailed",
    );
  expect(
    problemView({ code: "unavailable", id: "conversation-unavailable" }).key,
  ).toBe("chat.conversationUnavailable");
  expect(
    problemView({ code: "refused", id: "card" }, { answeredElsewhere: true })
      .key,
  ).toBe("chat.problem.answered");
});

it.each([
  ["refused", "active-plan", "chat.planBusy", "refresh", true],
  ["stopped", "plan-stopped-here", "chat.planStoppedHere", "refresh", true],
  ["refused", "plan-stopped-here", "chat.problem.refused", undefined, true],
  ["stopped", "active-plan", "chat.stopped", undefined, false],
  ["stopped", "plan-a", "chat.stopped", undefined, false],
] as const)(
  "honors the exact plan Problem %s / %s",
  (code, id, key, action, visible) => {
    const problem = { code, id };
    expect(problemView(problem).key).toBe(key);
    expect(problemAction(problem)).toBe(action);
    expect(visibleProblem(problem, { planStopped: true })).toBe(
      visible ? problem : undefined,
    );
  },
);

it("uses the exact code and id for the warning about a failed step request", () => {
  const warning = { code: "needs-attention", id: "plan-read" } as const;
  expect(problemView(warning, { answeredElsewhere: true })).toEqual({
    key: "chat.problem.stepUncertain",
    ...warning,
  });
  expect(problemView({ ...warning, id: "plan-a" }).key).toBe(
    "chat.problem.needsAttention",
  );
  expect(problemAction(warning)).toBeUndefined();
});

it.each(["unavailable", "rate-limited"] as const)(
  "offers Retry when reading a plan reports %s",
  (code) => {
    const problem = { code, id: "plan-read" };
    expect(problemView(problem)).toEqual({
      key:
        code === "unavailable"
          ? "chat.problem.unavailable"
          : "chat.problem.rateLimited",
      action: "retry",
      ...problem,
    });
  },
);

it("explains unsupported concurrent storage independently of a problem", () => {
  expect(
    createFormatter("en", en)("chat.problem.storageConcurrency"),
  ).toContain("Concurrent writers");
  expect(
    createFormatter("zh-Hans", zhHans)("chat.problem.storageConcurrency"),
  ).toContain("并发");
});

it("keeps an uncertain delivery visible when retry reports unavailable files", () => {
  const failure = { code: "in-doubt", id: "uncertain" } as const;
  expect(
    pendingProblem(
      { id: "uncertain", failure },
      { code: "attachments-lost", id: "uncertain" },
    ),
  ).toBe(failure);
  const refused = { code: "refused", id: "uncertain" } as const;
  const lost = { code: "attachments-lost", id: "uncertain" } as const;
  expect(pendingProblem({ id: "uncertain", failure: refused }, lost)).toBe(
    lost,
  );
});

it("names the reply row's words and its buttons", () => {
  expect(replyRowView("none")).toEqual({ actions: [] });
  expect(replyRowView("writing")).toEqual({
    key: "reply.writing",
    actions: [],
  });
  expect(replyRowView("writing", { canStop: true }).actions).toEqual([
    { id: "stop", labelKey: "chat.reply.stop" },
  ]);
  expect(
    replyRowView("writing", { canStop: true, stopping: true }).actions,
  ).toEqual([{ id: "stop", labelKey: "chat.reply.stopping", pending: true }]);
  // Stop can go at any time, so the buttons before it stay where they are.
  const overdue = (canStop: boolean) =>
    replyRowView("overdue", {
      canStop,
      stopping: canStop,
      presentation: "writing",
    }).actions;
  expect(overdue(true)).toEqual([
    ...overdue(false),
    { id: "stop", labelKey: "chat.reply.stopping", pending: true },
  ]);
  expect(overdue(false).map(({ id }) => id)).toEqual(["retry", "keepWaiting"]);
  // The row's status says so too, for a writing reply only.
  expect(replyRowView("writing", { stopping: true }).key).toBe(
    "reply.stopping",
  );
  expect(
    replyRowView("overdue", { stopping: true, presentation: "writing" }).key,
  ).toBe("reply.stopping");
  expect(
    replyRowView("overdue", { stopping: true, presentation: "waiting" }).key,
  ).toBe("reply.waitOverdue");
  expect(replyRowView("failed", { stopping: true }).key).toBe("reply.failed");
  expect(replyRowView("overdue").actions).toEqual([
    { id: "keepWaiting", labelKey: "chat.reply.keepWaiting" },
    { id: "retry", labelKey: "chat.retry" },
  ]);
  for (const state of ["failed", "unavailable"] as const)
    expect(replyRowView(state)).toEqual({
      key: `reply.${state}`,
      actions: [{ id: "retry", labelKey: "chat.retry" }],
    });
  // A reply the host ended that cannot be asked for again has no Retry.
  for (const state of ["failed", "unavailable"] as const)
    expect(replyRowView(state, { canRetry: false })).toEqual({
      key: `reply.${state}`,
      actions: [],
    });
  expect(replyRowView("overdue", { canRetry: false }).actions).toHaveLength(2);
  for (const state of ["failed", "unavailable"] as const) {
    expect(replyRowView(state, { presentation: "waiting" }).key).toBe(
      `reply.${state}`,
    );
    expect(replyRowView(state, { recovery: "none" }).actions).toEqual([]);
  }
});

it("every key they name has text in each locale entry", () => {
  for (const catalogue of [en, zhHans]) {
    const t = createFormatter("en", catalogue);
    for (const state of [
      "writing",
      "overdue",
      "failed",
      "unavailable",
    ] as const) {
      const view = replyRowView(state, { canStop: true });
      expect(t(view.key!)).not.toBe("");
      for (const action of view.actions)
        expect(t(action.labelKey)).not.toBe("");
    }
    expect(t(problemView({ code: "full", id: "x" }).key)).not.toBe("");
  }
});
