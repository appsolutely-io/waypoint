import { it, expect, vi } from "vitest";
import { createWaypointClient } from "../../src/core/client";
import { config, createManualClock, deferred, flush } from "../support/client";
import samples from "../protocol/samples.json";
import type { PlanIntentReply, PlanRecord } from "../../src/protocol/generated";
it("the public plan API confirms then runs through server-recorded outcomes", async () => {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  let writes = 0;
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        record.state = "running";
        return { id: "confirm-a" };
      },
    },
    plans: {
      read: async () => record,
      heartbeat: async () => {},
      stop: async () => record,
      request: async () => {
        writes++;
        record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
        record.state = "completed";
      },
    },
  });
  await client.ready;
  client.setPlan(record);
  await client.confirmPlan();
  expect(writes).toBe(1);
  expect(client.getSnapshot().plan?.state).toBe("completed");
  client.dispose();
});
it("waits one read for a public confirmation's step proof", async () => {
  const time = createManualClock();
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  let wrote = false;
  let afterWrite = 0;
  const firstRead = deferred<void>();
  const base = config();
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: time.clock },
    transport: {
      ...base.transport,
      send: async () => {
        record.state = "running";
        return { id: "confirm-a" };
      },
    },
    plans: {
      read: async () => {
        if (wrote) {
          afterWrite++;
          if (afterWrite === 1) firstRead.resolve();
          if (afterWrite === 2) {
            record.outcomes = [
              { stepId: "step-a", status: 200, attributed: true },
            ];
            record.state = "completed";
          }
        }
        return record;
      },
      heartbeat: async () => {},
      request: async () => {
        wrote = true;
      },
    },
  });
  try {
    await client.ready;
    client.setPlan(record);
    const confirming = client.confirmPlan();
    await firstRead.promise;
    await time.advance(499);
    expect(afterWrite).toBe(1);
    expect(client.getSnapshot().plan?.state).toBe("running");
    await time.advance(1);
    await confirming;
    expect(afterWrite).toBe(2);
    expect(client.getSnapshot().plan?.state).toBe("completed");
  } finally {
    client.dispose();
  }
});
it.each([
  "open",
  "return",
  "higher revision",
  "supersede proof",
  "confirm another",
  "stop",
  "leave conversation",
  "replace agreement",
  "dispose",
] as const)(
  "keeps public plan reads and runner proof reads independent (%s)",
  async (action) => {
    const time = createManualClock();
    const first = structuredClone(samples.PlanRecord) as PlanRecord;
    first.state = "awaiting-confirmation";
    if (action === "higher revision")
      first.recovery = {
        ...samples.RecoveryView,
        revision: first.confirmation!.revision,
        phase: "initial-review",
      };
    const second: PlanRecord = {
      ...structuredClone(first),
      plan: { ...structuredClone(first.plan), id: "plan-b" },
      id: "plan-b",
      recovery: undefined,
    };
    second.confirmation = { ...second.confirmation!, planId: second.id };
    const firstRead = deferred<void>();
    const pendingRead = deferred<PlanRecord>();
    const completed: PlanRecord = {
      ...first,
      state: "completed",
      outcomes: [{ stepId: "step-a", status: 200, attributed: true }],
    };
    const published = vi.fn<(record: PlanRecord) => void>();
    const intent = vi.fn(
      async (): Promise<PlanIntentReply> =>
        samples.PlanIntentReply as PlanIntentReply,
    );
    const writes: string[] = [];
    const accepted: string[] = [];
    const retires =
      action === "dispose" ||
      action === "leave conversation" ||
      action === "replace agreement";
    let afterWrite = 0;
    let agreements = 0;
    const base = config();
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: time.clock },
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: ["plans", "plan-recovery"],
          agreementId: `agreement-${++agreements}`,
        }),
        send: async (reply) => {
          if (reply.kind !== "confirm") return { id: reply.clientReplyId };
          const id = reply.planId;
          accepted.push(id);
          const plan = id === first.id ? first : second;
          plan.state = "running";
          if (plan.recovery) {
            plan.recovery.phase = "forward-active";
            plan.recovery.revision++;
            return {
              id: reply.clientReplyId,
              acceptance: samples.ExecutionAcceptance,
            };
          }
          return { id: reply.clientReplyId };
        },
      },
      plans: {
        read: async (id, context) => {
          if (id === second.id) {
            if (
              action === "replace agreement" &&
              context?.agreementId === "agreement-1"
            )
              throw { code: "agreement-expired", id: "agreement" };
            return second;
          }
          if (
            action === "replace agreement" &&
            context?.agreementId === "agreement-2"
          )
            return first;
          if (writes.length === 0) return first;
          afterWrite++;
          if (afterWrite === 1) firstRead.resolve();
          if (afterWrite === 2 && (retires || action === "supersede proof"))
            return pendingRead.promise;
          if (afterWrite === 2 && first.recovery)
            return {
              ...first,
              recovery: {
                ...first.recovery,
                revision: first.recovery.revision + 1,
              },
            };
          if (afterWrite === 3 && first.recovery)
            return {
              ...first,
              reason: "visible",
              recovery: {
                ...first.recovery,
                revision: first.recovery.revision + 1,
              },
            };
          if (
            afterWrite >=
            (action === "return" ? 5 : action === "higher revision" ? 4 : 3)
          )
            return first.recovery
              ? {
                  ...completed,
                  recovery: {
                    ...first.recovery,
                    revision: first.recovery.revision + 2,
                    phase: "completed",
                  },
                }
              : completed;
          return first;
        },
        heartbeat: async () => {},
        request: async (_request, context) => {
          writes.push(context.planId);
        },
        intent,
        onRecord: published,
      },
    });
    try {
      await client.ready;
      client.setPlan(first);
      const confirming = client.confirmPlan();
      await firstRead.promise;
      await time.advance(0);
      published.mockClear();
      if (action === "stop") {
        client.stopPlan(first.id);
        await time.advance(500);
        await confirming;
        expect(afterWrite).toBe(2);
        expect(writes).toEqual([first.id]);
        expect(published.mock.calls.map(([record]) => record.state)).toEqual([
          "running",
        ]);
        expect(intent).not.toHaveBeenCalled();
        return;
      }
      if (retires || action === "supersede proof") {
        await time.advance(500);
        expect(afterWrite).toBe(2);
        if (action === "dispose") client.dispose();
        else if (action === "leave conversation")
          await client.switchConversation("conversation-b");
        else await client.readPlan(second.id);
        if (retires) {
          await confirming;
          if (action === "replace agreement") expect(agreements).toBe(2);
          if (action === "dispose") expect(time.pending()).toBe(0);
        }
        pendingRead.resolve(completed);
        await confirming;
        await flush();
        expect(afterWrite).toBe(2);
        expect(published).not.toHaveBeenCalled();
        expect(intent).not.toHaveBeenCalled();
        if (action === "supersede proof")
          expect(client.getSnapshot().plan?.id).toBe(second.id);
        return;
      }
      await client.readPlan(second.id);
      if (action === "confirm another") {
        await client.confirmPlan();
        expect(accepted).toEqual([first.id, second.id]);
        expect(client.getSnapshot().problem).toMatchObject({ id: second.id });
      }
      await time.advance(500);
      expect(client.getSnapshot().plan?.id).toBe(second.id);
      expect(published).not.toHaveBeenCalled();
      if (action === "higher revision") {
        await client.readPlan(first.id);
        // A competing record at the silent read's revision must still be adoptable.
        expect(client.getSnapshot().plan).toMatchObject({
          id: first.id,
          reason: "visible",
        });
      }
      if (action === "return") {
        await client.readPlan(first.id);
        const displayed = client.getSnapshot().plan;
        expect(displayed).toMatchObject({ id: first.id, state: "running" });
        await time.advance(500);
        expect(client.getSnapshot().plan).toBe(displayed);
        expect(published).not.toHaveBeenCalled();
      }
      await time.advance(500);
      await confirming;
      expect(writes).toEqual([first.id]);
      expect(client.getSnapshot().plan).toMatchObject({
        id: first.id,
        state: "completed",
      });
      expect(published.mock.calls.map(([record]) => record.state)).toEqual([
        "completed",
      ]);
      expect(intent).not.toHaveBeenCalled();
    } finally {
      client.dispose();
    }
  },
);
it("confirmation echoes the digest stored in the displayed snapshot", async () => {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  let digest = "";
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        if (reply.kind === "confirm") digest = reply.digest ?? "";
        return { id: "a" };
      },
    },
  });
  await client.ready;
  client.setPlan(record);
  if (record.plan.kind === "immediate" && record.plan.stage === "final")
    record.plan.digest = "new-digest";
  await client.confirmPlan();
  expect(digest).toBe("plan-digest");
  client.dispose();
});
it("double confirmation shares its promise and stable plan reply key", async () => {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  const base = config();
  const keys: string[] = [];
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        keys.push(reply.clientReplyId);
        entered();
        await gate;
        return { id: "confirm-a" };
      },
    },
  });
  await client.ready;
  client.setPlan(record);
  const first = client.confirmPlan();
  const second = client.confirmPlan();
  try {
    expect(second).toBe(first);
  } finally {
    await started;
    release();
    await Promise.all([first, second]);
    client.dispose();
  }
  expect(keys).toHaveLength(1);
});
it("confirmation refuses unknown plans and uses the negotiated protocol after loading", async () => {
  const base = config();
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const protocols: string[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      negotiate: async () => {
        await gate;
        return { protocol: "1.0", capabilities: ["plans"] };
      },
      send: async (reply) => {
        protocols.push(reply.protocol);
        return { id: reply.clientReplyId };
      },
    },
  });
  client.setPlan(record);
  const confirmation = client.confirmPlan();
  expect(protocols).toEqual([]);
  release();
  await confirmation;
  await client.ready;
  expect(protocols).toEqual([]);
  expect(client.getSnapshot().plan).toBeNull();
  client.setPlan(record);
  await client.confirmPlan();
  expect(protocols).toEqual(["1.0"]);
  client.dispose();
});
it("confirmation identities follow the issued confirmation and survive failed retries", async () => {
  const base = config();
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  const keys: string[] = [];
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        keys.push(reply.clientReplyId);
        throw { code: "refused" };
      },
    },
  });
  await client.ready;
  client.setPlan(record);
  await client.confirmPlan();
  await client.confirmPlan();
  // A revised plan comes with a new confirmation record and token.
  if (record.plan.kind === "immediate" && record.plan.stage === "final")
    record.plan.digest = "revised-digest";
  record.confirmation = { ...record.confirmation!, token: "revised-token" };
  client.setPlan(record);
  await client.confirmPlan();
  await client.confirmPlan();
  expect(keys[0]).toBe(keys[1]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(keys[3]).toBe(keys[2]);
  client.dispose();
});
it.each(["switch", "dispose", "replace", "stop", "unchanged"] as const)(
  "confirmation rechecks its press after a reply observer acts (%s)",
  async (action) => {
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send },
    });
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    let switching: Promise<unknown> | undefined;
    let replies = 0;
    try {
      await client.ready;
      client.setPlan(record);
      client.on((event) => {
        if (event.type !== "reply") return;
        replies++;
        if (action === "switch")
          switching = client.switchConversation("conversation-b");
        if (action === "dispose") client.dispose();
        if (action === "stop") client.stopPlan(record.id);
        if (action === "replace")
          client.setPlan({
            ...record,
            confirmation: { ...record.confirmation!, token: "replacement" },
          });
      });
      expect(await client.confirmPlan()).toBeUndefined();
      await switching;
      expect(replies).toBe(1);
      expect(send).toHaveBeenCalledTimes(action === "unchanged" ? 1 : 0);
      if (action === "switch" || action === "dispose" || action === "stop")
        expect(client.getSnapshot().confirmationRefusal).toBeUndefined();
      if (action === "unchanged") {
        expect(send.mock.calls[0]![0]).toMatchObject({
          kind: "confirm",
          confirmationToken: record.confirmation!.token,
        });
        expect(send.mock.calls[0]![1]).toBe("conversation-a");
      }
    } finally {
      client.dispose();
    }
  },
);

it("confirmation keeps the token reviewed before asynchronous preparation", async () => {
  const base = config();
  const send = vi.fn(base.transport.send);
  const client = createWaypointClient({
    ...base,
    transport: { ...base.transport, send },
  });
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  try {
    await client.ready;
    client.setPlan(record);
    const replies = vi.fn();
    client.on((event) => {
      if (event.type === "reply") replies();
    });
    const confirming = client.confirmPlan();
    client.setPlan({
      ...record,
      confirmation: { ...record.confirmation!, token: "replacement" },
    });
    expect(await confirming).toBeUndefined();
    expect(replies).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    client.dispose();
  }
});

it("a permanently stopped plan reports through the normal problem channel", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const events: string[] = [];
  client.on((event) => events.push(event.type));
  client.stopPlan("plan-a");
  await client.runPlan("plan-a", "plan-digest");
  expect(client.getSnapshot().problem).toEqual({
    code: "stopped",
    id: "plan-a",
  });
  expect(events).toEqual(["problem"]);
  client.dispose();
});
