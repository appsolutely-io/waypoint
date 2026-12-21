import { it, expect, vi } from "vitest";
import {
  createWaypointClient,
  type ClientConfig,
  type TransportEvent,
  type ReadPorts,
} from "../../src/core/client";
import type {
  ManifestEntry,
  ToolCall,
  ReadTemplate,
  Reply,
  Frame,
} from "../../src/protocol/generated";
import { config, flush } from "../support/client";
import { answerRead } from "../../src/core/reads-impl";
import samples from "../protocol/samples.json";
it("answers tool and planning frames through trusted read handlers", async () => {
  const base = config();
  let listener!: (event: TransportEvent) => void;
  const replies: Reply[] = [];
  const requested: unknown[] = [];
  const reads = {
    manifest: [samples.ManifestEntry as ManifestEntry],
    request: async (call: ToolCall) => {
      requested.push(call);
      return { title: "Safe", email: "Hidden" };
    },
    planning: {
      template: () => samples.ReadTemplate as ReadTemplate,
      request: async () => ({
        rows: { a: { title: "Private", extra: "Hidden" } },
        versions: { a: "v1" },
      }),
    },
  };
  const client = createWaypointClient({
    ...base,
    reads,
    transport: {
      ...base.transport,
      subscribe: (_id, fn) => {
        listener = fn;
        return () => {};
      },
      send: async (reply) => {
        replies.push(reply);
        return { id: reply.clientReplyId };
      },
    },
  } as ClientConfig);
  await client.ready;
  listener({
    type: "frame",
    frame: {
      type: "tool.call",
      protocol: "1.0",
      sequence: 1,
      call: samples.ToolCall as ToolCall,
    },
  });
  listener({
    type: "frame",
    frame: {
      type: "planning-read",
      protocol: "1.0",
      sequence: 2,
      planId: "plan-a",
      stepId: "step-a",
      template: samples.ReadTemplate as ReadTemplate,
    },
  });
  await vi.waitFor(() => expect(replies).toHaveLength(2));
  expect(replies.find((reply) => reply.kind === "tool-result")).toMatchObject({
    result: { title: "Safe" },
  });
  expect(replies.find((reply) => reply.kind === "plan.values")).toMatchObject({
    steps: [
      {
        stepId: "step-a",
        rows: { a: { title: "Private" } },
        versions: { a: "v1" },
      },
    ],
  });
  expect(
    JSON.stringify(replies.filter((reply) => reply.kind === "tool-result")),
  ).not.toContain("Private");
  listener({
    type: "frame",
    frame: {
      type: "tool.call",
      protocol: "1.0",
      sequence: 3,
      call: { ...samples.ToolCall, method: "POST" } as ToolCall,
    },
  });
  await vi.waitFor(() => expect(replies).toHaveLength(3));
  expect(requested).toHaveLength(1);
  expect(client.getSnapshot().problem?.code).toBe("invalid-read");
  client.dispose();
});
for (const failed of [false, true])
  it(`keeps ordinary frames and stop intent while the first read ${failed ? "fails" : "loads"}`, async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let listener!: (event: TransportEvent) => void;
    let readFailed = failed;
    const request = vi.fn(async () => ({ title: "Safe" }));
    const cfg = config();
    cfg.reads = { manifest: [samples.ManifestEntry as ManifestEntry], request };
    cfg.plans = {
      read: async () =>
        structuredClone(
          samples.PlanRecord,
        ) as import("../../src/protocol/generated").PlanRecord,
      request: async () => {},
      heartbeat: async () => {},
      stop: async () =>
        structuredClone(
          samples.PlanRecord,
        ) as import("../../src/protocol/generated").PlanRecord,
    };
    cfg.transport.read = async () => {
      await gate;
      if (readFailed) throw new Error("Unavailable");
      return {
        protocol: "1.0",
        id: "conversation-a",
        title: "Chat",
        messages: [],
      };
    };
    cfg.transport.subscribe = (_id, fn) => {
      listener = fn;
      return () => {};
    };
    const client = createWaypointClient(cfg);
    await vi.waitFor(() => expect(listener).toBeDefined());
    listener({
      type: "frame",
      frame: {
        type: "tool.call",
        protocol: "1.0",
        sequence: 1,
        call: samples.ToolCall as ToolCall,
      },
    });
    listener({
      type: "frame",
      frame: {
        type: "plan.step",
        protocol: "1.0",
        sequence: 2,
        planId: "plan-a",
        outcome: { stepId: "step-a", status: 200, attributed: true },
      },
    });
    expect(client.getSnapshot().problem?.id).not.toBe("form-tools");
    expect(request).not.toHaveBeenCalled();
    client.stopPlan("plan-a");
    release();
    await client.ready;
    if (failed) {
      expect(client.getSnapshot().problem?.id).toBe("conversation-read");
      expect(request).not.toHaveBeenCalled();
      readFailed = false;
      await client.refresh();
    }
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    await client.runPlan("plan-a", "digest");
    expect(client.getSnapshot().problem?.code).toBe("stopped");
    client.dispose();
  });

function queuedReads(start: () => void): ReadPorts {
  return {
    manifest: [samples.ManifestEntry as ManifestEntry],
    request: vi.fn(() => {
      start();
      return Promise.resolve({ title: "Safe" });
    }),
    planning: {
      template: () => samples.ReadTemplate as ReadTemplate,
      request: vi.fn(() => {
        start();
        return Promise.resolve({
          rows: { a: { title: "Safe" } },
          versions: { a: "v1" },
        });
      }),
    },
  };
}

for (const kind of ["tool", "planning"] as const) {
  const frame: Extract<Frame, { type: "tool.call" | "planning-read" }> =
    kind === "tool"
      ? {
          type: "tool.call",
          protocol: "1.0",
          sequence: 1,
          call: samples.ToolCall as ToolCall,
        }
      : {
          type: "planning-read",
          protocol: "1.0",
          sequence: 1,
          planId: "plan-a",
          stepId: "step-a",
          template: samples.ReadTemplate as ReadTemplate,
        };
  for (const cancel of [false, true])
    it(`${cancel ? "cancels" : "sends"} a public ${kind} read reply at the original adoption boundary`, async () => {
      const order: string[] = [];
      let listener!: (event: TransportEvent) => void;
      const tick = (number: number): void => {
        queueMicrotask(() => {
          order.push(`tick-${number}`);
          // Tick 5 is the last microtask before the reply is adopted for
          // sending: disposing there must stop the send, while without
          // disposal the send lands right after tick 5. A wrapper that adds
          // or removes a microtask hop between the host's promise and the
          // client moves that boundary and fails these cases.
          if (cancel && number === 5) client.dispose();
          if (number < 8) tick(number + 1);
        });
      };
      const reads = queuedReads(() => tick(1));
      const cfg = config({ reads });
      const send = vi.fn((reply: Reply) => {
        order.push("send");
        return Promise.resolve({ id: reply.clientReplyId });
      });
      cfg.transport.subscribe = (_id, receive) => {
        listener = receive;
        return () => {};
      };
      cfg.transport.send = send;
      const client = createWaypointClient(cfg);
      try {
        await client.ready;
        listener({ type: "frame", frame });
        await vi.waitFor(() =>
          expect(
            kind === "tool" ? reads.request : reads.planning!.request,
          ).toHaveBeenCalledOnce(),
        );
        await flush(24);
        const ticks = Array.from(
          { length: 8 },
          (_, index) => `tick-${index + 1}`,
        );
        if (cancel) {
          expect(send).not.toHaveBeenCalled();
          expect(order).toEqual(ticks);
        } else {
          expect(send).toHaveBeenCalledOnce();
          expect(order).toEqual([
            ...ticks.slice(0, 5),
            "send",
            ...ticks.slice(5),
          ]);
          expect(send.mock.calls[0]![0].kind).toBe(
            kind === "tool" ? "tool-result" : "plan.values",
          );
        }
      } finally {
        client.dispose();
      }
    });

  it(`honors cancellation at the original answerRead boundary for ${kind}`, async () => {
    let current = true;
    const tick = (number: number): void => {
      queueMicrotask(() => {
        if (number === 4) current = false;
        if (number < 8) tick(number + 1);
      });
    };
    const reads = queuedReads(() => tick(1));
    const send = vi.fn(async () => {});
    const report = vi.fn();
    const answered = await answerRead(
      frame,
      reads,
      "conversation-a",
      () => current,
      report,
      send,
    );
    await flush();
    expect(
      kind === "tool" ? reads.request : reads.planning!.request,
    ).toHaveBeenCalledOnce();
    expect(current).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(answered).toBeUndefined();
    expect(report).not.toHaveBeenCalled();
  });
}
