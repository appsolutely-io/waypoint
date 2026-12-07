import { useEffect, useRef, useState } from "react";
import type { PlatformPorts } from "../core/client";

const MAX_TIMEOUT_MS = 2_147_483_647;

export function useClockDeadline(
  clock: PlatformPorts["clock"],
  deadline: number | undefined,
  { latchExpiry = true }: { latchExpiry?: boolean } = {},
): { now: number; expired: boolean } {
  const [, rerender] = useState(0);
  const observed = useRef({
    clock,
    deadline,
    latchExpiry,
    expired: false,
    invalid: false,
  });
  const previous =
    observed.current.clock === clock &&
    Object.is(observed.current.deadline, deadline) &&
    observed.current.latchExpiry === latchExpiry
      ? observed.current
      : { expired: false, invalid: false };
  const sampled = clock.now();
  const invalid = previous.invalid || !Number.isFinite(sampled);
  const passed =
    (latchExpiry && previous.expired) ||
    (Number.isFinite(sampled) && deadline !== undefined && sampled >= deadline);
  const expired =
    deadline !== undefined && (!Number.isFinite(deadline) || invalid || passed);
  const now = invalid ? NaN : sampled;
  // Equal render readings can hide recovery from an invalid effect sample.
  useEffect(() => {
    const current = clock.now();
    const nextInvalid = !Number.isFinite(sampled) || !Number.isFinite(current);
    const nextPassed =
      (latchExpiry && passed) ||
      (Number.isFinite(current) &&
        deadline !== undefined &&
        current >= deadline);
    const nextExpired =
      deadline !== undefined &&
      (!Number.isFinite(deadline) || nextInvalid || nextPassed);
    observed.current = {
      clock,
      deadline,
      latchExpiry,
      expired: latchExpiry && nextPassed,
      invalid: nextInvalid,
    };
    if (nextExpired !== expired || nextInvalid !== invalid)
      rerender((value) => value + 1);
    if (deadline === undefined || nextExpired) return;
    let active = true;
    // Browser-backed clocks overflow waits beyond a signed 32-bit integer.
    const timer = clock.setTimeout(
      () => {
        if (active) rerender((value) => value + 1);
      },
      Math.min(Math.max(deadline - current, 1), MAX_TIMEOUT_MS),
    );
    return () => {
      active = false;
      clock.clearTimeout(timer);
    };
  });
  return { now, expired };
}
