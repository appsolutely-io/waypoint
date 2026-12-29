import { expect, it, vi } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";

it("keeps a received status when closing a stream body fails", async () => {
  const fetches = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        cancel() {
          throw new Error("Body unavailable");
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    ),
  );
  try {
    await expect(
      sameOriginRequest("http://example.test")("/conversations/a/stream"),
    ).resolves.toEqual({ status: 200, body: null });
  } finally {
    fetches.mockRestore();
  }
});

for (const suffix of ["?query=yes", "#fragment", "?", "#"])
  for (const mode of ["request", "stream"] as const)
    it(`refuses a base URL with ${suffix} before a ${mode} request`, async () => {
      const host = await createFixtureServer({ testMode: true });
      const fetches = vi.spyOn(globalThis, "fetch");
      try {
        const base = host.url + suffix;
        await expect(
          (async () =>
            mode === "request"
              ? sameOriginRequest(base)("/conversations")
              : sameOriginStream(base)("/conversations/a/stream", {
                  headers: {},
                  signal: new AbortController().signal,
                }))(),
        ).rejects.toThrow("Conformance base URL");
        const result = await runConformance({
          baseUrl: base,
          request: (path, init, options) =>
            sameOriginRequest(base)(path, init, options),
        });
        expect(result.failures).toEqual(["test authentication unavailable"]);
        expect(fetches).not.toHaveBeenCalled();
      } finally {
        fetches.mockRestore();
        await host.close();
      }
    });
