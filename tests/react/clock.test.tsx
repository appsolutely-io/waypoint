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
  expect(result.current).toBe(100);
  expect(manual.pending()).toBe(1);
  await act(() => manual.advance(99));
  expect(result.current < 200).toBe(true);
  await act(() => manual.advance(1));
  expect(result.current).toBe(200);
  expect(manual.pending()).toBe(0);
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
  expect(result.current).toBe(100);
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 100);
  await act(() => manual.advance(100));
  expect(result.current).toBe(200);
  expect(manual.pending()).toBe(0);
});

it("refreshes if the deadline passes between render and effect setup", () => {
  const manual = createManualClock();
  vi.spyOn(manual.clock, "now").mockReturnValueOnce(100).mockReturnValue(200);
  const { result } = renderHook(() => useClockDeadline(manual.clock, 200));
  expect(result.current).toBe(200);
  expect(manual.pending()).toBe(0);
});

it.each([undefined, NaN, Infinity, -Infinity, 100, 99])(
  "does not schedule an absent, invalid or elapsed deadline %s",
  (deadline) => {
    const manual = createManualClock(100);
    const { result } = renderHook(() =>
      useClockDeadline(manual.clock, deadline),
    );
    expect(result.current).toBe(100);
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
  expect(result.current < 300).toBe(true);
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
  expect(result.current).toBe(100);
  expect(first.pending()).toBe(0);
  expect(second.pending()).toBe(1);
  await act(() => first.advance(100));
  expect(result.current).toBe(100);
  await act(() => second.advance(500));
  expect(result.current).toBe(600);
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

it("splits a far-future deadline into timer-safe waits", async () => {
  const maximum = 2_147_483_647;
  const manual = createManualClock(0);
  const schedule = vi.spyOn(manual.clock, "setTimeout");
  const { result } = renderHook(() =>
    useClockDeadline(manual.clock, maximum + 100),
  );
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), maximum);
  await act(() => manual.advance(maximum));
  expect(result.current).toBe(maximum);
  expect(schedule).toHaveBeenLastCalledWith(expect.any(Function), 100);
  await act(() => manual.advance(100));
  expect(result.current).toBe(maximum + 100);
  expect(manual.pending()).toBe(0);
});
