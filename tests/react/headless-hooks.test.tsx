// @vitest-environment jsdom
// The plan presses and the one-answer-per-card lock, used through the
// renderer-neutral entry without a provider, as a React Native host would.
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  Suspense,
  startTransition,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import samples from "../protocol/samples.json";
import { createSseTransport } from "../../src/core/transports";
import { protectedHost } from "../support/protected";
import {
  act,
  cleanup,
  render,
  fireEvent,
  screen,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { usePlanView, useBlockReply, cardReplyId } from "../../src/hooks/index";
import * as react from "../../src/react/index";
import { createWaypointClient } from "../../src/core/client";
import type { Block, PlanRecord } from "../../src/protocol/generated";
import { config, createManualClock, flush, platform } from "../support/client";
import {
  accept,
  createCardHost,
  decline,
  question,
  shownCard,
} from "../support/card-host";
afterEach(cleanup);

const card: Block = {
  type: "buttons",
  id: "question-a",
  fallback: "Answer",
  body: { actions: [{ id: "accept", label: "Accept" }] },
};

it("a custom renderer delivers its layout-effect answer through the replacement client", async () => {
  const first = createWaypointClient(config());
  const second = createWaypointClient(config());
  const oldReply = vi
    .spyOn(first, "replyOutcome")
    .mockResolvedValue({ accepted: true });
  const newReply = vi
    .spyOn(second, "replyOutcome")
    .mockResolvedValue({ accepted: true });
  function Answer({ send }: { send: boolean }) {
    const answers = react.useBlockReply();
    useLayoutEffect(() => {
      if (send) void answers.reply(card, accept, "m");
    }, [answers.reply, send]);
    return null;
  }
  try {
    await Promise.all([first.ready, second.ready]);
    const view = render(
      <react.WaypointProvider client={first}>
        <Answer send={false} />
      </react.WaypointProvider>,
    );
    view.rerender(
      <react.WaypointProvider client={second}>
        <Answer send />
      </react.WaypointProvider>,
    );
    expect(
      newReply,
      "the replacement client's layout answer must be delivered",
    ).toHaveBeenCalledTimes(1);
    expect(newReply).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "action",
        actionId: "accept",
        clientReplyId: cardReplyId("conversation-a", "m", card.id, accept),
        blockId: card.id,
      }),
    );
    expect(oldReply).not.toHaveBeenCalled();
  } finally {
    cleanup();
    first.dispose();
    second.dispose();
  }
});

it("the React entry exports the same hooks", () => {
  expect(react.usePlanView).toBe(usePlanView);
  expect(react.useBlockReply).toBe(useBlockReply);
});

it("usePlanView reads the plan and presses through the client, with no provider", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const confirmed: string[] = [];
  client.confirmPlan = async () => {
    confirmed.push("confirm");
  };
  const { result } = renderHook(() => usePlanView(client));
  expect(result.current.view).toBeNull();
  const record = {
    protocol: "1.0",
    id: "plan-a",
    state: "awaiting-confirmation",
    outcomes: [],
    confirmation: {
      token: "token-a",
      expiresAt: "2999-01-01T00:00:00Z",
      planId: "plan-a",
      conversationId: "conversation-a",
      revision: 1,
      heading: "Update one record",
      items: [],
      irreversible: false,
      undo: "Can be undone.",
      verificationCount: 0,
    },
    plan: {
      kind: "immediate",
      stage: "final",
      id: "plan-a",
      digest: "d",
      stepUpCount: 0,
      steps: [],
    },
  } as unknown as PlanRecord;
  act(() => client.setPlan(record));
  await waitFor(() => expect(result.current.view).not.toBeNull());
  expect(result.current.view!.actions.map((entry) => entry.id)).toContain(
    "confirm",
  );
  act(() => result.current.press("confirm"));
  expect(confirmed).toEqual(["confirm"]);
  client.dispose();
});

it.each(["argument", "provider"])(
  "usePlanView expires on its %s client's clock without sending a request",
  async (source) => {
    const manual = createManualClock(100);
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
      transport: { ...base.transport, send },
    });
    try {
      await client.ready;
      const record = structuredClone(samples.PlanRecord) as PlanRecord;
      record.state = "awaiting-confirmation";
      record.confirmation!.expiresAt = new Date(200).toISOString();
      client.setPlan(record);
      const { result, unmount } = renderHook(
        () => usePlanView(source === "argument" ? client : undefined),
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <react.WaypointProvider client={client}>
              {children}
            </react.WaypointProvider>
          ),
        },
      );
      const confirm = () =>
        result.current.view!.actions.find((entry) => entry.id === "confirm")!;
      expect(confirm().available).toBe(true);
      expect(manual.pending()).toBe(1);
      await act(() => manual.advance(99));
      expect(confirm().available).toBe(true);
      await act(() => manual.advance(1));
      expect(confirm().available).toBe(false);
      expect(confirm().reasonKey).toBe("chat.confirmation.expired");
      expect(send).not.toHaveBeenCalled();
      unmount();
      expect(manual.pending()).toBe(0);
    } finally {
      client.dispose();
    }
  },
);

it("usePlanView keeps independent clients' deadlines and cancels the replaced clock", async () => {
  const first = createManualClock(500);
  const second = createManualClock(100);
  const base = config();
  const clients = [first, second].map((manual) =>
    createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
    }),
  );
  try {
    await Promise.all(clients.map((client) => client.ready));
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    record.confirmation!.expiresAt = new Date(600).toISOString();
    for (const client of clients) client.setPlan(record);
    const { result, rerender, unmount } = renderHook(
      ({ client }) => usePlanView(client),
      { initialProps: { client: clients[0]! } },
    );
    const other = renderHook(() => usePlanView(clients[1]!));
    const available = () =>
      result.current.view!.actions.find((entry) => entry.id === "confirm")!
        .available;
    expect(available()).toBe(true);
    await act(() => first.advance(100));
    expect(available()).toBe(false);
    expect(
      other.result.current.view!.actions.find(
        (entry) => entry.id === "confirm",
      )!.available,
    ).toBe(true);
    rerender({ client: clients[1]! });
    expect(available()).toBe(true);
    expect(first.pending()).toBe(0);
    other.unmount();
    expect(second.pending()).toBe(1);
    unmount();
    expect(second.pending()).toBe(0);
  } finally {
    for (const client of clients) client.dispose();
  }
});

it("usePlanView holds a rate-limited intent until the injected retry deadline without redelivering it", async () => {
  const host = await protectedHost();
  const manual = createManualClock(100);
  const requestIntent = vi.fn(async () => {
    throw { status: 429, retryAfter: 1 };
  });
  const client = createWaypointClient({
    accountId: "account-a",
    conversationId: host.conversation,
    platform: { ...platform, clock: manual.clock },
    transport: createSseTransport(host.request, { subscribe: () => () => {} }),
    plans: {
      read: () => host.read(),
      heartbeat: async () => {},
      request: async () => {},
      intent: requestIntent,
    },
  });
  try {
    await client.ready;
    client.setPlan(await host.read());
    const { result, unmount } = renderHook(() => usePlanView(client));
    await act(() => client.declinePlan());
    expect(client.getSnapshot().intentOverlays["plan-p"]?.retryAt).toBe(1100);
    const status = () =>
      result.current.view!.actions.find((entry) => entry.id === "status")!;
    expect(status().available).toBe(false);
    expect(result.current.view!.alert?.retryAvailable).toBe(false);
    await act(() => manual.advance(999));
    expect(status().available).toBe(false);
    await act(() => manual.advance(1));
    expect(status().available).toBe(true);
    expect(result.current.view!.alert?.retryAvailable).toBe(true);
    expect(requestIntent).toHaveBeenCalledTimes(1);
    unmount();
    expect(manual.pending()).toBe(0);
  } finally {
    cleanup();
    client.dispose();
    await host.close();
  }
});

it("usePlanView and core share a Retry wait recovered from an invalid arrival reading", async () => {
  const host = await protectedHost();
  const manual = createManualClock(100);
  const sample = vi.spyOn(manual.clock, "now");
  const requestIntent = vi.fn(async () => {
    throw {
      get status() {
        sample.mockReturnValue(NaN);
        return 429;
      },
      retryAfter: 5,
    };
  });
  const client = createWaypointClient({
    accountId: "account-a",
    conversationId: host.conversation,
    platform: { ...platform, clock: manual.clock },
    transport: createSseTransport(host.request, { subscribe: () => () => {} }),
    plans: {
      read: () => host.read(),
      heartbeat: async () => {},
      request: async () => {},
      intent: requestIntent,
    },
  });
  try {
    await client.ready;
    client.setPlan(await host.read());
    let original = client.getSnapshot();
    let copied = {
      ...original,
      intentOverlays: structuredClone(original.intentOverlays),
    };
    const adapter = {
      ...client,
      getSnapshot: () => {
        const current = client.getSnapshot();
        if (current !== original) {
          original = current;
          copied = {
            ...current,
            intentOverlays: structuredClone(current.intentOverlays),
          };
        }
        return copied;
      },
    };
    const { result, rerender } = renderHook(() => usePlanView(adapter));
    await act(() => client.declinePlan());
    const status = () =>
      result.current.view!.actions.find((entry) => entry.id === "status")!;
    expect(status().available).toBe(false);
    await act(() => client.checkIntentStatus("plan-p"));
    expect(requestIntent).toHaveBeenCalledTimes(1);
    await act(() => manual.advance(1000));
    sample.mockRestore();
    rerender();
    await act(() => flush());
    expect(client.getSnapshot().intentOverlays["plan-p"]?.retryAt).toBe(6100);
    expect(status()).toMatchObject({
      available: false,
      reasonValues: { seconds: 5 },
    });
    await act(() => client.checkIntentStatus("plan-p"));
    expect(requestIntent).toHaveBeenCalledTimes(1);
    await act(() => manual.advance(4999));
    expect(status().available).toBe(false);
    await act(() => manual.advance(1));
    expect(status().available).toBe(true);
    expect(result.current.view!.alert?.retryAvailable).toBe(true);
    expect(requestIntent).toHaveBeenCalledTimes(1);
  } finally {
    sample.mockRestore();
    cleanup();
    client.dispose();
    await host.close();
  }
});

it("usePlanView removes the Retry countdown when delivery starts before a backwards clock step", async () => {
  const host = await protectedHost();
  const manual = createManualClock(0);
  let reading = 0;
  let attempts = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let retried: Promise<void> | undefined;
  const client = createWaypointClient({
    accountId: "account-a",
    conversationId: host.conversation,
    platform: { ...platform, clock: { ...manual.clock, now: () => reading } },
    transport: createSseTransport(host.request, { subscribe: () => () => {} }),
    plans: {
      read: () => host.read(),
      heartbeat: async () => {},
      request: async () => {},
      intent: async (request) => {
        if (++attempts === 1) throw { status: 429, retryAfter: 5 };
        await gate;
        return (
          await host.post(`/plans/${request.planId}/safety-control`, request)
        ).body as never;
      },
    },
  });
  try {
    await client.ready;
    client.setPlan(await host.read());
    const { result, rerender } = renderHook(() => usePlanView(client));
    await act(() => client.declinePlan());
    expect(client.getIntentRetryAt!("plan-p")).toBe(5000);
    const problem = client.getSnapshot().intentOverlays["plan-p"]!.lastProblem;
    reading = 5000;
    await act(async () => {
      retried = client.retryIntent("plan-p");
      await flush();
    });
    expect(attempts).toBe(2);
    expect(client.getSnapshot().intentOverlays["plan-p"]?.delivery).toBe(
      "sending",
    );
    reading = 3000;
    rerender();
    const retryAt = client.getIntentRetryAt!("plan-p");
    const status = result.current.view!.actions.find(
      (entry) => entry.id === "status",
    );
    expect(status).toBeDefined();
    expect(status?.reasonKey).not.toBe("chat.recovery.retryAfterSeconds");
    expect(result.current.view!.alert?.retryReasonKey).not.toBe(
      "chat.recovery.retryAfterSeconds",
    );
    expect(result.current.view!.alert?.retryValues?.seconds).toBeUndefined();
    expect(retryAt).toBeUndefined();
    expect(client.getSnapshot().intentOverlays["plan-p"]).not.toHaveProperty(
      "retryAt",
    );
    expect(client.getSnapshot().intentOverlays["plan-p"]!.lastProblem).toBe(
      problem,
    );
    await act(async () => {
      release();
      await retried;
      await flush();
    });
    expect(client.getSnapshot().intentOverlays["plan-p"]).toBeUndefined();
  } finally {
    release();
    await retried;
    cleanup();
    client.dispose();
    expect(manual.pending()).toBe(0);
    await host.close();
  }
});

it("usePlanView waits the full Retry interval issued after a backwards clock correction", async () => {
  const host = await protectedHost();
  const manual = createManualClock(10_000_000);
  const requestIntent = vi.fn(async () => {
    throw { status: 429, retryAfter: 30 };
  });
  const client = createWaypointClient({
    accountId: "account-a",
    conversationId: host.conversation,
    platform: { ...platform, clock: manual.clock },
    transport: createSseTransport(host.request, { subscribe: () => () => {} }),
    plans: {
      read: () => host.read(),
      heartbeat: async () => {},
      request: async () => {},
      intent: requestIntent,
    },
  });
  try {
    await client.ready;
    client.setPlan(await host.read());
    const { result, rerender } = renderHook(() => usePlanView(client));
    await act(() => manual.advance(-3_600_000));
    rerender();
    await act(() => client.declinePlan());
    expect(client.getSnapshot().intentOverlays["plan-p"]?.retryAt).toBe(
      6_430_000,
    );
    const status = () =>
      result.current.view!.actions.find((entry) => entry.id === "status")!;
    expect(status()).toMatchObject({
      available: false,
      reasonValues: { seconds: 30 },
    });
    expect(result.current.view!.alert?.retryAvailable).toBe(false);
    await act(() => manual.advance(29_999));
    expect(status().available).toBe(false);
    await act(() => manual.advance(1));
    expect(status().available).toBe(true);
    expect(result.current.view!.alert?.retryAvailable).toBe(true);
    expect(requestIntent).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    client.dispose();
    await host.close();
  }
});

it.each([NaN, Infinity, -Infinity])(
  "usePlanView recovers Retry autonomously without an observer method after %s",
  async (reading) => {
    const host = await protectedHost();
    const manual = createManualClock(100);
    const sample = vi.spyOn(manual.clock, "now");
    const requestIntent = vi.fn(async () => {
      throw {
        get status() {
          sample.mockReturnValue(reading);
          return 429;
        },
        retryAfter: 5,
      };
    });
    const client = createWaypointClient({
      accountId: "account-a",
      conversationId: host.conversation,
      platform: { ...platform, clock: manual.clock },
      transport: createSseTransport(host.request, {
        subscribe: () => () => {},
      }),
      plans: {
        read: () => host.read(),
        heartbeat: async () => {},
        request: async () => {},
        intent: requestIntent,
      },
    });
    try {
      await client.ready;
      client.setPlan(await host.read());
      const { getIntentRetryAt, ...adapter } = client;
      expect(getIntentRetryAt).toBeTypeOf("function");
      const { result } = renderHook(() => usePlanView(adapter));
      await act(() => client.declinePlan());
      const status = () =>
        result.current.view!.actions.find((entry) => entry.id === "status")!;
      expect(status().available).toBe(false);
      await act(() => manual.advance(500));
      sample.mockRestore();
      await act(() => manual.advance(500));
      expect(client.getSnapshot().intentOverlays["plan-p"]?.retryAt).toBe(6100);
      expect(status()).toMatchObject({
        available: false,
        reasonValues: { seconds: 5 },
      });
      await act(() => manual.advance(4999));
      expect(status().available).toBe(false);
      await act(() => manual.advance(1));
      expect(status().available).toBe(true);
      expect(requestIntent).toHaveBeenCalledTimes(1);
    } finally {
      sample.mockRestore();
      cleanup();
      client.dispose();
      expect(manual.pending()).toBe(0);
      await host.close();
    }
  },
);

it("the Retry observer ignores caller-supplied clock values", async () => {
  const host = await protectedHost();
  const manual = createManualClock(100);
  const sample = vi.spyOn(manual.clock, "now");
  const client = createWaypointClient({
    accountId: "account-a",
    conversationId: host.conversation,
    platform: { ...platform, clock: manual.clock },
    transport: createSseTransport(host.request, { subscribe: () => () => {} }),
    plans: {
      read: () => host.read(),
      heartbeat: async () => {},
      request: async () => {},
      intent: async () => {
        throw {
          get status() {
            sample.mockReturnValue(NaN);
            return 429;
          },
          retryAfter: 5,
        };
      },
    },
  });
  try {
    await client.ready;
    client.setPlan(await host.read());
    await client.declinePlan();
    expect(
      Reflect.apply(client.getIntentRetryAt!, client, ["plan-p", 0]),
    ).toBeNaN();
    await manual.advance(1000);
    sample.mockRestore();
    expect(Reflect.apply(client.getIntentRetryAt!, client, ["plan-p", 0])).toBe(
      6100,
    );
    await flush();
    expect(client.getSnapshot().intentOverlays["plan-p"]?.retryAt).toBe(6100);
  } finally {
    sample.mockRestore();
    client.dispose();
    expect(manual.pending()).toBe(0);
    await host.close();
  }
});

it.each(["another plan", "no plan"] as const)(
  "usePlanView retains an expired confirmation after displaying %s",
  async (intervening) => {
    const manual = createManualClock(100);
    const base = config();
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
    });
    try {
      await client.ready;
      const record = structuredClone(samples.PlanRecord) as PlanRecord;
      record.state = "awaiting-confirmation";
      record.confirmation!.expiresAt = new Date(200).toISOString();
      client.setPlan(record);
      const original = client.getSnapshot();
      let visible = original;
      const adapter = { ...client, getSnapshot: () => visible };
      const { result, rerender } = renderHook(() => usePlanView(adapter));
      const confirm = () =>
        result.current.view!.actions.find((entry) => entry.id === "confirm")!;
      await act(() => manual.advance(101));
      expect(confirm().available).toBe(false);
      if (intervening === "another plan") {
        const replacement = structuredClone(record);
        replacement.id = "another-plan";
        replacement.confirmation!.planId = replacement.id;
        replacement.confirmation!.expiresAt = new Date(400).toISOString();
        visible = { ...original, plan: replacement };
        rerender();
        expect(confirm().available).toBe(true);
      } else {
        visible = { ...original, plan: null };
        rerender();
        expect(result.current.view).toBeNull();
      }
      await act(() => manual.advance(-150));
      visible = original;
      rerender();
      expect(confirm().available).toBe(false);
      expect(manual.pending()).toBe(0);
    } finally {
      cleanup();
      client.dispose();
    }
  },
);

it.each(["plan", "issuance"])(
  "usePlanView starts fresh confirmation history for another %s with the same expiry",
  async (replacementKind) => {
    const manual = createManualClock(100);
    const base = config();
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
    });
    try {
      await client.ready;
      const record = structuredClone(samples.PlanRecord) as PlanRecord;
      record.state = "awaiting-confirmation";
      record.confirmation!.expiresAt = new Date(200).toISOString();
      client.setPlan(record);
      const { result } = renderHook(() => usePlanView(client));
      const confirm = () =>
        result.current.view!.actions.find((entry) => entry.id === "confirm")!;
      await act(() => manual.advance(100));
      expect(confirm().available).toBe(false);
      await act(() => manual.advance(-150));
      const replacement = structuredClone(record);
      if (replacementKind === "plan") {
        replacement.id = "another-plan";
        replacement.confirmation!.planId = replacement.id;
      } else replacement.confirmation!.token += "x";
      act(() => client.setPlan(replacement));
      expect(confirm().available).toBe(true);
      await act(() => manual.advance(150));
      expect(confirm().available).toBe(false);
    } finally {
      cleanup();
      client.dispose();
    }
  },
);

it("usePlanView judges a replacement confirmation against the corrected clock", async () => {
  const manual = createManualClock(600_000);
  const base = config();
  const send = vi.fn(base.transport.send);
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: { ...base.transport, send },
  });
  try {
    await client.ready;
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    record.confirmation!.expiresAt = new Date(500_000).toISOString();
    client.setPlan(record);
    const { result, rerender } = renderHook(() => usePlanView(client));
    const confirm = () =>
      result.current.view!.actions.find((entry) => entry.id === "confirm")!;
    expect(confirm().available).toBe(false);
    await act(() => manual.advance(-600_000));
    rerender();
    expect(confirm().available).toBe(false);
    const replacement = structuredClone(record);
    replacement.confirmation!.expiresAt = new Date(300_000).toISOString();
    act(() => client.setPlan(replacement));
    expect(confirm().available).toBe(true);
    await act(() => manual.advance(299_999));
    expect(confirm().available).toBe(true);
    await act(() => manual.advance(1));
    expect(confirm().available).toBe(false);
    expect(send).not.toHaveBeenCalled();
  } finally {
    cleanup();
    client.dispose();
  }
});

it.each([NaN, Infinity, -Infinity])(
  "usePlanView keeps Retry waiting through an invalid clock reading %s and recovers",
  async (reading) => {
    const host = await protectedHost();
    const manual = createManualClock(100);
    const requestIntent = vi.fn(async () => {
      throw { status: 429, retryAfter: 30 };
    });
    const client = createWaypointClient({
      accountId: "account-a",
      conversationId: host.conversation,
      platform: { ...platform, clock: manual.clock },
      transport: createSseTransport(host.request, {
        subscribe: () => () => {},
      }),
      plans: {
        read: () => host.read(),
        heartbeat: async () => {},
        request: async () => {},
        intent: requestIntent,
      },
    });
    try {
      await client.ready;
      client.setPlan(await host.read());
      const { result, rerender } = renderHook(() => usePlanView(client));
      await act(() => client.declinePlan());
      const status = () =>
        result.current.view!.actions.find((entry) => entry.id === "status")!;
      expect(status().available).toBe(false);
      const sample = vi.spyOn(manual.clock, "now").mockReturnValue(reading);
      rerender();
      expect(status().available).toBe(false);
      expect(status().reasonValues).toBeUndefined();
      expect(result.current.view!.alert?.retryAvailable).toBe(false);
      expect(result.current.view!.alert?.retryValues).toBeUndefined();
      sample.mockRestore();
      rerender();
      expect(status()).toMatchObject({
        available: false,
        reasonValues: { seconds: 30 },
      });
      await act(() => manual.advance(30_000));
      expect(status().available).toBe(true);
      expect(result.current.view!.alert?.retryAvailable).toBe(true);
      expect(requestIntent).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      client.dispose();
      await host.close();
    }
  },
);

it.each([NaN, Infinity, -Infinity])(
  "usePlanView recovers an unexpired confirmation after an invalid clock reading %s",
  async (reading) => {
    const manual = createManualClock(100);
    const sample = vi.spyOn(manual.clock, "now");
    const base = config();
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
    });
    try {
      await client.ready;
      const record = structuredClone(samples.PlanRecord) as PlanRecord;
      record.state = "awaiting-confirmation";
      record.confirmation!.expiresAt = new Date(200).toISOString();
      client.setPlan(record);
      const { result, rerender } = renderHook(() => usePlanView(client));
      const confirm = () =>
        result.current.view!.actions.find((entry) => entry.id === "confirm")!;
      expect(confirm().available).toBe(true);
      sample.mockReturnValue(reading);
      rerender();
      expect(confirm().available).toBe(false);
      sample.mockRestore();
      rerender();
      expect(confirm().available).toBe(true);
      await act(() => manual.advance(100));
      expect(confirm().available).toBe(false);
    } finally {
      cleanup();
      client.dispose();
    }
  },
);

it("usePlanView does not revive confirmation expiry across clock samples", async () => {
  const manual = createManualClock(100);
  const base = config();
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
  });
  const readings = vi.spyOn(manual.clock, "now");
  try {
    await client.ready;
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    record.confirmation!.expiresAt = new Date(200).toISOString();
    client.setPlan(record);
    const { result, rerender } = renderHook(() => usePlanView(client));
    const confirm = () =>
      result.current.view!.actions.find((entry) => entry.id === "confirm")!;
    expect(confirm().available).toBe(true);
    readings.mockReturnValueOnce(300).mockReturnValue(100);
    rerender();
    const observedExpired = !confirm().available;
    rerender();
    expect(observedExpired && confirm().available).toBe(false);
  } finally {
    readings.mockRestore();
    cleanup();
    client.dispose();
  }
});

it("useBlockReply sends one answer per card at a time, frees a refused card and keeps an accepted one", async () => {
  const base = config();
  let release: (accepted: boolean) => void = () => {};
  const sent: string[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: (reply) => {
        sent.push(reply.clientReplyId);
        return new Promise((resolve, reject) => {
          release = (accepted) =>
            accepted
              ? resolve({ id: reply.clientReplyId })
              : reject({ id: "p", code: "refused" });
        });
      },
    },
  });
  await client.ready;
  const { result } = renderHook(() => useBlockReply(client));
  act(
    () =>
      void result.current.reply(card, { kind: "action", actionId: "accept" }),
  );
  act(
    () =>
      void result.current.reply(card, { kind: "action", actionId: "accept" }),
  );
  expect(result.current.answered.has("question-a")).toBe(true);
  const id = cardReplyId("conversation-a", "", "question-a", accept);
  await waitFor(() => expect(sent).toEqual([id]));
  await act(async () => release(false));
  await waitFor(() =>
    expect(result.current.answered.has("question-a")).toBe(false),
  );
  let declined: Promise<unknown> = Promise.resolve();
  act(() => void (declined = result.current.reply(card, decline)));
  await waitFor(() => expect(sent).toHaveLength(2));
  // Another answer is another request; the host decides whether it fits.
  expect(sent[1]).toBe(
    cardReplyId("conversation-a", "", "question-a", decline),
  );
  // Pressed while the decline is in flight: nothing sent, nothing to say.
  expect(await result.current.reply(card, accept)).toBeUndefined();
  let outcome: unknown;
  await act(async () => {
    release(true);
    outcome = await declined;
  });
  expect(outcome).toEqual({ accepted: true });
  expect(sent).toHaveLength(2);
  // The host said it holds the answer, so the card stays answered here.
  expect(result.current.answered.has("question-a")).toBe(true);
  expect(result.current.isAnswered(card)).toBe(true);
  client.dispose();
});

it("the lock outlives a re-mount while the answer is in flight", async () => {
  const base = config();
  const sent: string[] = [];
  let release: () => void = () => {};
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: (reply) => {
        sent.push(reply.clientReplyId);
        return new Promise((resolve) => {
          release = () => resolve({ id: reply.clientReplyId });
        });
      },
    },
  });
  await client.ready;
  const first = renderHook(() => useBlockReply(client));
  act(
    () =>
      void first.result.current.reply(card, {
        kind: "action",
        actionId: "accept",
      }),
  );
  await waitFor(() => expect(sent).toHaveLength(1));
  first.unmount();
  const again = renderHook(() => useBlockReply(client));
  expect(again.result.current.answered.has("question-a")).toBe(true);
  expect(again.result.current.isAnswered(card)).toBe(true);
  act(
    () =>
      void again.result.current.reply(card, {
        kind: "action",
        actionId: "accept",
      }),
  );
  await act(async () => release());
  expect(sent).toHaveLength(1);
  client.dispose();
});

it("isAnswered counts a card the host already marks answered", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const { result } = renderHook(() => useBlockReply(client));
  expect(result.current.isAnswered(card)).toBe(false);
  expect(result.current.isAnswered({ ...card, answered: true })).toBe(true);
  client.dispose();
});

it("an answer sent again after an uncertain failure keeps its reply id", async () => {
  const base = config();
  const sent: string[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        sent.push(reply.clientReplyId);
        // The host may have applied it; the answer was lost on the way back.
        if (sent.length === 1) throw new TypeError("Failed to fetch");
        return { id: reply.clientReplyId };
      },
    },
  });
  await client.ready;
  const { result } = renderHook(() => useBlockReply(client));
  act(
    () =>
      void result.current.reply(card, { kind: "action", actionId: "accept" }),
  );
  await waitFor(() =>
    expect(result.current.answered.has("question-a")).toBe(false),
  );
  act(
    () =>
      void result.current.reply(card, { kind: "action", actionId: "accept" }),
  );
  await waitFor(() => expect(sent).toHaveLength(2));
  // The same answer, so the host can tell it already has it.
  expect(sent[1]).toBe(sent[0]);
  client.dispose();
});

describe("card reply ids and locks never collide", () => {
  const refusing = () => {
    const base = config();
    const sent: string[] = [];
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        send: async (reply) => {
          sent.push(reply.clientReplyId);
          if ("blockId" in reply && reply.blockId === "q")
            throw { id: "p", code: "refused" };
          return { id: reply.clientReplyId };
        },
      },
    });
    return { client, sent };
  };
  const answer = { kind: "action" as const, actionId: "accept" };

  it("the same answer to one card keeps its id, and answers to other cards differ", async () => {
    const { client, sent } = refusing();
    await client.ready;
    const { result } = renderHook(() => useBlockReply(client));
    act(() => void result.current.reply({ id: "q" }, answer));
    await waitFor(() => expect(result.current.answered.has("q")).toBe(false));
    act(() => void result.current.reply({ id: "q" }, answer));
    await waitFor(() => expect(sent).toHaveLength(2));
    act(() => void result.current.reply({ id: "q:2" }, answer));
    act(() => void result.current.reply({ id: "q#2" }, answer));
    await waitFor(() => expect(sent).toHaveLength(4));
    // The same answer to one card is one request; other cards differ.
    expect(sent[1]).toBe(sent[0]);
    expect(new Set(sent).size).toBe(3);
    client.dispose();
  });

  it("a card id used again by a later message is not locked by the first", async () => {
    const { client } = refusing();
    await client.ready;
    const { result } = renderHook(() => useBlockReply(client));
    act(() => void result.current.reply({ id: "same" }, answer, "message-1"));
    await waitFor(() =>
      expect(result.current.isAnswered({ id: "same" }, "message-1")).toBe(true),
    );
    expect(result.current.isAnswered({ id: "same" }, "message-2")).toBe(false);
    client.dispose();
  });

  it("a reply id does not depend on the order of the answer's keys", () => {
    const values = { title: "A", nested: { b: 2, a: [{ y: 1, x: 0 }] } };
    const reordered = { nested: { a: [{ x: 0, y: 1 }], b: 2 }, title: "A" };
    const id = (answer: Record<string, unknown>) =>
      cardReplyId("c", "m", "q", { kind: "form", ...answer });
    expect(id({ blockId: "q", values })).toBe(
      id({ values: reordered, blockId: "q" }),
    );
    expect(id({ blockId: "q", values })).not.toBe(
      id({ blockId: "q", values: { ...values, title: "B" } }),
    );
  });

  it("a reply id stays within the protocol's 128 characters", async () => {
    const { client, sent } = refusing();
    await client.ready;
    const { result } = renderHook(() => useBlockReply(client));
    act(
      () =>
        void result.current.reply(
          { id: "b".repeat(200) },
          answer,
          "m".repeat(200),
        ),
    );
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.length).toBeLessThanOrEqual(128);
    client.dispose();
  });
});

describe("the host holds one answer per card; the client shows what it reads", () => {
  // Presses an answer and waits until the card has settled.
  const press = async (
    result: { current: ReturnType<typeof useBlockReply> },
    answer: typeof accept,
  ) => {
    await act(async () => {
      await result.current.reply(question, answer, "m");
    });
  };

  it("after a reload mid-send, another answer is refused and the applied one shown", async () => {
    const host = createCardHost({ lose: (send) => send === 1 });
    const first = host.client();
    await first.ready;
    const page = renderHook(() => useBlockReply(first));
    await press(page.result, accept);
    // The page goes away with the response lost; a new page answers again.
    page.unmount();
    first.dispose();
    const second = host.client();
    await second.ready;
    const { result } = renderHook(() => useBlockReply(second));
    await press(result, decline);
    await press(result, decline);
    expect(host.applied).toEqual(["accept"]);
    expect(result.current.isAnswered(shownCard(second), "m")).toBe(true);
    second.dispose();
  });

  it("in a second tab, another answer is refused and both tabs show the card answered", async () => {
    const host = createCardHost({ lose: (send) => send === 1 });
    const one = host.client();
    const two = host.client();
    await Promise.all([one.ready, two.ready]);
    const tab1 = renderHook(() => useBlockReply(one));
    const tab2 = renderHook(() => useBlockReply(two));
    await press(tab1.result, accept);
    await press(tab2.result, decline);
    await press(tab2.result, decline);
    expect(host.applied).toEqual(["accept"]);
    expect(tab1.result.current.isAnswered(shownCard(one), "m")).toBe(true);
    expect(tab2.result.current.isAnswered(shownCard(two), "m")).toBe(true);
    one.dispose();
    two.dispose();
  });

  it("the same answer after a reload is the same request, so the host deduplicates it", async () => {
    const host = createCardHost({ lose: (send) => send === 1 });
    const first = host.client();
    await first.ready;
    await press(renderHook(() => useBlockReply(first)).result, accept);
    first.dispose();
    const second = host.client();
    await second.ready;
    const { result } = renderHook(() => useBlockReply(second));
    await press(result, accept);
    expect(host.applied).toEqual(["accept"]);
    expect(second.getSnapshot().problem).toBeNull();
    second.dispose();
  });

  for (const [kind, error, closes] of [
    ["declined", { id: "p", code: "declined" }, false],
    ["closed", { id: "p", code: "closed" }, true],
    ["a plain 409", { status: 409 }, false],
    ["a 422", { title: "Unprocessable Content" }, false],
  ] as const)
    it(`after ${kind}, the card shows what the host reads and is never stuck`, async () => {
      const host = createCardHost({
        refuse: (send) =>
          send === 1 ? { error, answered: closes } : undefined,
      });
      const client = host.client();
      await client.ready;
      const { result } = renderHook(() => useBlockReply(client));
      const reads = host.reads();
      await press(result, accept);
      expect(host.reads()).toBeGreaterThan(reads);
      expect(result.current.answered.size).toBe(0);
      expect(result.current.isAnswered(shownCard(client), "m")).toBe(closes);
      // An open card takes the user's next choice.
      await press(result, decline);
      expect(host.applied).toEqual(closes ? [] : ["decline"]);
      client.dispose();
    });

  it("after an accepted answer, a read that fails keeps the card answered and shows the read error", async () => {
    let failing = false;
    const host = createCardHost({ fail: () => failing });
    const client = host.client();
    await client.ready;
    const { result } = renderHook(() => useBlockReply(client));
    failing = true;
    await press(result, accept);
    expect(client.getSnapshot().problem).toMatchObject({
      code: "unavailable",
      id: "conversation-read",
    });
    // The last read still shows the card open, but the host took the answer.
    expect(shownCard(client).answered).toBeFalsy();
    expect(result.current.isAnswered(shownCard(client), "m")).toBe(true);
    await press(result, decline);
    expect(host.sent).toEqual(["accept"]);
    failing = false;
    await act(async () => {
      await client.refresh();
    });
    expect(shownCard(client).answered).toBe(true);
    expect(result.current.isAnswered(shownCard(client), "m")).toBe(true);
    client.dispose();
  });

  it("a read that never returns ends in the read error with a retry, and the card is not held", async () => {
    let hanging = false;
    const host = createCardHost({
      lose: (send) => send === 1,
      hang: () => hanging,
    });
    const manual = createManualClock();
    const client = host.client({
      platform: { ...platform, clock: manual.clock },
    });
    await client.ready;
    const { result } = renderHook(() => useBlockReply(client));
    hanging = true;
    let settled = false;
    act(() => {
      void result.current.reply(question, accept, "m").then(() => {
        settled = true;
      });
    });
    await act(() => flush());
    // The send's problem is shown at once, before the read answers.
    expect(client.getSnapshot().problem?.code).toBe("in-doubt");
    expect(settled).toBe(false);
    await act(() => manual.advance(10000));
    expect(settled).toBe(true);
    expect(client.getSnapshot().problem).toMatchObject({
      code: "unavailable",
      id: "conversation-read",
    });
    expect(result.current.answered.size).toBe(0);
    client.dispose();
  });
});

it("a card id with a lone surrogate gets a reply id and is sent", async () => {
  const base = config();
  const sent: string[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        sent.push(reply.clientReplyId);
        return { id: reply.clientReplyId };
      },
    },
  });
  await client.ready;
  const { result } = renderHook(() => useBlockReply(client));
  expect(() =>
    act(
      () =>
        void result.current.reply(
          { id: "q\ud800" },
          { kind: "action", actionId: "accept" },
        ),
    ),
  ).not.toThrow();
  await waitFor(() => expect(sent).toHaveLength(1));
  // Unpaired units are escaped on their own, so they never meet another id.
  expect(sent[0]).toMatch(/^card:conversation-a::q%d800:[0-9a-f]{16}$/);
  expect(cardReplyId("a", "", "\udc00x", accept)).not.toBe(
    cardReplyId("a", "", "\ufffdx", accept),
  );
  client.dispose();
});

it("usePlanView keeps pending presses with their client even when plan ids match", async () => {
  const host = await protectedHost();
  const first = await host.open(),
    second = await host.open();
  let finishOld!: () => void, finishNew!: () => void;
  vi.spyOn(first, "declinePlan").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishOld = resolve;
      }),
  );
  vi.spyOn(second, "declinePlan").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishNew = resolve;
      }),
  );
  try {
    const { result, rerender } = renderHook(
      ({ client }) => usePlanView(client),
      { initialProps: { client: first } },
    );
    act(() => result.current.press("decline"));
    expect(result.current.view!.pending).toContain("cancel-initial");
    rerender({ client: second });
    expect(result.current.view!.pending).toEqual([]);
    act(() => result.current.press("decline"));
    await act(async () => finishOld());
    expect(result.current.view!.pending).toContain("cancel-initial");
    await act(async () => finishNew());
    expect(result.current.view!.pending).toEqual([]);
  } finally {
    first.dispose();
    second.dispose();
    await host.close();
  }
});

it("useBlockReply starts a new lock namespace when the same conversation is visited again", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const held: (() => void)[] = [];
  const reply = vi
    .spyOn(client, "replyOutcome")
    .mockImplementation(
      () =>
        new Promise((resolve) => held.push(() => resolve({ accepted: false }))),
    );
  try {
    const { result } = renderHook(() => useBlockReply(client));
    act(() => void result.current.reply(card, accept));
    expect(reply).toHaveBeenCalledTimes(1);
    await act(() => client.switchConversation("conversation-a"));
    expect(result.current.isAnswered(card)).toBe(false);
    act(() => void result.current.reply(card, decline));
    expect(reply).toHaveBeenCalledTimes(2);
    await act(async () => held[0]!());
    expect(result.current.isAnswered(card)).toBe(true);
    await act(async () => held[1]!());
    expect(result.current.isAnswered(card)).toBe(false);
  } finally {
    client.dispose();
  }
});

it("usePlanView does not share expired confirmations between clients using one clock", async () => {
  const manual = createManualClock(100);
  const base = config();
  const options = {
    ...base,
    platform: { ...base.platform, clock: manual.clock },
  };
  const first = createWaypointClient(options);
  const second = createWaypointClient({
    ...options,
    accountId: "another-account",
  });
  try {
    await Promise.all([first.ready, second.ready]);
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    record.confirmation!.expiresAt = new Date(200).toISOString();
    first.setPlan(record);
    second.setPlan(structuredClone(record));
    const { result, rerender } = renderHook(
      ({ client }) => usePlanView(client),
      {
        initialProps: { client: first },
      },
    );
    const confirm = () =>
      result.current.view!.actions.find((entry) => entry.id === "confirm")!;
    await act(() => manual.advance(101));
    expect(confirm().available).toBe(false);
    await act(() => manual.advance(-150));
    rerender({ client: second });
    expect(confirm().available).toBe(true);
  } finally {
    cleanup();
    first.dispose();
    second.dispose();
  }
});

it("an uncommitted client replacement does not retire the visible client's card press", async () => {
  const first = createWaypointClient(config());
  const second = createWaypointClient({
    ...config(),
    accountId: "another-account",
  });
  const oldReply = vi
    .spyOn(first, "replyOutcome")
    .mockResolvedValue({ accepted: true });
  const newReply = vi
    .spyOn(second, "replyOutcome")
    .mockResolvedValue({ accepted: true });
  const held = new Promise<void>(() => {});
  let attempted = false;
  function Answer({ client }: { client: typeof first }) {
    const answers = useBlockReply(client);
    if (client === second) {
      attempted = true;
      throw held;
    }
    return (
      <button
        onClick={() =>
          void answers.reply(card, { kind: "action", actionId: "accept" }, "m1")
        }
      >
        Answer
      </button>
    );
  }
  function Host() {
    const [client, setClient] = useState(first);
    return (
      <>
        <button onClick={() => startTransition(() => setClient(second))}>
          Replace
        </button>
        <Suspense fallback={<p>Loading</p>}>
          <Answer client={client} />
        </Suspense>
      </>
    );
  }
  try {
    await Promise.all([first.ready, second.ready]);
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(attempted).toBe(true);
    expect(screen.queryByText("Loading")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(oldReply).toHaveBeenCalledTimes(1);
    expect(newReply).not.toHaveBeenCalled();
  } finally {
    first.dispose();
    second.dispose();
  }
});
