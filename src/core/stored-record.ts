interface StorageLocks {
  request<T>(name: string, task: () => Promise<T>): Promise<T>;
}

export function storageLocks(): StorageLocks | undefined {
  const locks = (globalThis as { navigator?: { locks?: StorageLocks } })
    .navigator?.locks;
  return typeof locks?.request === "function" ? locks : undefined;
}

export interface StoredRecord {
  revision?: unknown;
  [field: string]: unknown;
}
export function revisionOf(record: StoredRecord | null): number {
  const revision = record?.revision;
  return typeof revision === "number" && Number.isSafeInteger(revision)
    ? revision
    : 0;
}
