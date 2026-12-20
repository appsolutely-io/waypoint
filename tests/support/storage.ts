import type { StoragePort } from "../../src/core/client";

/**
 * Storage kept in a map the test can read. `write`, when given, runs before
 * each value is stored, so a test can hold or fail a save.
 */
export function memoryStorage(
  write?: (key: string, value: string) => Promise<void>,
) {
  const values = new Map<string, string>();
  const storage: StoragePort = {
    get: (key) => values.get(key) ?? null,
    set: write
      ? async (key, value) => {
          await write(key, value);
          values.set(key, value);
        }
      : (key, value) => {
          values.set(key, value);
        },
    remove: (key) => {
      values.delete(key);
    },
  };
  return { values, storage };
}
