import { REFUSED } from "../support/reply-stop-constants";
// The Problem a refused Stop reports. An owned pressed Stop the host
// definitely refused is reported under the reserved Stop-refusal id,
// with the host's code and detail. It lives as any global Problem does; only
// the press that reported it can clear it on host-stopped evidence. The id
// is a documented reservation, not proof of origin: anyone else using it
// keeps the existing routing.
import { describe, it, expect, vi } from "vitest";
import { ConversationReadError } from "../../src/core/client";
import {
  flush,
  refuseNow,
  stopHost,
  writeOn,
  type StopHost,
} from "../support/reply-stop";

// Safe host detail, as a host words its own problems.
const DETAIL = { code: "availability", qualifier: "temporary" };

async function sendMessage(h: StopHost, index: number) {
  await h.client.setDraft("More");
  const sent = h.client.send();
  await vi.waitFor(() => expect(h.counts().sends).toBe(index + 1));
  h.settle(index);
  await sent;
  await flush();
}

describe("the Problem of an owned Stop refusal", () => {
  it("stop refusal problem can be replaced and cleared normally", async () => {
    for (const code of ["refused", "agreement-expired"] as const)
      for (const next of ["replaced", "cleared"] as const) {
        const h = await stopHost();
        try {
          const pressed = await h.press();
          await refuseNow(h, pressed.done, code, 0, DETAIL);
          await vi.waitFor(() =>
            expect(h.view()).toMatchObject({ status: "writing" }),
          );
          const host = { code, next };
          // Only the id is the client's; the code and detail are the host's.
          expect(h.client.getSnapshot().problem, `${code} ${next}`).toEqual({
            id: REFUSED,
            code,
            host: DETAIL,
          });
          expect(h.problems, `${code} ${next}`).toEqual([REFUSED]);
          if (next === "replaced") {
            h.client.report({ code: "unavailable", id: "storage-write" });
            expect(h.view().problem).toEqual({
              id: "storage-write",
              code: "unavailable",
            });
          } else {
            await sendMessage(h, 1);
            expect(h.view().problem, `${code} ${next}`).toBeNull();
          }
          // The reply and its controls are the host's, whatever the slot.
          expect(h.view(), `${code} ${next}`).toMatchObject({
            status: "writing",
            content: "A",
            canStop: true,
          });
          expect(h.problems.filter((id) => id === REFUSED)).toEqual([REFUSED]);
          expect(
            h.sends.filter((one) => one.reply.kind === "stop"),
            JSON.stringify(host),
          ).toHaveLength(1);
        } finally {
          h.dispose();
        }
      }
  });

  it("stop new action does not invent refusal problem lifetime", async () => {
    // A new press or a new start leaves the Problem; leaving the visit
    // clears it as it clears any global Problem.
    for (const action of ["press", "start", "visit"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        await refuseNow(h, pressed.done);
        await vi.waitFor(() =>
          expect(h.view()).toMatchObject({ status: "writing" }),
        );
        expect(h.view().problem, action).toEqual({
          id: REFUSED,
          code: "refused",
        });
        if (action === "press") {
          await h.press();
          expect(h.counts().sends).toBe(2);
          expect(h.sends[1]?.reply.clientReplyId).not.toBe(
            h.sends[0]?.reply.clientReplyId,
          );
        } else if (action === "start") {
          h.reply().versionIndex = 2;
          h.start(2);
          await flush();
        } else await h.client.switchConversation("conversation-b");
        expect(h.view().problem, action).toEqual(
          action === "visit" ? null : { id: REFUSED, code: "refused" },
        );
        expect(h.problems, action).toEqual([REFUSED]);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop reserved id stream collision without press follows documented contract", async () => {
    // A host that violates the reservation gets the ordinary routing; no
    // Stop is implied and host-stopped evidence does not clear it.
    for (const code of ["refused", "agreement-expired"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const before = h.view();
        h.frame({ type: "problem", problem: { code, id: REFUSED } });
        await flush();
        expect(h.view(), code).toEqual({
          ...before,
          problem: { id: REFUSED, code },
        });
        h.end("stopped");
        await flush();
        expect(h.view(), code).toMatchObject({
          status: "stopped",
          problem: { id: REFUSED, code },
        });
        expect(h.counts().sends, code).toBe(0);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop reserved id caller collisions preserve existing routing and private guards", async () => {
    // Report keeps the id it is given.
    {
      const h = await stopHost({ streamed: true });
      try {
        h.client.report({ code: "refused", id: REFUSED });
        expect(h.view().problem).toEqual({ id: REFUSED, code: "refused" });
        h.end("stopped");
        await flush();
        // Only the press that reported a refusal clears it on a host stop.
        expect(h.view().problem).toEqual({ id: REFUSED, code: "refused" });
        expect(h.counts().sends).toBe(0);
      } finally {
        h.dispose();
      }
    }
    // A direct Stop keeps its caller's request id; it is no press.
    {
      const h = await stopHost({ streamed: true });
      try {
        const direct = h.client.reply({
          kind: "stop",
          clientReplyId: REFUSED,
          messageId: "a",
          versionIndex: 1,
        });
        await vi.waitFor(() => expect(h.counts().sends).toBe(1));
        h.rejectCode(0, "refused");
        expect(await direct).toBe(false);
        await flush();
        expect(h.view().problem).toEqual({ id: REFUSED, code: "refused" });
        h.end("stopped");
        await flush();
        expect(h.view().problem).toEqual({ id: REFUSED, code: "refused" });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
    // A platform id equal to the reserved id: the sending row remaps a
    // colliding stream Problem once, and its own refusal stays its own.
    {
      let made = 0;
      const h = await stopHost({
        ids: () => (made++ === 0 ? REFUSED : `fresh-${made}`),
      });
      try {
        await h.client.setDraft("More");
        const sent = h.client.send();
        await vi.waitFor(() => expect(h.counts().sends).toBe(1));
        expect(h.sends[0]?.reply.clientReplyId).toBe(REFUSED);
        h.frame({ type: "problem", problem: { code: "refused", id: REFUSED } });
        await flush();
        const remapped = h.view().problem;
        expect(remapped?.id).not.toBe(REFUSED);
        expect(remapped?.code).toBe("refused");
        h.rejectCode(0, "refused");
        await sent;
        await flush();
        expect(h.view().problem).toEqual({ id: REFUSED, code: "refused" });
        expect(h.client.getSnapshot().pending[0]).toMatchObject({
          id: REFUSED,
          failure: { code: "refused" },
        });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop refusal stays when the host stops a later attempt of the same version", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const first = await h.press();
      await refuseNow(h, first.done);
      expect(h.view()).toMatchObject({
        status: "writing",
        problem: { id: REFUSED, code: "refused" },
      });
      // The host writes the same version again: a new attempt, pressed and
      // stopped. Its stopped ending says nothing about the refused press.
      h.start(1);
      h.delta("Again");
      await flush();
      const second = await h.press();
      expect(h.counts().sends).toBe(2);
      h.settle(1);
      await second.done;
      h.reply().status = "stopped";
      h.end("stopped");
      await flush();
      expect(h.view()).toMatchObject({
        status: "stopped",
        problem: { id: REFUSED, code: "refused" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop refusal ordered with unrelated global problem", async () => {
    // Before the ending adoption another Problem replaces the refusal's, or
    // a sent message clears it: the frozen display stands unexplained until
    // that adoption, which shows the read's message and does not report
    // the refusal again.
    for (const next of ["read", "stream", "storage", "message"] as const) {
      const h = await stopHost();
      try {
        const pressed = await h.press();
        const followUp = h.holdRead();
        h.rejectCode(0, "refused");
        await flush();
        writeOn(h);
        expect(h.view(), next).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { id: REFUSED, code: "refused" },
        });
        if (next === "message") {
          // The message's own read, issued after the refusal, is the ending
          // adoption; its acceptance clears the slot.
          await sendMessage(h, 1);
          expect(h.view().problem, next).toBeNull();
          followUp.resolve(structuredClone(h.host));
        } else {
          if (next === "read")
            // The refusal's own read fails.
            followUp.reject(new ConversationReadError("conversation-a", 503));
          else if (next === "stream")
            h.frame({
              type: "problem",
              problem: { code: "unavailable", id: "host-trouble" },
            });
          else h.client.report({ code: "unavailable", id: "storage-write" });
          await flush();
          expect(h.view().problem?.id, next).not.toBe(REFUSED);
          expect(h.view(), next).toMatchObject({
            status: "stopped",
            content: "A",
          });
          if (next === "read") await h.client.refresh();
          else followUp.resolve(structuredClone(h.host));
          await flush();
        }
        await vi.waitFor(() =>
          expect(h.view(), next).toMatchObject({
            status: "writing",
            content: "A and more",
          }),
        );
        await pressed.done;
        expect(
          h.problems.filter((id) => id === REFUSED),
          next,
        ).toEqual([REFUSED]);
        expect(h.sends.filter((one) => one.reply.kind === "stop")).toHaveLength(
          1,
        );
      } finally {
        h.dispose();
      }
    }
  });
});

it("the Stop refusal id preserves its public value", () => {
  expect(REFUSED).toBe("reply-stop-refused");
});
