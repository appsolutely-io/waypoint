import { production } from "./production";

const reported = new Set<string>();

/**
 * What a formatter shows for a key its catalogue lacks: the key itself, so
 * a label is never empty. In development the gap is also reported, once per
 * catalogue and key, as a console warning, so a host finds it without a
 * render loop flooding the console or one missing label taking the UI down.
 */
export function missingMessage(catalogue: string, key: string): string {
  if (!production()) {
    const id = `${catalogue}\u0000${key}`;
    if (!reported.has(id)) {
      reported.add(id);
      console.warn(`waypoint: the ${catalogue} catalogue has no "${key}"`);
    }
  }
  return key;
}
