// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { useClockDeadline } from "../../src/react/clock";
import { createManualClock } from "../support/client";

afterEach(cleanup);

it("refreshes at the injected deadline without a browser timer or store event", async () => {
  const manual = createManualClock(100);
  const { result, unmount } = renderHook(() =>
    useClockDeadline(manual.clock, 200),
  );
  expect(result.current.now).toBe(100);
  expect(manual.pending()).toBe(1);
  await act(() => manual.advance(99));
  expect(result.current.now < 200).toBe(true);
  await act(() => manual.advance(1));
  expect(result.current.now).toBe(200);
  expect(manual.pending()).toBe(0);
  unmount();
});

it("keeps expiry latched for the same deadline while returning the current time", async () => {
  const manual = createManualClock(100);
  const { result, rerender, unmount } = renderHook(() =>
    useClockDeadline(manual.clock, 200),
  );
  await act(() => manual.advance(100));
  expect(result.current.now).toBe(200);
  await act(() => manual.advance(-150));
  rerender();
  expect(result.current.now).toBe(50);
  expect(result.current.expired).toBe(true);
  expect(manual.pending()).toBe(0);
  unmount();
});

it.each([undefined, 300])(
  "retains expired deadline history across intervening deadline %s",
  async (intervening) => {
    const manual = createManualClock(100);
    const { result, rerender, unmount } = renderHook(
      ({ deadline }: { deadline: number | undefined }) =>
        useClockDeadline(manual.clock, deadline),
      { initialProps: { deadline: 200 as number | undefined } },
    );
    try {
      await act(() => manual.advance(100));
      expect(result.current.expired).toBe(true);
      rerender({ deadline: intervening });
      await act(() => manual.advance(-150));
      rerender({ deadline: 200 });
      expect(result.current).toEqual({ now: 50, expired: true });
      expect(manual.pending()).toBe(0);
    } finally {
      unmount();
    }
  },
);

it.each([NaN, Infinity, -Infinity])(
  "clears an invalid render reading %s for an unchanged future deadline",
  async (reading) => {
    const manual = createManualClock(100);
    const sample = vi.spyOn(manual.clock, "now").mockReturnValue(reading);
    const { result, rerender, unmount } = renderHook(() =>
      useClockDeadline(manual.clock, 200),
    );
    try {
      expect(result.current.expired).toBe(true);
      expect(Number.isFinite(result.current.now)).toBe(false);
      expect(manual.pending()).toBe(0);
      sample.mockRestore();
      rerender();
      expect(result.current).toEqual({ now: 100, expired: false });
      expect(manual.pending()).toBe(1);
      await act(() => manual.advance(100));
      expect(result.current.expired).toBe(true);
    } finally {
      sample.mockRestore();
      unmount();
    }
  },
);

it("clears expired deadline history when its clock or latching mode changes", async () => {
  const first = createManualClock(100);
  const second = createManualClock(50);
  const { result, rerender, unmount } = renderHook(
    ({ clock, latchExpiry }) => useClockDeadline(clock, 200, { latchExpiry }),
    { initialProps: { clock: first.clock, latchExpiry: true } },
  );
  try {
    await act(() => first.advance(100));
    expect(result.current.expired).toBe(true);
    rerender({ clock: second.clock, latchExpiry: true });
    expect(result.current.expired).toBe(false);
    await act(() => second.advance(150));
    expect(result.current.expired).toBe(true);
    await act(() => second.advance(-150));
    rerender({ clock: second.clock, latchExpiry: false });
    expect(result.current.expired).toBe(false);
    rerender({ clock: second.clock, latchExpiry: true });
    expect(result.current.expired).toBe(false);
  } finally {
    unmount();
  }
});

it("forgets a latched expiry when the deadline's owner changes", async () => {
  const manual = createManualClock(100);
  const first = {};
  const second = {};
  const { result, rerender, unmount } = renderHook(
    ({ owner }: { owner: object }) =>
      useClockDeadline(manual.clock, 200, {
        owner,
        identity: "plan-a",
        version: "issued-a",
      }),
    { initialProps: { owner: first } },
  );
  try {
    await act(() => manual.advance(100));
    expect(result.current.expired).toBe(true);
    await act(() => manual.advance(-150));
    rerender({ owner: first });
    expect(result.current.expired).toBe(true);
    rerender({ owner: second });
    expect(result.current.expired).toBe(false);
    expect(result.current.now).toBe(50);
    expect(manual.pending()).toBe(1);
  } finally {
    unmount();
  }
});

it("retains issuance history across an absent record and resets a reissue", async () => {
  const manual = createManualClock(100);
  const { result, rerender, unmount } = renderHook(
    ({
      deadline,
      version,
    }: {
      deadline: number | undefined;
      version: string | undefined;
    }) =>
      useClockDeadline(manual.clock, deadline, { identity: "plan-a", version }),
    {
      initialProps: {
        deadline: 200 as number | undefined,
        version: "issued-a" as string | undefined,
      },
    },
  );
  try {
    await act(() => manual.advance(100));
    expect(result.current.expired).toBe(true);
    rerender({ deadline: undefined, version: undefined });
    await act(() => manual.advance(-150));
    rerender({ deadline: 200, version: "issued-a" });
    expect(result.current.expired).toBe(true);
    rerender({ deadline: 200, version: "issued-b" });
    expect(result.current.expired).toBe(false);
  } finally {
    unmount();
  }
});

it("retains an expired issuance after another issuance was displayed", async () => {
  const manual = createManualClock(100);
  const { result, rerender, unmount } = renderHook(
    ({ deadline, version }: { deadline: number; version: string }) =>
      useClockDeadline(manual.clock, deadline, { identity: "plan-a", version }),
    { initialProps: { deadline: 200, version: "issued-a" } },
  );
  try {
    await act(() => manual.advance(101));
    expect(result.current.expired).toBe(true);
    rerender({ deadline: 400, version: "issued-b" });
    expect(result.current.expired).toBe(false);
    await act(() => manual.advance(-150));
    rerender({ deadline: 200, version: "issued-a" });
    expect(result.current.expired).toBe(true);
  } finally {
    unmount();
  }
});

it.each(["identity", "version"] as const)(
  "bounds expired confirmation history to the most recent 64 entries across %s changes",
  async (axis) => {
    const manual = createManualClock(100);
    const owner = (index: number) => ({
      identity: axis === "identity" ? `plan-${index}` : "plan",
      version: axis === "version" ? `issued-${index}` : "issued",
    });
    const { result, rerender, unmount } = renderHook(
      (options: { identity: string; version: string }) =>
        useClockDeadline(manual.clock, 200, options),
      { initialProps: owner(0) },
    );
    try {
      await act(() => manual.advance(101));
      expect(result.current.expired).toBe(true);
      for (let index = 1; index <= 64; index++) {
        rerender(owner(index));
        expect(result.current.expired).toBe(true);
      }
      rerender(owner(1));
      rerender(owner(65));
      await act(() => manual.advance(-150));
      rerender(owner(0));
      expect(result.current.expired).toBe(false);
      rerender(owner(2));
      expect(result.current.expired).toBe(false);
      rerender(owner(1));
      expect(result.current.expired).toBe(true);
      for (let index = 3; index <= 65; index++) {
        rerender(owner(index));
        expect(result.current.expired).toBe(true);
      }
      expect(manual.pending()).toBe(0);
    } finally {
      unmount();
    }
  },
);

it("does not arm timers for non-finite render readings", () => {
  const observations = [NaN, Infinity, -Infinity].map((now) => {
    const manual = createManualClock(100);
    vi.spyOn(manual.clock, "now").mockReturnValue(now);
    const schedule = vi.spyOn(manual.clock, "setTimeout");
    const { result, unmount } = renderHook(() =>
      useClockDeadline(manual.clock, 200),
    );
    const observation = {
      finite: Number.isFinite(result.current.now),
      scheduled: schedule.mock.calls.length,
      pending: manual.pending(),
    };
    unmount();
    expect(manual.pending()).toBe(0);
    return observation;
  });
  expect(observations).toEqual(
    [NaN, Infinity, -Infinity].map(() => ({
      finite: false,
      scheduled: 0,
      pending: 0,
    })),
  );
});

it("does not arm timers when the clock becomes non-finite during effect setup", () => {
  const observations = [NaN, Infinity, -Infinity].map((now) => {
    const manual = createManualClock(100);
    vi.spyOn(manual.clock, "now").mockReturnValueOnce(100).mockReturnValue(now);
    const schedule = vi.spyOn(manual.clock, "setTimeout");
    const { result, unmount } = renderHook(() =>
      useClockDeadline(manual.clock, 200),
    );
    const observation = {
      finite: Number.isFinite(result.current.now),
      scheduled: schedule.mock.calls.length,
      pending: manual.pending(),
    };
    unmount();
    expect(manual.pending()).toBe(0);
    return observation;
  });
  expect(observations).toEqual(
    [NaN, Infinity, -Infinity].map(() => ({
      finite: false,
      scheduled: 0,
      pending: 0,
    })),
  );
});

it("expires alternating valid and invalid clock readings without repeated refreshes", () => {
  const manual = createManualClock(100);
  let reads = 0;
  vi.spyOn(manual.clock, "now").mockImplementation(() =>
    reads++ % 2 === 0 ? 100 : NaN,
  );
  const schedule = vi.spyOn(manual.clock, "setTimeout");
  const { result, unmount } = renderHook(() =>
    useClockDeadline(manual.clock, 200),
  );
  expect(Number.isFinite(result.current.now)).toBe(false);
  expect(schedule).not.toHaveBeenCalled();
  expect(manual.pending()).toBe(0);
  unmount();
});

it("rearms a future deadline from the current clock after a backwards step", () => {
  const manual = createManualClock(100);
  let now = 100;
  let callback!: () => void;
  vi.spyOn(manual.clock, "now").mockImplementation(() => now);
  const schedule = vi
    .spyOn(manual.clock, "setTimeout")
    .mockImplementation((fn) => {
      callback = fn;
      return "timer";
    });
  const { result, rerender, unmount } = renderHook(() =>
    useClockDeadline(manual.clock, 200),
  );
  now = 199;
  rerender();
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 1);
  now = 0;
  act(() => callback());
  expect(result.current.now).toBe(0);
  expect(result.current.expired).toBe(false);
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 200);
  now = 200;
  act(() => callback());
  expect(result.current.now).toBe(200);
  unmount();
});

it("rechecks an early callback until the injected clock reaches the deadline", async () => {
  const manual = createManualClock(100);
  let early!: () => void;
  const schedule = vi.spyOn(manual.clock, "setTimeout");
  schedule.mockImplementationOnce((fn) => {
    early = fn;
    return "early";
  });
  const { result } = renderHook(() => useClockDeadline(manual.clock, 200));
  act(() => early());
  expect(result.current.now).toBe(100);
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 100);
  await act(() => manual.advance(100));
  expect(result.current.now).toBe(200);
  expect(manual.pending()).toBe(0);
});

it("refreshes if the deadline passes between render and effect setup", () => {
  const manual = createManualClock();
  vi.spyOn(manual.clock, "now").mockReturnValueOnce(100).mockReturnValue(200);
  const { result } = renderHook(() => useClockDeadline(manual.clock, 200));
  expect(result.current.now).toBe(200);
  expect(manual.pending()).toBe(0);
});

it.each([undefined, NaN, Infinity, -Infinity, 100, 99])(
  "does not schedule an absent, invalid or elapsed deadline %s",
  (deadline) => {
    const manual = createManualClock(100);
    const { result } = renderHook(() =>
      useClockDeadline(manual.clock, deadline),
    );
    expect(result.current.now).toBe(100);
    expect(manual.pending()).toBe(0);
  },
);

it("cancels a replaced deadline and releases its timer on unmount", async () => {
  const manual = createManualClock(100);
  const { result, rerender, unmount } = renderHook(
    ({ deadline }) => useClockDeadline(manual.clock, deadline),
    { initialProps: { deadline: 200 } },
  );
  rerender({ deadline: 300 });
  expect(manual.pending()).toBe(1);
  await act(() => manual.advance(100));
  expect(result.current.now < 300).toBe(true);
  unmount();
  expect(manual.pending()).toBe(0);
});

it("switches to an earlier clock even when the deadline is unchanged", async () => {
  const first = createManualClock(500);
  const second = createManualClock(100);
  const { result, rerender, unmount } = renderHook(
    ({ clock }) => useClockDeadline(clock, 600),
    { initialProps: { clock: first.clock } },
  );
  expect(first.pending()).toBe(1);
  rerender({ clock: second.clock });
  expect(result.current.now).toBe(100);
  expect(first.pending()).toBe(0);
  expect(second.pending()).toBe(1);
  await act(() => first.advance(100));
  expect(result.current.now).toBe(100);
  await act(() => second.advance(500));
  expect(result.current.now).toBe(600);
  unmount();
  expect(second.pending()).toBe(0);
});

it("cleans up StrictMode's first effect before scheduling its replacement", () => {
  const manual = createManualClock(100);
  const { unmount } = renderHook(() => useClockDeadline(manual.clock, 200), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <StrictMode>{children}</StrictMode>
    ),
  });
  expect(manual.pending()).toBe(1);
  unmount();
  expect(manual.pending()).toBe(0);
});

it("recovers an invalid effect sample when finite render readings stay unchanged", () => {
  const manual = createManualClock(100);
  let invalid = true;
  let reads = 0;
  vi.spyOn(manual.clock, "now").mockImplementation(() =>
    reads++ % 2 === 0 || !invalid ? 100 : NaN,
  );
  const { result, rerender } = renderHook(() =>
    useClockDeadline(manual.clock, 200),
  );
  expect(result.current.expired).toBe(true);
  expect(Number.isFinite(result.current.now)).toBe(false);
  expect(manual.pending()).toBe(0);
  invalid = false;
  rerender();
  expect(result.current).toEqual({ now: 100, expired: false });
  expect(manual.pending()).toBe(1);
});

it("splits a far-future deadline into timer-safe waits", async () => {
  const maximum = 2_147_483_647;
  const manual = createManualClock(0);
  const schedule = vi.spyOn(manual.clock, "setTimeout");
  const { result } = renderHook(() =>
    useClockDeadline(manual.clock, maximum + 100),
  );
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), maximum);
  await act(() => manual.advance(maximum));
  expect(result.current.now).toBe(maximum);
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 100);
  await act(() => manual.advance(100));
  expect(result.current.now).toBe(maximum + 100);
  expect(manual.pending()).toBe(0);
});
