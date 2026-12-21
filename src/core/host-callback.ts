type Propagation = { error: unknown };
let propagating: Propagation | undefined;

export function takeHostError(): Propagation | null {
  const previous = propagating;
  propagating = undefined;
  return previous ?? null;
}

export function propagateHostError(error: unknown): never {
  const current = { error };
  propagating = current;
  // A handled synchronous failure must not hide a later async invocation.
  void Promise.resolve().then(() => {
    if (propagating === current) propagating = undefined;
  });
  throw error;
}

export function reportHostError(
  callback: string,
  error: unknown,
  previous: Propagation | null | undefined = propagating,
): void {
  propagating = undefined;
  if (previous && Object.is(previous.error, error)) return;
  try {
    console.error?.(`Waypoint ${callback} failed`, error);
  } catch {
    // A broken diagnostic sink must not replace the application's error.
  }
}
