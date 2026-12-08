import { production } from "./production";

const reported = new Set<string>();

// One development warning per id, so a render loop does not flood the
// console.
function reportOnce(id: string, text: string): void {
  if (production() || reported.has(id)) return;
  reported.add(id);
  console.warn(text);
}

/**
 * What a formatter shows for a key its catalogue lacks: the key itself, so
 * a label is never empty. In development the gap is also reported, once per
 * catalogue and key, as a console warning, so a host finds it without a
 * render loop flooding the console or one missing label taking the UI down.
 */
export function missingMessage(catalogue: string, key: string): string {
  reportOnce(
    `${catalogue}\u0000${key}`,
    `waypoint: the ${catalogue} catalogue has no "${key}"`,
  );
  return key;
}

/**
 * The recovery keys the panel no longer shows. Kept here, beside the
 * formatters' own reporting, so checking a key does not pull the lazily
 * loaded recovery catalogue into the main bundle.
 */
export const DEPRECATED_MESSAGE_KEYS: ReadonlySet<string> = new Set([
  "chat.recovery.undoSelected",
  "chat.recovery.continue",
  "chat.recovery.notAvailableYet",
]);

/**
 * Reports, once per catalogue and key in development, that a host formatted
 * a deprecated key. The text itself is still returned by the formatter.
 */
export function deprecatedMessage(catalogue: string, key: string): void {
  if (!DEPRECATED_MESSAGE_KEYS.has(key)) return;
  reportOnce(
    `deprecated\u0000${catalogue}\u0000${key}`,
    `waypoint: the ${catalogue} catalogue's "${key}" is deprecated; the recovery panel no longer shows it`,
  );
}

/** Reports, once per id in development, a press of a deprecated action id. */
export function deprecatedPress(id: string): void {
  reportOnce(
    `press\u0000${id}`,
    `waypoint: usePlanView().press("${id}") is deprecated; no plan view offers this action and the press does nothing`,
  );
}
