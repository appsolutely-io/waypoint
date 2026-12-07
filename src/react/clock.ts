import { useEffect, useRef, useState } from "react";
import type { PlatformPorts } from "../core/client";

const MAX_TIMEOUT_MS = 2_147_483_647;

export function useClockDeadline(
  clock: PlatformPorts["clock"],
  deadline: number | undefined,
): number {
  const [check, rerender] = useState(0);
  // Expired decisions must survive clock corrections and invalid samples.
  const sampled = clock.now();
  const reading = Number.isFinite(sampled) ? sampled : Infinity;
  const observed = useRef({ clock, now: reading });
  const now =
    observed.current.clock === clock
      ? Math.max(observed.current.now, reading)
      : reading;
  useEffect(() => {
    observed.current = { clock, now };
    if (
      deadline === undefined ||
      !Number.isFinite(deadline) ||
      !Number.isFinite(now)
    )
      return;
    const current = clock.now();
    const latest = Number.isFinite(current) ? Math.max(now, current) : Infinity;
    observed.current.now = latest;
    const wait = deadline - current;
    if (latest >= deadline) {
      if (now < deadline) rerender((value) => value + 1);
      return;
    }
    let active = true;
    // Browser-backed clocks overflow waits beyond a signed 32-bit integer.
    const timer = clock.setTimeout(
      () => {
        if (active) rerender((value) => value + 1);
      },
      Math.min(Math.max(wait, 1), MAX_TIMEOUT_MS),
    );
    return () => {
      active = false;
      clock.clearTimeout(timer);
    };
  }, [clock, deadline, now, check]);
  return now;
}
