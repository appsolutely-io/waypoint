export const FORM_SESSION_RECEIVE_CALLBACK: string = "formSession.receive";
export const STORAGE_GET_CALLBACK: string = "storage.get";
export const TRANSPORT_NEGOTIATE_CALLBACK: string = "transport.negotiate";
export const TRANSPORT_SEND_CALLBACK: string = "transport.send";

// Calls a host callback and reports whatever it throws synchronously or
// rejects with, leaving the result and the error themselves untouched. A
// returned Promise is observed without being replaced, so the host's own
// consumers keep their existing reaction order; only a native Promise is
// observed, because calling `then` on another thenable again could start its
// work a second time.
export function hostCallback<T>(callback: string, invoke: () => T): T {
  try {
    const result = invoke();
    if (result instanceof Promise)
      result.catch((error: unknown) => reportHostError(callback, error));
    return result;
  } catch (error) {
    reportHostError(callback, error);
    throw error;
  }
}

export function reportHostError(callback: string, error: unknown): void {
  try {
    console.error?.(`Waypoint ${callback} failed`, error);
  } catch {
    // A broken diagnostic sink must not replace the application's error.
  }
}

// Calls a platform method that answers synchronously and reports a throw
// under its configuration path, so every module that reads the platform
// directly reports a failure once and under the same name.
export const hostRead = <T extends Record<K, () => unknown>, K extends string>(
  path: string,
  target: T,
  key: K,
): ReturnType<T[K]> => {
  try {
    return target[key]() as ReturnType<T[K]>;
  } catch (error) {
    reportHostError(`${path}.${key}`, error);
    throw error;
  }
};
