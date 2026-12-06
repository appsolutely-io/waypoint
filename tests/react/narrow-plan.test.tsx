// @vitest-environment jsdom
// Below 40rem of the chat's width the plan is read where it is decided:
// after the messages and before the composer, in the reading order and on
// screen. Wide, it keeps its own column after the conversation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { WaypointChat } from "../../src/react/index";
import { antdPrimitives } from "../../src/skin-antd/index";
import { english } from "../../src/react/i18n";
import { createWaypointClient as makeClient } from "../../src/core/client";
import { installBrowserClock } from "../support/browser-clock";
import type { PlanRecord } from "../../src/protocol/generated";
import { config } from "../support/client";
import {
  installResizeObserver,
  notifyResize,
} from "../support/transcript-geometry";

const clients = new Set<ReturnType<typeof makeClient>>();
const createWaypointClient = (options: Parameters<typeof makeClient>[0]) => {
  const client = makeClient(options);
  clients.add(client);
  return client;
};
let restoreClock: () => void;

let restore: () => void;
beforeEach(() => {
  restoreClock = installBrowserClock();
  restore = installResizeObserver();
});
afterEach(() => {
  try {
    cleanup();
    for (const client of clients) client.dispose();
  } finally {
    try {
      clients.clear();
      restore();
      document.body.innerHTML = "";
    } finally {
      restoreClock();
    }
  }
});
let width = 300;
const measure = async (next: number) => {
  width = next;
  act(() => {
    notifyResize();
  });
};
const plan = {
  protocol: "1.0",
  id: "plan-a",
  state: "awaiting-confirmation",
  outcomes: [],
  plan: {
    kind: "immediate",
    stage: "final",
    id: "plan-a",
    digest: "d",
    stepUpCount: 0,
    steps: [],
  },
} as unknown as PlanRecord;
const before = (a: Node, b: Node) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe.each([
  ["neutral", {}],
  ["antd", { primitives: antdPrimitives }],
] as const)("the plan's place (%s)", (_, skin) => {
  it("narrow: after the messages and before the composer; wide: its own column", async () => {
    const client = createWaypointClient(config());
    await client.ready;
    render(<WaypointChat client={client} {...skin} />);
    act(() => client.setPlan(plan));
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const root = document.querySelector<HTMLElement>(".waypoint")!;
    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value: () => DOMRect.fromRect({ width, height: 600 }),
    });
    const region = () =>
      document.querySelector<HTMLElement>(
        `:is(aside, section)[aria-label="${english["chat.plan"]}"]`,
      )!;
    const composer = () => screen.getByRole("textbox", { name: "Message" });
    const transcript = () =>
      screen.getByRole("region", { name: english["chat.transcript"] });
    await measure(300);
    expect(before(transcript(), region())).toBe(true);
    expect(before(region(), composer())).toBe(true);
    // Inside the conversation, it is a region, not a top-level aside.
    expect(region().tagName).toBe("SECTION");
    await measure(1000);
    expect(region().tagName).toBe("ASIDE");
    expect(before(composer(), region())).toBe(true);
  });
});

// A reply that presents the plan is read as its text, then the plan, then
// its own actions: copying or rating it comes after what it proposes.
describe.each([
  ["neutral", {}],
  ["antd", { primitives: antdPrimitives }],
] as const)("the actions of the reply with the plan (%s)", (_, skin) => {
  it("narrow: after the plan; wide: in the reply", async () => {
    const base = config();
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        read: async () => ({
          protocol: "1.0",
          id: "conversation-a",
          title: "Chat",
          messages: [
            {
              id: "u",
              role: "user",
              content: "Change it",
              blocks: [],
              createdAt: 0,
            },
            {
              id: "a",
              role: "assistant",
              content: "I prepared a plan.",
              blocks: [
                {
                  type: "plan",
                  id: "b",
                  fallback: "The plan",
                  body: { planId: "plan-a" },
                },
              ],
              createdAt: 1,
              status: "completed",
            },
          ],
        }),
      },
    });
    await client.ready;
    render(<WaypointChat client={client} {...skin} />);
    act(() => client.setPlan(plan));
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const root = document.querySelector<HTMLElement>(".waypoint")!;
    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value: () => DOMRect.fromRect({ width, height: 600 }),
    });
    const region = () =>
      document.querySelector<HTMLElement>(
        `:is(aside, section)[aria-label="${english["chat.plan"]}"]`,
      )!;
    const reply = () => document.querySelector('article[data-message-id="a"]')!;
    const actions = () =>
      document.querySelectorAll('[data-part="messageActions"]');
    await measure(300);
    // Each message keeps one set of actions.
    expect(actions()).toHaveLength(2);
    const last = actions()[1]!;
    expect(last.querySelector("button")).not.toBeNull();
    expect(reply().contains(last)).toBe(false);
    expect(before(region(), last)).toBe(true);
    expect(before(last, screen.getByRole("textbox", { name: "Message" }))).toBe(
      true,
    );
    await measure(1000);
    expect(actions()).toHaveLength(2);
    expect(reply().contains(actions()[1]!)).toBe(true);
  });
});
