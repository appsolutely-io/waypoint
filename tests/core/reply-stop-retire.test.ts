import { REFUSED } from "../support/reply-stop-constants";
// What a refused Stop leaves to today's code: presses, starts, reads,
// history, other clients and the visit's lifecycle around its freeze and its
// ending adoption.
import { describe, it, expect, vi } from "vitest";
import type { ManifestEntry, ToolCall } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import {
  deferred,
  flush,
  frozen,
  refuseHeld,
  refuseNow,
  showHistory,
  stopHost,
  stopTwins,
  untilSends,
  type StopHost,
} from "../support/reply-stop";
import { memoryStorage } from "../support/storage";

// A refused Stop whose freeze has ended: the reply is written again.
async function refusedAndEnded(h: StopHost) {
  const pressed = await h.press();
  await refuseNow(h, pressed.done);
  expect(h.view()).toMatchObject({ status: "writing", canStop: true });
}

describe("presses and direct Stops around a refused Stop", () => {
  it("stop second press after refusal gets new client reply id", async () => {
    const h = await stopHost({ streamed: true });
    try {
      await refusedAndEnded(h);
      const second = await h.press();
      expect(h.counts().sends).toBe(2);
      expect(h.sends[1]!.reply).toMatchObject({ clientReplyId: "stop-2" });
      frozen(h);
      // Pressing again does not clear the refusal shown.
      expect(h.view().problem).toEqual({
        id: REFUSED,
        code: "refused",
      });
      h.settle(1, { id: "stop-2" });
      await second.done;
    } finally {
      h.dispose();
    }
  });

  it("stop all ineligible press guards agree", async () => {
    for (const guard of ["no capability", "completed", "disposed"] as const) {
      const h = await stopHost({
        streamed: true,
        ...(guard === "no capability" ? { capabilities: [] } : {}),
      });
      try {
        if (guard !== "no capability") await refusedAndEnded(h);
        const sends = h.counts().sends;
        if (guard === "completed") {
          h.reply().status = "completed";
          await h.client.refresh();
        }
        if (guard === "disposed") h.dispose();
        expect(h.client.canStopReply()).toBe(false);
        await h.client.stopReply();
        await flush();
        expect(h.counts().sends).toBe(sends);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop direct send never hands off another press", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const direct = h.client.replyOutcome({
        ...h.sends[0]!.reply,
        clientReplyId: "direct",
      } as never);
      await flush();
      expect(h.counts().sends).toBe(2);
      h.rejectCode(1, "refused");
      await direct;
      await flush();
      // The direct refusal is the caller's: the press stays frozen.
      frozen(h);
      expect(h.view().problem).toEqual({ id: "direct", code: "refused" });
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({
        status: "writing",
        problem: { id: REFUSED, code: "refused" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop direct outcome cannot release correlated pressed projection", async () => {
    for (const outcome of ["resolved", "in-doubt"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        await h.press();
        const direct = h.client.replyOutcome({
          ...h.sends[0]!.reply,
          clientReplyId: "direct",
        } as never);
        await flush();
        if (outcome === "resolved") h.settle(1, { id: "direct" });
        else h.rejectCode(1, "in-doubt");
        await direct;
        await flush();
        frozen(h);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal ordered with direct stop call", async () => {
    const h = await stopHost({ streamed: true });
    try {
      // A refused direct Stop before any press freezes nothing.
      const direct = h.client.replyOutcome({
        kind: "stop",
        messageId: "a",
        clientReplyId: "direct",
        versionIndex: 1,
      } as never);
      await flush();
      h.rejectCode(0, "refused");
      await direct;
      await flush();
      expect(h.view()).toMatchObject({ status: "writing", canStop: true });
      const pressed = await h.press();
      frozen(h);
      await refuseNow(h, pressed.done, "refused", 1);
      expect(h.view()).toMatchObject({
        status: "writing",
        problem: { id: REFUSED },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with a second explicit press", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      await h.client.stopReply();
      await flush();
      expect(h.counts().sends).toBe(1);
      await refuseNow(h, pressed.done);
      const second = await h.press();
      expect(h.counts().sends).toBe(2);
      expect(h.sends[1]!.reply).toMatchObject({ clientReplyId: "stop-2" });
      h.rejectCode(1, "in-doubt");
      await second.done;
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with pre handoff progress", async () => {
    const h = await stopHost({ streamed: true });
    try {
      // Text before the handoff enters the capture whole.
      const done = h.client.stopReply();
      h.delta("B");
      await untilSends(h, 1);
      frozen(h, "AB");
      // Text after it is skipped, and comes with the ending adoption.
      h.delta("C");
      frozen(h, "AB");
      h.reply().content = "ABC";
      await refuseNow(h, done);
      expect(h.view()).toMatchObject({ status: "writing", content: "ABC" });
      // After the refusal, a new press captures progress as today.
      const again = h.client.stopReply();
      h.delta("D");
      await untilSends(h, 2);
      frozen(h, "ABCD");
      h.rejectCode(1, "in-doubt");
      await again;
    } finally {
      h.dispose();
    }
  });

  it("stop refusal stays with original client object", async () => {
    const p = await stopTwins({ streamed: true });
    const { h, t } = p;
    try {
      const pressed = await h.press();
      await refuseNow(h, pressed.done);
      expect(h.view().problem).toMatchObject({ code: "refused" });
      expect(t.view()).toMatchObject({
        status: "writing",
        content: "A",
        problem: null,
      });
      expect(t.problems).toEqual([]);
    } finally {
      p.dispose();
    }
  });
});

describe("frames after or during a refused freeze", () => {
  it("stop live text follows ordinary frame admission", async () => {
    const p = await stopTwins({ streamed: true });
    const { h, t, both, seen } = p;
    try {
      const pressed = await h.press();
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      for (const text of ["B", "C"]) {
        await both((x) => x.delta(text));
        expect(seen(h)).toEqual(seen(t));
      }
      expect(h.view().content).toBe("ABC");
    } finally {
      p.dispose();
    }
  });

  it("stop progress metadata keeps normal admission", async () => {
    const p = await stopTwins({ streamed: true });
    const { h, t, both, seen } = p;
    try {
      const pressed = await h.press();
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      await both((x) =>
        x.frame({ type: "step", step: { id: "s1", status: "running" } }),
      );
      await both((x) =>
        x.frame({ type: "step", step: { id: "s1", status: "done" } }),
      );
      expect(seen(h)).toEqual(seen(t));
      expect(h.message()?.steps).toEqual([{ id: "s1", status: "done" }]);
    } finally {
      p.dispose();
    }
  });

  it("stop same numbered restart retires dispatch ownership", async () => {
    const p = await stopTwins({ streamed: true });
    const { h, t, both, seen } = p;
    try {
      const pressed = await h.press();
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      await both((x) => {
        x.start(1);
        x.delta("X");
      });
      expect(seen(h)).toEqual(seen(t));
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "X",
        canStop: true,
        problem: { code: "refused" },
      });
    } finally {
      p.dispose();
    }
  });

  it("stop newer start never inherits old refusal", async () => {
    for (const outcome of ["refused", "accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.reply().versionIndex = 2;
        h.start(2);
        h.delta("New");
        Object.assign(h.reply(), { content: "New" });
        const reads = h.counts().reads;
        if (outcome === "refused") h.rejectCode(0, "refused");
        if (outcome === "accepted") h.settle(0, { id: "stop-1" });
        if (outcome === "unknown") h.rejectCode(0, "in-doubt");
        await pressed.done;
        await flush();
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.problems).toEqual(outcome === "unknown" ? ["stop-1"] : []);
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "New",
          version: 2,
          canStop: true,
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal restores same version restart seen while frozen", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.start(1);
      h.delta("X");
      frozen(h);
      h.reply().content = "X";
      await refuseNow(h, pressed.done);
      // The restarted body, never joined to the old text.
      expect(h.view()).toMatchObject({ status: "writing", content: "X" });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with suppressed numbered restart", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        h.reply().versionIndex = 2;
        h.start(2);
        h.delta("Two");
        h.reply().content = "Two";
        const pressed = await h.press();
        if (order === "before the refusal") {
          h.start(2);
          h.delta("Again");
          h.start(1);
          frozen(h, "Two");
          h.reply().content = "Again";
          await refuseNow(h, pressed.done);
          expect(h.view()).toMatchObject({
            status: "writing",
            content: "Again",
            version: 2,
          });
        } else {
          await refuseNow(h, pressed.done);
          h.start(2);
          h.delta("Again");
          h.start(1);
          expect(h.view()).toMatchObject({
            status: "writing",
            content: "Again",
            version: 2,
          });
        }
      } finally {
        h.dispose();
      }
    }
  });

  it("stop ignored older start cannot retire dispatch ownership", async () => {
    const h = await stopHost({ streamed: true });
    try {
      h.reply().versionIndex = 2;
      h.start(2);
      h.delta("Two");
      h.reply().content = "Two";
      const pressed = await h.press();
      h.start(1);
      h.delta("Old");
      frozen(h, "Two");
      const { release } = await refuseHeld(h, pressed.done);
      expect(h.problems).toEqual([REFUSED]);
      await release();
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "Two",
        version: 2,
      });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal materialization never repeats tool requests", async () => {
    let requests = 0;
    const h = await stopHost({
      streamed: true,
      reads: {
        manifest: [samples.ManifestEntry as ManifestEntry],
        request: async () => {
          requests++;
          return { title: "Safe" };
        },
      },
    });
    try {
      const pressed = await h.press();
      h.frame({
        type: "tool.call",
        call: { ...(samples.ToolCall as ToolCall), id: "c1" },
      });
      await vi.waitFor(() => expect(requests).toBe(1));
      await refuseNow(h, pressed.done);
      await h.client.refresh();
      await flush();
      expect(requests).toBe(1);
      expect(h.view().status).toBe("writing");
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with tool side effects executes once", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      let requests = 0;
      const h = await stopHost({
        streamed: true,
        reads: {
          manifest: [samples.ManifestEntry as ManifestEntry],
          request: async () => {
            requests++;
            return { title: "Safe" };
          },
        },
      });
      try {
        const pressed = await h.press();
        const call = () =>
          h.frame({
            type: "tool.call",
            call: { ...(samples.ToolCall as ToolCall), id: "c1" },
          });
        if (order === "before the refusal") call();
        await refuseNow(h, pressed.done);
        if (order === "after the refusal") call();
        await vi.waitFor(() => expect(requests).toBe(1));
        await h.client.refresh();
        await flush();
        expect(requests).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });
});

describe("reads after or during a refused freeze", () => {
  it("stop refused writer accepts authoritative same version read", async () => {
    const p = await stopTwins({ streamed: true });
    const { h, t, both, seen } = p;
    try {
      const pressed = await h.press();
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      await both((x) => {
        x.reply().content = "Whole";
        return x.client.refresh();
      });
      expect(seen(h)).toEqual(seen(t));
      expect(h.view().content).toBe("Whole");
    } finally {
      p.dispose();
    }
  });

  it("stop rollback preserves newer frame fields across stale read", async () => {
    const p = await stopTwins({ streamed: true });
    const { h, t, both, seen } = p;
    try {
      const pressed = await h.press();
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      const gates = [h.holdRead(), t.holdRead()];
      const reading = [h.client.refresh(), t.client.refresh()];
      await flush();
      await both((x) => x.delta("B"));
      gates.forEach((gate, i) =>
        gate.resolve(structuredClone([h, t][i]!.host)),
      );
      await Promise.all(reading);
      await flush();
      expect(seen(h)).toEqual(seen(t));
    } finally {
      p.dispose();
    }
  });

  it("stop refusal never overwrites terminal read with writing", async () => {
    for (const status of ["completed", "failed", undefined] as const) {
      const p = await stopTwins({ streamed: true });
      const { h, t, both, seen } = p;
      try {
        const pressed = await h.press();
        await refuseNow(h, pressed.done);
        await t.client.refresh();
        await both((x) => {
          if (status) x.reply().status = status;
          else delete x.reply().status;
          return x.client.refresh();
        });
        expect(seen(h)).toEqual(seen(t));
        if (status) expect(h.view()).toMatchObject({ status, canStop: false });
      } finally {
        p.dispose();
      }
    }
  });

  it("stop refusal removes only local projection over lower read", async () => {
    const p = await stopTwins({ streamed: true });
    const { h, t, both, seen } = p;
    try {
      await both((x) => {
        x.reply().versionIndex = 2;
        x.start(2);
        x.delta("Two");
        x.reply().content = "Two";
      });
      const pressed = await h.press();
      await both((x) => {
        Object.assign(x.reply(), { versionIndex: 1, content: "One" });
        return x.client.refresh();
      });
      // Today's freeze is laid over the lower writing read.
      frozen(h, "Two");
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      await flush();
      expect(seen(h)).toEqual(seen(t));
    } finally {
      p.dispose();
    }
  });

  it("stop refused projection never reappears on lower read", async () => {
    const p = await stopTwins({ streamed: true });
    const { h, t, both, seen } = p;
    try {
      const pressed = await h.press();
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      await both((x) => {
        Object.assign(x.reply(), { versionIndex: 2, content: "Two" });
        return x.client.refresh();
      });
      await both((x) => {
        Object.assign(x.reply(), { versionIndex: 1, content: "One" });
        return x.client.refresh();
      });
      expect(seen(h)).toEqual(seen(t));
      expect(h.view().status).toBe("writing");
    } finally {
      p.dispose();
    }
  });

  it("stop refused projection respects page generation provenance", async () => {
    const p = await stopTwins({ streamed: true, pages: true });
    const { h, t, both, seen } = p;
    try {
      const pressed = await h.press();
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      await both((x) => x.client.loadOlder());
      expect(seen(h)).toEqual(seen(t));
      expect(h.client.getSnapshot().conversation?.messages).toHaveLength(2);
    } finally {
      p.dispose();
    }
  });

  it("stop late refusal read cannot publish a superseded aggregate", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const followUp = h.holdRead();
      h.rejectCode(0, "refused");
      await flush();
      await h.client.switchConversation("other");
      const before = h.client.getSnapshot();
      h.reply().content = "Late";
      followUp.resolve(structuredClone(h.host));
      await pressed.done;
      await flush();
      expect(h.client.getSnapshot()).toBe(before);
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with stale read preserves newer fields", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      // A read issued before the refusal answers after it.
      const older = h.holdRead();
      void h.client.refresh();
      await flush();
      h.delta("B");
      const { release } = await refuseHeld(h, pressed.done);
      older.resolve(structuredClone(h.host));
      await flush();
      frozen(h);
      h.reply().content = "AB";
      await release();
      expect(h.view()).toMatchObject({ status: "writing", content: "AB" });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with authoritative body replacement", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        if (order === "before the refusal") {
          h.reply().content = "AB";
          await h.client.refresh();
          h.delta("C");
          frozen(h);
          h.reply().content = "ABC";
          await refuseNow(h, pressed.done);
        } else {
          await refuseNow(h, pressed.done);
          h.reply().content = "AB";
          await h.client.refresh();
        }
        expect(h.view()).toMatchObject({
          status: "writing",
          content: order === "before the refusal" ? "ABC" : "AB",
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal ordered with terminal to subsequent read transitions", async () => {
    for (const streamed of [true, false]) {
      const p = await stopTwins({ streamed });
      const { h, t, both, seen } = p;
      try {
        const pressed = await h.press();
        await both((x) => {
          x.reply().status = "completed";
          return x.client.refresh();
        });
        await refuseNow(h, pressed.done);
        await t.client.refresh();
        await flush();
        expect(seen(h)).toEqual(seen(t));
        for (const status of ["writing", undefined] as const) {
          await both((x) => {
            if (status) x.reply().status = status;
            else delete x.reply().status;
            return x.client.refresh();
          });
          expect(seen(h)).toEqual(seen(t));
        }
      } finally {
        p.dispose();
      }
    }
  });

  it("stop refusal ordered with covering absence and failed aggregation", async () => {
    // Absence: the record is there but does not hold.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.host.messages.splice(1);
        await h.client.refresh();
        const reads = h.counts().reads;
        await refuseNow(h, pressed.done);
        expect(h.problems).toEqual([]);
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.message()).toBeUndefined();
      } finally {
        h.dispose();
      }
    }
    // A failed read keeps today's freeze until a qualifying read.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.failReads(new Error("aggregate"));
        await refuseNow(h, pressed.done);
        frozen(h);
        h.failReads(undefined);
        h.reply().content = "AB";
        await h.client.refresh();
        expect(h.view()).toMatchObject({ status: "writing", content: "AB" });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop adapter ambiguity cannot be repaired by silence or failed read", async () => {
    for (const evidence of ["silence", "failed read"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        if (evidence === "silence") h.holdRead();
        else h.failReads(new Error("read"));
        h.rejectCode(0, "refused");
        await flush();
        await h.manual.advance(60_000);
        frozen(h);
        expect(h.counts().sends).toBe(1);
        void pressed;
      } finally {
        h.dispose();
      }
    }
  });
});

describe("history around a refused Stop", () => {
  it("stop refusal unfreezes exact historical press display", async () => {
    const h = await stopHost({ streamed: true, versioned: true });
    try {
      await showHistory(h);
      const done = h.client.stopReply();
      await untilSends(h, 1);
      frozen(h, "History 1");
      // The host changes version 1 before the read that ends the freeze:
      // the released display shows the host's latest fields, not the
      // text the Stop froze.
      h.reply().content = "History 1, revised";
      frozen(h, "History 1");
      await refuseNow(h, done);
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "History 1, revised",
        version: 1,
        problem: { id: REFUSED, code: "refused" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with exact historical projection", async () => {
    // The ending adoption releases the pressed history display, which shows
    // its own host fields; the live version shows its own, unfrozen, as a
    // twin that never pressed shows it.
    const pair = await stopTwins({ streamed: true, versioned: true });
    const { h, t } = pair;
    try {
      await pair.both(showHistory);
      const done = h.client.stopReply();
      await untilSends(h, 1);
      frozen(h, "History 1");
      expect(h.sends[0]!.reply).toMatchObject({ versionIndex: 3 });
      await refuseNow(h, done);
      await t.client.refresh();
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "History 1",
        version: 1,
      });
      await pair.both((x) => x.client.selectVersion("a", 3));
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "History 3",
        version: 3,
      });
      expect(h.message()?.content).toBe(t.message()?.content);
      expect(pair.seen(h)).toEqual(pair.seen(t));
    } finally {
      pair.dispose();
    }
  });

  it("stop refusal after selection leaves chosen version intact", async () => {
    const pair = await stopTwins({ streamed: true, versioned: true });
    const { h, t } = pair;
    try {
      await pair.both((x) => {
        x.reply().versionIndex = 3;
        x.start(3);
        x.delta("Live");
      });
      const pressed = await h.press();
      await pair.both((x) => x.client.selectVersion("a", 1));
      const chosen = h.message();
      expect(chosen).toMatchObject({ content: "History 1", versionIndex: 1 });
      await refuseNow(h, pressed.done);
      expect(h.message()).toEqual(chosen);
      expect(h.view().problem).toMatchObject({
        id: REFUSED,
        code: "refused",
      });
      expect(pair.seen(h)).toEqual(pair.seen(t));
      // The hidden live reply resumed underneath: back on the live version,
      // with a delta arriving while that read is in flight, it is the twin's.
      const reads = [h.holdRead(), t.holdRead()];
      const back = [h, t].map((x) => {
        x.selectedStatus("writing");
        return x.client.selectVersion("a", 3);
      });
      await flush();
      await pair.both((x) => x.delta(" more"));
      reads[0]!.resolve(structuredClone(h.host));
      reads[1]!.resolve(structuredClone(t.host));
      await Promise.all(back);
      await flush();
      expect(pair.seen(h)).toEqual(pair.seen(t));
      expect(h.client.canStopReply()).toBe(true);
    } finally {
      pair.dispose();
    }
  });

  it("stop refusal ordered with historical selection", async () => {
    // The twin made every input but the press. Before the refusal the
    // selection read is issued during the freeze and the follow-up read
    // ends it; the client holds the twin's whole live text, so the live
    // reply resumes underneath at once. After the refusal a delta the
    // freeze skipped is missing from it: no read of the selected history
    // can bring it, so the live reply stays frozen until a read of the live
    // version fetched after it.
    for (const order of ["before the refusal", "after the refusal"] as const)
      for (const timing of ["before the return", "in flight"] as const) {
        const pair = await stopTwins({ streamed: true, versioned: true });
        const { h, t } = pair;
        const label = `${order}, ${timing}`;
        try {
          await pair.both((x) => {
            x.reply().versionIndex = 3;
            x.start(3);
            x.selectedStatus("writing");
          });
          const pressed = await h.press();
          const select = (index: number) => (x: typeof h) =>
            x.client.selectVersion("a", index);
          if (order === "before the refusal") {
            await pair.both(select(1));
            await refuseNow(h, pressed.done);
          } else {
            const { release } = await refuseHeld(h, pressed.done);
            await pair.both((x) => {
              x.delta("B");
              x.reply().content = "AB";
            });
            await release();
            frozen(h, "");
            await pair.both(select(1));
          }
          const complete = order === "before the refusal";
          expect(h.view(), label).toMatchObject({
            content: "History 1",
            version: 1,
            status: "writing",
            canStop: complete,
            problem: { id: REFUSED, code: "refused" },
          });
          if (complete) expect(pair.seen(h), label).toEqual(pair.seen(t));
          if (timing === "before the return") {
            await pair.both((x) => x.delta("C"));
            await pair.both(select(3));
          } else {
            const reads = [h.holdRead(), t.holdRead()];
            const back = [h, t].map((x) => select(3)(x));
            await flush();
            await pair.both((x) => x.delta("C"));
            if (complete) expect(pair.seen(h), label).toEqual(pair.seen(t));
            else expect(h.client.canStopReply(), label).toBe(false);
            reads[0]!.resolve(structuredClone(h.host));
            reads[1]!.resolve(structuredClone(t.host));
            await Promise.all(back);
            await flush();
          }
          if (!complete && timing === "in flight") {
            // C came after the return read was issued: that read does not
            // end the freeze, the next one does.
            frozen(h, "");
            await pair.both((x) => x.client.refresh());
          }
          expect(pair.seen(h), label).toEqual(pair.seen(t));
          expect(h.client.canStopReply(), label).toBe(true);
          // Stop is offered for the live reply exactly as on the twin.
          await pair.both((x) => x.press());
          expect(h.counts().sends, label).toBe(2);
          expect(t.counts().sends, label).toBe(1);
          const pressedStop = h.sends[1]!.reply;
          expect({ ...pressedStop, clientReplyId: "" }, label).toEqual({
            ...t.sends[0]!.reply,
            clientReplyId: "",
          });
          expect(pressedStop, label).toMatchObject({
            messageId: "a",
            versionIndex: 3,
          });
        } finally {
          pair.dispose();
        }
      }
  });

  it("stop refusal released under history takes another reply's end and later deltas as the twin", async () => {
    const pair = await stopTwins({ streamed: true, versioned: true });
    const { h, t } = pair;
    try {
      await pair.both((x) => {
        x.reply().versionIndex = 3;
        x.start(3);
        x.selectedStatus("writing");
      });
      const pressed = await h.press();
      await pair.both((x) => x.client.selectVersion("a", 1));
      await refuseNow(h, pressed.done);
      // Back to the live version; before its read arrives, another reply
      // starts and ends, and the live reply goes on.
      const reads = [h.holdRead(), t.holdRead()];
      const back = [h, t].map((x) => x.client.selectVersion("a", 3));
      await flush();
      await pair.both((x) => {
        x.frame({ type: "message.start", messageId: "b", role: "assistant" });
        x.frame({ type: "message.end", messageId: "b", status: "completed" });
        x.delta("C");
      });
      reads[0]!.resolve(structuredClone(h.host));
      reads[1]!.resolve(structuredClone(t.host));
      await Promise.all(back);
      await flush();
      expect(pair.seen(h)).toEqual(pair.seen(t));
    } finally {
      pair.dispose();
    }
  });

  it("stop refusal pressed on a history display waits for a live read", async () => {
    const pair = await stopTwins({ streamed: true, versioned: true });
    const { h, t } = pair;
    try {
      await pair.both(showHistory);
      const done = h.client.stopReply();
      await untilSends(h, 1);
      frozen(h, "History 1");
      await refuseNow(h, done);
      // The history display the press froze is released; the live reply
      // underneath holds the history text the hand-off wrote, not its own,
      // so it stays frozen, with no Stop, until a live read.
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "History 1",
        version: 1,
        canStop: false,
        problem: { id: REFUSED, code: "refused" },
      });
      expect(t.client.canStopReply()).toBe(true);
      await pair.both((x) => x.delta("C"));
      await pair.both((x) => x.client.selectVersion("a", 3));
      expect(pair.seen(h)).toEqual(pair.seen(t));
      expect(h.client.canStopReply()).toBe(true);
    } finally {
      pair.dispose();
    }
  });

  it("stop refusal under a history display keeps the host ending it hid", async () => {
    const pair = await stopTwins({ streamed: true, versioned: true });
    const { h, t } = pair;
    try {
      await pair.both((x) => {
        x.reply().versionIndex = 3;
        x.start(3);
        x.selectedStatus("writing");
      });
      const pressed = await h.press();
      await pair.both((x) => x.client.selectVersion("a", 1));
      // The host ends the live reply; the freeze drops that end.
      await pair.both((x) => x.end("completed"));
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({
        content: "History 1",
        version: 1,
        canStop: false,
        problem: { id: REFUSED, code: "refused" },
      });
      expect(pair.seen(h)).toEqual(pair.seen(t));
    } finally {
      pair.dispose();
    }
  });

  it("stop refusal ordered with same index reselection", async () => {
    const h = await stopHost({ streamed: true, versioned: true });
    try {
      await showHistory(h);
      const done = h.client.stopReply();
      await untilSends(h, 1);
      frozen(h, "History 1");
      h.selectedStatus("completed");
      await h.client.selectVersion("a", 1);
      expect(h.view()).toMatchObject({
        status: "completed",
        content: "History 1",
      });
      await refuseNow(h, done);
      expect(h.view()).toMatchObject({
        status: "completed",
        content: "History 1",
      });
    } finally {
      h.dispose();
    }
  });

  it("stop failed reselection cannot transfer refusal ownership", async () => {
    const h = await stopHost({ streamed: true, versioned: true });
    try {
      await showHistory(h);
      const done = h.client.stopReply();
      await untilSends(h, 1);
      h.failSelect(true);
      await h.client.selectVersion("a", 2).catch(() => {});
      await flush();
      frozen(h, "History 1");
      await refuseNow(h, done);
      expect(h.view()).toMatchObject({ content: "History 1", version: 1 });
      expect(h.view().status).not.toBe("stopped");
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with failed historical selection", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        await showHistory(h);
        const done = h.client.stopReply();
        await untilSends(h, 1);
        h.failSelect(true);
        if (order === "after the refusal") await refuseNow(h, done);
        await h.client.selectVersion("a", 2).catch(() => {});
        await flush();
        if (order === "before the refusal") await refuseNow(h, done);
        expect(h.view()).toMatchObject({ content: "History 1", version: 1 });
        expect(h.view().status).not.toBe("stopped");
      } finally {
        h.dispose();
      }
    }
  });

  it("stop returning live after refusal shows full body once", async () => {
    const p = await stopTwins({ streamed: true, versioned: true });
    const { h, t, both, seen } = p;
    try {
      await both((x) => {
        x.reply().versionIndex = 3;
        x.start(3);
        x.delta("Live");
        x.reply().content = "Live";
      });
      const pressed = await h.press();
      await both((x) => x.client.selectVersion("a", 1));
      await both((x) => x.delta("More"));
      await refuseNow(h, pressed.done);
      await t.client.refresh();
      await both((x) => {
        Object.assign(x.reply(), {
          versionIndex: 3,
          status: "writing",
          content: "LiveMore",
        });
        return x.client.selectVersion("a", 3);
      });
      expect(seen(h)).toEqual(seen(t));
    } finally {
      p.dispose();
    }
  });

  it("stop refusal ordered with return to live", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        h.reply().versionIndex = 3;
        h.start(3);
        h.delta("Live");
        h.reply().content = "Live";
        const pressed = await h.press();
        await h.client.selectVersion("a", 1);
        if (order === "after the refusal") await refuseNow(h, pressed.done);
        h.selectedStatus("writing");
        await h.client.selectVersion("a", 3);
        if (order === "before the refusal") {
          // Today's freeze applies to the live body until the refusal.
          frozen(h, "Live");
          await refuseNow(h, pressed.done);
        }
        expect(h.view()).toMatchObject({ version: 3 });
        expect(h.view().status).not.toBe("stopped");
      } finally {
        h.dispose();
      }
    }
  });
});

describe("version requests around a refused Stop", () => {
  it("stop accepted regeneration cannot remove successor stop", async () => {
    const h = await stopHost({ streamed: true, versioned: true });
    try {
      const pressed = await h.press();
      await h.client.regenerate("a");
      await flush();
      const reads = h.counts().reads;
      await refuseNow(h, pressed.done);
      expect(h.problems).toEqual([]);
      expect(h.counts().reads).toBe(reads + 1);
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with accepted regeneration", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        const pressed = await h.press();
        if (order === "after the refusal") await refuseNow(h, pressed.done);
        await h.client.regenerate("a");
        await flush();
        if (order === "before the refusal") await refuseNow(h, pressed.done);
        expect(h.problems).toEqual(
          order === "after the refusal" ? [REFUSED] : [],
        );
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop recovery rejection cannot classify earlier stop", async () => {
    const h = await stopHost({ streamed: true, versioned: true });
    try {
      const pressed = await h.press();
      h.failRegenerate("refused");
      await h.client.regenerate("a").catch(() => {});
      await flush();
      frozen(h);
      expect(h.counts().sends).toBe(1);
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({
        status: "writing",
        problem: { id: REFUSED, code: "refused" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with failed regeneration", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        const pressed = await h.press();
        h.failRegenerate("refused");
        if (order === "after the refusal") await refuseNow(h, pressed.done);
        await h.client.regenerate("a").catch(() => {});
        await flush();
        if (order === "before the refusal") await refuseNow(h, pressed.done);
        expect(h.view().status).toBe("writing");
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });
});

describe("other clients and the stream around a refused Stop", () => {
  it("stop another clients accepted stop remains authoritative", async () => {
    for (const status of ["stopped", "completed", "failed"] as const)
      for (const order of [
        "before the refusal",
        "after the refusal",
      ] as const) {
        const h = await stopHost({ streamed: true });
        try {
          const pressed = await h.press();
          const ending = () => {
            Object.assign(h.reply(), { status, content: "Host" });
            h.end(status);
          };
          if (order === "before the refusal") ending();
          await refuseNow(h, pressed.done);
          if (order === "after the refusal") ending();
          await flush();
          expect(h.view()).toMatchObject({
            status,
            content: "Host",
            canStop: false,
            problem:
              status === "stopped" ? null : { id: REFUSED, code: "refused" },
          });
        } finally {
          h.dispose();
        }
      }
  });

  it("stop refusal ordered with another clients ending", async () => {
    for (const via of ["end", "read"] as const)
      for (const status of ["stopped", "completed"] as const) {
        const h = await stopHost({ streamed: true });
        try {
          const pressed = await h.press();
          await refuseNow(h, pressed.done);
          Object.assign(h.reply(), { status });
          if (via === "end") h.end(status);
          else await h.client.refresh();
          await flush();
          expect(h.view()).toMatchObject({
            status,
            canStop: false,
            problem: status === "stopped" ? null : { code: "refused" },
          });
        } finally {
          h.dispose();
        }
      }
  });

  it("stop terminal correlated record retains later admitted host ending", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.reply().status = "completed";
      await h.client.refresh();
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({ status: "completed", canStop: false });
      h.reply().status = "failed";
      await h.client.refresh();
      expect(h.view()).toMatchObject({ status: "failed", canStop: false });
    } finally {
      h.dispose();
    }
  });

  it("stop authoritative ending repairs a broken adapter refusal in either order", async () => {
    for (const via of ["end", "read"] as const)
      for (const status of ["stopped", "completed", "unavailable"] as const)
        for (const order of [
          "before the refusal",
          "after the refusal",
        ] as const) {
          const h = await stopHost({ streamed: true });
          try {
            const pressed = await h.press();
            const ending = async () => {
              Object.assign(h.reply(), { status });
              if (via === "end") h.end(status);
              else await h.client.refresh();
              await flush();
            };
            if (order === "before the refusal") await ending();
            await refuseNow(h, pressed.done);
            if (order === "after the refusal") await ending();
            expect(h.view()).toMatchObject({
              status,
              canStop: false,
              problem: status === "stopped" ? null : { code: "refused" },
            });
          } finally {
            h.dispose();
          }
        }
  });

  it("stop adapter refusal ordered with terminal read and end evidence", async () => {
    for (const adapter of ["broken", "conforming"] as const)
      for (const status of ["stopped", "completed", "failed"] as const) {
        const h = await stopHost({ streamed: true });
        try {
          const pressed = await h.press();
          Object.assign(h.reply(), { status });
          h.end(status);
          await flush();
          h.rejectCode(0, adapter === "broken" ? "refused" : "in-doubt");
          await pressed.done;
          await flush();
          expect(h.counts().sends).toBe(1);
          expect(h.view().canStop).toBe(false);
          expect(h.view().problem?.code ?? null).toBe(
            adapter === "conforming"
              ? "in-doubt"
              : status === "stopped"
                ? null
                : "refused",
          );
        } finally {
          h.dispose();
        }
      }
  });

  it("stop other clients new version retires refusal ownership", async () => {
    for (const learned of ["read", "start"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        Object.assign(h.reply(), {
          versionIndex: 2,
          status: "writing",
          content: "Theirs",
        });
        if (learned === "read") await h.client.refresh();
        else {
          h.start(2);
          h.delta("Theirs");
        }
        const reads = h.counts().reads;
        await refuseNow(h, pressed.done);
        expect(h.problems).toEqual([]);
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "Theirs",
          version: 2,
          canStop: true,
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal ordered with another clients new version", async () => {
    for (const outcome of ["refused", "unknown"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        Object.assign(h.reply(), { versionIndex: 2, content: "Theirs" });
        await h.client.refresh();
        const reads = h.counts().reads;
        h.rejectCode(0, outcome === "refused" ? "refused" : "in-doubt");
        await pressed.done;
        await flush();
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.problems).toEqual(outcome === "refused" ? [] : ["stop-1"]);
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop reconnect preserves uncertainty and does not duplicate hidden text", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.rejectCode(0, "in-doubt");
      await pressed.done;
      await flush();
      h.delta("B");
      h.reply().content = "AB";
      h.event({ type: "status", status: "reconnecting" });
      h.event({ type: "status", status: "open" });
      await flush();
      await h.client.refresh();
      frozen(h);
      expect(h.view().problem).toMatchObject({ code: "in-doubt" });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with stream reconnect", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const { release } = await refuseHeld(h, pressed.done);
      h.delta("B");
      h.reply().content = "AB";
      await release();
      frozen(h);
      h.event({ type: "status", status: "reconnecting" });
      h.event({ type: "status", status: "open" });
      await flush();
      await h.client.refresh();
      expect(h.view()).toMatchObject({ status: "writing", content: "AB" });
      // The removed freeze cannot return without a new press.
      h.event({ type: "status", status: "reconnecting" });
      h.event({ type: "status", status: "open" });
      await h.client.refresh();
      expect(h.view().status).toBe("writing");
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with record retirement against press and ending", async () => {
    // An admitted stopped end before the refusal: suppressed, and it stays.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.reply().status = "stopped";
        h.end("stopped");
        await refuseNow(h, pressed.done);
        expect(h.view()).toMatchObject({ status: "stopped", problem: null });
        expect(h.client.canStopReply()).toBe(false);
      } finally {
        h.dispose();
      }
    }
    // The refusal first: a later end follows ordinary admission; a press
    // is fresh.
    {
      const h = await stopHost({ streamed: true });
      try {
        await refusedAndEnded(h);
        const second = await h.press();
        expect(h.sends[1]!.reply).toMatchObject({ clientReplyId: "stop-2" });
        h.reply().status = "stopped";
        h.end("stopped");
        await flush();
        expect(h.view().status).toBe("stopped");
        h.settle(1, { id: "stop-2" });
        await second.done;
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal after newer read and second press ends in newer body", async () => {
    for (const origin of ["streamed", "read"] as const)
      for (const late of ["none", "before press 2", "after press 2"] as const) {
        const h = await stopHost({ streamed: origin === "streamed" });
        try {
          const first = await h.press();
          h.delta("B");
          Object.assign(h.reply(), {
            versionIndex: 2,
            status: "writing",
            content: "X",
          });
          await h.client.refresh();
          if (late === "before press 2") {
            h.delta("Y");
            if (origin === "read") h.reply().content = "XY";
          }
          const second = await h.press();
          if (late === "after press 2") {
            h.delta("Y");
            h.reply().content = "XY";
          }
          const shown = h.view().content;
          expect(h.view().status).toBe("stopped");
          await refuseNow(h, second.done, "refused", 1);
          expect(h.view()).toMatchObject({
            status: "writing",
            version: 2,
            canStop: true,
            problem: { id: REFUSED, code: "refused" },
          });
          expect(h.view().content).toBe(h.reply().content);
          expect(["X", "XY"]).toContain(shown);
          h.rejectCode(0, "in-doubt");
          await first.done;
        } finally {
          h.dispose();
        }
      }
  });
});

describe("the visit and the client around a refused Stop", () => {
  it("stop refusal cannot cross a conversation visit", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      await h.client.switchConversation("other");
      await h.client.switchConversation("conversation-a");
      const counts = h.counts();
      const before = h.view();
      h.rejectCode(0, "refused");
      await pressed.done;
      await flush();
      expect(h.counts()).toEqual(counts);
      expect(h.problems).toEqual([]);
      expect(h.view()).toEqual(before);
      expect(before).toMatchObject({ status: "writing", canStop: true });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with conversation visit change", async () => {
    const h = await stopHost({ streamed: true });
    try {
      await refusedAndEnded(h);
      expect(h.view().problem).toMatchObject({ code: "refused" });
      await h.client.switchConversation("other");
      expect(h.view().problem).toBeNull();
    } finally {
      h.dispose();
    }
  });

  it.each(["refused", "agreement-expired"])(
    "settles a Stop refused with %s before the switch lands",
    async (code) => {
      const gate = deferred<void>();
      let holding = false;
      const h = await stopHost({
        streamed: true,
        storage: memoryStorage(async () => {
          if (holding) await gate.promise;
        }).storage,
      });
      const diagnostic = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      try {
        const pressed = await h.press();
        holding = true;
        const drafted = h.client.setDraft("pending");
        const switching = h.client.switchConversation("other");
        await flush();
        expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
        const before = h.counts();
        h.reply().content = "Host text";
        h.rejectCode(0, code);
        await vi.waitFor(() =>
          expect(h.view()).toMatchObject({
            status: "writing",
            content: "Host text",
            problem: { id: REFUSED, code },
          }),
        );
        expect(h.problems).toEqual([REFUSED]);
        expect(h.counts().reads).toBe(before.reads + 1);
        expect(h.counts().negotiations).toBe(
          before.negotiations + Number(code === "agreement-expired"),
        );
        holding = false;
        gate.resolve();
        await Promise.all([drafted, switching, pressed.done]);
        expect(h.client.getSnapshot().conversationId).toBe("other");
        expect(h.view().problem).toBeNull();
        expect(h.problems).toEqual([REFUSED]);
        expect(diagnostic.mock.calls).toEqual([
          ["Waypoint transport.send failed", expect.objectContaining({ code })],
        ]);
      } finally {
        diagnostic.mockRestore();
        gate.resolve();
        h.dispose();
      }
    },
  );

  it.each(["saved", "storage refused"])(
    "unfreezes Stop after an overtaken switch when the draft is %s",
    async (write) => {
      const gate = deferred<void>();
      const save = vi.fn(async () => {
        await gate.promise;
        if (write === "storage refused")
          throw new Error("Store refused the draft");
      });
      const run = vi.fn().mockResolvedValueOnce({ conversationId: "other" });
      const h = await stopHost({
        streamed: true,
        flowSource: { list: async () => [], setFavourite: async () => {}, run },
        storage: memoryStorage(save).storage,
      });
      try {
        const pressed = await h.press();
        const drafted = h.client.setDraft("pending");
        await vi.waitFor(() => expect(save).toHaveBeenCalled());
        const switching = h.client.runFlow("first", {});
        await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
        await flush();
        await h.client.runFlow("second", {});
        expect(run).toHaveBeenCalledTimes(2);
        h.reply().content = "Host text";
        h.rejectCode(0, "refused");
        await vi.waitFor(() =>
          expect(h.view()).toMatchObject({
            status: "writing",
            content: "Host text",
            problem: { id: REFUSED },
          }),
        );
        gate.resolve();
        await Promise.all([drafted, switching, pressed.done]);
        expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "Host text",
        });
        expect(h.problems.filter((id) => id === REFUSED)).toEqual([REFUSED]);
        if (write === "storage refused")
          expect(h.problems).toContain("storage-write");
      } finally {
        gate.resolve();
        h.dispose();
      }
    },
  );

  it("stop refusal ordered with navigation storage waiting", async () => {
    // The refusal is told and the reply still frozen when a switch starts
    // and waits on a storage write. While it waits nothing changes; the
    // visit change then ends the freeze and the Problem. A write that fails
    // replaces the Problem with its own and sends nothing.
    for (const write of ["succeeds", "fails"] as const) {
      const gate = deferred<void>();
      let holding = false;
      let held = 0;
      const h = await stopHost({
        streamed: true,
        storage: memoryStorage(async () => {
          if (!holding) return;
          held++;
          await gate.promise;
          if (write === "fails") throw new Error("storage refused the write");
        }).storage,
      });
      try {
        const pressed = await h.press();
        const before = h.client.getSnapshot().conversationId;
        const { release } = await refuseHeld(h, pressed.done);
        expect(h.view(), write).toMatchObject({
          status: "stopped",
          problem: { id: REFUSED },
        });
        holding = true;
        const drafted = h.client.setDraft("pending");
        const switching = h.client.switchConversation("other");
        await flush();
        expect(held, write).toBeGreaterThan(0);
        let published = 0;
        h.client.subscribe(() => published++);
        const reads = h.counts().reads;
        await flush();
        expect(h.client.getSnapshot().conversationId, write).toBe(before);
        expect(h.view().problem?.id, write).toBe(REFUSED);
        expect(published, write).toBe(0);
        expect(h.counts().reads, write).toBe(reads);
        holding = false;
        gate.resolve();
        await Promise.allSettled([drafted, switching]);
        await release();
        expect(h.client.getSnapshot().conversationId, write).toBe("other");
        expect(h.counts().sends, write).toBe(1);
        expect(h.view().problem, write).toBeNull();
        expect(h.problems, write).toEqual(
          write === "succeeds" ? [REFUSED] : [REFUSED, "storage-write"],
        );
      } finally {
        h.dispose();
      }
    }
  });

  it("stop disposed refusal publishes nothing", async () => {
    const h = await stopHost({ streamed: true });
    const pressed = await h.press();
    let published = 0;
    h.client.subscribe(() => published++);
    h.dispose();
    published = 0;
    h.rejectCode(0, "refused");
    await pressed.done;
    await flush();
    expect(published).toBe(0);
    expect(h.problems).toEqual([]);
  });

  it("stop refusal ordered with disposal", async () => {
    const h = await stopHost({ streamed: true });
    await refusedAndEnded(h);
    let published = 0;
    h.client.subscribe(() => published++);
    const problems = [...h.problems];
    h.dispose();
    await flush();
    expect(h.problems).toEqual(problems);
    expect(h.counts().sends).toBe(1);
    expect(published).toBe(0);
  });

  it("stop reload uses host state without resending local intent", async () => {
    const { storage } = memoryStorage();
    const h = await stopHost({ streamed: true, storage });
    const pressed = await h.press();
    h.dispose();
    const g = await stopHost({ streamed: true, storage });
    try {
      expect(g.view()).toMatchObject({
        status: "writing",
        content: "A",
        canStop: true,
        problem: null,
      });
      h.rejectCode(0, "refused");
      await pressed.done;
      await flush();
      expect(g.counts().sends).toBe(0);
      expect(g.problems).toEqual([]);
    } finally {
      g.dispose();
    }
  });

  it("stop refusal ordered with reload", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const { storage } = memoryStorage();
      const h = await stopHost({ streamed: true, storage });
      const pressed = await h.press();
      if (order === "before the refusal") await refuseNow(h, pressed.done);
      h.dispose();
      const g = await stopHost({ streamed: true, storage });
      try {
        if (order === "after the refusal") {
          h.rejectCode(0, "refused");
          await pressed.done;
          await flush();
        }
        expect(g.view()).toMatchObject({
          status: "writing",
          canStop: true,
          problem: null,
        });
        expect(g.counts().sends).toBe(0);
      } finally {
        g.dispose();
      }
    }
  });

  it("stop shared storage cannot import another clients freeze", async () => {
    const { storage } = memoryStorage();
    const p = await stopTwins({ streamed: true, storage });
    const { h, t } = p;
    try {
      const pressed = await h.press();
      frozen(h);
      await t.client.refresh();
      expect(t.view()).toMatchObject({ status: "writing", canStop: true });
      await refuseNow(h, pressed.done);
      expect(t.problems).toEqual([]);
    } finally {
      p.dispose();
    }
  });

  it("stop refusal restoration survives storage failure", async () => {
    const h = await stopHost({
      streamed: true,
      storage: memoryStorage(async () => {
        throw new Error("disk full");
      }).storage,
    });
    try {
      const pressed = await h.press();
      h.reply().content = "AB";
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({ status: "writing", content: "AB" });
    } finally {
      h.dispose();
    }
  });

  it("stop local rollback does not depend on durable storage", async () => {
    const h = await stopHost({
      streamed: true,
      storage: memoryStorage(() => new Promise<void>(() => {})).storage,
    });
    try {
      const pressed = await h.press();
      h.reply().content = "AB";
      h.rejectCode(0, "refused");
      for (let turn = 0; turn < 10; turn++) await flush();
      expect(h.view()).toMatchObject({ status: "writing", content: "AB" });
      void pressed;
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with throwing and reentrant observer", async () => {
    for (const reentry of ["throw", "press", "switch", "dispose"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const { release } = await refuseHeld(h, pressed.done);
        let entered = false;
        h.client.subscribe(() => {
          if (entered || h.view().status !== "writing") return;
          entered = true;
          if (reentry === "throw") throw new Error("observer");
          if (reentry === "press") void h.client.stopReply();
          if (reentry === "switch") void h.client.switchConversation("other");
          if (reentry === "dispose") h.dispose();
        });
        h.reply().content = "AB";
        await release().catch(() => {});
        await flush();
        expect(entered).toBe(true);
        expect(h.counts().sends).toBeLessThanOrEqual(2);
        // The refusal is told once; a throwing observer of the read that
        // ends the freeze is that read's own failure, as for any read.
        expect(h.problems.filter((id) => id === REFUSED)).toEqual([REFUSED]);
        // A press from the observer is a new Stop with its own freeze.
        if (reentry === "press") expect(h.counts().sends).toBe(2);
        else expect(h.message()?.status).not.toBe("stopped");
      } finally {
        h.dispose();
      }
    }
  });
});
