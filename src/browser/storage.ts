import type { StoragePort } from "../core/client";
import { createBrowserPlatform } from "./platform";

export const STORAGE_DATABASE = "waypoint-browser-v1";
export const STORAGE_RECORDS = "records";
export const STORAGE_GENERATIONS = "generations";
export const STORAGE_DEADLINE_MS = 5000;
const STORES = [STORAGE_RECORDS, STORAGE_GENERATIONS];
let cached: IDBDatabase | undefined;
let opening: Promise<IDBDatabase> | undefined;

export interface BrowserStorageOptions {
  /** Stable server identity plus signed-in account identity; never credentials. */
  readonly scope: string;
}
export interface BrowserStorage extends StoragePort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  compareAndSet(
    key: string,
    expected: string | null,
    value: string,
  ): Promise<boolean>;
  /**
   * Erases this scope and immediately revokes this handle.
   * Each tab must stop scoped clients and clear its own handles.
   * Wait for every tab's clears before changing credentials or starting a session.
   * An unreachable tab can still write; wait for its clear confirmation.
   * Do not replay an old sign-out clear after another session starts.
   */
  clear(): Promise<void>;
}

function unavailable(): Error {
  return new Error("Browser storage unavailable");
}
function deadline(expire: () => void, delay = STORAGE_DEADLINE_MS): () => void {
  let extended = false;
  // Monotonic browser clocks may stop during OS sleep; wall time detects late delivery.
  let expected = Date.now() + delay;
  let timer: ReturnType<typeof setTimeout>;
  const check = (): void => {
    if (!extended && Date.now() - expected >= STORAGE_DEADLINE_MS) {
      extended = true;
      expected = Date.now() + STORAGE_DEADLINE_MS;
      timer = setTimeout(check, STORAGE_DEADLINE_MS);
    } else expire();
  };
  timer = setTimeout(check, Math.max(0, delay));
  return () => clearTimeout(timer);
}
function drop(db: IDBDatabase): void {
  if (cached === db) cached = undefined;
}
function connect(): Promise<IDBDatabase> {
  if (cached) return Promise.resolve(cached);
  if (opening) return opening;
  let request: IDBOpenDBRequest;
  try {
    if (!globalThis.indexedDB) return Promise.reject(unavailable());
    request = globalThis.indexedDB.open(STORAGE_DATABASE, 1);
  } catch {
    return Promise.reject(unavailable());
  }
  const pending = new Promise<IDBDatabase>((resolve, reject) => {
    const cancel = deadline(() => reject(unavailable()));
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(STORAGE_RECORDS);
      request.result.createObjectStore(STORAGE_GENERATIONS);
    });
    request.addEventListener("success", () => {
      cancel();
      const db = request.result;
      const previous = cached;
      cached = db;
      if (previous && previous !== db) previous.close();
      db.addEventListener("versionchange", () => {
        drop(db);
        db.close();
      });
      db.addEventListener("close", () => drop(db));
      if (opening === pending) opening = undefined;
      resolve(db);
    });
    request.addEventListener("error", () => {
      cancel();
      if (opening === pending) opening = undefined;
      reject(unavailable());
    });
  });
  // Expiry cannot release a native request that may still be blocking the database.
  opening = pending;
  return pending;
}

/**
 * Creates a lazy IndexedDB store isolated by server and account scope.
 * Construction is safe in Node and during server rendering; operations can reject.
 * Browsers may evict this data, so it is not an authoritative record or credential store.
 *
 * @param options - The stable server/account scope for this handle.
 */
export function createBrowserStorage({
  scope,
}: BrowserStorageOptions): BrowserStorage {
  if (typeof scope !== "string" || !scope)
    throw new TypeError("A storage scope is required");
  let binding: { readonly generation: string | undefined } | undefined;
  let revoked = false;
  const platform = createBrowserPlatform();
  const check = (clearing: boolean): void => {
    if (revoked && !clearing) throw new Error("Storage scope cleared");
  };
  const run = async <T>(
    mode: IDBTransactionMode,
    work: (tx: IDBTransaction, done: (value: T) => void) => void,
    clearing = false,
  ): Promise<T> => {
    check(clearing);
    let db = await connect();
    const started = performance.now();
    const transaction = (): IDBTransaction => {
      check(clearing);
      return db.transaction(
        STORES,
        mode,
        mode === "readwrite" ? { durability: "strict" } : undefined,
      );
    };
    let tx: IDBTransaction;
    try {
      tx = transaction();
    } catch (error) {
      if (revoked && !clearing) throw error;
      if (
        !(error instanceof DOMException) ||
        error.name !== "InvalidStateError"
      )
        throw error;
      drop(db);
      db = await new Promise<IDBDatabase>((resolve, reject) => {
        const cancel = deadline(
          () => reject(unavailable()),
          STORAGE_DEADLINE_MS - (performance.now() - started),
        );
        void connect().then(
          (value) => {
            cancel();
            resolve(value);
          },
          (failure: unknown) => {
            cancel();
            reject(failure);
          },
        );
      });
      tx = transaction();
    }
    return new Promise<T>((resolve, reject) => {
      let ready = false;
      let value: T;
      let phase: "active" | "uncertain" | "settled" = "active";
      let cancel = (): void => {};
      const finish = (success: boolean): void => {
        if (phase === "settled") return;
        phase = "settled";
        cancel();
        db.removeEventListener("close", uncertain);
        tx.removeEventListener("complete", completed);
        tx.removeEventListener("abort", aborted);
        if (success && ready) {
          resolve(value);
        } else reject(unavailable());
      };
      const uncertain = (): void => {
        if (phase !== "active") return;
        phase = "uncertain";
        cancel();
        cancel = deadline(() => finish(false));
      };
      const completed = (): void => finish(true);
      const aborted = (): void => finish(false);
      const abort = (): void => {
        try {
          tx.abort();
          finish(false);
        } catch {
          uncertain();
        }
      };
      tx.addEventListener("complete", completed);
      tx.addEventListener("abort", aborted);
      db.addEventListener("close", uncertain);
      cancel = deadline(
        abort,
        STORAGE_DEADLINE_MS - (performance.now() - started),
      );
      const done = (result: T): void => {
        ready = true;
        value = result;
      };
      const apply = (): void => {
        try {
          work(tx, done);
        } catch {
          abort();
        }
      };
      if (clearing) {
        apply();
        return;
      }
      const request = tx.objectStore(STORAGE_GENERATIONS).get(scope);
      request.addEventListener("success", () => {
        try {
          const current: unknown = request.result;
          if (current !== undefined && typeof current !== "string") {
            abort();
            return;
          }
          // Observing absence must still reject a later clear's generation.
          if (binding === undefined) binding = { generation: current };
          if (current !== undefined && binding.generation !== current) {
            abort();
            return;
          }
          apply();
        } catch {
          abort();
        }
      });
    });
  };
  const record = (key: string): [string, string] => [scope, key];
  return {
    get(key) {
      return run<string | null>("readonly", (tx, done) => {
        const request = tx.objectStore(STORAGE_RECORDS).get(record(key));
        request.addEventListener("success", () => {
          const value: unknown = request.result;
          if (value !== undefined && typeof value !== "string") tx.abort();
          else done(value ?? null);
        });
      });
    },
    set(key, value) {
      return run<void>("readwrite", (tx, done) => {
        tx.objectStore(STORAGE_RECORDS).put(value, record(key));
        done(undefined);
      });
    },
    remove(key) {
      return run<void>("readwrite", (tx, done) => {
        tx.objectStore(STORAGE_RECORDS).delete(record(key));
        done(undefined);
      });
    },
    compareAndSet(key, expected, value) {
      return run<boolean>("readwrite", (tx, done) => {
        const store = tx.objectStore(STORAGE_RECORDS);
        const request = store.get(record(key));
        request.addEventListener("success", () => {
          const current: unknown = request.result;
          if (current !== undefined && typeof current !== "string") {
            tx.abort();
            return;
          }
          const matches = (current ?? null) === expected;
          if (matches) store.put(value, record(key));
          done(matches);
        });
      });
    },
    clear() {
      revoked = true;
      return run<void>(
        "readwrite",
        (tx, done) => {
          tx.objectStore(STORAGE_RECORDS).delete(
            IDBKeyRange.bound([scope], [scope, []]),
          );
          tx.objectStore(STORAGE_GENERATIONS).put(platform.ids(), scope);
          done(undefined);
        },
        true,
      );
    },
  };
}
