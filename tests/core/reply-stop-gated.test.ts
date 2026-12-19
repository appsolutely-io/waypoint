// Frames held behind the read-handler gate reach a refused Stop's freeze
// when they are replayed, not when they arrive.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ManifestEntry, ToolCall } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";

let wait: Promise<void> | undefined;

afterEach(() => {
  vi.doUnmock("../../src/core/reads-impl");
  vi.resetModules();
  wait = undefined;
});

async function load() {
  vi.resetModules();
  vi.doMock("../../src/core/reads-impl", async (original) => {
    await wait;
    return await original();
  });
  return await import("../support/reply-stop");
}

const reads = {
  manifest: [samples.ManifestEntry as ManifestEntry],
  request: async () => ({ title: "Safe" }),
};

describe("frames behind the read-handler gate", () => {
  it("stop refusal gated frames count when replayed", async () => {
    for (const replay of ["before", "after"] as const) {
      let open!: () => void;
      wait = new Promise<void>((resolve) => {
        open = resolve;
      });
      const { flush, refuseHeld, stopTwins } = await load();
      const p = await stopTwins({ streamed: true, reads });
      const { h, t, both, seen } = p;
      try {
        const pressed = await h.press();
        const { release } = await refuseHeld(h, pressed.done);
        await both((x) => {
          x.frame({
            type: "tool.call",
            call: { ...(samples.ToolCall as ToolCall), id: "c1" },
          });
          x.delta("E");
          x.reply().content = "AE";
        });
        if (replay === "before") {
          open();
          await vi.waitFor(() => expect(t.message()?.content).toBe("AE"));
          await release();
          // E, skipped on replay after the follow-up read was issued,
          // keeps that read from ending the freeze.
          expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
          await both((x) => x.client.refresh());
        } else {
          await release();
          await t.client.refresh();
          expect(h.view()).toMatchObject({ status: "writing", content: "AE" });
          open();
          await vi.waitFor(() => expect(t.message()?.content).toBe("AEE"));
          await flush();
        }
        expect(seen(h)).toEqual(seen(t));
      } finally {
        p.dispose();
      }
    }
  });
});
