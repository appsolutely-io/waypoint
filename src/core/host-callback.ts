export const FORM_SESSION_RECEIVE_CALLBACK: string = "formSession.receive";
export const STORAGE_GET_CALLBACK: string = "storage.get";
export const TRANSPORT_NEGOTIATE_CALLBACK: string = "transport.negotiate";
export const TRANSPORT_SEND_CALLBACK: string = "transport.send";

// The cancellation answer of work the core cannot cancel (a storage write, a
// callback that only observes): its failure is always a host failure. The
// reporting functions require an answer, so a site cannot leave it out; one
// with nothing to cancel passes this value, or `() => NOT_CANCELLED` where a
// test is expected.
export const NOT_CANCELLED: boolean = false;

// The `contained` answer of a caller that has decided no completed read can be
// involved in its publication: a subscriber that throws reaches whoever caused
// the publication. The functions that publish require the answer, so a caller
// cannot forget it; one that can run under a completed read passes its own
// `contained` instead.
export const UNCONTAINED: boolean = false;

// The intrinsic observes native Promises across realms without calling a
// host-defined `then`. Only-called results retain their identity and reaction
// order; touching another thenable could start work the core never awaited.
export function hostCallback<T>(callback: string, invoke: () => T): T {
  return observed(callback, invoke, false, () => NOT_CANCELLED) as T;
}

// Resolve exactly as await would, without a preliminary `then` read. Promises
// with the intrinsic constructor keep their identity; values keep the await boundary.
// Invocation throws stay synchronous, and cancelled work is not reported.
export function awaitedCallback<T>(
  callback: string,
  invoke: () => T,
  cancelled: () => boolean,
): Promise<Awaited<T>> {
  return observed(callback, invoke, true, cancelled) as Promise<Awaited<T>>;
}

function observed<T>(
  callback: string,
  invoke: () => T,
  awaited: boolean,
  cancelled: () => boolean,
): T | Promise<Awaited<T>> {
  const report = (error: unknown) =>
    reportHostError(callback, error, cancelled());
  try {
    const returned = invoke();
    const result = awaited ? Promise.resolve(returned) : returned;
    try {
      Promise.prototype.then.call(result, undefined, report);
    } catch {
      // Non-Promises and a throwing species must not turn observation into a
      // host failure or replace the callback's result.
    }
    return result;
  } catch (error) {
    report(error);
    throw error;
  }
}

// Reports one host failure as a console diagnostic, unless the work the
// callback belongs to was already cancelled: that failure is cancellation the
// core asked for, not a host failure.
export function reportHostError(
  callback: string,
  error: unknown,
  cancelled: boolean,
): void {
  if (cancelled) return;
  try {
    console.error?.(`Waypoint ${callback} failed`, error);
  } catch {
    // A diagnostic sink that throws, or a console that does not exist at all,
    // must not replace the application's error. A console without an `error`
    // method is already skipped by the optional call.
  }
}

// Calls a platform method under its configuration path, so every module that
// reads the platform directly reports a failure once and under the same name,
// whether the method throws or returns a rejecting Promise.
export const hostRead = <T extends Record<K, () => unknown>, K extends string>(
  path: string,
  target: T,
  key: K,
): ReturnType<T[K]> =>
  hostCallback(`${path}.${key}`, () => target[key]() as ReturnType<T[K]>);
