import {
  createBrowserStorage,
  STORAGE_DATABASE,
  STORAGE_RECORDS,
  STORAGE_GENERATIONS,
  STORAGE_DEADLINE_MS,
} from "../../src/browser/storage";
import { createWaypointClient, type StoragePort } from "../../src/core/client";
import { createBrowserPlatform } from "../../src/browser/platform";

type Held = { seen: boolean; release(): void };
const lab = {
  create: createBrowserStorage,
  database: STORAGE_DATABASE,
  records: STORAGE_RECORDS,
  generations: STORAGE_GENERATIONS,
  deadline: STORAGE_DEADLINE_MS,
  probe: { state: "idle", value: undefined as unknown },
  observe(promise: Promise<unknown>): void {
    lab.probe = { state: "pending", value: undefined };
    void promise.then(
      (value) => {
        lab.probe = { state: "fulfilled", value };
      },
      () => {
        lab.probe = { state: "rejected", value: undefined };
      },
    );
  },
  port: undefined as ReturnType<typeof createBrowserStorage> | undefined,
  connection: undefined as IDBDatabase | undefined,
  held: { seen: false, release() {} } as Held,
  openCalls: 0,
  async raw(
    store: string,
    key: IDBValidKey,
    operation: "get" | "put" | "delete" = "get",
    value?: unknown,
  ): Promise<unknown> {
    const request = indexedDB.open(STORAGE_DATABASE, 1);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(
          store,
          operation === "get" ? "readonly" : "readwrite",
        );
        const target = tx.objectStore(store);
        const req =
          operation === "get"
            ? target.get(key)
            : operation === "put"
              ? target.put(value, key)
              : target.delete(key);
        tx.oncomplete = () => resolve(req.result as unknown);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  },
  async erase(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(STORAGE_DATABASE);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  },
  holdTerminal(kind: "open" | "open-error" | "complete" | "abort"): void {
    const prototype =
      kind === "open" || kind === "open-error"
        ? IDBOpenDBRequest.prototype
        : IDBTransaction.prototype;
    const original = prototype.addEventListener;
    let claimed = false;
    lab.held = { seen: false, release() {} };
    prototype.addEventListener = function (
      this: EventTarget,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ): void {
      const wanted =
        kind === "open" ? "success" : kind === "open-error" ? "error" : kind;
      if (type !== wanted || claimed || !listener) {
        if (listener) original.call(this, type, listener, options);
        return;
      }
      claimed = true;
      original.call(
        this,
        type,
        (event: Event) => {
          lab.held.seen = true;
          lab.held.release = () => {
            if (typeof listener === "function") listener.call(this, event);
            else listener.handleEvent(event);
          };
        },
        options,
      );
    } as typeof prototype.addEventListener;
  },
  keepAlive(): void {
    const original = IDBDatabase.prototype.transaction;
    let claimed = false;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      stores: string | string[],
      mode?: IDBTransactionMode,
      options?: IDBTransactionOptions,
    ): IDBTransaction {
      const tx = original.call(this, stores, mode, options);
      if (mode === "readwrite" && !claimed) {
        claimed = true;
        const target = tx.objectStore(STORAGE_RECORDS);
        const again = (): void => {
          try {
            target.get("keep-alive").onsuccess = again;
          } catch {
            /* The native abort ends the request chain. */
          }
        };
        again();
      }
      return tx;
    } as typeof original;
  },
  abortWrite(): void {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ): IDBRequest<IDBValidKey> {
      const req = original.call(this, value, key);
      if (this.name === STORAGE_RECORDS)
        req.addEventListener("success", () => this.transaction.abort());
      return req;
    };
  },
  captureConnection(): void {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      stores: string | string[],
      mode?: IDBTransactionMode,
      options?: IDBTransactionOptions,
    ): IDBTransaction {
      lab.connection = this;
      return original.call(this, stores, mode, options);
    } as typeof original;
  },
  client(storage: StoragePort) {
    return createWaypointClient({
      accountId: "account",
      conversationId: "chat",
      storage,
      platform: createBrowserPlatform(),
      transport: {
        negotiate: async () => ({ protocol: "1.2", capabilities: [] }),
        read: async (id) => ({
          protocol: "1.2",
          id,
          title: "Chat",
          messages: [],
        }),
        send: async () => ({ id: "message" }),
        subscribe: () => () => {},
      },
    });
  },
};
window.storageLab = lab;
declare global {
  interface Window {
    storageLab: typeof lab;
  }
}
