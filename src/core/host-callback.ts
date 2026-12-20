export function reportHostError(callback: string, error: unknown): void {
  try {
    console.error?.(`Waypoint ${callback} failed`, error);
  } catch {
    // A broken diagnostic sink must not replace the application's error.
  }
}
