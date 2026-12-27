import { afterEach, expect, it, vi } from "vitest";
import { createBrowserStorage } from "../../src/browser/storage";

afterEach(() => vi.unstubAllGlobals());
it("constructs without browser APIs and rejects actual use in Node", async () => {
  vi.stubGlobal("indexedDB", undefined);
  const storage = createBrowserStorage({ scope: "server/account" });
  expect("dispose" in storage).toBe(false);
  await expect(storage.get("draft")).rejects.toThrow();
});
it("requires a nonempty explicit scope", () => {
  expect(() => createBrowserStorage({ scope: "" })).toThrow();
});
