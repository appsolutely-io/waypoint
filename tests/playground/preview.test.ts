import { expect, it, vi } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { createPreview } from "../../playground/scenarios";
import * as formSessions from "../../src/core/form-session";
import * as waypoint from "../../src/index";

it.each(["success", "failed-read", "failed-create"] as const)(
  "a form preview disposes its form once after %s",
  async (outcome) => {
    const fixture = await createFixtureServer({ testMode: true });
    const fetch = globalThis.fetch;
    const cleanup = new AbortController();
    const forms: ReturnType<typeof formSessions.createFormSession>[] = [];
    const clients: ReturnType<typeof waypoint.createWaypointClient>[] = [];
    const createFormSession = formSessions.createFormSession;
    const createWaypointClient = waypoint.createWaypointClient;
    const streams: AbortSignal[] = [];
    let refused = 0;
    try {
      const response = await fetch(fixture.url + "/__conformance/session", {
        method: "POST",
        signal: cleanup.signal,
      });
      const session = (await response.json()) as { session: string };
      vi.spyOn(formSessions, "createFormSession").mockImplementation(
        (config) => {
          const form = createFormSession(config);
          vi.spyOn(form, "dispose");
          forms.push(form);
          return form;
        },
      );
      vi.spyOn(waypoint, "createWaypointClient").mockImplementation(
        (config) => {
          const client = createWaypointClient(config);
          vi.spyOn(client, "dispose");
          clients.push(client);
          return client;
        },
      );
      vi.stubGlobal("navigator", { onLine: true });
      vi.stubGlobal("document", { visibilityState: "visible" });
      vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
        const path = input.slice("/api".length);
        if (
          (outcome === "failed-create" &&
            path === "/conversations" &&
            init?.method === "POST") ||
          (outcome === "failed-read" && /^\/conversations\/[^/]+$/.test(path))
        ) {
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
      if (outcome === "success") {
        const preview = await createPreview("form-fill");
        try {
          expect(preview.form).toBeTruthy();
          expect(preview.client.getSnapshot().conversation?.mode).toBe(
            "form-fill",
          );
          expect(streams.length).toBeGreaterThan(0);
          expect(streams.every((signal) => !signal.aborted)).toBe(true);
          expect(forms[0]!.dispose).not.toHaveBeenCalled();
          expect(clients[0]!.dispose).not.toHaveBeenCalled();
        } finally {
          preview.dispose();
        }
      } else if (outcome === "failed-read") {
        await expect(createPreview("form-fill")).rejects.toThrow(
          "Preview unavailable",
        );
      } else {
        await expect(createPreview("form-fill")).rejects.toEqual({});
      }
      expect(refused).toBe(outcome === "success" ? 0 : 1);
      expect(clients).toHaveLength(outcome === "failed-create" ? 0 : 1);
      for (const client of clients)
        expect(client.dispose).toHaveBeenCalledTimes(1);
      expect(forms).toHaveLength(1);
      expect(forms[0]!.dispose).toHaveBeenCalledTimes(1);
      expect(streams.every((signal) => signal.aborted)).toBe(true);
    } finally {
      cleanup.abort();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      await fixture.close();
    }
  },
);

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
