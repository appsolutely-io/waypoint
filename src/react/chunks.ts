import { useSyncExternalStore } from "react";
// A chunk loaded on first use: idle, then loading, then ready or failed.
// A load a reader asked for again after a failure is `retrying`. Every chunk
// tells the same listeners when its state changes.
export type ChunkLoad<Module> =
  | { status: "idle" | "failed" }
  | { status: "loading"; retrying?: true }
  | { status: "ready"; module: Module };
export interface Chunk<Module> {
  load: ChunkLoad<Module>;
  // Asks for the chunk if it was never asked for, or, `again`, after it
  // failed; nobody pressed for that, so it stays failed until it loads.
  request(again?: boolean): void;
  // A reader's Retry after a failure: loading until the answer, its own or
  // that of a request already running.
  retry(): void;
}
const chunkListeners = new Set<() => void>();
const subscribeChunks = (listener: () => void) => {
  chunkListeners.add(listener);
  return () => chunkListeners.delete(listener);
};
export const retryingLoad = (load: ChunkLoad<unknown>) =>
  load.status === "loading" && !!load.retrying;
/** Failed, or asked for again after it failed. */
export const notLoaded = (load: ChunkLoad<unknown>) =>
  load.status === "failed" || retryingLoad(load);
export function lazyChunk<Module>(load: () => Promise<Module>): Chunk<Module> {
  const set = (next: ChunkLoad<Module>) => {
    chunk.load = next;
    for (const listener of chunkListeners) listener();
  };
  let running = false;
  const ask = () => {
    if (running) return;
    running = true;
    load().then(
      (module) => set({ status: "ready", module }),
      () => {
        running = false;
        set({ status: "failed" });
      },
    );
  };
  const chunk: Chunk<Module> = {
    load: { status: "idle" },
    request(again) {
      const { status } = chunk.load;
      if (status === "idle") set({ status: "loading" });
      else if (!again || status !== "failed") return;
      ask();
    },
    retry() {
      if (chunk.load.status !== "failed") return;
      set({ status: "loading", retrying: true });
      ask();
    },
  };
  return chunk;
}
export function useChunk<Module>(chunk: Chunk<Module>): ChunkLoad<Module> {
  return useSyncExternalStore(
    subscribeChunks,
    () => chunk.load,
    () => chunk.load,
  );
}
