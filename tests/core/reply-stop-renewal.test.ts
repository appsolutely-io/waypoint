// A pressed Stop refused with `agreement-expired`: the binding owner renews
// the agreement the Stop was sent under, and the refused Stop's freeze ends at
// the first read fetched after the refusal. When no renewal is left to issue
// that read, the refusal reads once itself; a stalled binding reads only on
// an explicit refresh. Stop is never sent again.
import { describe, it, expect, vi } from "vitest";
import { ConversationReadError } from "../../src/core/client";
import {
  flush,
  refuseHeld,
  stopHost,
  writeOn,
  type StopHost,
} from "../support/reply-stop";

const expired = () =>
  new ConversationReadError("conversation-a", 409, {
    code: "agreement-expired",
    id: "agreement",
  });

// A refused read under the current agreement starts its renewal.
async function renew(h: StopHost) {
  const refused = h.holdRead();
  const asked = h.client.refresh();
  refused.reject(expired());
  await flush();
  return asked;
}

describe("a Stop refused with agreement-expired", () => {
  it("stop current agreement refusal renews without resend", async () => {
    for (const run of [false, true]) {
      let controls = 0;
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const h = await stopHost({
        streamed: true,
        ...(run
          ? {
              plans: {
                read: async () => {
                  throw new Error("not read here");
                },
                request: async () => {
                  await held;
                },
                heartbeat: async () => {},
                stop: async () => {
                  controls++;
                  throw new Error("not stopped here");
                },
              },
            }
          : {}),
      });
      try {
        const running = run
          ? h.client.runPlan("plan-a", "plan-digest").catch(() => {})
          : undefined;
        await flush();
        const pressed = await h.press();
        const before = h.counts();
        writeOn(h);
        h.rejectCode(0, "agreement-expired");
        await pressed.done;
        await vi.waitFor(() =>
          expect(h.view()).toMatchObject({ status: "writing" }),
        );
        // One renewal, whose read is the ending adoption; no read of its own.
        expect(h.counts()).toMatchObject({
          negotiations: before.negotiations + 1,
          reads: before.reads + 1,
          sends: 1,
        });
        expect(h.view()).toMatchObject({ content: "A and more" });
        release();
        await running;
        expect(controls).toBe(0);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop old agreement refusal does not renew current binding", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      await renew(h);
      await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
      await flush();
      const before = h.counts();
      writeOn(h);
      h.rejectCode(0, "agreement-expired");
      await pressed.done;
      await flush();
      // The renewed binding stays; the refusal reads once, and that read ends
      // the freeze.
      expect(h.counts()).toMatchObject({
        negotiations: before.negotiations,
        reads: before.reads + 1,
        sends: 1,
      });
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "A and more",
      });
    } finally {
      h.dispose();
    }
  });

  it("stop binding renewal never fabricates a new stop result", async () => {
    // A renewal that begins and ends at any Stop phase leaves the press's
    // outcome to its own answer: no second Stop, no repeated Problem.
    for (const phase of [
      "writing",
      "in flight",
      "accepted",
      "unknown",
      "refused",
    ] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = phase === "writing" ? undefined : await h.press();
        if (phase === "accepted") h.settle(0);
        if (phase === "unknown") h.reject(0, new Error("lost"));
        if (phase === "refused") h.rejectCode(0, "refused");
        if (phase !== "in flight") await pressed?.done;
        await flush();
        const shown = h.view();
        const problems = [...h.problems];
        await renew(h);
        await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
        await flush();
        if (phase === "in flight") {
          // The dispatched mark stays through the renewal.
          expect(h.view(), phase).toMatchObject({ status: "stopped" });
          h.settle(0);
          await pressed?.done;
          await flush();
          expect(h.view(), phase).toMatchObject({ status: "stopped" });
        } else if (phase === "refused") {
          // The renewal's read is a read after the refusal: the freeze ends.
          expect(h.view(), phase).toMatchObject({
            status: "writing",
            content: "A",
          });
        } else
          expect(h.view(), phase).toMatchObject({
            status: shown.status,
            content: shown.content,
          });
        expect(h.problems, phase).toEqual(problems);
        expect(h.counts().sends, phase).toBe(phase === "writing" ? 0 : 1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop agreement refusal uses existing replaceable problem slot", async () => {
    // The renewal reads: REF is told once and the renewal's read ends the
    // freeze. Stop is hidden only while the negotiation runs.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const negotiation = h.holdNegotiation();
        writeOn(h);
        h.rejectCode(0, "agreement-expired");
        await pressed.done;
        await flush();
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          canStop: false,
          problem: { id: "reply-stop-refused", code: "agreement-expired" },
        });
        negotiation.resolve();
        await vi.waitFor(() =>
          expect(h.view()).toMatchObject({ status: "writing" }),
        );
        expect(h.view()).toMatchObject({
          content: "A and more",
          canStop: true,
        });
        expect(h.problems).toEqual(["reply-stop-refused"]);
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
    // A later read Problem takes the slot; REF is not told again.
    {
      const h = await stopHost();
      try {
        const pressed = await h.press();
        const read = h.holdRead();
        h.rejectCode(0, "agreement-expired");
        await pressed.done;
        await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
        read.reject(new ConversationReadError("conversation-a", 503));
        await flush();
        await flush();
        expect(h.view().problem?.id).not.toBe("reply-stop-refused");
        expect(h.problems.filter((id) => id === "reply-stop-refused")).toEqual([
          "reply-stop-refused",
        ]);
        expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal into a stalled binding adds no read and announces the stall once", async () => {
    for (const stalled of ["by the refusal", "earlier"] as const) {
      const h = await stopHost();
      try {
        // Earlier: the Stop goes out under the first agreement, and a read
        // under the renewed one is refused before the renewal's read answers.
        const early = stalled === "earlier" ? await h.press() : undefined;
        const refused = h.holdRead();
        const renewalRead = h.holdRead();
        void h.client.refresh();
        refused.reject(expired());
        await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
        await flush();
        if (stalled === "earlier") {
          const again = h.holdRead();
          void h.client.refresh();
          again.reject(expired());
          await flush();
          expect(h.problems).toEqual(["agreement"]);
        }
        // By the refusal: the Stop goes out under the renewed agreement while
        // the renewal's read is still out.
        const pressed = early ?? (await h.press());
        const before = h.counts();
        const announced = h.client.getSnapshot().announcement;
        writeOn(h);
        h.rejectCode(0, "agreement-expired");
        await pressed.done;
        await flush();
        const told =
          stalled === "earlier"
            ? ["agreement", "reply-stop-refused"]
            : ["reply-stop-refused", "agreement"];
        expect(h.problems, stalled).toEqual(told);
        expect(h.client.getSnapshot().announcement, stalled).toBe(
          announced + (stalled === "earlier" ? 1 : 2),
        );
        expect(h.view().problem, stalled).toEqual(
          stalled === "earlier"
            ? { id: "reply-stop-refused", code: "agreement-expired" }
            : { id: "agreement", code: "unavailable" },
        );
        expect(h.counts(), stalled).toMatchObject({
          reads: before.reads,
          negotiations: 2,
        });
        // The renewal's read was issued before the refusal: it is no read
        // after it, and the freeze stays.
        renewalRead.resolve(structuredClone(h.host));
        await flush();
        expect(h.view(), stalled).toMatchObject({
          status: "stopped",
          content: "A",
        });
        expect(h.counts().reads, stalled).toBe(before.reads);
        // The stall's explicit refresh renews, and its read ends the freeze.
        await h.client.refresh();
        await flush();
        expect(h.counts(), stalled).toMatchObject({
          negotiations: 3,
          reads: before.reads + 1,
          sends: 1,
        });
        expect(h.view(), stalled).toMatchObject({
          status: "writing",
          content: "A and more",
        });
        expect(h.problems, stalled).toEqual(told);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal read that fails before it is shown changes nothing", async () => {
    // A stalled binding's explicit refresh clears the stall's Problem while
    // its read is being adopted; a subscriber that throws on that change
    // fails the read before the conversation is shown.
    const throwOnClear = (h: StopHost) => {
      let armed = true;
      h.client.subscribe(() => {
        if (armed && h.client.getSnapshot().problem === null) {
          armed = false;
          throw new Error("subscriber");
        }
      });
      return () => armed;
    };
    // The freeze a refusal kept stays: the failed read did not end it.
    {
      const h = await stopHost();
      try {
        const refused = h.holdRead();
        const renewalRead = h.holdRead();
        void h.client.refresh();
        refused.reject(expired());
        await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
        await flush();
        const pressed = await h.press();
        writeOn(h);
        h.rejectCode(0, "agreement-expired");
        await pressed.done;
        renewalRead.resolve(structuredClone(h.host));
        await flush();
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { id: "agreement" },
        });
        const armed = throwOnClear(h);
        await h.client.refresh();
        await flush();
        expect(armed()).toBe(false);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { id: "conversation-read" },
        });
        // Text the host still writes is dropped, as while any freeze holds.
        h.delta(" and more");
        await flush();
        expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
        // The next read issued after the refusal ends the freeze.
        await h.client.refresh();
        await flush();
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "A and more",
        });
      } finally {
        h.dispose();
      }
    }
    // The host's stopped ending in the failed read is no evidence: the
    // refusal that settles afterwards is told.
    {
      const h = await stopHost();
      try {
        const pressed = await h.press();
        const refused = h.holdRead();
        const renewalRead = h.holdRead();
        void h.client.refresh();
        refused.reject(expired());
        await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
        await flush();
        const again = h.holdRead();
        void h.client.refresh();
        again.reject(expired());
        await flush();
        expect(h.problems).toEqual(["agreement"]);
        renewalRead.resolve(structuredClone(h.host));
        await flush();
        h.reply().status = "stopped";
        const armed = throwOnClear(h);
        await h.client.refresh();
        await flush();
        expect(armed()).toBe(false);
        expect(h.view().problem).toMatchObject({ id: "conversation-read" });
        const { release } = await refuseHeld(h, pressed.done);
        expect(h.view().problem).toEqual({
          id: "reply-stop-refused",
          code: "refused",
        });
        expect(h.problems.at(-1)).toBe("reply-stop-refused");
        await release();
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal ordered with agreement renewal", async () => {
    // The binding was already replaced: the refusal reports, changes no
    // display, and its one read is the ending adoption. A replacement still
    // pending or stalled gets no read; see the stalled-binding test above.
    {
      const h = await stopHost();
      try {
        const pressed = await h.press();
        await renew(h);
        await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
        await flush();
        const shown = h.view();
        writeOn(h);
        const { reads, release } = await refuseHeld(
          h,
          pressed.done,
          "agreement-expired",
        );
        expect(h.view()).toEqual({
          ...shown,
          problem: { id: "reply-stop-refused", code: "agreement-expired" },
        });
        expect(h.counts().reads).toBe(reads + 1);
        await release();
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "A and more",
        });
        expect(h.counts()).toMatchObject({ negotiations: 2, sends: 1 });
      } finally {
        h.dispose();
      }
    }
    // The renewal's read was issued before the refusal: a message accepted
    // under the renewed agreement clears its replacement, then the Stop sent
    // under that agreement is refused. The refusal reads once itself.
    {
      const h = await stopHost();
      try {
        const refused = h.holdRead();
        const renewalRead = h.holdRead();
        void h.client.refresh();
        refused.reject(expired());
        await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
        await h.client.setDraft("More");
        const sent = h.client.send();
        await vi.waitFor(() => expect(h.counts().sends).toBe(1));
        h.settle(0);
        await sent;
        await flush();
        const pressed = await h.press();
        const before = h.counts();
        writeOn(h);
        h.rejectCode(1, "agreement-expired");
        await pressed.done;
        await flush();
        expect(h.counts()).toMatchObject({
          negotiations: 2,
          reads: before.reads + 1,
          sends: 2,
        });
        expect(h.problems).toEqual(["reply-stop-refused"]);
        expect(h.sends[1]?.reply.kind).toBe("stop");
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "A and more",
        });
        renewalRead.resolve(structuredClone(h.host));
        await flush();
        expect(h.view()).toMatchObject({ status: "writing" });
      } finally {
        h.dispose();
      }
    }
    // The negotiation fails: the stall Problem replaces REF, nothing is read,
    // and the freeze stays until the refresh that ends the stall.
    {
      const h = await stopHost();
      try {
        const pressed = await h.press();
        const before = h.counts();
        h.failNegotiation(true);
        writeOn(h);
        h.rejectCode(0, "agreement-expired");
        await pressed.done;
        await vi.waitFor(() =>
          expect(h.view().problem).toEqual({
            id: "agreement",
            code: "unavailable",
          }),
        );
        expect(h.problems).toEqual(["reply-stop-refused", "agreement"]);
        expect(h.counts()).toMatchObject({
          negotiations: before.negotiations + 1,
          reads: before.reads,
        });
        expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
        h.failNegotiation(false);
        await h.client.refresh();
        await flush();
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "A and more",
          problem: null,
        });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });
});
