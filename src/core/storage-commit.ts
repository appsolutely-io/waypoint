import { reportHostError, STORAGE_GET_CALLBACK } from "./host-callback";
import type { StoragePort } from "./client";
import { revisionOf, storageLocks, type StoredRecord } from "./stored-record";
// Loaded on first use by the client's storage writes, outside the core
// bundle.
// Cross-runtime commits require compareAndSet or a Web Lock shared by all
// cooperating writers for the key and origin. Without either, read-back is
// best effort: concurrent writers can both observe success and lose edits.
// Within one runtime commits through the same port run one at a time.
const queues = new WeakMap<StoragePort, Map<string, Promise<unknown>>>();
function parse(raw: string | null): StoredRecord | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null
      ? (value as StoredRecord)
      : null;
  } catch {
    return null;
  }
}
/**
 * Builds the next record from the stored one and commits it. `build`
 * returns `null` to drop the write. Resolves to the committed revision, or
 * `undefined` when the write was dropped.
 */
export function commitRecord(
  port: StoragePort,
  key: string,
  build: (
    stored: StoredRecord | null,
    revision: number,
  ) => Record<string, unknown> | null,
): Promise<number | undefined> {
  const read = () => {
    try {
      const result = port.get(key);
      if (result !== null && typeof result !== "string")
        void Promise.resolve(result).catch((error: unknown) => {
          reportHostError(STORAGE_GET_CALLBACK, error);
        });
      return result;
    } catch (error) {
      reportHostError(STORAGE_GET_CALLBACK, error);
      throw error;
    }
  };
  const attempt = async (verify: boolean) => {
    const raw = await read();
    const stored = parse(raw);
    const revision = revisionOf(stored);
    const next = build(stored, revision);
    if (!next) return { done: true, committed: undefined };
    const value = JSON.stringify({ ...next, revision: revision + 1 });
    if (port.compareAndSet) {
      try {
        if (!(await port.compareAndSet!(key, raw, value)))
          return { done: false, committed: undefined };
      } catch (error) {
        reportHostError("storage.compareAndSet", error);
        throw error;
      }
    } else {
      try {
        await port.set(key, value);
      } catch (error) {
        reportHostError("storage.set", error);
        throw error;
      }
      // Detect only an overwrite visible now; a later write can still erase
      // this commit after both writers observed their own values.
      if (verify && (await read()) !== value)
        return { done: false, committed: undefined };
    }
    return { done: true, committed: revision + 1 };
  };
  const run = async () => {
    const locks = port.compareAndSet ? undefined : storageLocks();
    const once = () => attempt(!locks);
    for (let round = 0; round < 5; round++) {
      const result = locks
        ? await locks.request(`waypoint-storage:${key}`, once)
        : await once();
      if (result.done) return result.committed;
    }
    throw new Error("Storage revision conflict");
  };
  let byKey = queues.get(port);
  if (!byKey) queues.set(port, (byKey = new Map()));
  const result = (byKey.get(key) ?? Promise.resolve()).then(run, run);
  byKey.set(
    key,
    result.catch(() => {}),
  );
  return result;
}
