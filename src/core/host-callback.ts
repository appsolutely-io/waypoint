export const FORM_SESSION_RECEIVE_CALLBACK: string = "formSession.receive";
export const PLATFORM_CLOCK_NOW_CALLBACK: string = "platform.clock.now";
export const PLATFORM_IDS_CALLBACK: string = "platform.ids";
export const PLATFORM_ONLINE_CALLBACK: string = "platform.online";
export const PLATFORM_VISIBILITY_CALLBACK: string = "platform.visibility";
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

// The platform callbacks every module calls directly, so a failure is
// reported once under the same name wherever it happens.
export const hostNow = (config: {
  platform: { clock: { now(): number } };
}): number =>
  hostCallback(PLATFORM_CLOCK_NOW_CALLBACK, () => config.platform.clock.now());
export const hostId = (config: { platform: { ids(): string } }): string =>
  hostCallback(PLATFORM_IDS_CALLBACK, () => config.platform.ids());
export const hostOnline = (config: {
  platform: { online(): boolean };
}): boolean =>
  hostCallback(PLATFORM_ONLINE_CALLBACK, () => config.platform.online());
export const hostVisible = (config: {
  platform: { visibility(): boolean };
}): boolean =>
  hostCallback(PLATFORM_VISIBILITY_CALLBACK, () =>
    config.platform.visibility(),
  );
