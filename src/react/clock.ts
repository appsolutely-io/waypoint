import { useEffect, useState } from "react";
import type { PlatformPorts } from "../core/client";
import { MAX_TIMEOUT_MS, type RetryWait } from "../core/retry-wait";
import { useOwnedValue } from "./headless";

const MAX_EXPIRED_DEADLINES: number = 64;

export function useClockDeadline(
  clock: PlatformPorts["clock"],
  target: number | Pick<RetryWait, "deadline"> | undefined,
  {
    latchExpiry = true,
    owner,
    identity,
    version,
  }: {
    latchExpiry?: boolean;
    owner?: object;
    identity?: string;
    version?: string;
  } = {},
): { now: number; expired: boolean } {
  const [, rerender] = useState(0);
  // What was observed belongs to its owner: another owner starts afresh.
  const history = useOwnedValue(owner, () => ({
    current: {
      clock,
      latchExpiry,
      identity,
      version,
      expired: new Set<string>(),
    },
  }));
  const currentVersion =
    version ??
    (history.current.identity === identity
      ? history.current.version
      : undefined);
  const currentHistory =
    history.current.clock === clock &&
    history.current.latchExpiry === latchExpiry
      ? history.current.expired
      : new Set<string>();
  const deadlineKey = (value: number): string =>
    JSON.stringify([identity, currentVersion, value]);
  const sampled = clock.now();
  const deadline =
    typeof target === "object" ? target.deadline(sampled) : target;
  const observed = useOwnedValue(owner, () => ({
    current: {
      clock,
      deadline,
      latchExpiry,
      identity,
      version: currentVersion,
      invalid: false,
    },
  }));
  const previous =
    observed.current.clock === clock &&
    Object.is(observed.current.deadline, deadline) &&
    observed.current.latchExpiry === latchExpiry &&
    observed.current.identity === identity &&
    observed.current.version === currentVersion
      ? observed.current
      : { invalid: false };
  const invalid = previous.invalid || !Number.isFinite(sampled);
  const passed =
    (latchExpiry &&
      deadline !== undefined &&
      currentHistory.has(deadlineKey(deadline))) ||
    (Number.isFinite(sampled) && deadline !== undefined && sampled >= deadline);
  const expired =
    deadline !== undefined && (!Number.isFinite(deadline) || invalid || passed);
  const now = invalid ? NaN : sampled;
  // Equal render readings can hide recovery from an invalid effect sample.
  useEffect(() => {
    const current = clock.now();
    const currentDeadline =
      typeof target === "object" ? target.deadline(current) : target;
    const nextInvalid = !Number.isFinite(sampled) || !Number.isFinite(current);
    const nextPassed =
      (latchExpiry &&
        (passed ||
          (currentDeadline !== undefined &&
            currentHistory.has(deadlineKey(currentDeadline))))) ||
      (Number.isFinite(current) &&
        currentDeadline !== undefined &&
        current >= currentDeadline);
    const nextExpired =
      currentDeadline !== undefined &&
      (!Number.isFinite(currentDeadline) || nextInvalid || nextPassed);
    history.current = {
      clock,
      latchExpiry,
      identity,
      version: currentVersion,
      expired: currentHistory,
    };
    if (
      latchExpiry &&
      nextPassed &&
      currentDeadline !== undefined &&
      Number.isFinite(currentDeadline)
    ) {
      const key = deadlineKey(currentDeadline);
      currentHistory.delete(key);
      currentHistory.add(key);
      if (currentHistory.size > MAX_EXPIRED_DEADLINES) {
        const oldest = currentHistory.values().next();
        if (!oldest.done) currentHistory.delete(oldest.value);
      }
    }
    observed.current = {
      clock,
      deadline: currentDeadline,
      latchExpiry,
      identity,
      version: currentVersion,
      invalid: nextInvalid,
    };
    if (
      nextExpired !== expired ||
      nextInvalid !== invalid ||
      !Object.is(currentDeadline, deadline)
    )
      rerender((value) => value + 1);
    if (currentDeadline === undefined || nextExpired) return;
    let active = true;
    // Browser-backed clocks overflow waits beyond a signed 32-bit integer.
    const timer = clock.setTimeout(
      () => {
        if (active) rerender((value) => value + 1);
      },
      Math.min(Math.max(currentDeadline - current, 1), MAX_TIMEOUT_MS),
    );
    return () => {
      active = false;
      clock.clearTimeout(timer);
    };
  });
  return { now, expired };
}
