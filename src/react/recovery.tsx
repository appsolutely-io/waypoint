// The hook every renderer uses to read the current plan's view and press
// its actions. What is shown is computed by plan-view; every press goes
// through the client.
import { useCallback, useEffect, useMemo } from "react";
import { confirmationOf } from "../core/confirmation";
import type { KeepChangesReview, WaypointClient } from "../core/client";
import type { IntentKind } from "../protocol/generated";
import {
  keepSheet,
  planView,
  type ActionId,
  type ViewMessage,
} from "./plan-view";
import {
  shallowEqual,
  useWaypointSelector,
  isReplaced,
  usePeriod,
  useOwnedState,
} from "./headless";
import { useClockDeadline } from "./clock";
import { deprecatedPress } from "./missing-message";

export interface KeepSheet {
  messages: ViewMessage[];
  proceed: { available: boolean; reasonKey?: ViewMessage["key"] };
  onProceed(): void;
  onCancel(): void;
}

// The review while there is no plan.
const NO_KEEP_REVIEW = { disabled: "keepNoDecision" } as const;
/**
 * The plan view of the current plan and its presses, for every renderer.
 * Presses go through the client; this hook only tracks a press that has no
 * overlay yet, so the view can show it as pending. Below a provider of the
 * same client, leave `client` out: the provider then knows when it is
 * replaced, even if this component is removed with it.
 */
export function usePlanView(client?: WaypointClient) {
  const period = usePeriod(client);
  const store = period.client;
  // What the view is made from, so a delta of a reply renders nothing here.
  const snapshot = useWaypointSelector(
    (current) => ({
      plan: current.plan,
      intentOverlays: current.intentOverlays,
      conversationId: current.conversationId,
      capabilities: current.capabilities,
      conversationUnavailable: current.conversationUnavailable,
      intentNotice: current.intentNotice,
      intentAlert: current.intentAlert,
      planReadOnly: current.planReadOnly,
      // Read from the client, not the snapshot: compared by value below.
      keepReview: current.plan
        ? store.keepChangesReview(current.plan.id)
        : NO_KEEP_REVIEW,
    }),
    (a, b) =>
      shallowEqual({ ...a, keepReview: 0 }, { ...b, keepReview: 0 }) &&
      JSON.stringify(a.keepReview) === JSON.stringify(b.keepReview),
    store,
  );
  const plan = snapshot.plan;
  const planId = plan?.id;
  const [pending, setPending] = useOwnedState<IntentKind[]>(period, []);
  const [captured, setCaptured] = useOwnedState<KeepChangesReview | null>(
    period,
    null,
  );
  useEffect(() => {
    setPending([]);
    setCaptured(null);
  }, [planId]);
  const reportedOverlay = planId ? snapshot.intentOverlays[planId] : undefined;
  const retryWait = useMemo(
    () =>
      planId &&
      reportedOverlay?.lastProblem?.cause === "rate-limited" &&
      store.getIntentRetryAt
        ? {
            deadline: (): number =>
              store.getIntentRetryAt?.(planId) ??
              reportedOverlay.retryAt ??
              NaN,
          }
        : undefined,
    [store, planId, reportedOverlay],
  );
  useClockDeadline(store.clock, retryWait ?? reportedOverlay?.retryAt, {
    latchExpiry: false,
  });
  const confirmation = confirmationOf(plan, snapshot.conversationId);
  const expiresAt = confirmation?.expiresAt;
  const { now, expired: confirmationExpired } = useClockDeadline(
    store.clock,
    expiresAt === undefined ? undefined : Date.parse(expiresAt),
    {
      owner: period,
      identity: JSON.stringify([snapshot.conversationId, planId]),
      version: confirmation
        ? JSON.stringify([confirmation.revision, confirmation.token])
        : undefined,
    },
  );
  const retryAt = retryWait?.deadline() ?? reportedOverlay?.retryAt;
  const overlay =
    reportedOverlay && !Object.is(reportedOverlay.retryAt, retryAt)
      ? { ...reportedOverlay, retryAt }
      : reportedOverlay;
  const view = planView({
    plan,
    capabilities: snapshot.capabilities,
    conversationUnavailable: snapshot.conversationUnavailable,
    overlay,
    notice: snapshot.intentNotice,
    alert: snapshot.intentAlert,
    keepReview: snapshot.keepReview,
    pending,
    now,
    confirmationExpired,
    conversationId: snapshot.conversationId,
    readOnly: snapshot.planReadOnly,
  });
  const hold = useCallback(
    (kind: IntentKind, work: Promise<unknown>) => {
      setPending((current) => [...current, kind]);
      void work.finally(() =>
        setPending((current) => current.filter((item) => item !== kind)),
      );
    },
    [setPending],
  );
  const press = useCallback(
    (id: ActionId | "retry") => {
      if (id === "undoSelected" || id === "continue") {
        deprecatedPress(id);
        return;
      }
      if (!planId || isReplaced(period)) return;
      switch (id) {
        case "confirm":
          void store.confirmPlan();
          return;
        case "stop": {
          store.stopPlan(planId);
          // A plan this client cannot control was refused just now, and
          // nothing is reserved. With the intent chunk loaded the overlay
          // exists at once; until then the press joins the client's
          // reservation (nothing is sent).
          const after = store.getSnapshot();
          if (!after.planReadOnly && !after.intentOverlays[planId])
            hold("stop", store.checkIntentStatus(planId));
          return;
        }
        case "decline":
          hold("cancel-initial", store.declinePlan());
          return;
        case "leave":
          hold("leave", store.leavePlan(planId));
          return;
        case "keep": {
          const review = store.keepChangesReview(planId);
          if (!("disabled" in review)) setCaptured(review);
          return;
        }
        case "status":
        case "retry":
          void store.checkIntentStatus(planId);
          return;
      }
    },
    [planId, store, hold, period, setCaptured],
  );
  const sheet: KeepSheet | null =
    captured && view
      ? {
          ...keepSheet(captured, view),
          onProceed: () => {
            if (isReplaced(period)) return;
            const review = captured;
            setCaptured(null);
            hold("keep", store.keepChanges(review));
          },
          onCancel: () => setCaptured(null),
        }
      : null;
  return { view, press, sheet };
}
