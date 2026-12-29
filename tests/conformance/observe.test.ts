import { FAST } from "../support/conformance";
import { expect, it, vi } from "vitest";
import {
  readAvailable,
  requestRefusal,
  refusalUnchanged,
  sendAvailable,
  waitFor,
} from "../../src/conformance/observe";
import { createConformanceRun } from "../../src/conformance/run-context";
import { runConformance as runLoadedConformance } from "../../src/conformance/run";

for (const phase of ["retry", "verification"] as const)
  it(`aborts the ${phase} wait from its run context without a timer`, async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let reads = 0;
    const context = createConformanceRun({
      pollMs: 250,
      deadlineMs: 1000,
      signal: controller.signal,
    });
    try {
      const pending =
        phase === "retry"
          ? readAvailable(async () => {
              reads++;
              return undefined;
            }, context)
          : refusalUnchanged(async () => {
              reads++;
              return true;
            }, context);
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(1);
      expect(vi.getTimerCount()).toBe(1);
      controller.abort();
      expect(vi.getTimerCount()).toBe(0);
      expect(await pending).toBe(phase === "retry" ? undefined : false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(reads).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      controller.abort();
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

for (const phase of ["poll", "stream"] as const)
  it(`runTimeoutMs ends ${phase} waiting without later requests or timers`, async () => {
    vi.useFakeTimers();
    const conversations = new Map<
      string,
      {
        id: string;
        messages: Record<string, unknown>[];
      }
    >();
    let calls = 0;
    let reads = 0;
    let opened = 0;
    const limit = phase === "poll" ? 50 : 1000;
    try {
      const pending = runLoadedConformance({
        ...FAST,
        baseUrl: "https://example.test",
        profile: "app-host",
        runTimeoutMs: limit,
        clientIdPollMs: 100,
        clientIdDeadlineMs: 500,
        request: async (path, init) => {
          calls++;
          if (path === "/__conformance/session")
            return { status: 200, body: { headers: {} } };
          if (path === "/negotiate")
            return {
              status: 200,
              body: {
                protocol: "1.0",
                capabilities: ["client-message-ids"],
              },
            };
          if (path === "/__conformance/script")
            return { status: 200, body: {} };
          if (path === "/conversations" && init?.method === "POST") {
            const id = `timer-${conversations.size}`;
            const conversation = { id, messages: [] };
            conversations.set(`/conversations/${id}`, conversation);
            return { status: 200, body: conversation };
          }
          const conversation = conversations.get(
            path.replace(/\/messages$/, ""),
          );
          if (!conversation) return { status: 404, body: {} };
          if (init?.method === "POST") {
            const sent: { clientMessageId: string; content: string } =
              JSON.parse(init.body ?? "{}");
            let message = conversation.messages.find(
              (value) => value.clientMessageId === sent.clientMessageId,
            );
            if (!message) {
              message = {
                ...sent,
                id: `message-${conversation.messages.length}`,
                role: "user",
                content: sent.content,
                blocks: [],
                version: 1,
                status: "done",
              };
              conversation.messages.push(message);
            }
            return { status: 200, body: { id: message.id } };
          }
          reads++;
          return {
            status: 200,
            body:
              phase === "poll"
                ? { ...conversation, messages: [] }
                : conversation,
          };
        },
        ...(phase === "stream"
          ? {
              stream: async () => {
                opened++;
                return new Promise<AsyncIterable<string>>(() => {});
              },
            }
          : {}),
      });
      await vi.advanceTimersByTimeAsync(limit);
      const result = await pending;
      expect(result.failures).toContain("run time limit");
      expect(reads).toBeGreaterThan(0);
      if (phase === "stream") expect(opened).toBeGreaterThan(0);
      const atEnd = calls;
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(2000);
      expect(calls).toBe(atEnd);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

it("settles an already aborted wait without retaining a timer", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    controller.abort();
    const waiting = waitFor(
      250,
      createConformanceRun({
        pollMs: 250,
        deadlineMs: 1000,
        signal: controller.signal,
      }),
    );
    expect(vi.getTimerCount()).toBe(0);
    await waiting.promise;
    waiting.cancel();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

for (const end of ["normal", "cancel"] as const)
  it(`removes the wait abort listener after ${end} completion`, async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    try {
      const waiting = waitFor(
        10,
        createConformanceRun({
          pollMs: 10,
          deadlineMs: 100,
          signal: controller.signal,
        }),
      );
      expect(add).toHaveBeenCalledTimes(1);
      if (end === "cancel") waiting.cancel();
      else await vi.advanceTimersByTimeAsync(10);
      await waiting.promise;
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove.mock.calls[0]?.[1]).toBe(add.mock.calls[0]?.[1]);
      controller.abort();
      expect(remove).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      add.mockRestore();
      remove.mockRestore();
      controller.abort();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

it("clears the run timer and aborts its scope when the suite rejects", async () => {
  vi.useFakeTimers();
  const NativeAbortController = globalThis.AbortController;
  const controllers: AbortController[] = [];
  vi.stubGlobal(
    "AbortController",
    class extends NativeAbortController {
      constructor() {
        super();
        controllers.push(this);
      }
    },
  );
  // No answer makes the suite reject; an error of its own still can.
  const capabilities = Object.assign([] as string[], {
    includes: () => {
      throw new Error("Unexpected");
    },
  });
  try {
    await expect(
      runLoadedConformance({
        ...FAST,
        baseUrl: "https://example.test",
        profile: "app-host",
        request: async (path) => {
          if (path === "/__conformance/session")
            return { status: 200, body: { headers: {} } };
          if (path === "/negotiate")
            return { status: 200, body: { protocol: "1.1", capabilities } };
          return { status: 200, body: null };
        },
      }),
    ).rejects.toThrow("Unexpected");
    expect(controllers[0]?.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    for (const controller of controllers) controller.abort();
    vi.clearAllTimers();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

for (const status of [401, 408, 425, 429, "no-answer"] as const)
  it(`spaces unknown refusal ${status} retries from completed attempts`, async () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => {
      if (send.mock.calls.length < 3) {
        if (status === "no-answer") throw new Error("No response");
        return { status, body: null };
      }
      return { status: 403, body: null };
    });
    try {
      const pending = requestRefusal(
        send,
        createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(9);
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(send).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10);
      expect(await pending).toEqual({ status: 403, body: null });
      expect(send).toHaveBeenCalledTimes(3);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

it("fails persistently unknown refusal evidence without sending at the deadline", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => ({ status: 429, body: null }));
  try {
    const pending = requestRefusal(
      send,
      createConformanceRun({ pollMs: 10, deadlineMs: 25 }),
    );
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

for (const status of [200, 302, 403, 429, 503])
  it(`classifies late HTTP ${status} without retrying after its deadline`, async () => {
    vi.useFakeTimers();
    const send = vi.fn(
      () =>
        new Promise<{ status: number; body: null }>((resolve) => {
          setTimeout(() => resolve({ status, body: null }), 30);
        }),
    );
    try {
      const pending = requestRefusal(
        send,
        createConformanceRun({ pollMs: 10, deadlineMs: 25 }),
      );
      await vi.advanceTimersByTimeAsync(40);
      expect(await pending).toEqual(
        status === 403
          ? { status, body: null }
          : status === 429
            ? undefined
            : false,
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

for (const status of [200, 302, 503])
  it(`fails definite non-refusal HTTP ${status} without retrying`, async () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => ({ status, body: null }));
    try {
      expect(
        await requestRefusal(
          send,
          createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
        ),
      ).toBe(false);
      expect(send).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

for (const unchanged of [true, false])
  it(`gives storage its full bound after a late refusal with unchanged ${unchanged}`, async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const reads: number[] = [];
    const context = createConformanceRun({ pollMs: 10, deadlineMs: 25 });
    try {
      const pending = (async () => {
        const refused = await requestRefusal(
          () =>
            new Promise<{ status: number; body: null }>((resolve) => {
              setTimeout(() => resolve({ status: 403, body: null }), 30);
            }),
          context,
        );
        if (!refused) return false;
        return refusalUnchanged(async () => {
          reads.push(Date.now());
          return Date.now() < 50 ? undefined : unchanged;
        }, context);
      })();
      await vi.advanceTimersByTimeAsync(80);
      expect(await pending).toBe(unchanged);
      expect(reads).toEqual(unchanged ? [30, 40, 50, 60] : [30, 40, 50]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

it("cleans a synchronous request throw before the run ends", async () => {
  vi.useFakeTimers();
  const paths: string[] = [];
  const pending = runLoadedConformance({
    ...FAST,
    baseUrl: "https://example.test",
    profile: "app-host",
    runTimeoutMs: 50,
    requestTimeoutMs: 1000,
    request: (path) => {
      paths.push(path);
      if (path === "/__conformance/session")
        return Promise.resolve({ status: 200, body: { headers: {} } });
      if (path === "/negotiate") return new Promise(() => {});
      throw new Error("Synchronous request failure");
    },
  });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(paths).toEqual([
      "/__conformance/session",
      "/conversations",
      "/negotiate",
    ]);
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(50);
    expect((await pending).failures).toEqual([
      "unbound 1.0 compatibility",
      "run time limit",
    ]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await vi.runAllTimersAsync();
    await pending.catch(() => undefined);
    vi.useRealTimers();
  }
});

for (const requestLimit of [30, 1000])
  it(`preserves an earlier request limit when the run ends with request limit ${requestLimit}`, async () => {
    vi.useFakeTimers();
    const pending = runLoadedConformance({
      ...FAST,
      baseUrl: "https://example.test",
      profile: "app-host",
      runTimeoutMs: 50,
      requestTimeoutMs: requestLimit,
      request: (path) =>
        path === "/__conformance/session"
          ? Promise.resolve({ status: 200, body: { headers: {} } })
          : new Promise(() => {}),
    });
    try {
      await vi.advanceTimersByTimeAsync(50);
      expect(await pending).toEqual({
        passed: false,
        failures:
          requestLimit === 30
            ? [
                "unbound 1.0 compatibility",
                "run time limit",
                "request time limit",
              ]
            : ["run time limit"],
        scenarios:
          requestLimit === 30
            ? ["unbound 1.0 compatibility", "negotiation"]
            : ["unbound 1.0 compatibility"],
        skipped: [],
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await vi.runAllTimersAsync();
      await pending.catch(() => undefined);
      vi.useRealTimers();
    }
  });

for (const answer of ["none", "503", "503-then-none"] as const)
  it(`requires at least one send answer while preserving ${answer}`, async () => {
    let attempts = 0;
    const pending = sendAvailable(
      async () => {
        attempts++;
        if (answer === "503" || (answer === "503-then-none" && attempts === 1))
          return { status: 503, body: null };
        throw new Error("Connection closed");
      },
      createConformanceRun({ pollMs: 1, deadlineMs: 15 }),
    );
    if (answer === "none")
      await expect(pending).rejects.toThrow("No answer from conformance send");
    else await expect(pending).resolves.toEqual({ status: 503, body: null });
    expect(attempts).toBeGreaterThan(0);
  });
