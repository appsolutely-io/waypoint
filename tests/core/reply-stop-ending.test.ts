// A refused Stop keeps today's frozen display until the ending adoption: the
// first read of the reply whose body was fetched after the refusal and after
// the last frame the freeze skipped. From then on the reply is what a client
// that never pressed this Stop shows for the same input.
import { describe, it, expect, vi } from "vitest";
import { REPLY_STALL_MS } from "../../src/core/reply-state";
import {
  flush,
  frozen,
  refuseHeld,
  refuseNow,
  stopHost,
  stopTwins,
  writeOn,
  type StopHost,
} from "../support/reply-stop";

const step = (h: StopHost, id: string, status = "running") =>
  h.frame({ type: "step", step: { id, status } });

describe("the ending adoption of a refused Stop", () => {
  it("stop refused code resumes live state", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.delta("B");
      h.reply().content = "AB";
      await refuseNow(h, pressed.done);
      expect(h.view()).toEqual({
        status: "writing",
        content: "AB",
        version: 1,
        stopping: false,
        canStop: true,
        problem: { id: "reply-stop-refused", code: "refused" },
      });
      expect(h.counts().sends).toBe(1);
    } finally {
      h.dispose();
    }
  });

  it("stop synchronous definite refusal resumes writing", async () => {
    const h = await stopHost({ streamed: true });
    try {
      h.onSend(() => {
        throw { code: "refused" };
      });
      const pressed = await h.press();
      await pressed.done;
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "A",
        canStop: true,
        problem: { code: "refused" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop synchronous refusal differs from synchronous network throw", async () => {
    for (const [error, status] of [
      [{ code: "refused" }, "writing"],
      [new Error("network"), "stopped"],
    ] as const) {
      const h = await stopHost({ streamed: true });
      try {
        h.onSend(() => {
          throw error;
        });
        const pressed = await h.press();
        await pressed.done;
        await flush();
        expect(h.counts().sends).toBe(1);
        expect(h.view().status).toBe(status);
        expect(h.view().problem?.code === "refused").toBe(status === "writing");
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal keeps todays freeze until a read catches up", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const { release } = await refuseHeld(h, pressed.done);
      frozen(h);
      expect(h.view().problem).toMatchObject({ code: "refused" });
      h.reply().content = "AB";
      await release();
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "AB",
        canStop: true,
      });
      h.delta("C");
      expect(h.view().content).toBe("ABC");
    } finally {
      h.dispose();
    }
  });

  it("stop refusal reply row returns writing with a full deadline", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const { release } = await refuseHeld(h, pressed.done);
      await h.manual.advance(REPLY_STALL_MS * 2);
      await release();
      expect(h.client.getSnapshot().replyState).toBe("writing");
      await h.manual.advance(REPLY_STALL_MS - 1);
      expect(h.client.getSnapshot().replyState).toBe("writing");
      await h.manual.advance(1);
      expect(h.client.getSnapshot().replyState).toBe("overdue");
    } finally {
      h.dispose();
    }
  });

  it("stop refusal matches the never pressed twin", async () => {
    for (const origin of ["streamed", "read"] as const) {
      const p = await stopTwins({ streamed: origin === "streamed" });
      const { h, t, both, seen } = p;
      try {
        const pressed = await h.press();
        // Frames during the freeze are skipped by the pressed client only.
        await both((x) => {
          x.delta("B");
          x.reply().content = "AB";
        });
        const { release } = await refuseHeld(h, pressed.done);
        await release();
        await t.client.refresh();
        await flush();
        expect(h.counts().reads).toBe(t.counts().reads);
        expect(seen(h)).toEqual(seen(t));
        const steps: ((x: StopHost) => unknown)[] = [
          (x) => x.delta("C"),
          (x) => step(x, "s1"),
          (x) => {
            x.start(1);
            x.delta("D");
          },
          (x) => {
            x.start();
            x.delta("E");
          },
          (x) => {
            x.reply().versionIndex = 3;
            x.start(3);
            x.delta("F");
          },
          (x) => {
            Object.assign(x.reply(), { status: "completed", content: "F" });
            x.end("completed");
          },
          (x) => x.client.refresh(),
          (x) => {
            Object.assign(x.reply(), { status: "writing", content: "FG" });
            return x.client.refresh();
          },
          (x) => x.manual.advance(REPLY_STALL_MS),
        ];
        for (const next of steps) {
          await both(next);
          expect(seen(h)).toEqual(seen(t));
        }
      } finally {
        p.dispose();
      }
    }
  });

  it("stop accepted with frames during the freeze matches today", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const seen: unknown[] = [];
      h.client.subscribe(() => seen.push(h.view()));
      h.start(1);
      h.delta("X");
      h.reply().status = "completed";
      h.end("completed");
      await flush();
      h.settle(0, { id: "stop-1" });
      await pressed.done;
      await flush();
      expect(h.view()).toMatchObject({ status: "completed", problem: null });
      // Every snapshot from the press on showed today's freeze or the host's
      // own completion, never writing again.
      expect(
        seen.every((one) => (one as { status: string }).status !== "writing"),
      ).toBe(true);
    } finally {
      h.dispose();
    }
  });

  it("stop unknown with frames during the freeze matches today", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const seen: unknown[] = [];
      h.client.subscribe(() => seen.push(h.view()));
      h.start(1);
      h.delta("X");
      h.end("completed");
      await flush();
      h.rejectCode(0, "in-doubt");
      await pressed.done;
      await flush();
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "A",
        problem: { code: "in-doubt" },
      });
      expect(
        seen.every((one) => (one as { status: string }).status === "stopped"),
      ).toBe(true);
    } finally {
      h.dispose();
    }
  });
});

describe("what qualifies as the ending read", () => {
  it("stop refusal freeze ends at first read issued after the last skipped frame", async () => {
    for (const pages of [false, true]) {
      const h = await stopHost({ streamed: true, pages });
      try {
        const pressed = await h.press();
        const { release } = await refuseHeld(h, pressed.done);
        h.delta("E");
        h.reply().content = "AE";
        await release();
        frozen(h);
        await h.client.refresh();
        expect(h.view()).toMatchObject({ status: "writing", content: "AE" });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal freeze ends at follow up read and later delta appends once", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.delta("B");
      h.delta("C");
      h.reply().content = "ABC";
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({ status: "writing", content: "ABC" });
      h.delta("E");
      expect(h.view().content).toBe("ABCE");
    } finally {
      h.dispose();
    }
  });

  it("stop refusal failed follow up read keeps todays freeze until the end read", async () => {
    for (const failure of ["failed", "unavailable"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.failReads(
          failure === "failed" ? new Error("read") : { code: "unavailable" },
        );
        await refuseNow(h, pressed.done);
        frozen(h);
        h.failReads(undefined);
        h.delta("E");
        h.delta("F");
        Object.assign(h.reply(), { status: "completed", content: "AEF" });
        h.end("completed");
        await flush();
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "AEF",
          canStop: false,
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal skipped end ends the freeze through its own read", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const { release } = await refuseHeld(h, pressed.done);
      Object.assign(h.reply(), { status: "completed", content: "ABC" });
      h.end("completed");
      await flush();
      expect(h.view()).toMatchObject({
        status: "completed",
        content: "ABC",
        canStop: false,
        problem: { code: "refused" },
      });
      await release();
      expect(h.view()).toMatchObject({ status: "completed", content: "ABC" });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal skipped step disqualifies the follow up read", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      const { release } = await refuseHeld(h, pressed.done);
      step(h, "s3");
      await release();
      // The step came after the follow-up read was issued: that read's body
      // lacks it, so the freeze stays.
      frozen(h);
      h.reply().steps = [{ id: "s3", status: "running" }];
      await h.client.refresh();
      expect(h.view().status).toBe("writing");
      expect(h.message()?.steps).toEqual([{ id: "s3", status: "running" }]);
    } finally {
      h.dispose();
    }
  });

  it("stop refusal returns skipped steps through the follow up read", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      step(h, "s1");
      step(h, "s2", "done");
      h.reply().steps = [
        { id: "s1", status: "running" },
        { id: "s2", status: "done" },
      ];
      frozen(h);
      await refuseNow(h, pressed.done);
      expect(h.message()?.steps).toEqual(h.reply().steps);
      expect(h.view().status).toBe("writing");
    } finally {
      h.dispose();
    }
  });

  it("stop refusal step dropped for another tail keeps no freeze", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      // A later turn is now the conversation's tail.
      h.host.messages.push(
        { id: "u2", role: "user", content: "Next", blocks: [], createdAt: 2 },
        {
          id: "b",
          role: "assistant",
          content: "B",
          blocks: [],
          createdAt: 3,
          status: "writing",
        },
      );
      await h.client.refresh();
      expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
      const { release } = await refuseHeld(h, pressed.done);
      // The step is dropped because the reply is no longer the tail, not by
      // the freeze, so the follow-up read issued before it still ends it.
      step(h, "s3");
      writeOn(h);
      await release();
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "A and more",
      });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal adds no read that cancels a pending history page", async () => {
    // D adds only today's follow-up read. Like any conversation read over
    // paged reads, it cancels an older page already pending, which is then
    // not adopted. An older page started after D while that read is pending
    // stays pending and is adopted under the freeze: its body carries the
    // token of the page it extends, from before D, so the freeze holds until
    // the follow-up read. Without paged reads there is no older page.
    for (const paged of [true, false])
      for (const order of ["page before D", "page after D"] as const) {
        const label = `${paged ? "readPage" : "read only"}, ${order}`;
        const h = await stopHost({
          streamed: true,
          ...(paged && { pages: true, olderCursor: "older-1" }),
        });
        const loadingOlder = () =>
          h.client.getSnapshot().history?.loading ?? false;
        try {
          const pressed = await h.press();
          const reads = h.counts().reads;
          // Only an older page read is held: without paged reads there is
          // none, and a held read would be taken by the follow-up read.
          const startPage = async () => {
            const held = paged ? h.holdRead() : undefined;
            const done = h.client.loadOlder();
            await flush();
            return { held, done };
          };
          let older = order === "page before D" ? await startPage() : undefined;
          expect(loadingOlder(), label).toBe(paged && older !== undefined);
          const { release } = await refuseHeld(h, pressed.done);
          frozen(h);
          older ??= await startPage();
          // Today's follow-up read, plus the older page when there is one.
          expect(h.counts().reads, label).toBe(reads + 1 + (paged ? 1 : 0));
          expect(loadingOlder(), label).toBe(paged && order === "page after D");
          expect(
            h.olderPages.map((signal) => signal.aborted),
            label,
          ).toEqual(paged ? [order === "page before D"] : []);
          older.held?.resolve(structuredClone(h.host));
          expect(await older.done, label).toBe(
            paged && order === "page after D",
          );
          await flush();
          expect(loadingOlder(), label).toBe(false);
          frozen(h);
          if (paged)
            expect(h.client.getSnapshot().history?.hasOlder, label).toBe(
              order === "page before D",
            );
          await release();
          expect(h.view(), label).toMatchObject({ status: "writing" });
          expect(h.counts().reads, label).toBe(reads + 1 + (paged ? 1 : 0));
        } finally {
          h.dispose();
        }
      }
    // A read that fails the ending test starts nothing: a frame skipped
    // after the follow-up read was issued keeps the freeze through that
    // read, and an older page started after D is neither cancelled nor
    // adopted by it, and no other read starts.
    {
      const h = await stopHost({
        streamed: true,
        pages: true,
        olderCursor: "older-1",
      });
      try {
        const pressed = await h.press();
        const reads = h.counts().reads;
        const { release } = await refuseHeld(h, pressed.done);
        h.holdRead();
        const done = h.client.loadOlder();
        await flush();
        h.delta("B");
        await flush();
        h.reply().content = "AB";
        await release();
        frozen(h);
        expect(h.olderPages.map((signal) => signal.aborted)).toEqual([false]);
        expect(h.counts().reads).toBe(reads + 2);
        let answered = false;
        void done.then(() => (answered = true));
        await flush();
        expect(answered).toBe(false);
      } finally {
        h.dispose();
      }
    }
    // An agreement-expired refusal into a binding already replaced, whose
    // renewal therefore cannot read: the one read it adds cancels an older
    // page pending at D, as the follow-up read does for any other refusal.
    {
      const h = await stopHost({
        streamed: true,
        pages: true,
        olderCursor: "older-1",
      });
      try {
        const pressed = await h.press();
        const expired = h.holdRead();
        const renewing = h.client.refresh();
        expired.reject({ code: "agreement-expired" });
        await renewing;
        await vi.waitFor(() => expect(h.counts().negotiations).toBe(2));
        await flush();
        const before = h.counts();
        const page = h.holdRead();
        const done = h.client.loadOlder();
        await flush();
        expect(h.client.getSnapshot().history?.loading).toBe(true);
        h.rejectCode(0, "agreement-expired");
        await pressed.done;
        await flush();
        expect(h.view().problem?.id).toBe("reply-stop-refused");
        expect(h.olderPages.map((signal) => signal.aborted)).toEqual([true]);
        expect(h.counts()).toMatchObject({
          negotiations: before.negotiations,
          reads: before.reads + 2,
        });
        page.resolve(structuredClone(h.host));
        expect(await done).toBe(false);
        expect(h.counts().reads).toBe(before.reads + 2);
        // The cancelled page's late answer leaves the Problem and history.
        expect(h.view().problem?.id).toBe("reply-stop-refused");
        expect(h.client.getSnapshot().history?.failed).toBe(false);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal keeps todays freeze while follow up read is pending or failed", async () => {
    for (const read of ["pending", "failed"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        await h.press();
        if (read === "failed") h.failReads(new Error("read"));
        else h.holdRead();
        h.rejectCode(0, "refused");
        await flush();
        h.delta("B");
        h.delta("C");
        await flush();
        frozen(h);
        h.failReads(undefined);
        Object.assign(h.reply(), { status: "completed", content: "ABC" });
        h.end("completed");
        await flush();
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "ABC",
          canStop: false,
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal remains truthful when readback fails", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.failReads(new Error("read"));
      await refuseNow(h, pressed.done);
      frozen(h);
      expect(h.view().problem).toMatchObject({ id: "conversation-read" });
      expect(h.counts().sends).toBe(1);
    } finally {
      h.dispose();
    }
  });

  it("stop refusal retired record admits following deltas and reads once", async () => {
    for (const order of ["delta", "read"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.reply().content = "AB";
        await refuseNow(h, pressed.done);
        if (order === "delta") {
          h.delta("C");
          h.reply().content = "ABC";
          await h.client.refresh();
        } else {
          h.reply().content = "ABC";
          await h.client.refresh();
          h.delta("D");
        }
        expect(h.view()).toMatchObject({
          status: "writing",
          content: order === "delta" ? "ABC" : "ABCD",
        });
      } finally {
        h.dispose();
      }
    }
  });
});

describe("host endings around the ending adoption", () => {
  it("stop refusal respects completion received while frozen", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      Object.assign(h.reply(), { status: "completed", content: "AB" });
      h.end("completed");
      await flush();
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({
        status: "completed",
        content: "AB",
        canStop: false,
        problem: { code: "refused" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal preserves actual host terminal status", async () => {
    for (const status of ["failed", "unavailable", "stopped"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        Object.assign(h.reply(), { status, content: "AB" });
        h.end(status);
        await flush();
        await refuseNow(h, pressed.done);
        expect(h.view()).toMatchObject({
          status,
          content: "AB",
          canStop: false,
          problem: status === "stopped" ? null : { code: "refused" },
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal shows host ending at the ending adoption", async () => {
    for (const status of ["completed", "failed", "unavailable"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const endRead = h.holdRead();
        Object.assign(h.reply(), { status, content: "AB" });
        h.end(status);
        await flush();
        frozen(h);
        await refuseNow(h, pressed.done);
        endRead.resolve(structuredClone(h.host));
        await flush();
        expect(h.view()).toMatchObject({
          status,
          content: "AB",
          canStop: false,
          problem: { code: "refused" },
        });
        Object.assign(h.reply(), { status: "writing" });
        await h.client.refresh();
        expect(h.view().content).toBe("AB");
        expect(h.view().status).not.toBe("stopped");
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal reconciles terminal reads through the follow up read", async () => {
    for (const status of ["completed", undefined] as const) {
      const p = await stopTwins({ streamed: true });
      const { h, t, both, seen } = p;
      try {
        const pressed = await h.press();
        await both((x) => {
          if (status) x.reply().status = status;
          else delete x.reply().status;
          return x.client.refresh();
        });
        await refuseNow(h, pressed.done);
        await t.client.refresh();
        await flush();
        expect(seen(h)).toEqual(seen(t));
        expect(h.view().problem).toMatchObject({ code: "refused" });
      } finally {
        p.dispose();
      }
    }
  });

  it("stop refusal skipped stopped end shows writing until read reports the end", async () => {
    const h = await stopHost();
    try {
      const pressed = await h.press();
      h.reply().content = "Host";
      h.end("stopped");
      await flush();
      frozen(h);
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "Host",
        canStop: true,
        problem: { code: "refused" },
      });
      h.reply().status = "stopped";
      await h.client.refresh();
      expect(h.view()).toMatchObject({ status: "stopped", problem: null });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal skipped start mark lets writing read show writing until read reports the end", async () => {
    const h = await stopHost();
    try {
      const pressed = await h.press();
      h.start(1);
      h.delta("Final");
      Object.assign(h.reply(), { status: "completed", content: "Final" });
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({ status: "completed", content: "Final" });
      h.reply().status = "writing";
      await h.client.refresh();
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "Final",
        canStop: true,
      });
      h.reply().status = "completed";
      await h.client.refresh();
      expect(h.view()).toMatchObject({ status: "completed", canStop: false });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal keeps terminal read admitted during the freeze", async () => {
    for (const streamed of [true, false])
      for (const status of [
        "completed",
        "failed",
        "unavailable",
        undefined,
      ] as const) {
        const p = await stopTwins({ streamed });
        const { h, t, both, seen } = p;
        try {
          const pressed = await h.press();
          await both((x) => {
            x.reply().content = "Final";
            if (status) x.reply().status = status;
            else delete x.reply().status;
            return x.client.refresh();
          });
          await both((x) => x.delta("late"));
          await refuseNow(h, pressed.done);
          await t.client.refresh();
          await flush();
          expect(seen(h).message?.status).toBe(seen(t).message?.status);
          expect(seen(h).message?.content).toBe("Final");
          expect(seen(h).canStop).toBe(seen(t).canStop);
          expect(h.view().problem).toMatchObject({ code: "refused" });
        } finally {
          p.dispose();
        }
      }
  });

  it("stop refusal keeps stopped end admitted through a writing mark", async () => {
    for (const restart of [false, true]) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        if (restart) {
          h.start(1);
          h.delta("X");
        }
        h.reply().status = "stopped";
        h.end("stopped");
        await flush();
        h.reply().status = "writing";
        await refuseNow(h, pressed.done);
        expect(h.view()).toMatchObject({
          status: "stopped",
          canStop: false,
          problem: null,
        });
        expect(h.problems).toEqual([]);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal keeps read originated host stopped read admitted during the freeze", async () => {
    const h = await stopHost();
    try {
      const pressed = await h.press();
      Object.assign(h.reply(), { status: "stopped", content: "Host" });
      await h.client.refresh();
      await refuseNow(h, pressed.done);
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "Host",
        canStop: false,
        problem: null,
      });
      expect(h.problems).toEqual([]);
    } finally {
      h.dispose();
    }
  });

  it("stop refusal keeps host ending from history page adopted during the freeze", async () => {
    for (const status of ["completed", "stopped"] as const) {
      const h = await stopHost({ streamed: true, pages: true });
      try {
        const pressed = await h.press();
        Object.assign(h.reply(), { status, content: "Paged" });
        await h.client.refresh();
        await refuseNow(h, pressed.done);
        expect(h.view()).toMatchObject({
          status,
          content: "Paged",
          canStop: false,
          problem: status === "stopped" ? null : { code: "refused" },
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal newer version read at the ending adoption offers stop as today", async () => {
    for (const order of ["follow-up", "earlier"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const earlier = order === "earlier" ? h.holdRead() : undefined;
        if (earlier) void h.client.refresh();
        await flush();
        Object.assign(h.reply(), {
          versionIndex: 2,
          status: "writing",
          content: "V2",
        });
        if (earlier) {
          const { release } = await refuseHeld(h, pressed.done);
          // Issued before the refusal, it cannot end the freeze.
          earlier.resolve(structuredClone(h.host));
          await flush();
          expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
          await release();
        } else await refuseNow(h, pressed.done);
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "V2",
          version: 2,
          canStop: true,
          problem: { code: "refused" },
        });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });
});

describe("timing of other writers against the refusal", () => {
  it("stop refusal ordered with hidden deltas preserves whole body once", async () => {
    // The failed read of a refusal changes nothing; the gated replay of the
    // same deltas is pinned by "stop refusal gated frames count when
    // replayed".
    for (const order of [
      "before the refusal",
      "after the refusal",
      "failed read",
    ] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        if (order === "before the refusal") {
          h.delta("B");
          h.delta("C");
          h.reply().content = "ABC";
          const { release } = await refuseHeld(h, pressed.done);
          frozen(h);
          expect(h.view().problem).toMatchObject({ code: "refused" });
          await release();
        } else {
          const { release } = await refuseHeld(h, pressed.done);
          h.delta("B");
          h.delta("C");
          h.reply().content = "ABC";
          await release();
          // B and C came after the follow-up read was issued.
          frozen(h);
          if (order === "failed read") {
            h.failReads({ code: "unavailable" });
            await h.client.refresh();
            frozen(h);
            expect(h.view().problem).toMatchObject({ code: "unavailable" });
            h.failReads(undefined);
          }
          await h.client.refresh();
        }
        expect(h.view()).toMatchObject({ status: "writing", content: "ABC" });
        h.delta("D");
        expect(h.view().content).toBe("ABCD");
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal ordered with completed ending", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const complete = async () => {
          Object.assign(h.reply(), { status: "completed", content: "AB" });
          h.end("completed");
          await flush();
        };
        if (order === "before the refusal") {
          await complete();
          await refuseNow(h, pressed.done);
        } else {
          const { release } = await refuseHeld(h, pressed.done);
          await complete();
          await release();
        }
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "AB",
          canStop: false,
          problem: { code: "refused" },
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal ordered with every host terminal ending", async () => {
    for (const status of ["failed", "unavailable", "stopped"] as const)
      for (const order of [
        "before the refusal",
        "after the refusal",
      ] as const) {
        const h = await stopHost({ streamed: true });
        try {
          const pressed = await h.press();
          const ending = async () => {
            Object.assign(h.reply(), { status, content: "AB" });
            h.end(status);
            await flush();
          };
          if (order === "before the refusal") {
            await ending();
            await refuseNow(h, pressed.done);
          } else {
            const { release } = await refuseHeld(h, pressed.done);
            await ending();
            await release();
          }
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

  it("stop refusal ordered with terminal or omitted read", async () => {
    for (const pages of [false, true])
      for (const status of ["completed", "stopped", undefined] as const)
        for (const order of [
          "before the refusal",
          "after the refusal",
        ] as const) {
          const h = await stopHost({ streamed: true, pages });
          try {
            const pressed = await h.press();
            const read = () => {
              h.reply().content = "AB";
              if (status) h.reply().status = status;
              else delete h.reply().status;
              return h.client.refresh();
            };
            if (order === "before the refusal") {
              await read();
              await refuseNow(h, pressed.done);
            } else {
              await refuseNow(h, pressed.done);
              await read();
            }
            expect(h.view().content).toBe("AB");
            expect(h.view().problem?.code ?? null).toBe(
              status === "stopped" ? null : "refused",
            );
            if (status)
              expect(h.view()).toMatchObject({ status, canStop: false });
          } finally {
            h.dispose();
          }
        }
  });

  it("stop refusal ordered with a successor start", async () => {
    for (const numbered of [true, false])
      for (const order of ["start first", "refusal first"] as const) {
        const h = await stopHost({ streamed: true });
        try {
          const pressed = await h.press();
          const succeed = () => {
            h.reply().versionIndex = 2;
            if (numbered) h.start(2);
            else h.start();
            h.delta("Next");
          };
          if (order === "start first") {
            succeed();
            const reads = h.counts().reads;
            h.reply().content = "Next";
            await refuseNow(h, pressed.done);
            expect(h.problems).toEqual([]);
            expect(h.counts().reads).toBe(reads + 1);
          } else {
            await refuseNow(h, pressed.done);
            expect(h.problems).toEqual(["reply-stop-refused"]);
            succeed();
          }
          expect(h.view()).toMatchObject({
            status: "writing",
            canStop: true,
          });
          expect(h.view().content).toContain("Next");
        } finally {
          h.dispose();
        }
      }
  });

  it("stop refusal ordered with valid step updates", async () => {
    for (const order of ["before the refusal", "after the refusal"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        if (order === "before the refusal") {
          step(h, "s1");
          step(h, "s2");
          h.reply().steps = [
            { id: "s1", status: "running" },
            { id: "s2", status: "running" },
          ];
          await refuseNow(h, pressed.done);
        } else {
          await refuseNow(h, pressed.done);
          step(h, "s1");
          step(h, "s2");
        }
        expect(h.message()?.steps).toEqual([
          { id: "s1", status: "running" },
          { id: "s2", status: "running" },
        ]);
        step(h, "s1", "done");
        expect(h.message()?.steps?.[0]).toEqual({ id: "s1", status: "done" });
        expect(h.problems).toEqual(["reply-stop-refused"]);
      } finally {
        h.dispose();
      }
    }
  });
});
