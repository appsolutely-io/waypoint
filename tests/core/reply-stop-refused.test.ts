import { REFUSED } from "../support/reply-stop-constants";
// A pressed Stop the host definitely refused: a rejecting `refused`, or
// `agreement-expired` for the agreement the Stop was sent under. Only the
// press that still owns its stop record explains the refusal; the record's
// state when the refusal settles decides.
import { describe, it, expect } from "vitest";
import {
  deferred,
  flush,
  refuseHeld,
  stopHost,
  stopTwins,
  untilSends,
  type StopHost,
} from "../support/reply-stop";
import { memoryStorage } from "../support/storage";

// The host's reply moved on to version 2, as a read shows it.
async function readNewer(h: StopHost) {
  Object.assign(h.reply(), {
    versionIndex: 2,
    status: "writing",
    content: "Second",
  });
  await h.client.refresh();
}

// The host starts version 2 of the reply and the client streams it.
async function writeSecond(h: StopHost) {
  Object.assign(h.reply(), {
    versionIndex: 2,
    status: "writing",
    content: "Second",
  });
  h.start(2);
  h.delta("Second");
  await flush();
}

// A lower read: the host's version 1, which it stopped earlier.
async function showFirstStopped(h: StopHost) {
  Object.assign(h.reply(), {
    versionIndex: 1,
    status: "stopped",
    content: "A",
  });
  await h.client.refresh();
}

describe("settling a definite refusal against the press's record", () => {
  it("stop final redirect classification uses explicit refusal evidence", async () => {
    // With the host's own stopped ending shown before the answer, a definite
    // refusal has nothing to explain; an unknown outcome still reports.
    for (const [body, told] of [
      [{ code: "refused" }, null],
      [{ code: "agreement-expired" }, null],
      [{ message: "See other" }, "in-doubt"],
      [{ code: "in-doubt" }, "in-doubt"],
    ] as const) {
      const h = await stopHost();
      try {
        const answered = deferred<void>();
        h.answerOverHttp({ status: 303, body }, answered.promise);
        const pressed = await h.press();
        expect(h.view()).toMatchObject({ status: "stopped" });
        h.reply().status = "stopped";
        await h.client.refresh();
        answered.resolve();
        await pressed.done;
        await flush();
        expect(h.counts().sends).toBe(1);
        expect(h.view().problem?.code ?? null).toBe(told);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop expired agreement rejection requires original request non acceptance", async () => {
    const h = await stopHost();
    try {
      const pressed = await h.press();
      const negotiations = h.counts().negotiations;
      const { release } = await refuseHeld(
        h,
        pressed.done,
        "agreement-expired",
      );
      // The refusal is told as today's settlement tells it, without resending.
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "A",
        problem: { code: "agreement-expired" },
      });
      await release();
      expect(h.counts().negotiations).toBeGreaterThan(negotiations);
      expect(h.counts().sends).toBe(1);
    } finally {
      h.dispose();
    }
    // Under the host's own stopped ending, the refusal explains nothing.
    const g = await stopHost({ streamed: true });
    try {
      const pressed = await g.press();
      g.end("stopped");
      g.reply().status = "stopped";
      g.rejectCode(0, "agreement-expired");
      await pressed.done;
      await flush();
      expect(g.view().problem).toBeNull();
    } finally {
      g.dispose();
    }
  });

  it("stop settlement tests the record state once", async () => {
    // Holds: told, the freeze stays at the refusal, the read follows.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const { reads, release } = await refuseHeld(h, pressed.done);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { code: "refused", id: REFUSED },
        });
        expect(h.problems).toEqual([REFUSED]);
        await release();
        expect(h.counts().reads).toBe(reads + 1);
      } finally {
        h.dispose();
      }
    }
    // There but not holding: a newer version is stored, or the reply is
    // gone from the conversation. Nothing is told; the read still follows,
    // and the record is gone: a later read of the stopped version shows the
    // host's own fields, not the frozen text.
    for (const cause of ["newer", "absent"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const stoppedReply = { ...h.reply() };
        if (cause === "newer") await readNewer(h);
        else {
          h.host.messages.splice(1);
          await h.client.refresh();
        }
        const before = h.view();
        const { reads, release } = await refuseHeld(h, pressed.done);
        expect(h.view()).toEqual(before);
        expect(h.problems).toEqual([]);
        await release();
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.problems).toEqual([]);
        h.host.messages[1] = {
          ...stoppedReply,
          status: "writing",
          content: "A again",
        };
        await h.client.refresh();
        expect(h.view(), cause).toMatchObject({
          status: "writing",
          content: "A again",
          version: 1,
        });
      } finally {
        h.dispose();
      }
    }
    // Gone: an admitted newer start deleted the record.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.reply().versionIndex = 2;
        h.start(2);
        h.delta("Second");
        const before = h.view();
        const { reads, release } = await refuseHeld(h, pressed.done);
        expect(h.view()).toEqual(before);
        await release();
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.problems).toEqual([]);
      } finally {
        h.dispose();
      }
    }
    // Not current: nothing at all, not even the read.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        await h.client.switchConversation("other");
        const counts = h.counts();
        h.rejectCode(0, "refused");
        await pressed.done;
        await flush();
        expect(h.counts()).toEqual(counts);
        expect(h.problems).toEqual([]);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop older result keeps followups without releasing newer projection", async () => {
    // The newer press is handed off: its record replaced the earlier one.
    {
      const h = await stopHost({ streamed: true });
      try {
        const first = await h.press();
        h.reply().versionIndex = 2;
        h.start(2);
        h.delta("Second");
        h.reply().content = "Second";
        const second = await h.press();
        expect(h.counts().sends).toBe(2);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "Second",
        });
        const { reads, release } = await refuseHeld(h, first.done);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "Second",
          problem: null,
        });
        await release();
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.problems).toEqual([]);
        // The newer press keeps its own outcome.
        h.rejectCode(1, "in-doubt");
        await second.done;
        await flush();
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "Second",
          problem: { code: "in-doubt", id: "stop-2" },
        });
      } finally {
        h.dispose();
      }
    }
    // The newer press is not handed off yet: the earlier record no longer
    // holds under the newer stored version, so it goes without a word.
    {
      const h = await stopHost({ streamed: true });
      try {
        const first = await h.press();
        await readNewer(h);
        const second = h.client.stopReply();
        h.rejectCode(0, "refused");
        await first.done;
        await flush();
        expect(h.problems).toEqual([]);
        expect(h.counts().sends).toBe(2);
        expect(h.sends[1]!.reply).toMatchObject({ versionIndex: 2 });
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "Second",
        });
        h.settle(1, { id: "stop-2" });
        await second;
      } finally {
        h.dispose();
      }
    }
  });

  it("stop newer read leaves the record to the settlement test", async () => {
    // A newer read alone keeps the record: a lower writing read projects the
    // stopped text again, and a refusal then holds and is told.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        await readNewer(h);
        expect(h.view()).toMatchObject({ status: "writing", version: 2 });
        Object.assign(h.reply(), { versionIndex: 1, content: "A again" });
        await h.client.refresh();
        expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
        await refuseHeld(h, pressed.done);
        expect(h.view().problem).toMatchObject({ code: "refused" });
      } finally {
        h.dispose();
      }
    }
    // A refusal while the newer version is stored removes the record: a
    // later lower writing read shows its own text, written.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        await readNewer(h);
        h.rejectCode(0, "refused");
        await pressed.done;
        await flush();
        expect(h.problems).toEqual([]);
        Object.assign(h.reply(), { versionIndex: 1, content: "A again" });
        await h.client.refresh();
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "A again",
          version: 1,
        });
        h.delta("!");
        expect(h.view()).toMatchObject({ status: "writing" });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal cannot directly resurrect absent reply", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.host.messages.splice(1);
      await h.client.refresh();
      expect(h.message()).toBeUndefined();
      const reads = h.counts().reads;
      // The host writes the reply again before the refusal arrives.
      h.host.messages.push({
        id: "a",
        role: "assistant",
        content: "Back",
        blocks: [],
        createdAt: 1,
        status: "writing",
        versionIndex: 1,
      });
      h.rejectCode(0, "refused");
      await pressed.done;
      await flush();
      expect(h.counts().reads).toBe(reads + 1);
      expect(h.problems).toEqual([]);
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "Back",
        canStop: true,
        problem: null,
      });
    } finally {
      h.dispose();
    }
  });

  it("stop pending refusal skips host ending as today", async () => {
    // A completed end the freeze skips leaves the refusal to be told.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.end("completed");
        await flush();
        expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
        await refuseHeld(h, pressed.done);
        expect(h.view().problem).toMatchObject({ code: "refused" });
      } finally {
        h.dispose();
      }
    }
    // An admitted stopped end is the host's own: the refusal is not told.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.reply().status = "stopped";
        h.end("stopped");
        await flush();
        expect(h.view()).toMatchObject({ status: "stopped" });
        h.rejectCode(0, "refused");
        await pressed.done;
        await flush();
        expect(h.problems).toEqual([]);
        expect(h.view().problem).toBeNull();
      } finally {
        h.dispose();
      }
    }
  });

  it("stop host end before dispatch withdraws silently", async () => {
    // Written, or pressed and not yet sent: the host's ending is shown.
    for (const state of ["writing", "pressed"] as const)
      for (const status of ["completed", "failed", "unavailable", "stopped"]) {
        const h = await stopHost({ streamed: true });
        try {
          const done = state === "pressed" ? h.client.stopReply() : undefined;
          h.reply().status = status as never;
          h.end(status);
          await done;
          await flush();
          expect(h.counts().sends).toBe(0);
          expect(h.view()).toMatchObject({
            status,
            stopping: false,
            canStop: false,
            problem: null,
          });
        } finally {
          h.dispose();
        }
      }
    // After a refusal was told, the host's stopped ending clears it.
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      await refuseHeld(h, pressed.done);
      expect(h.view().problem).toMatchObject({ code: "refused" });
      h.reply().status = "stopped";
      h.end("stopped");
      await flush();
      expect(h.view()).toMatchObject({ status: "stopped", problem: null });
    } finally {
      h.dispose();
    }
  });

  it("stop terminal status determines matching refusal problem clearing", async () => {
    // Progress, other endings and reads that do not say stopped keep it.
    for (const next of [
      "delta",
      "completed",
      "failed",
      "unavailable",
      "same-version read",
      "omitted read",
    ] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const { release } = await refuseHeld(h, pressed.done);
        const told = h.view().problem;
        expect(told).toMatchObject({ code: "refused" });
        if (next === "delta") h.delta("B");
        else if (next === "same-version read") {
          await release();
          await h.client.refresh();
        } else if (next === "omitted read") {
          await release();
          delete h.reply().status;
          await h.client.refresh();
        } else {
          h.reply().status = next;
          h.end(next);
          await flush();
          await release();
        }
        expect(h.view().problem).toEqual(told);
      } finally {
        h.dispose();
      }
    }
    // A read that says the host stopped it clears exactly that Problem.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const { release } = await refuseHeld(h, pressed.done);
        h.reply().status = "stopped";
        await release();
        expect(h.view()).toMatchObject({ status: "stopped", problem: null });
      } finally {
        h.dispose();
      }
    }
    // An unrelated Problem still replaces it as today, and is kept.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const { release } = await refuseHeld(h, pressed.done);
        h.client.report({ id: "other", code: "retryable" });
        h.reply().status = "stopped";
        await release();
        expect(h.view().problem).toEqual({ id: "other", code: "retryable" });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop throwing subscriber cannot suppress definitive rollback", async () => {
    // The subscriber throws at the hand-off's publication. It is registered
    // before or after the press's own; what the reader ends with, and what
    // a later subscriber last sees, do not depend on that.
    for (const order of ["before the press", "after the press"] as const)
      for (const outcome of ["refused", "accepted", "unknown"] as const) {
        const label = `${order}, ${outcome}`;
        const h = await stopHost({ streamed: true });
        try {
          let throwing = false;
          let seen: unknown;
          let throws = 0;
          const thrower = () => {
            if (!throwing) return;
            throws++;
            throw new Error("listener");
          };
          if (order === "before the press") h.client.subscribe(thrower);
          h.onSend((sent) => {
            throwing = true;
            return h.sends.at(-1)!.gate.promise.finally(() => {
              throwing = false;
            }) as never;
            void sent;
          });
          const done = h.client.stopReply().catch(() => {});
          if (order === "after the press") h.client.subscribe(thrower);
          h.client.subscribe(() => {
            seen = h.client.getSnapshot();
          });
          await untilSends(h, 1);
          await flush();
          throwing = false;
          expect(throws, label).toBeGreaterThan(0);
          expect(h.counts().sends, label).toBe(1);
          expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
          const followUp = h.holdRead();
          if (outcome === "refused") h.rejectCode(0, "refused");
          if (outcome === "accepted") h.settle(0, { id: "stop-1" });
          if (outcome === "unknown") h.rejectCode(0, "in-doubt");
          await flush();
          expect(h.view().problem?.code ?? null).toBe(
            { refused: "refused", accepted: null, unknown: "in-doubt" }[
              outcome
            ],
          );
          expect(h.problems.length).toBe(outcome === "accepted" ? 0 : 1);
          followUp.resolve(structuredClone(h.host));
          await done;
          await flush();
          // A refusal's read ends the freeze: the host's reply, writing, with
          // Stop offered. Otherwise the freeze stands.
          expect(h.view(), label).toMatchObject(
            outcome === "refused"
              ? { status: "writing", content: "A", canStop: true }
              : { status: "stopped", content: "A", canStop: false },
          );
          expect(seen, label).toBe(h.client.getSnapshot());
        } finally {
          h.dispose();
        }
      }
  });

  it("stop refusal publication supports reentrant ownership change", async () => {
    for (const reentry of ["press", "start", "switch", "dispose"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const reads = h.counts().reads;
        const followUp = reentry === "dispose" ? undefined : h.holdRead();
        let switching: Promise<unknown> | undefined;
        let reentered = false;
        h.client.on((event) => {
          if (event.type !== "problem" || reentered) return;
          reentered = true;
          if (reentry === "press") void h.client.stopReply();
          if (reentry === "start") {
            h.reply().versionIndex = 2;
            h.start(2);
          }
          if (reentry === "switch")
            switching = h.client.switchConversation("other");
          if (reentry === "dispose") h.dispose();
        });
        h.rejectCode(0, "refused");
        await flush();
        await flush();
        expect(reentered, reentry).toBe(true);
        expect(h.problems, reentry).toEqual([REFUSED]);
        expect(h.counts().sends, reentry).toBe(1);
        expect(h.readIds.slice(reads), reentry).toEqual(
          reentry === "switch"
            ? ["conversation-a", "other"]
            : followUp
              ? ["conversation-a"]
              : [],
        );
        if (reentry === "start")
          expect(h.view()).toMatchObject({ status: "writing", version: 2 });
        followUp?.resolve(structuredClone(h.host));
        await pressed.done;
        await switching;
        await flush();
        expect(h.counts().reads, reentry).toBe(
          reads + (reentry === "switch" ? 2 : followUp ? 1 : 0),
        );
      } finally {
        h.dispose();
      }
    }
  });

  it.each(["lands", "is overtaken"] as const)(
    "a switch started by a Stop refusal %s without losing its visit boundary",
    async (ending) => {
      const write = deferred<void>();
      const saved = deferred<void>();
      const ran = deferred<void>();
      const refusedFlow = new Error("The newer flow cannot navigate");
      let holding = false;
      const h = await stopHost({
        streamed: true,
        capabilities: ["reply-stop", "client-message-ids"],
        storage: memoryStorage(async () => {
          if (holding) {
            saved.resolve();
            await write.promise;
          }
        }).storage,
        flowSource: {
          list: async () => [],
          setFavourite: async () => {},
          run: async (id) => {
            if (id !== "leave") throw refusedFlow;
            ran.resolve();
            return { conversationId: "other" };
          },
        },
      });
      const oldEntry = "old-visit-entry";
      let sending: Promise<boolean> | undefined;
      try {
        const pressed = await h.press();
        sending = h.client.reply({
          kind: "message",
          clientReplyId: oldEntry,
          clientMessageId: oldEntry,
          content: "Old visit only",
        });
        await untilSends(h, 2);
        expect(
          h.client.getSnapshot().awaitedReplies?.map(({ id }) => id),
        ).toEqual([oldEntry]);
        holding = true;
        const drafted = h.client.setDraft("Wait for storage");
        await saved.promise;
        let switching: Promise<unknown> | undefined;
        h.client.on((event) => {
          if (event.type !== "problem" || event.problemId !== REFUSED) return;
          switching =
            ending === "lands"
              ? h.client.switchConversation("other")
              : h.client.runFlow("leave", {});
        });
        const read = h.holdRead();
        const reads = h.readIds.length;
        h.rejectCode(0, "refused");
        await flush();
        expect(h.problems).toEqual([REFUSED]);
        expect(h.readIds.slice(reads)).toEqual(["conversation-a"]);
        expect(h.client.getSnapshot().problem?.id).toBe(REFUSED);
        const oldBody = structuredClone(h.host);
        oldBody.messages[1]!.content = "Authoritative old text";
        if (ending === "lands") {
          const first = h.holdRead();
          holding = false;
          write.resolve();
          first.resolve({
            ...structuredClone(h.host),
            id: "other",
            messages: [],
          });
          await switching;
          expect(h.readIds.slice(reads)).toEqual(["conversation-a", "other"]);
          await expect(sending).resolves.toBe(false);
        } else {
          await ran.promise;
          await flush();
          await expect(h.client.runFlow("stay", {})).rejects.toBe(refusedFlow);
          write.resolve();
          await switching;
          expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
        }
        read.resolve(oldBody);
        await Promise.all([pressed.done, drafted]);
        await flush();
        if (ending === "lands") {
          expect(h.client.getSnapshot()).toMatchObject({
            conversation: { id: "other", messages: [] },
            awaitedReplies: [],
            problem: null,
          });
        } else {
          expect(h.view()).toMatchObject({
            status: "writing",
            content: "Authoritative old text",
            canStop: true,
            problem: { id: REFUSED },
          });
          expect(h.readIds.slice(reads)).toEqual(["conversation-a"]);
        }
        expect(h.problems).toEqual([REFUSED]);
      } finally {
        write.resolve();
        h.dispose();
        await sending;
      }
    },
  );

  it("stop refusal around newer and lower read follows the settlement test", async () => {
    // After both reads the stored version is back at the record's: it holds.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        await readNewer(h);
        Object.assign(h.reply(), { versionIndex: 1, content: "A lower" });
        await h.client.refresh();
        const { release } = await refuseHeld(h, pressed.done);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { code: "refused" },
        });
        // The ending adoption shows the host's current body alone.
        h.reply().content = "A lower more";
        await release();
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "A lower more",
          canStop: true,
          problem: { code: "refused" },
        });
      } finally {
        h.dispose();
      }
    }
    // Between them the stored version is newer: it does not hold.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        await readNewer(h);
        const { release } = await refuseHeld(h, pressed.done);
        expect(h.problems).toEqual([]);
        await release();
        Object.assign(h.reply(), { versionIndex: 1, content: "A lower" });
        await h.client.refresh();
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "A lower",
          problem: null,
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal told although an older version showed stopped before it", async () => {
    // The host stopped version 1 long ago; a lower read shows that while the
    // Stop of version 2 is in flight. It says nothing about this Stop. The
    // read that ends the freeze then shows the host's version 2 as a client
    // that never pressed shows it.
    const pair = await stopTwins({ streamed: true });
    const { h, t } = pair;
    try {
      await pair.both(writeSecond);
      const pressed = await h.press();
      expect(h.sends[0]!.reply).toMatchObject({ versionIndex: 2 });
      await pair.both(showFirstStopped);
      await pair.both((x) =>
        Object.assign(x.reply(), {
          versionIndex: 2,
          status: "writing",
          content: "Second more",
        }),
      );
      const { release } = await refuseHeld(h, pressed.done);
      expect(h.problems).toEqual([REFUSED]);
      expect(h.view().problem).toEqual({
        id: REFUSED,
        code: "refused",
      });
      await release();
      await t.client.refresh();
      expect(pair.seen(h)).toEqual(pair.seen(t));
    } finally {
      pair.dispose();
    }
  });

  it("stop refusal stays although an older version shows stopped after it", async () => {
    const h = await stopHost({ streamed: true });
    try {
      await writeSecond(h);
      const pressed = await h.press();
      const { release } = await refuseHeld(h, pressed.done);
      await release();
      expect(h.view().problem).toEqual({
        id: REFUSED,
        code: "refused",
      });
      await showFirstStopped(h);
      expect(h.view().problem).toEqual({
        id: REFUSED,
        code: "refused",
      });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal not explained by an older versions stopped from any source", async () => {
    // Version 2 is written and pressed; the host goes on writing it. An
    // older version's stopped, from each place host evidence comes from,
    // says nothing about this Stop: the refusal is told and stays shown
    // after the read that follows. A stream end carries no version and a
    // new start resets what it set, so it cannot speak for version 1 here.
    const sources = [
      { name: "a read", streamed: false, code: "refused" },
      { name: "a read over a stream", streamed: true, code: "refused" },
      {
        name: "a paged read over a stream",
        streamed: true,
        pages: true,
        code: "refused",
      },
      {
        name: "the agreement renewal's read",
        streamed: true,
        code: "agreement-expired",
      },
    ];
    for (const source of sources)
      for (const order of ["before the refusal", "after the refusal"]) {
        const label = `${source.name}, ${order}`;
        const told = { id: REFUSED, code: source.code };
        const h = await stopHost({
          streamed: source.streamed,
          ...(source.pages && { pages: true }),
        });
        try {
          if (source.streamed) await writeSecond(h);
          else await readNewer(h);
          const pressed = await h.press();
          expect(h.sends[0]!.reply, label).toMatchObject({ versionIndex: 2 });
          if (order === "before the refusal") await showFirstStopped(h);
          Object.assign(h.reply(), {
            versionIndex: 2,
            status: "writing",
            content: "Second more",
          });
          const { release } = await refuseHeld(h, pressed.done, source.code);
          expect(h.problems, label).toEqual([REFUSED]);
          expect(h.view().problem, label).toEqual(told);
          await release();
          expect(h.view().problem, label).toEqual(told);
          if (order === "after the refusal") {
            await showFirstStopped(h);
            Object.assign(h.reply(), {
              versionIndex: 2,
              status: "writing",
              content: "Second, still",
            });
            await h.client.refresh();
          }
          expect(h.view().problem, label).toEqual(told);
          expect(h.view().version, label).toBe(2);
          expect(h.view().status, label).toBe("writing");
          expect(h.view().canStop, label).toBe(true);
        } finally {
          h.dispose();
        }
      }
  });

  it("stop unnumbered attempt takes a stopped read of any attempt as the hosts", async () => {
    // Without a versions port, a start that carries no number begins an
    // attempt the client cannot number, so the Stop's target has no
    // version. A read gives no attempt identity either: a lagging read
    // of the earlier, stopped attempt reads exactly like the host having
    // stopped this one, so the refusal is not told. The control has no
    // such read and is told.
    for (const lagging of [false, true]) {
      const label = lagging ? "lagging stopped read" : "control";
      const h = await stopHost({ streamed: true });
      try {
        Object.assign(h.reply(), { status: "stopped", content: "A" });
        h.end("stopped");
        await h.client.refresh();
        Object.assign(h.reply(), { status: "writing", content: "Second" });
        h.start();
        h.delta("Second");
        await flush();
        const pressed = await h.press();
        expect(h.sends[0]!.reply, label).not.toHaveProperty("versionIndex");
        if (lagging) {
          Object.assign(h.reply(), { status: "stopped", content: "A" });
          await h.client.refresh();
          Object.assign(h.reply(), {
            status: "writing",
            content: "Second more",
          });
        }
        await refuseHeld(h, pressed.done);
        expect(h.problems, label).toEqual(lagging ? [] : [REFUSED]);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal not explained by the end of an older version's stream", async () => {
    // Version 2 is written and pressed; the host goes on writing it. A late
    // stream of version 1 starts (the client ignores it as older) and ends
    // stopped. That end speaks for version 1, not for this Stop: the refusal
    // is told and stays shown through the reads that follow.
    const told = { id: REFUSED, code: "refused" };
    const oldEnd = async (h: StopHost) => {
      h.start(1);
      h.end("stopped");
      await flush();
    };
    for (const order of [
      "before the refusal",
      "before the refusal's read",
      "after the refusal's read",
    ]) {
      const h = await stopHost({ streamed: true });
      try {
        await writeSecond(h);
        const pressed = await h.press();
        expect(h.sends[0]!.reply, order).toMatchObject({ versionIndex: 2 });
        Object.assign(h.reply(), {
          versionIndex: 2,
          status: "writing",
          content: "Second more",
        });
        if (order === "before the refusal") await oldEnd(h);
        const { release } = await refuseHeld(h, pressed.done);
        expect(h.problems, order).toEqual([REFUSED]);
        expect(h.view().problem, order).toEqual(told);
        if (order === "before the refusal's read") await oldEnd(h);
        await release();
        expect(h.view().problem, order).toEqual(told);
        if (order === "after the refusal's read") await oldEnd(h);
        expect(h.view().problem, order).toEqual(told);
        h.delta(", still");
        h.reply().content = "Second more, still";
        await h.client.refresh();
        expect(h.view().problem, order).toEqual(told);
        expect(h.view().version, order).toBe(2);
        expect(h.view().status, order).toBe("writing");
        expect(h.view().canStop, order).toBe(true);
      } finally {
        h.dispose();
      }
    }
  });
});

describe("timing of a definite refusal", () => {
  it("stop refusal ordered with lower read refreeze", async () => {
    // The lower read before the refusal: it holds, is told, stays frozen.
    {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        await readNewer(h);
        Object.assign(h.reply(), { versionIndex: 1, content: "AB" });
        await h.client.refresh();
        const { release } = await refuseHeld(h, pressed.done);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { code: "refused" },
        });
        // The ending adoption shows the host's current body alone.
        h.reply().content = "ABC";
        await release();
        expect(h.view()).toMatchObject({
          status: "writing",
          content: "ABC",
          canStop: true,
          problem: { code: "refused" },
        });
        // The freeze is over: the reply's next live text is shown.
        h.delta("D");
        h.reply().content = "ABCD";
        await flush();
        expect(h.view()).toMatchObject({ status: "writing", content: "ABCD" });
      } finally {
        h.dispose();
      }
    }
    // The refusal while the newer version is stored: the later lower read
    // and its delta show written text once, in either order.
    for (const order of ["read-then-delta", "delta-then-read"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        await readNewer(h);
        const { release } = await refuseHeld(h, pressed.done);
        await release();
        expect(h.problems).toEqual([]);
        Object.assign(h.reply(), { versionIndex: 1, content: "AB" });
        if (order === "read-then-delta") {
          await h.client.refresh();
          h.delta("C");
          h.reply().content = "ABC";
        } else {
          h.delta("C");
          await flush();
          // The lower body shows only at its read, never over the newer one.
          expect(h.view()).toMatchObject({ version: 2, content: "Second" });
          h.reply().content = "ABC";
          await h.client.refresh();
        }
        expect(h.view()).toMatchObject({ status: "writing", version: 1 });
        expect(h.view().content).toBe("ABC");
        // Unfrozen: the next delta joins the read's body once.
        h.delta("D");
        h.reply().content = "ABCD";
        await flush();
        expect(h.view()).toMatchObject({ status: "writing", content: "ABCD" });
      } finally {
        h.dispose();
      }
    }
  });
});

for (const status of [
  "completed",
  "failed",
  "unavailable",
  "stopped",
] as const) {
  for (const order of ["before refusal", "after refusal"] as const) {
    it(`a target terminal survives an older stopped read and refusal: ${status}, ${order}`, async () => {
      const h = await stopHost({ streamed: true });
      try {
        await writeSecond(h);
        const pressed = await h.press();
        await showFirstStopped(h);
        const terminal = async () => {
          Object.assign(h.reply(), {
            versionIndex: 2,
            status,
            content: "Target ended",
          });
          await h.client.refresh();
        };
        if (order === "before refusal") await terminal();
        const { release } = await refuseHeld(h, pressed.done);
        if (order === "after refusal") {
          Object.assign(h.reply(), {
            versionIndex: 2,
            status,
            content: "Target ended",
          });
          await release();
        } else {
          Object.assign(h.reply(), {
            versionIndex: 2,
            status: "writing",
            content: "Host writing read",
          });
          await release();
        }
        Object.assign(h.reply(), {
          versionIndex: 2,
          status: "writing",
          content: "Host writing read",
        });
        await h.client.refresh();
        expect(h.view()).toMatchObject({
          status,
          content: "Host writing read",
          version: 2,
          canStop: false,
        });
        expect(h.view().problem).toEqual(
          status === "stopped" ? null : { id: REFUSED, code: "refused" },
        );
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    });
  }
}

it("an ignored start can associate only one end", async () => {
  const h = await stopHost({ streamed: true });
  try {
    await writeSecond(h);
    const pressed = await h.press();
    const { release } = await refuseHeld(h, pressed.done);
    await release();
    h.start(1);
    const oldRead = h.holdRead();
    const reads = h.counts().reads;
    h.end("stopped");
    const afterOldEnd = h.view();
    await flush();
    oldRead.resolve(structuredClone(h.host));
    await flush();
    expect(h.counts().reads).toBe(reads + 1);
    expect(afterOldEnd).toMatchObject({
      status: "writing",
      version: 2,
      canStop: true,
      problem: { id: REFUSED, code: "refused" },
    });
    const currentRead = h.holdRead();
    h.end("stopped");
    const afterCurrentEnd = h.view();
    Object.assign(h.reply(), { status: "stopped" });
    await flush();
    currentRead.resolve(structuredClone(h.host));
    await flush();
    expect(h.counts().reads).toBe(reads + 2);
    expect(afterCurrentEnd).toMatchObject({
      status: "stopped",
      version: 2,
      canStop: false,
      problem: null,
    });
    expect(h.view().problem).toBeNull();
    expect(h.counts().sends).toBe(1);
  } finally {
    h.dispose();
  }
});
