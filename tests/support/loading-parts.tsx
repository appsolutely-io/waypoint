import { type ReactElement } from "react";
import {
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import {
  PlanDiagram,
  RecoveryPanel,
  WaypointChat,
  WaypointProvider,
} from "../../src/react/ui";
import { planView } from "../../src/react/plan-view";
import { config } from "./client";
import { presentationRecord } from "./plan-presentation";
import { recordOf, stoppedReadback } from "./host-plans";

export const loadingParts = [
  "outline",
  "recovery",
  "steps",
  "confirmation",
  "flows",
] as const;
export type LoadingPart = (typeof loadingParts)[number];
export const loadingModules: Record<LoadingPart, string> = {
  outline: "transcript-outline",
  recovery: "recovery-panel",
  steps: "blocks",
  confirmation: "confirmation-view",
  flows: "flows-panel",
};
export const loadingRegions: Record<LoadingPart, string> = {
  outline: "[data-outline]",
  recovery: "[data-recovery]",
  steps: "[data-loading-parts]",
  confirmation: '[data-part="confirmation"]',
  flows: 'nav[aria-label="Saved requests"]',
};
export async function waitingFixture(part: LoadingPart, count = 1) {
  const make = async () => {
    const base = config();
    const client = createWaypointClient({
      ...base,
      tabs: ["presets"],
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: part === "flows" ? ["flows"] : ["plans"],
        }),
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "m",
              role: "user",
              content: "A message",
              blocks: [],
              createdAt: 1,
            },
          ],
        }),
      },
      flowSource: {
        list: () => [{ id: "request", title: "Saved request" }],
        setFavourite: () => {},
        run: async () => ({ conversationId: base.conversationId! }),
      },
    });
    await client.ready;
    if (part === "confirmation") client.setPlan(presentationRecord());
    return client;
  };
  const first = await make();
  const next = await make();
  const view = planView({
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
  })!;
  function Part({ client }: { client: WaypointClient }): ReactElement {
    if (part === "steps" || part === "recovery")
      return (
        <WaypointProvider client={client}>
          <div data-loading-parts="">
            {part === "recovery" ? (
              <RecoveryPanel view={view} onPress={() => {}} />
            ) : (
              Array.from({ length: count }, (_, index) => (
                <PlanDiagram
                  key={index}
                  record={{ ...presentationRecord(), id: `plan-${index}` }}
                />
              ))
            )}
          </div>
        </WaypointProvider>
      );
    return <WaypointChat client={client} />;
  }
  return { first, next, Part };
}

export function observeLoading(scope: string) {
  const seen = new Map<Element, string>();
  const events: { mountedWithText: boolean }[] = [];
  const scan = () => {
    for (const node of document.querySelectorAll(`${scope} [role="status"]`)) {
      const text = node.textContent ?? "";
      if (text === "Loading" && seen.get(node) !== text)
        events.push({ mountedWithText: !seen.has(node) });
      seen.set(node, text);
    }
  };
  const observer = new MutationObserver(scan);
  observer.observe(document, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  scan();
  return {
    events,
    filled: () =>
      [...seen.keys()].filter(
        (node) => node.isConnected && node.textContent === "Loading",
      ).length,
    insideAlert: () =>
      [...seen.keys()].some(
        (node) =>
          node.textContent === "Loading" && node.closest('[role="alert"]'),
      ),
    stop: () => observer.disconnect(),
  };
}
