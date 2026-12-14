// Who asked for a chunk decides what a failed one shows: an automatic
// request changes nothing until it succeeds, a reader's Retry is loading.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lazyChunk } from "../../src/react/chunks";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
function make() {
  const answers: { resolve(value: string): void; reject(): void }[] = [];
  const load = vi.fn(
    () =>
      new Promise<string>((resolve, reject) =>
        answers.push({ resolve, reject: () => reject(new Error("no code")) }),
      ),
  );
  const chunk = lazyChunk(load);
  const answer = async (value?: string) => {
    const next = answers.shift()!;
    if (value === undefined) next.reject();
    else next.resolve(value);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { chunk, load, answer };
}
async function failed() {
  const made = make();
  made.chunk.request();
  await made.answer();
  expect(made.chunk.load).toEqual({ status: "failed" });
  return made;
}

it("is asked for once on first use, and not again by a use after it failed", async () => {
  const { chunk, load, answer } = make();
  chunk.request();
  chunk.request();
  expect(chunk.load).toEqual({ status: "loading" });
  await answer();
  chunk.request();
  expect(load).toHaveBeenCalledTimes(1);
});

it("an automatic request stays failed until it loads", async () => {
  const { chunk, load, answer } = await failed();
  chunk.request(true);
  expect(chunk.load.status).toBe("failed");
  chunk.request(true);
  expect(load).toHaveBeenCalledTimes(2);
  await answer("code");
  expect(chunk.load).toEqual({ status: "ready", module: "code" });
  chunk.retry();
  expect(load).toHaveBeenCalledTimes(2);
});

it("a Retry during an automatic request joins it", async () => {
  const { chunk, load, answer } = await failed();
  chunk.request(true);
  chunk.retry();
  expect(chunk.load).toEqual({ status: "loading", retrying: true });
  expect(load).toHaveBeenCalledTimes(2);
  await answer("code");
  expect(chunk.load.status).toBe("ready");
});
