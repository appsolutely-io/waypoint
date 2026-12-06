import { useEffect, useState } from "react";
import type { PlatformPorts } from "../core/client";

const MAX_TIMEOUT_MS = 2_147_483_647;

export function useClockDeadline(
  clock: PlatformPorts["clock"],
  deadline: number | undefined,
): number {
  const [check, rerender] = useState(0);
  const now = clock.now();
  useEffect(() => {
    if (deadline === undefined || !Number.isFinite(deadline)) return;
    const wait = deadline - clock.now();
    if (wait <= 0) {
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
