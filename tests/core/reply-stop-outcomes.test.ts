// A Stop whose outcome is accepted, unknown, never sent or no longer owned
// keeps the stopped reply as the host was asked to stop it; only a definite
// refusal of that very Stop releases it. These pin the outcomes a refusal
// must leave alone.
import { describe, it, expect } from "vitest";
import { ConversationReadError } from "../../src/core/client";
import type { Problem } from "../../src/protocol/generated";
import {
  flush,
  showHistory,
  stopHost,
  type StopHost,
} from "../support/reply-stop";

// The reply as the press froze it, and the read that followed the outcome.
async function expectFrozen(h: StopHost, readsBefore: number) {
  await flush();
  expect(h.view()).toMatchObject({
    status: "stopped",
    content: "A",
    stopping: false,
    canStop: false,
  });
  expect(h.counts().sends).toBe(1);
  expect(h.counts().reads).toBeGreaterThan(readsBefore);
}

// An unknown outcome: the stopped reply stays, the rejection is reported as
// today under the Stop's own request id, and nothing is sent again.
async function expectUnknown(
  error: unknown,
  problem: Pick<Problem, "code">,
  setup: (h: StopHost) => void = () => {},
) {
  const h = await stopHost({ streamed: true });
  try {
    setup(h);
    const pressed = await h.press();
    const reads = h.counts().reads;
    h.reject(0, error);
    await pressed.done;
    await expectFrozen(h, reads);
    expect(h.view().problem).toEqual({
      id: h.sends[0]!.reply.clientReplyId,
      ...problem,
    });
    // The host goes on writing; the reply still shows the stopped text.
    h.delta(" more");
    h.reply().content = "A more";
    await h.client.refresh();
    expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
    expect(h.counts().sends).toBe(1);
  } finally {
    h.dispose();
  }
}

// An accepted outcome: the freeze stays, a read follows, no Problem comes
// from the receipt.
async function expectAccepted(answer: (h: StopHost) => void) {
  const h = await stopHost({ streamed: true });
  try {
    const pressed = await h.press();
    const reads = h.counts().reads;
    answer(h);
    await pressed.done;
    await expectFrozen(h, reads);
    expect(h.view().problem).toBeNull();
    expect(h.problems).toEqual([]);
  } finally {
    h.dispose();
  }
}

describe("HTTP results of a Stop", () => {
  it("stop informational response is unknown", async () => {
    await expectUnknown({ message: "early hints" }, { code: "in-doubt" });
    const h = await stopHost({ streamed: true });
    try {
      h.answerOverHttp({ status: 103, body: { message: "early hints" } });
      await h.press();
      await flush();
      expect(h.view()).toMatchObject({
        status: "stopped",
        problem: { code: "in-doubt" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop accepted delivery retains dispatched presentation", async () => {
    for (const status of [200, 201, 202])
      await expectAccepted((h) => {
        h.answerOverHttp({ status, body: { id: "host-receipt" } });
        h.settle(0, { id: "host-receipt" });
      });
    // Answered over HTTP before the press settles.
    const h = await stopHost({ streamed: true });
    try {
      h.answerOverHttp({ status: 202, body: { id: "stop-1" } });
      const reads = h.counts().reads;
      await h.press();
      await expectFrozen(h, reads);
      expect(h.view().problem).toBeNull();
    } finally {
      h.dispose();
    }
  });

  it("stop empty successful response follows existing success path", async () => {
    for (const status of [204, 205]) {
      const h = await stopHost({ streamed: true });
      try {
        h.answerOverHttp({ status, body: undefined });
        const reads = h.counts().reads;
        await h.press();
        await expectFrozen(h, reads);
        expect(h.view().problem).toBeNull();
      } finally {
        h.dispose();
      }
    }
  });

  it("stop malformed successful response remains accepted without validation", async () => {
    for (const body of [null, 7, "id", [], {}, { id: "" }, { id: 4 }])
      await expectAccepted((h) => h.settle(0, body));
  });

  it("stop recovery shaped resolution follows existing success path", async () => {
    for (const body of [
      { accepted: false, problem: { code: "refused" } },
      { accepted: false, problem: { code: "agreement-expired" } },
      { code: "refused", id: "stop-1" },
    ])
      await expectAccepted((h) => h.settle(0, body));
  });

  it("stop bare malformed agreement response remains unknown", async () => {
    for (const body of [undefined, "", "not json", {}])
      await expectUnknown(body, { code: "in-doubt" });
  });

  it("stop authentication status alone is unknown", async () => {
    for (const status of [401, 403]) {
      const h = await stopHost({ streamed: true });
      try {
        h.answerOverHttp({ status, body: { message: "Sign in again" } });
        await h.press();
        await flush();
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          canStop: false,
          problem: { code: "in-doubt" },
        });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
    await expectUnknown({ code: "sign-in" }, { code: "sign-in" });
  });

  it("stop missing post does not imitate missing read", async () => {
    for (const status of [404, 410]) {
      const h = await stopHost({ streamed: true });
      try {
        h.answerOverHttp({ status, body: { message: "Not found" } });
        await h.press();
        await flush();
        const snapshot = h.client.getSnapshot();
        // A reply POST answered as missing is not a missing conversation.
        expect(snapshot.conversationUnavailable).toBeFalsy();
        expect(snapshot.conversation?.id).toBe("conversation-a");
        expect(h.view()).toMatchObject({
          status: "stopped",
          problem: { code: "in-doubt" },
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop conflicting retry cannot masquerade as original refusal", async () => {
    // An adapter that retried after a lost response and then met a conflict
    // cannot say the first attempt was refused: it reports in-doubt.
    const h = await stopHost({ streamed: true });
    try {
      let attempts = 0;
      h.onSend(async () => {
        attempts++;
        // The first attempt reached the host, its response was lost.
        try {
          throw new Error("connection reset");
        } catch {
          // The retry with a changed body conflicts.
          attempts++;
          throw { code: "in-doubt" };
        }
      });
      await h.press();
      await flush();
      expect(attempts).toBe(2);
      expect(h.counts().sends).toBe(1);
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "A",
        problem: { code: "in-doubt" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop other client errors preserve uncertainty", async () => {
    for (const status of [400, 408, 422, 425, 429]) {
      const h = await stopHost({ streamed: true });
      try {
        h.answerOverHttp({ status, body: { message: "No" } });
        await h.press();
        await flush();
        expect(h.view()).toMatchObject({
          status: "stopped",
          problem: { code: "in-doubt" },
        });
      } finally {
        h.dispose();
      }
    }
    await expectUnknown(
      { code: "rate-limited", retryAfter: 3 },
      { code: "rate-limited" },
    );
  });

  it("stop server errors do not prove non acceptance", async () => {
    for (const status of [500, 502, 503, 504]) {
      const h = await stopHost({ streamed: true });
      try {
        h.answerOverHttp({ status, body: { code: "unavailable" } });
        await h.press();
        await flush();
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { code: "unavailable" },
        });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop malformed status follows actual transport settlement", async () => {
    // A status the comparison lets through resolves: accepted, whatever the body.
    for (const status of [Number.NaN, 250.5, "200" as unknown as number])
      for (const body of [{ code: "refused" }, null]) {
        const h = await stopHost({ streamed: true });
        try {
          h.answerOverHttp({ status, body } as never);
          await h.press();
          await flush();
          expect(h.view()).toMatchObject({ status: "stopped" });
          expect(h.view().problem).toBeNull();
        } finally {
          h.dispose();
        }
      }
    // One it rejects is unknown without an explicit refusal code.
    for (const status of [-1, 199.5, 300, 999]) {
      const h = await stopHost({ streamed: true });
      try {
        h.answerOverHttp({ status, body: { message: "odd" } });
        await h.press();
        await flush();
        expect(h.view()).toMatchObject({
          status: "stopped",
          problem: { code: "in-doubt" },
        });
      } finally {
        h.dispose();
      }
    }
  });
});

describe("Problem codes and other endings of a Stop", () => {
  it("stop in doubt remains stopped", () =>
    expectUnknown({ code: "in-doubt" }, { code: "in-doubt" }));
  it("stop retryable is not a definite refusal", () =>
    expectUnknown({ code: "retryable" }, { code: "retryable" }));
  it("stop unavailable remains stopped", () =>
    expectUnknown({ code: "unavailable" }, { code: "unavailable" }));
  it("stop sign in code alone is unknown", () =>
    expectUnknown({ code: "sign-in" }, { code: "sign-in" }));
  it("stop rate limit alone is unknown", () =>
    expectUnknown(
      { code: "rate-limited", retryAfter: 5 },
      {
        code: "rate-limited",
      },
    ));
  it("stop closed code alone is unknown", () =>
    expectUnknown({ code: "closed" }, { code: "closed" }));
  it("stop full code alone is unknown", () =>
    expectUnknown({ code: "full" }, { code: "full" }));
  it("stop update code alone is unknown", () =>
    expectUnknown({ code: "update-required" }, { code: "update-required" }));
  it("stop replaced code alone is unknown", () =>
    expectUnknown({ code: "replaced" }, { code: "replaced" }));
  it("stop declined code alone is unknown", () =>
    expectUnknown({ code: "declined" }, { code: "declined" }));
  it("stop step up cancellation alone is unknown", () =>
    expectUnknown(
      { code: "step-up-cancelled" },
      {
        code: "step-up-cancelled",
      },
    ));
  it("stop mismatch alone is unknown", () =>
    expectUnknown({ code: "mismatch" }, { code: "mismatch" }));
  it("stop invalid read code is unknown", () =>
    expectUnknown({ code: "invalid-read" }, { code: "invalid-read" }));
  it("stop invalid plan code is unknown", () =>
    expectUnknown({ code: "invalid-plan" }, { code: "invalid-plan" }));
  it("stop attention code is unknown", () =>
    expectUnknown({ code: "needs-attention" }, { code: "needs-attention" }));
  it("stop stopped problem is not host reply ending", () =>
    expectUnknown({ code: "stopped" }, { code: "stopped" }));
  it("stop changed plan code is unknown", () =>
    expectUnknown({ code: "plan-changed" }, { code: "plan-changed" }));
  it("stop attachment code is unknown", () =>
    expectUnknown({ code: "attachments-lost" }, { code: "attachments-lost" }));

  it("stop malformed rejection preserves uncertainty", async () => {
    for (const error of [
      undefined,
      null,
      "refused",
      new Error("refused"),
      { code: "REFUSED" },
      { code: "stop-refused" },
      { message: "The host refused this Stop" },
      { code: 409 },
      { host: { code: "refused" } },
    ])
      await expectUnknown(error, { code: "in-doubt" });
  });

  it("stop read error carrying a definite code stays unknown", async () => {
    // A read error has no code of its own: rethrown from a Stop send, it
    // says nothing certain about the Stop, whatever its problem says.
    for (const code of ["refused", "agreement-expired"])
      await expectUnknown(
        new ConversationReadError("conversation-a", 409, {
          code,
          id: "host-refusal",
        }),
        { code: "in-doubt" },
      );
  });

  it("stop abort timeout offline retain freeze", async () => {
    for (const error of [
      new DOMException("The operation was aborted.", "AbortError"),
      new DOMException("The operation timed out.", "TimeoutError"),
      new TypeError("Failed to fetch"),
    ])
      await expectUnknown(error, { code: "in-doubt" });
    // An offline platform while the Stop is out changes nothing about it.
    let online = true;
    await expectUnknown(
      new TypeError("Failed to fetch"),
      { code: "in-doubt" },
      () => {
        online = false;
      },
    );
    expect(online).toBe(false);
  });

  it("stop never settling transport sends once", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      let finished = false;
      void pressed.done.then(() => {
        finished = true;
      });
      h.delta(" more");
      h.reply().content = "A more";
      await h.client.refresh();
      await h.manual.advance(60_000);
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "A",
        stopping: false,
        canStop: false,
        problem: null,
      });
      await h.client.stopReply();
      expect(h.counts().sends).toBe(1);
      expect(finished).toBe(false);
      // Leaving the conversation retires the wait locally.
      await h.client.switchConversation("other");
      await flush();
      expect(finished).toBe(true);
      expect(h.counts().sends).toBe(1);
    } finally {
      h.dispose();
    }
  });

  it("stop offline flag does not fabricate refusal", async () => {
    const h = await stopHost({ streamed: true, online: () => false });
    try {
      const pressed = await h.press();
      // Stop does not check the online flag before the transport.
      expect(h.counts().sends).toBe(1);
      h.reject(0, new TypeError("Failed to fetch"));
      await pressed.done;
      await flush();
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "A",
        problem: { code: "in-doubt" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop undispatched withdrawal is silent", async () => {
    const h = await stopHost({ streamed: true });
    try {
      // A reply observer ends the reply before the Stop is sent.
      h.client.on((event) => {
        if (event.type === "reply") h.end("completed");
      });
      const pressed = await h.press();
      await pressed.done;
      await flush();
      expect(h.counts().sends).toBe(0);
      expect(h.view()).toMatchObject({
        status: "completed",
        content: "A",
        stopping: false,
        problem: null,
      });
      expect(h.problems).toEqual([]);
    } finally {
      h.dispose();
    }
  });

  it("stop synchronous reentrant withdrawal ignores refusal", async () => {
    for (const reentry of ["end", "start", "unnumbered"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        h.onSend(() => {
          if (reentry === "end") h.end("completed");
          if (reentry === "start") h.start(2);
          if (reentry === "unnumbered") h.start();
          return Promise.reject({ code: "refused" });
        });
        const pressed = await h.press();
        await pressed.done;
        await flush();
        expect(h.counts().sends).toBe(1);
        expect(h.view().problem).toBeNull();
        expect(h.problems).toEqual([]);
        expect(h.view().status).not.toBe("stopped");
      } finally {
        h.dispose();
      }
    }
  });

  it("stop post acceptance callback error does not resume generation", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      // A subscriber that throws and a follow-up read that fails.
      h.client.subscribe(() => {
        throw new Error("listener");
      });
      h.failReads({ code: "unavailable" });
      h.settle(0, { id: "stop-1" });
      await pressed.done.catch(() => {});
      await flush();
      h.failReads(undefined);
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "A",
        canStop: false,
      });
      expect(h.view().problem?.code).not.toBe("refused");
      h.delta(" more");
      expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
      expect(h.counts().sends).toBe(1);
    } finally {
      h.dispose();
    }
  });

  it("stop retired refusal cannot change another visit", async () => {
    for (const leave of ["switch", "revisit", "dispose"] as const)
      for (const code of ["refused", "agreement-expired", "in-doubt"]) {
        const h = await stopHost({ streamed: true });
        try {
          const pressed = await h.press();
          if (leave === "switch") await h.client.switchConversation("other");
          if (leave === "revisit") {
            await h.client.switchConversation("other");
            await h.client.switchConversation("conversation-a");
          }
          if (leave === "dispose") h.dispose();
          await flush();
          const before = { view: h.view(), counts: h.counts() };
          h.rejectCode(0, code);
          await pressed.done;
          await flush();
          expect(h.view()).toEqual(before.view);
          expect(h.counts()).toEqual(before.counts);
          expect(h.problems).toEqual([]);
        } finally {
          h.dispose();
        }
      }
  });
});

describe("pressing and handing off a Stop", () => {
  it("stop press keeps host writing until handoff", async () => {
    const h = await stopHost({ streamed: true });
    try {
      void h.client.stopReply();
      // Pressed, not sent: the reply stays exactly as the host writes it.
      expect(h.counts().sends).toBe(0);
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "A",
        stopping: true,
      });
      h.delta("B");
      expect(h.view()).toMatchObject({ status: "writing", content: "AB" });
      await flush();
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.view()).toMatchObject({ status: "stopped", content: "AB" });
    } finally {
      h.dispose();
    }
  });

  it("stop repeated pending press shares promise", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const first = h.client.stopReply();
      const second = h.client.stopReply();
      expect(second).toBe(first);
      await flush();
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.sends[0]!.reply).toMatchObject({
        kind: "stop",
        messageId: "a",
        versionIndex: 1,
      });
    } finally {
      h.dispose();
    }
  });

  it("stop frozen target cannot be pressed twice", async () => {
    for (const state of ["unsettled", "accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        if (state === "accepted") h.settle(0, { id: "stop-1" });
        if (state === "unknown") h.rejectCode(0, "in-doubt");
        if (state !== "unsettled") await pressed.done;
        await flush();
        const before = h.view();
        expect(before).toMatchObject({ status: "stopped", canStop: false });
        await h.client.stopReply();
        await flush();
        expect(h.counts().sends).toBe(1);
        expect(h.view()).toEqual(before);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop press without a writer is silent", async () => {
    for (const ending of ["completed", "failed", "absent", "user"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        if (ending === "absent") h.host.messages.splice(1);
        else if (ending === "user")
          h.host.messages.push({
            id: "u2",
            role: "user",
            content: "Next",
            blocks: [],
            createdAt: 2,
          });
        else h.reply().status = ending;
        await h.client.refresh();
        const before = h.view();
        expect(h.client.canStopReply()).toBe(false);
        await h.client.stopReply();
        await flush();
        expect(h.counts().sends).toBe(0);
        expect(h.view()).toEqual(before);
        expect(h.problems).toEqual([]);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop stale client callback cannot act on replacement", async () => {
    const h = await stopHost({ streamed: true });
    const press = h.client.stopReply.bind(h.client);
    h.dispose();
    await press();
    await flush();
    expect(h.counts().sends).toBe(0);
    // A callback held from a visit that was left acts on nothing.
    const g = await stopHost({ streamed: true });
    try {
      g.host.messages.splice(1);
      await g.client.switchConversation("other");
      await g.client.stopReply();
      await flush();
      expect(g.counts().sends).toBe(0);
      expect(g.problems).toEqual([]);
    } finally {
      g.dispose();
    }
  });

  it("stop handoff freezes latest eligible display once", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const shown: string[] = [];
      h.client.subscribe(() => {
        const message = h.message();
        if (message?.status === "stopped") shown.push(message.content);
      });
      const done = h.client.stopReply();
      h.delta("B");
      await flush();
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "AB",
        stopping: false,
        canStop: false,
        problem: null,
      });
      expect(h.sends[0]!.reply).toEqual({
        kind: "stop",
        clientReplyId: "stop-1",
        messageId: "a",
        versionIndex: 1,
        protocol: "1.2",
      });
      expect(new Set(shown)).toEqual(new Set(["AB"]));
      h.settle(0, { id: "stop-1" });
      await done;
    } finally {
      h.dispose();
    }
  });

  it("stop synchronous network throw retains freeze", async () => {
    const h = await stopHost({ streamed: true });
    try {
      h.onSend(() => {
        throw new TypeError("Failed to fetch");
      });
      const reads = h.counts().reads;
      const pressed = await h.press();
      await pressed.done;
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.counts().reads).toBeGreaterThan(reads);
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "A",
        canStop: false,
        problem: { id: "stop-1", code: "in-doubt" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop reentrant send withdrawal never rolls back successor", async () => {
    for (const reentry of ["end", "start"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        h.onSend(async () => {
          if (reentry === "end") h.end("completed");
          else {
            h.start(2);
            h.delta("Second");
          }
          return { id: "stop-1" };
        });
        const pressed = await h.press();
        await pressed.done;
        await flush();
        expect(h.counts().sends).toBe(1);
        expect(h.view()).toMatchObject(
          reentry === "end"
            ? { status: "completed", content: "A", problem: null }
            : {
                status: "writing",
                content: "Second",
                version: 2,
                problem: null,
              },
        );
        expect(h.problems).toEqual([]);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop synchronous send progress is captured", async () => {
    const h = await stopHost({ streamed: true });
    try {
      h.onSend(() => {
        h.delta("B");
        return new Promise(() => {});
      });
      await h.press();
      expect(h.counts().sends).toBe(1);
      expect(h.view()).toMatchObject({ status: "stopped", content: "AB" });
      h.delta("C");
      expect(h.view()).toMatchObject({ status: "stopped", content: "AB" });
    } finally {
      h.dispose();
    }
  });

  it("stop late action load cannot revive a press", async () => {
    for (const leave of ["switch", "dispose"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const done = h.client.stopReply();
        // Left before the optional actions resolve.
        if (leave === "switch") void h.client.switchConversation("other");
        else h.dispose();
        await done;
        await flush();
        expect(h.counts().sends).toBe(0);
        expect(h.client.isStoppingReply()).toBe(false);
        expect(h.problems).toEqual([]);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop every resolved send retains success readback and freeze", async () => {
    for (const value of [
      undefined,
      null,
      {},
      [],
      7,
      { id: "stop-1" },
      { accepted: false, problem: { code: "refused" } },
    ]) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        h.client.report({ id: "independent", code: "retryable" });
        const reads = h.counts().reads;
        h.settle(0, value);
        await pressed.done;
        await flush();
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { id: "independent", code: "retryable" },
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop unknown outcome never resumes local writer", async () => {
    for (const error of [
      { code: "in-doubt" },
      { code: "unavailable" },
      new DOMException("Timed out", "TimeoutError"),
    ]) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        const reads = h.counts().reads;
        h.reject(0, error);
        await pressed.done;
        await flush();
        expect(h.counts().reads).toBe(reads + 1);
        // The host is still writing, but the stopped reply stays as it was.
        h.reply().content = "A and more";
        await h.client.refresh();
        h.delta(" more");
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          canStop: false,
          problem: { id: "stop-1" },
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop unresolved outcome has no automatic resend", async () => {
    const h = await stopHost({ streamed: true });
    try {
      await h.press();
      await h.manual.advance(120_000);
      h.delta("B");
      await h.client.refresh();
      await h.client.stopReply();
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
    } finally {
      h.dispose();
    }
  });

  it("stop callback failure cannot convert acceptance to refusal", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.client.subscribe(() => {
        throw { code: "refused" };
      });
      h.settle(0, { id: "stop-1" });
      await pressed.done.catch(() => {});
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
      expect(h.view().problem?.code).not.toBe("refused");
    } finally {
      h.dispose();
    }
  });
});

// A Stop handed off and still unsettled, accepted or with an unknown
// outcome, or a reply the host already ended.
async function enter(
  h: StopHost,
  state: "unsettled" | "accepted" | "unknown" | "ended by host",
) {
  if (state === "ended by host") {
    h.reply().status = "completed";
    await h.client.refresh();
    return;
  }
  const pressed = await h.press();
  if (state === "accepted") h.settle(0, { id: "stop-1" });
  if (state === "unknown") h.rejectCode(0, "in-doubt");
  if (state !== "unsettled") await pressed.done;
  await flush();
}

// The host writes version 3 of the reply, as "Live".
async function liveThird(h: StopHost) {
  Object.assign(h.reply(), { versionIndex: 3, content: "Live" });
  h.start(3);
  h.delta("Live");
}

describe("frames and reads around an unrefused Stop", () => {
  it("stop unresolved freeze skips text as today", async () => {
    const h = await stopHost({ streamed: true });
    try {
      await enter(h, "unsettled");
      h.delta("B");
      h.delta("C");
      expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
      // Nothing was kept: the accepted outcome's read shows the host's body.
      h.reply().content = "ABC";
      h.reply().status = "completed";
      h.settle(0, { id: "stop-1" });
      await flush();
      expect(h.view()).toMatchObject({ status: "completed", content: "ABC" });
    } finally {
      h.dispose();
    }
  });

  it("stop accepted and unknown still hide later text", async () => {
    for (const state of ["accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        await enter(h, state);
        h.delta("B");
        expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop recovery cannot bypass frame scope and version guards", async () => {
    const h = await stopHost();
    try {
      await enter(h, "ended by host");
      // An admitted delta appends without changing the terminal status.
      h.delta("B");
      expect(h.view()).toMatchObject({ status: "completed", content: "AB" });
      // A frame from a visit that was left does nothing.
      const old = h.listener();
      await h.client.switchConversation("other");
      const before = h.client.getSnapshot();
      old({
        type: "frame",
        frame: {
          type: "text.delta",
          protocol: "1.2",
          sequence: 99,
          messageId: "a",
          text: "OLD",
        },
      });
      expect(h.client.getSnapshot()).toBe(before);
    } finally {
      h.dispose();
    }
  });

  it("stop unknown end precedence remains compatible", async () => {
    for (const state of ["accepted", "unknown"] as const)
      for (const status of ["completed", "failed", "stopped"]) {
        const h = await stopHost({ streamed: true });
        try {
          await enter(h, state);
          const reads = h.counts().reads;
          h.reply().status = status as never;
          h.end(status);
          await flush();
          expect(h.counts().reads).toBe(reads + 1);
          expect(h.view().status).toBe(status === "failed" ? "failed" : status);
          expect(h.counts().sends).toBe(1);
        } finally {
          h.dispose();
        }
      }
  });

  it("stop stale ending cannot finish another version", async () => {
    const h = await stopHost({ streamed: true });
    try {
      h.start(2);
      h.delta("Second");
      h.reply().versionIndex = 2;
      h.reply().content = "Second";
      // An end the host sent for another message changes nothing here.
      h.frame({ type: "message.end", status: "completed", messageId: "other" });
      await flush();
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "Second",
        version: 2,
      });
    } finally {
      h.dispose();
    }
  });

  it("stop unnumbered restart keeps existing version inference", async () => {
    for (const versioned of [false, true])
      for (const state of ["unsettled", "accepted", "unknown"] as const) {
        const h = await stopHost({ streamed: true, versioned });
        try {
          await enter(h, state);
          // Inferred from the stored `stopped`, the start is a new version (or
          // an unknown one without versions): it ends the Stop record.
          h.start();
          expect(h.view()).toMatchObject({
            status: "writing",
            content: "",
            canStop: true,
          });
          h.delta("Again");
          expect(h.view()).toMatchObject({
            status: "writing",
            content: "Again",
          });
        } finally {
          h.dispose();
        }
      }
  });

  it("stop terminal host start follows ordinary admission", async () => {
    const h = await stopHost();
    try {
      await enter(h, "ended by host");
      h.start(1);
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "",
        version: 1,
        canStop: true,
      });
    } finally {
      h.dispose();
    }
  });

  it("stop recovery does not admit finished reply steps", async () => {
    for (const state of ["accepted", "unknown", "ended by host"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        await enter(h, state);
        const before = h.message()?.steps ?? [];
        h.frame({
          type: "step",
          step: { id: "s", label: "Work", status: "running" },
        });
        expect(h.message()?.steps ?? []).toEqual(before);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop writing read applies stop only after stream mark reconciliation", async () => {
    for (const streamed of [false, true])
      for (const state of ["unsettled", "accepted", "unknown"] as const) {
        const h = await stopHost({ streamed });
        try {
          await enter(h, state);
          h.reply().content = "A and more";
          await h.client.refresh();
          // Still writing at the host: the stopped text stays.
          expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
        } finally {
          h.dispose();
        }
      }
  });

  it("stop authoritative terminal read wins without losing correlation", async () => {
    for (const streamed of [false, true])
      for (const status of ["completed", "failed"] as const) {
        const h = await stopHost({ streamed });
        try {
          await enter(h, "unsettled");
          h.reply().content = "AB";
          h.reply().status = status;
          await h.client.refresh();
          expect(h.view()).toMatchObject({ status, content: "AB" });
          // The Stop is still owned: its later outcome sends nothing more.
          h.rejectCode(0, "in-doubt");
          await flush();
          expect(h.counts().sends).toBe(1);
          expect(h.view()).toMatchObject({ status, content: "AB" });
        } finally {
          h.dispose();
        }
      }
  });

  it("stop lower replica read does not retarget press", async () => {
    const h = await stopHost({ streamed: true });
    try {
      h.start(2);
      h.delta("Second");
      Object.assign(h.reply(), { versionIndex: 2, content: "Second" });
      const done = h.client.stopReply();
      // A replica still on the first version answers a read.
      const replica = structuredClone(h.host);
      Object.assign(replica.messages[1]!, { versionIndex: 1, content: "A" });
      h.holdRead().resolve(replica);
      void h.client.refresh();
      await flush();
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.sends[0]!.reply).toMatchObject({ versionIndex: 2 });
      h.settle(0, { id: "stop-1" });
      await done;
    } finally {
      h.dispose();
    }
  });

  it("stop new selection never inherits frozen press projection", async () => {
    for (const state of ["unsettled", "accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        await liveThird(h);
        await enter(h, state);
        await h.client.selectVersion("a", 1);
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "History 1",
        });
        // Reselecting the same number reads it again; still no freeze.
        await h.client.selectVersion("a", 1);
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "History 1",
        });
        await h.client.stopReply();
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop historical handoff freezes only its original held object", async () => {
    const h = await stopHost({ streamed: true, versioned: true });
    try {
      h.reply().versionIndex = 3;
      h.start(3);
      h.selectedStatus("writing");
      await h.client.selectVersion("a", 1);
      const done = h.client.stopReply();
      await flush();
      await flush();
      expect(h.counts().sends).toBe(1);
      // The history shown at the press is frozen; the Stop names the live version.
      expect(h.view()).toMatchObject({
        status: "stopped",
        content: "History 1",
        version: 1,
      });
      expect(h.sends[0]!.reply).toMatchObject({ versionIndex: 3 });
      h.rejectCode(0, "in-doubt");
      await done;
    } finally {
      h.dispose();
    }
  });

  it("stop pending press cannot freeze a replacement history body", async () => {
    const h = await stopHost({ streamed: true, versioned: true });
    try {
      h.reply().versionIndex = 3;
      h.start(3);
      h.selectedStatus("writing");
      await h.client.selectVersion("a", 1);
      const gate = h.holdRead();
      const selecting = h.client.selectVersion("a", 2);
      await flush();
      gate.resolve(structuredClone(h.host));
      const done = h.client.stopReply();
      await selecting;
      await flush();
      expect(h.counts().sends).toBe(1);
      expect(h.view()).toMatchObject({
        status: "writing",
        content: "History 2",
        version: 2,
      });
      expect(h.sends[0]!.reply).toMatchObject({ versionIndex: 3 });
      h.rejectCode(0, "in-doubt");
      await done;
    } finally {
      h.dispose();
    }
  });
});

describe("history, versions, agreement and lifecycle around an unrefused Stop", () => {
  it("stop unknown history projection remains compatible", async () => {
    for (const outcome of ["accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        await showHistory(h);
        const pressed = await h.press();
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "History 1",
        });
        const reads = h.counts().reads;
        if (outcome === "accepted") h.settle(0, { id: "stop-1" });
        else h.rejectCode(0, "in-doubt");
        await pressed.done;
        await flush();
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "History 1",
          problem: outcome === "unknown" ? { code: "in-doubt" } : null,
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop returning live retains unresolved freeze", async () => {
    for (const state of ["unsettled", "accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        await liveThird(h);
        await enter(h, state);
        expect(h.view()).toMatchObject({ status: "stopped", content: "Live" });
        await h.client.selectVersion("a", 1);
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "History 1",
        });
        // Back to the live version, which the host is still writing.
        h.selectedStatus("writing");
        await h.client.selectVersion("a", 3);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "Live",
          version: 3,
        });
        // A host ending shows as the host's.
        h.reply().status = "completed";
        await h.client.refresh();
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "History 3",
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop regeneration dispatch alone does not prove supersession", async () => {
    for (const state of ["unsettled", "accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        await enter(h, state);
        const gate = h.holdRegenerate();
        const regenerating = h.client.regenerate("a");
        await flush();
        expect(h.counts().regenerations).toBe(1);
        expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
        gate.resolve();
        await regenerating;
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop negotiation start withdraws only undispatched intent", async () => {
    const h = await stopHost({ streamed: true });
    try {
      const negotiation = h.holdNegotiation();
      h.failReads(
        new ConversationReadError("conversation-a", 409, {
          code: "agreement-expired",
          id: "agreement",
        }),
      );
      const done = h.client.stopReply();
      expect(h.client.isStoppingReply()).toBe(true);
      void h.client.refresh();
      await flush();
      h.failReads(undefined);
      // The renewal took Stop away from the press before it was sent.
      expect(h.counts().sends).toBe(0);
      expect(h.client.isStoppingReply()).toBe(false);
      expect(h.client.canStopReply()).toBe(false);
      expect(h.view()).toMatchObject({ status: "writing", content: "A" });
      negotiation.resolve();
      await done;
      await flush();
      expect(h.counts().sends).toBe(0);
      expect(h.client.canStopReply()).toBe(true);
      expect(h.view().problem?.code ?? null).not.toBe("refused");
    } finally {
      h.dispose();
    }
  });

  it("stop disposal withdraws unsent press without outcome claim", async () => {
    const h = await stopHost({ streamed: true });
    const done = h.client.stopReply();
    let told = 0;
    h.client.subscribe(() => told++);
    h.dispose();
    await done;
    await flush();
    expect(told).toBe(1);
    expect(h.counts().sends).toBe(0);
    expect(h.client.isStoppingReply()).toBe(false);
    expect(h.problems).toEqual([]);
    expect(h.message()).toMatchObject({ status: "writing", content: "A" });
  });

  it("stop terminal second reads reconcile mark origin and status", async () => {
    const expected = {
      read: { writing: ["stopped", "A"], omitted: [null, "ABC"] },
      streamed: {
        writing: ["completed", "ABC"],
        omitted: ["completed", "ABC"],
      },
    } as const;
    for (const origin of ["read", "streamed"] as const)
      for (const next of ["writing", "omitted"] as const) {
        const h = await stopHost({ streamed: origin === "streamed" });
        try {
          await enter(h, "unsettled");
          Object.assign(h.reply(), { status: "completed", content: "AB" });
          await h.client.refresh();
          expect(h.view()).toMatchObject({
            status: "completed",
            content: "AB",
          });
          if (next === "omitted") delete h.reply().status;
          else h.reply().status = "writing";
          h.reply().content = "ABC";
          await h.client.refresh();
          const [status, content] = expected[origin][next];
          expect(h.view()).toMatchObject({ status, content });
        } finally {
          h.dispose();
        }
      }
  });

  it("stop terminal pending stale reads preserve newer fields", async () => {
    for (const streamed of [false, true])
      for (const status of ["writing", "omitted"] as const) {
        const h = await stopHost({ streamed });
        try {
          await enter(h, "unsettled");
          h.reply().status = "completed";
          await h.client.refresh();
          const gate = h.holdRead();
          const stale = h.client.refresh();
          await flush();
          const old = structuredClone(h.host);
          if (status === "omitted") delete old.messages[1]!.status;
          else old.messages[1]!.status = "writing";
          old.messages[1]!.content = "Stale";
          h.reply().content = "Newer";
          await h.client.refresh();
          const before = h.view();
          gate.resolve(old);
          await stale;
          expect(h.view()).toEqual(before);
          expect(before.content).toBe("Newer");
        } finally {
          h.dispose();
        }
      }
  });

  it("stop terminal correlated record preserves actual delta admission", async () => {
    // While the Stop is owned, a delta after a terminal read stays hidden.
    const h = await stopHost({ streamed: true });
    try {
      await enter(h, "unsettled");
      Object.assign(h.reply(), { status: "completed", content: "AB" });
      await h.client.refresh();
      h.delta("+");
      expect(h.view()).toMatchObject({ status: "completed", content: "AB" });
    } finally {
      h.dispose();
    }
  });

  it("stop terminal correlated record applies all start admission branches", async () => {
    for (const state of ["accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        await enter(h, state);
        h.start(1);
        expect(h.view()).toMatchObject({ status: "stopped", content: "A" });
        h.start(2);
        expect(h.view()).toMatchObject({ status: "writing", version: 2 });
        h.start(1);
        expect(h.view()).toMatchObject({ status: "writing", version: 2 });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
    // A late unknown outcome after a newer start still reports and reads.
    const h = await stopHost({ streamed: true });
    try {
      const pressed = await h.press();
      h.reply().versionIndex = 2;
      h.start(2);
      const reads = h.counts().reads;
      h.rejectCode(0, "in-doubt");
      await pressed.done;
      await flush();
      expect(h.counts().reads).toBe(reads + 1);
      expect(h.view()).toMatchObject({
        status: "writing",
        version: 2,
        problem: { code: "in-doubt" },
      });
    } finally {
      h.dispose();
    }
  });

  it("stop terminal correlated record preserves selection provenance", async () => {
    for (const state of ["accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true, versioned: true });
      try {
        await liveThird(h);
        await enter(h, state);
        await h.client.selectVersion("a", 1);
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "History 1",
        });
        h.failSelect(true);
        await h.client.selectVersion("a", 2);
        h.failSelect(false);
        expect(h.view()).toMatchObject({ content: "History 1" });
        expect(h.counts().sends).toBe(1);
      } finally {
        h.dispose();
      }
    }
  });

  it("stop terminal correlated delivery keeps resolved and unknown behavior", async () => {
    for (const outcome of ["accepted", "unknown"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        const pressed = await h.press();
        Object.assign(h.reply(), { status: "completed", content: "AB" });
        await h.client.refresh();
        const reads = h.counts().reads;
        if (outcome === "accepted") h.settle(0, { id: "stop-1" });
        else h.rejectCode(0, "in-doubt");
        await pressed.done;
        await flush();
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.view()).toMatchObject({
          status: "completed",
          content: "AB",
          problem: outcome === "unknown" ? { code: "in-doubt" } : null,
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop adapter hides accepted response and reports uncertainty", async () => {
    for (const later of ["refused", "agreement-expired"]) {
      const h = await stopHost({ streamed: true });
      try {
        let attempts = 0;
        h.onSend(async () => {
          // The first attempt's acceptance was lost; the retry is refused,
          // which cannot prove the first was never accepted.
          attempts += 2;
          void later;
          throw { code: "in-doubt" };
        });
        const reads = h.counts().reads;
        const pressed = await h.press();
        await pressed.done;
        await flush();
        expect(attempts).toBe(2);
        expect(h.counts().sends).toBe(1);
        expect(h.counts().reads).toBe(reads + 1);
        expect(h.view()).toMatchObject({
          status: "stopped",
          content: "A",
          problem: { code: "in-doubt" },
        });
      } finally {
        h.dispose();
      }
    }
  });

  it("stop terminal correlated record keeps writing only step admission", async () => {
    for (const read of ["completed", "writing"] as const) {
      const h = await stopHost({ streamed: true });
      try {
        await enter(h, "unsettled");
        Object.assign(h.reply(), { status: read, content: "AB" });
        await h.client.refresh();
        h.frame({
          type: "step",
          step: { id: "s", label: "Work", status: "running" },
        });
        expect(h.message()?.steps ?? []).toEqual([]);
      } finally {
        h.dispose();
      }
    }
  });
});
