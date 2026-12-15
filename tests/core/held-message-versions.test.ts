import { afterEach, expect, it, vi } from "vitest";
import { harness, user, writer, deferred } from "../support/reply-version";
import * as actionModule from "../../src/core/on-demand";

const createActions = actionModule.createOnDemand;
let stopWait: Promise<void> | undefined;
let releaseStop: (() => void) | undefined;
vi.spyOn(actionModule, "createOnDemand").mockImplementation((context) => {
  const actions = createActions(context);
  return {
    ...actions,
    async stopReply(...args: Parameters<typeof actions.stopReply>) {
      await stopWait;
      return actions.stopReply(...args);
    },
  };
});
afterEach(() => {
  releaseStop?.();
  stopWait = undefined;
  releaseStop = undefined;
});

it("selected history remains host-owned while the live attempt streams", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({ type: "text.delta", text: "Live" });
  await h.client.selectVersion("a", 1);
  const history = structuredClone(h.shown());
  h.frame({ type: "text.delta", text: "+" });
  h.frame({
    type: "step",
    step: { id: "live", status: "running", label: "Live work" },
  });
  h.holdRead();
  h.frame({ type: "message.end", status: "failed" });
  expect(h.shown()).toEqual(history);
  expect(h.client.canStopReply()).toBe(false);
});

it("returning to live retains streamed text once", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  h.frame({ type: "text.delta", text: "Live" });
  await h.client.selectVersion("a", 1);
  h.frame({ type: "text.delta", text: "+" });
  const read = h.holdRead();
  const refreshing = h.client.refresh();
  h.frame({ type: "text.delta", text: "!" });
  read.resolve({
    protocol: "1.2",
    id: "conversation-a",
    title: "Chat",
    messages: [user, { ...writer, content: "Host" }],
  });
  await refreshing;
  expect(h.shown().content).toBe("Live+!");
});

it("completed selected history permits feedback over a writing live store", async () => {
  const h = await harness();
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  await h.client.sendFeedback("a", "positive");
  expect(h.feedback).toHaveBeenCalledTimes(1);
});

it("selected host count allows selecting a version absent from the live count", async () => {
  const h = await harness({ ...writer, versionCount: 2 });
  h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
  await h.client.selectVersion("a", 1);
  await h.client.selectVersion("a", 3);
  expect(h.select.mock.calls.map(([input]) => input.index)).toEqual([1, 3]);
});

for (const liveFirst of [false, true]) {
  for (const outcome of ["pending", "handoff", "refused", "unknown"] as const) {
    it(`Stop projection belongs to its press display: liveFirst=${liveFirst}, outcome=${outcome}`, async () => {
      const h = await harness();
      h.history("writing");
      h.frame({ type: "message.start", role: "assistant", versionIndex: 2 });
      h.frame({ type: "text.delta", text: "Live" });
      if (!liveFirst) await h.client.selectVersion("a", 1);
      const send = h.holdSend();
      if (outcome === "pending") {
        const gate = deferred<void>();
        stopWait = gate.promise;
        releaseStop = () => gate.resolve();
      }
      const stopping = h.client.stopReply();
      if (outcome !== "pending")
        await vi.waitFor(() => expect(h.sends).toHaveLength(1));
      if (liveFirst) await h.client.selectVersion("a", 1);
      if (outcome === "pending") {
        expect(h.shown().content).toBe("History 1");
        expect(h.shown().status).toBe("writing");
        expect(h.sends).toHaveLength(0);
        expect(h.client.isStoppingReply()).toBe(true);
      } else {
        if (outcome === "refused") send.reject({ code: "refused", id: "stop" });
        if (outcome === "unknown")
          send.reject(new Error("Delivery unavailable"));
        if (outcome !== "handoff") await stopping;
        expect(h.shown().content).toBe("History 1");
        expect(h.shown().status).toBe(liveFirst ? "writing" : "stopped");
        expect(h.client.canStopReply()).toBe(false);
        await h.client.stopReply();
        expect(h.sends).toHaveLength(1);
      }
      releaseStop?.();
      send.resolve({ id: "stop" });
      await stopping;
    });
  }
}
