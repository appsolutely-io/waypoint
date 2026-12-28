import { it, expect, vi } from "vitest";
import { createWaypointClient } from "../../src/core/client";
import { config } from "../support/client";
import samples from "../protocol/samples.json";
import type { PlanRecord } from "../../src/protocol/generated";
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

it.each(["run", "confirm", "resume"] as const)(
  "keeps stopped plans within their conversation for %s and remembers returning visits",
  async (action) => {
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    if (action === "resume")
      record.plan = {
        ...structuredClone(samples.TimedPlan),
        kind: "timed",
        id: record.id,
      };
    const base = config();
    const request = vi.fn(async () => {
      record.outcomes = [{ stepId: "step-a", status: 200, attributed: true }];
      record.state = "completed";
    });
    const resume = vi.fn(async () => record);
    const send = vi.fn(
      async (reply: Parameters<typeof base.transport.send>[0]) => {
        record.state = "running";
        return { id: reply.clientReplyId };
      },
    );
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send },
      plans: {
        read: async () => record,
        heartbeat: async () => {},
        request,
        resume,
      },
    });
    const invoke = () =>
      action === "run"
        ? client.runPlan(record.id, "plan-digest")
        : action === "confirm"
          ? client.confirmPlan()
          : client.resumePlan();
    try {
      await client.ready;
      client.setPlan(record);
      client.stopPlan(record.id);
      await client.switchConversation("conversation-b");
      if (action === "run") record.state = "running";
      if (record.confirmation)
        record.confirmation.conversationId = "conversation-b";
      client.setPlan(record);
      await invoke();
      expect(client.getSnapshot().problem?.code).not.toBe("stopped");
      expect(action === "resume" ? resume : request).toHaveBeenCalledOnce();
      for (const returning of ["conversation-a", "conversation-a"]) {
        await client.switchConversation(returning);
        client.setPlan(record);
        await invoke();
        expect(client.getSnapshot().problem).toEqual({
          code: "stopped",
          id: record.id,
        });
      }
      expect(action === "resume" ? resume : request).toHaveBeenCalledOnce();
      if (action === "confirm") expect(send).toHaveBeenCalledOnce();
    } finally {
      client.dispose();
    }
  },
);
