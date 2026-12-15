import { useSyncExternalStore } from "react";
// A chunk loaded on first use: idle, then loading, then ready or failed.
// A load a reader asked for again after a failure is `retrying`, and has
// failed `again` if that fails too. Every chunk tells the same listeners when
// its state changes.
export type ChunkLoad<Module> =
  | { status: "idle" }
  | { status: "failed"; again?: boolean }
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
/** A reader's Retry failed, and the code has not loaded since. */
export const failedAgain = (load: ChunkLoad<unknown>) =>
  load.status === "failed" && !!load.again;
export function lazyChunk<Module>(load: () => Promise<Module>): Chunk<Module> {
  const set = (next: ChunkLoad<Module>) => {
    chunk.load = next;
    for (const listener of chunkListeners) listener();
  };
  let running = false;
  // Settles once a reader had time to see that a Retry is loading.
  let seen: Promise<void> | undefined;
  const ask = () => {
    if (running) return;
    running = true;
    load().then(
      (module) => set({ status: "ready", module }),
      async () => {
        if (retryingLoad(chunk.load)) await seen;
        running = false;
        if (chunk.load.status === "loading")
          set({ status: "failed", again: chunk.load.retrying });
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
      seen = new Promise((done) => setTimeout(done, 500));
      set({ status: "loading", retrying: true });
      ask();
    },
  };
  return chunk;
}
// Another root's downloads must not change server markup or hydration.
const serverLoad = { status: "idle" } as const;
export function useChunk<Module>(chunk: Chunk<Module>): ChunkLoad<Module> {
  return useSyncExternalStore(
    subscribeChunks,
    () => chunk.load,
    () => serverLoad,
  );
}
