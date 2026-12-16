import { expect, it, vi } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { createPreview } from "../../playground/scenarios";

it("a reply preview whose initialization rejects closes its started stream", async () => {
  const fixture = await createFixtureServer({ testMode: true });
  const fetch = globalThis.fetch;
  const cleanup = new AbortController();
  const response = await fetch(fixture.url + "/__conformance/session", {
    method: "POST",
    signal: cleanup.signal,
  });
  const session = (await response.json()) as { session: string };
  const streams: AbortSignal[] = [];
  let refused = 0;
  let failScript = true;
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const path = input.slice("/api".length);
    if (path === "/__conformance/script" && failScript) {
      refused++;
      return new Response("{}", { status: 503 });
    }
    const signal = init?.signal;
    if (path.includes("/stream")) {
      expect(signal).toBeTruthy();
      streams.push(signal!);
    }
    return fetch(fixture.url + path, {
      ...init,
      headers: { ...init?.headers, Cookie: `waypoint=${session.session}` },
      signal: signal
        ? AbortSignal.any([signal, cleanup.signal])
        : cleanup.signal,
    });
  });
  try {
    await expect(createPreview("chat", "en", "done")).rejects.toThrow(
      "Preview unavailable",
    );
    expect(refused).toBe(1);
    expect(streams.length).toBeGreaterThan(0);
    expect(streams.every((signal) => signal.aborted)).toBe(true);
    failScript = false;
    const before = streams.length;
    const preview = await createPreview("chat", "en", "done");
    try {
      expect(preview.client.getSnapshot().conversation).toBeTruthy();
      expect(streams.length).toBeGreaterThan(before);
      expect(streams.at(-1)!.aborted).toBe(false);
    } finally {
      preview.dispose();
    }
    expect(streams.every((signal) => signal.aborted)).toBe(true);
  } finally {
    cleanup.abort();
    vi.unstubAllGlobals();
    await fixture.close();
  }
});
