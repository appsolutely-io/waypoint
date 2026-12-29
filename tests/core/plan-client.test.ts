import { it, expect, vi } from "vitest";
import {
  createWaypointClient,
  type ClientConfig,
  type TransportEvent,
} from "../../src/core/client";
import { config, createManualClock, deferred, flush } from "../support/client";
import { protectedHost, until } from "../support/protected";
import samples from "../protocol/samples.json";
import type { IntentRequest, PlanRecord } from "../../src/protocol/generated";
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
it.each([
  "switch",
  "report and switch",
  "dispose",
  "replace",
  "stop",
  "unchanged",
] as const)(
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
        if (action === "report and switch")
          client.report({ code: "refused", id: event.replyId });
        if (action === "switch" || action === "report and switch")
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
      if (
        action === "switch" ||
        action === "report and switch" ||
        action === "dispose" ||
        action === "stop"
      )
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

it("an interrupted accepted run never stops a different adopted execution", async () => {
  const h = await protectedHost();
  let client: Awaited<ReturnType<typeof h.open>> | undefined;
  const replacementId = "execution-elsewhere";
  const entered =
    vi.fn<
      (dispatched: string | undefined, accepted: string | undefined) => void
    >();
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    client = await h.open({
      request: async (_request, context) => {
        const record = await h.read();
        if (!record.recovery) throw new Error("missing recovery view");
        entered(
          context.headers["Waypoint-Execution"],
          record.recovery.executionId,
        );
        client!.setPlan({
          ...record,
          recovery: {
            ...record.recovery,
            revision: record.recovery.revision + 1,
            executionId: replacementId,
          },
        });
        throw new Error("canonical write failed");
      },
    });
    await client.confirmPlan();
    expect(entered).toHaveBeenCalledTimes(1);
    const [dispatchedExecution, acceptedExecution] = entered.mock.calls[0]!;
    expect(acceptedExecution).toBeTruthy();
    expect(dispatchedExecution).toBe(acceptedExecution);
    expect(dispatchedExecution).not.toBe(replacementId);
    expect(client.getSnapshot().plan?.recovery?.executionId).toBe(
      replacementId,
    );
    const stops = h.calls
      .filter(({ path }) => path.endsWith("/safety-control"))
      .map(({ body }) => JSON.parse(body!));
    expect(stops).toEqual([]);
  } finally {
    client?.dispose();
    diagnostics.mockRestore();
    await h.close();
  }
});

function interruptionClient(
  options: {
    create?: typeof createWaypointClient;
    agreement?: boolean;
    legacy?: boolean;
    firstRead?: () => Promise<PlanRecord>;
    stepUp?: NonNullable<ClientConfig["plans"]>["stepUp"];
    heartbeat?: NonNullable<ClientConfig["plans"]>["heartbeat"];
    request?: NonNullable<ClientConfig["plans"]>["request"];
    deliver?: (request: IntentRequest) => Promise<void>;
    read?: () => Promise<PlanRecord>;
  } = {},
) {
  const acceptance = structuredClone(samples.ExecutionAcceptance);
  const initial = structuredClone(samples.PlanRecord) as PlanRecord;
  const view = structuredClone(samples.RecoveryView) as NonNullable<
    PlanRecord["recovery"]
  >;
  initial.state = "awaiting-confirmation";
  initial.confirmation = { ...initial.confirmation!, revision: 2 };
  initial.recovery = { ...view, revision: 2, phase: "initial-review" };
  delete initial.recovery.executionId;
  const running: PlanRecord = { ...initial, state: "running", recovery: view };
  delete running.confirmation;
  const plan = running.plan;
  if (plan.kind !== "immediate" || plan.stage !== "final")
    throw new Error("expected an immediate final plan");
  if (options.stepUp) {
    plan.steps[0]!.stepUp = true;
    plan.stepUpCount = 1;
  }
  const replacement = (executionId: string | null = "execution-elsewhere") => {
    const recovery = {
      ...view,
      revision: view.revision + 1,
      round: view.round + 1,
      slots: { ...view.slots, stop: view.slots.stop + 1 },
    };
    if (executionId === null) delete recovery.executionId;
    else recovery.executionId = executionId;
    return { ...running, recovery };
  };
  let hostRecord = running;
  const publish = (record: PlanRecord) => {
    hostRecord = record;
  };
  let receive: ((event: TransportEvent) => void) | undefined;
  const intents: IntentRequest[] = [];
  const entered = deferred<Record<string, string>>();
  const step = deferred<void>();
  const manual = createManualClock(100);
  let reads = 0;
  let agreements = 0;
  const observations: string[] = [];
  const base = config();
  const client = (options.create ?? createWaypointClient)({
    ...base,
    platform: { ...base.platform, clock: manual.clock },
    transport: {
      ...base.transport,
      negotiate: async () => ({
        protocol: "1.0",
        capabilities: ["plans", "plan-recovery"],
        ...(options.agreement
          ? { agreementId: `agreement-${++agreements}` }
          : {}),
      }),
      send: async () => ({ id: "confirmed", acceptance }),
      subscribe: (_id, listener) => {
        receive = listener;
        return () => {};
      },
    },
    plans: {
      read: async () => {
        observations.push("read");
        if (++reads === 1 && options.firstRead) return options.firstRead();
        return options.read ? options.read() : hostRecord;
      },
      heartbeat: options.heartbeat ?? (async () => {}),
      stepUp: options.stepUp,
      request:
        options.request ??
        (async (_request, context) => {
          entered.resolve(context.headers);
          return step.promise;
        }),
      intent: async (request) => {
        observations.push("intent");
        intents.push(request);
        await options.deliver?.(request);
        return {
          ...samples.PlanIntentReply,
          kind: request.kind,
          planId: request.planId,
          capturedRound: request.capturedRound,
          correlation: request.correlation,
          effectiveRound: request.capturedRound,
          slotVersion: request.expectedSlotVersion + 1,
          ...(request.target.type === "execution"
            ? { resolvedTarget: request.target.id }
            : {}),
        } as Awaited<
          ReturnType<NonNullable<NonNullable<ClientConfig["plans"]>["intent"]>>
        >;
      },
    },
  });
  const ready = client.ready.then(() => {
    if (!options.legacy) client.setPlan(initial);
  });
  return {
    client,
    ready,
    running,
    acceptance,
    replacement,
    publish,
    entered,
    step,
    intents,
    manual,
    observations,
    frame: () =>
      receive?.({
        type: "frame",
        frame: {
          type: "plan.final",
          protocol: "1.0",
          sequence: 1,
          messageId: "message-a",
          plan,
        },
      }),
  };
}

it.each([
  "public read fails",
  "runner read refuses",
  "runner read lacks attribution",
] as const)(
  "an interrupted accepted run leaves the different execution from a %s alone",
  async (source) => {
    let current: PlanRecord | Error | undefined;
    const h = interruptionClient({
      read: async () => {
        if (current instanceof Error) throw current;
        return current ?? h.running;
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await h.entered.promise;
      const newer = h.replacement();
      current = newer;
      if (source !== "runner read lacks attribution") {
        await h.client.readPlan();
        expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
          newer.recovery.executionId,
        );
        current =
          source === "public read fails"
            ? new Error("plan read failed")
            : {
                ...newer,
                outcomes: [{ stepId: "step-a", status: 409, attributed: true }],
              };
      }
      const start = h.observations.length;
      h.step.resolve();
      await run;
      expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
        newer.recovery.executionId,
      );
      expect(
        h.observations.slice(start).filter((entry) => entry === "read").length,
      ).toBeGreaterThanOrEqual(2);
      expect(h.intents).toEqual([]);
    } finally {
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["throws", "returns no code"] as const)(
  "an accepted run leaves the execution read after a stream frame alone when step-up %s",
  async (failure) => {
    const prompted = deferred<void>();
    const code = deferred<string | null>();
    const h = interruptionClient({
      stepUp: async () => {
        prompted.resolve();
        return code.promise;
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await prompted.promise;
      const newer = h.replacement();
      h.publish(newer);
      h.frame();
      await until(
        () =>
          h.client.getSnapshot().plan?.recovery?.executionId ===
          newer.recovery.executionId,
      );
      const start = h.observations.length;
      if (failure === "throws") code.reject(new Error("step-up failed"));
      else code.resolve(null);
      await run;
      expect(h.observations.slice(start)).toContain("read");
      expect(h.intents).toEqual([]);
    } finally {
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["same execution", "another execution"] as const)(
  "renewal refusal does not redirect Stop when the adopted record names %s",
  async (latest) => {
    const renewing = deferred<number | undefined>();
    const renewal = deferred<void>();
    const request = vi.fn(async () => {});
    const h = interruptionClient({
      request,
      heartbeat: async (_id, acceptance) => {
        renewing.resolve(acceptance?.fence);
        return renewal.promise;
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      expect(await renewing.promise).toBe(h.acceptance.fence);
      const isSame = latest === "same execution";
      const newer = h.replacement(
        isSame ? h.acceptance.executionId : undefined,
      );
      h.publish(newer);
      h.client.setPlan(newer);
      renewal.reject(new Error("renewal refused"));
      await run;
      expect(request).not.toHaveBeenCalled();
      expect(h.observations.at(-1)).toBe("read");
      expect(h.intents).toEqual(
        isSame
          ? [
              expect.objectContaining({
                cause: "renewal-refused",
                target: { type: "execution", id: h.acceptance.executionId },
              }),
            ]
          : [],
      );
    } finally {
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["read returns replacement", "read rejects"] as const)(
  "an accepted run leaves a replacement alone when its first %s",
  async (outcome) => {
    const reading = deferred<void>();
    const first = deferred<PlanRecord>();
    const request = vi.fn(async () => {});
    const h = interruptionClient({
      request,
      firstRead: async () => {
        reading.resolve();
        return first.promise;
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await reading.promise;
      const newer = h.replacement();
      h.publish(newer);
      h.client.setPlan(newer);
      if (outcome === "read rejects")
        first.reject(new Error("first read failed"));
      else first.resolve(newer);
      await run;
      expect(request).not.toHaveBeenCalled();
      expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
        newer.recovery.executionId,
      );
      if (outcome === "read rejects")
        expect(
          h.observations.filter((event) => event === "read").length,
        ).toBeGreaterThanOrEqual(2);
      expect(h.intents).toEqual([]);
    } finally {
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each([
  "current execution",
  "missing execution ID",
  "same execution with a renewed fence",
  "user Stop",
] as const)("Stop preserves its target for %s", async (scenario) => {
  const h = interruptionClient();
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await h.ready;
    const run = h.client.confirmPlan();
    const headers = await h.entered.promise;
    expect(headers["Waypoint-Execution"]).toBe(h.acceptance.executionId);
    const manual = scenario === "user Stop";
    const missing = scenario === "missing execution ID";
    const newer = h.replacement(
      manual ? undefined : missing ? null : h.acceptance.executionId,
    );
    const hostFence =
      h.acceptance.fence +
      (scenario === "same execution with a renewed fence" ? 1 : 0);
    if (scenario === "same execution with a renewed fence") {
      expect(Number(headers["Waypoint-Fence"])).toBe(h.acceptance.fence);
      expect(hostFence).not.toBe(Number(headers["Waypoint-Fence"]));
    }
    h.publish(newer);
    h.client.setPlan(newer);
    if (manual) {
      h.client.stopPlan();
      await h.client.checkIntentStatus();
    }
    h.step.reject(new Error("step failed"));
    await run;
    expect(
      h.intents.filter(
        (intent) => intent.cause === (manual ? "user" : "step-failed"),
      ),
    ).toEqual([
      expect.objectContaining({
        kind: "stop",
        capturedRound: newer.recovery.round,
        expectedSlotVersion: newer.recovery.slots.stop,
        target: missing
          ? { type: "generation", id: newer.recovery.generation }
          : { type: "execution", id: newer.recovery.executionId },
      }),
    ]);
  } finally {
    h.client.dispose();
    diagnostics.mockRestore();
  }
});

it.each(["in flight", "rate limited", "unknown outcome"] as const)(
  "a captured automatic Stop keeps its original target after delivery is %s",
  async (delivery) => {
    let calls = 0;
    const first = deferred<void>();
    const release = deferred<void>();
    const h = interruptionClient({
      deliver: async () => {
        if (++calls !== 1) return;
        first.resolve();
        if (delivery === "in flight") await release.promise;
        if (delivery === "rate limited") throw { status: 429, retryAfter: 1 };
        if (delivery === "unknown outcome") throw new Error("lost response");
      },
    });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await h.entered.promise;
      h.step.reject(new Error("step failed"));
      await first.promise;
      const captured = structuredClone(h.intents[0]);
      expect(captured).toMatchObject({
        target: { type: "execution", id: h.acceptance.executionId },
        capturedRound: h.running.recovery?.round,
        expectedSlotVersion: h.running.recovery?.slots.stop,
        cause: "step-failed",
      });
      if (delivery !== "in flight") await run;
      const newer = h.replacement();
      h.publish(newer);
      h.client.setPlan(newer);
      if (delivery === "in flight") {
        release.resolve();
        await run;
        expect(h.intents).toEqual([captured]);
      } else {
        if (delivery === "rate limited") {
          await h.client.retryIntent();
          expect(h.intents).toEqual([captured]);
          await h.manual.advance(1000);
        }
        await h.client.retryIntent();
        expect(h.intents).toEqual([captured, captured]);
      }
    } finally {
      release.resolve();
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each(["in flight", "retired before capture"] as const)(
  "isolates an automatic Stop across a conversation round trip when %s",
  async (delivery) => {
    const origin = config().conversationId;
    const other = "conversation-b";
    const acceptance = structuredClone(samples.ExecutionAcceptance);
    const otherAcceptance = { ...acceptance, executionId: "execution-other" };
    const firstWrite = deferred<void>();
    const firstStep = deferred<void>();
    const firstIntent = deferred<void>();
    const releaseIntent = deferred<void>();
    let nextAcceptance = acceptance;
    let current: PlanRecord;
    const dispatched = vi.fn<(executionId: string | undefined) => void>();
    const h = interruptionClient({
      create: (options) =>
        createWaypointClient({
          ...options,
          transport: {
            ...options.transport,
            send: async () => ({ id: "confirmed", acceptance: nextAcceptance }),
          },
        }),
      read: async () => current,
      request: async (_request, context) => {
        const executionId = context.headers["Waypoint-Execution"];
        dispatched(executionId);
        if (executionId === acceptance.executionId) {
          firstWrite.resolve();
          return firstStep.promise;
        }
        current = {
          ...current,
          state: "completed",
          recovery: {
            ...current.recovery!,
            revision: current.recovery!.revision + 1,
          },
          outcomes: [{ stepId: "step-a", status: 200, attributed: true }],
        };
      },
      deliver: async ({ target }) => {
        if (target.type !== "execution" || target.id !== acceptance.executionId)
          return;
        firstIntent.resolve();
        await releaseIntent.promise;
      },
    });
    current = h.running;
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      const run = h.client.confirmPlan();
      await firstWrite.promise;
      if (delivery === "in flight") {
        firstStep.reject(new Error("step failed"));
        await firstIntent.promise;
      }
      const expectedIntents =
        delivery === "in flight"
          ? [
              expect.objectContaining({
                kind: "stop",
                planId: h.running.id,
                cause: "step-failed",
                target: { type: "execution", id: acceptance.executionId },
              }),
            ]
          : [];
      expect(h.intents).toEqual(expectedIntents);

      await h.client.switchConversation(other);
      nextAcceptance = otherAcceptance;
      const initial = structuredClone(samples.PlanRecord) as PlanRecord;
      initial.state = "awaiting-confirmation";
      initial.confirmation = {
        ...initial.confirmation!,
        conversationId: other,
      };
      const recovery = h.running.recovery!;
      initial.recovery = {
        ...recovery,
        revision: initial.confirmation.revision,
        phase: "initial-review",
        conversationId: other,
      };
      delete initial.recovery.executionId;
      current = {
        ...h.running,
        recovery: {
          ...recovery,
          conversationId: other,
          executionId: otherAcceptance.executionId,
          decisionKey: otherAcceptance.executionId,
        },
      };
      h.client.setPlan(initial);
      await h.client.confirmPlan();
      expect(dispatched.mock.calls).toEqual([
        [acceptance.executionId],
        [otherAcceptance.executionId],
      ]);
      expect(h.client.getSnapshot().plan).toMatchObject({
        id: h.running.id,
        state: "completed",
        recovery: { executionId: otherAcceptance.executionId },
      });

      await h.client.switchConversation(origin);
      current = h.running;
      h.client.setPlan(h.running);
      const observations = h.observations.length;
      if (delivery === "retired before capture")
        firstStep.reject(new Error("retired step failed"));
      releaseIntent.resolve();
      await run;
      expect(h.intents).toEqual(expectedIntents);
      expect(h.observations.slice(observations)).toEqual([]);
      await h.client.runPlan(h.running.id, samples.PlanRecord.plan.digest);
      expect(h.client.getSnapshot().problem).toEqual({
        code: "refused",
        id: h.running.id,
      });
    } finally {
      firstStep.resolve();
      releaseIntent.resolve();
      h.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it.each([
  "before capture",
  "after execution capture",
  "after generation capture",
] as const)(
  "a cold intent module preserves Stop capture when a replacement appears %s",
  async (ordering) => {
    const loading = deferred<void>();
    const release = deferred<void>();
    vi.resetModules();
    vi.doMock("../../src/core/intent", async () => {
      loading.resolve();
      await release.promise;
      return vi.importActual("../../src/core/intent");
    });
    const { createWaypointClient: create } =
      await import("../../src/core/client");
    const h = interruptionClient({ create });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await h.ready;
      await loading.promise;
      const run = h.client.confirmPlan();
      await h.entered.promise;
      const before = ordering === "before capture";
      const generation = ordering === "after generation capture";
      const newer = h.replacement();
      const captured = generation ? h.replacement(null) : h.running;
      if (before) h.client.setPlan(newer);
      else if (generation) h.client.setPlan(captured);
      const start = h.observations.length;
      h.step.reject(new Error("step failed"));
      await flush();
      const readBackBeforeLoad = h.observations.slice(start).includes("read");
      if (!before) {
        const latest = generation
          ? {
              ...newer,
              recovery: {
                ...newer.recovery,
                revision: newer.recovery.revision + 1,
              },
            }
          : newer;
        h.client.setPlan(latest);
        expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
          latest.recovery.executionId,
        );
      }
      release.resolve();
      await run;
      expect(h.intents).toEqual(
        before
          ? []
          : [
              expect.objectContaining({
                kind: "stop",
                cause: "step-failed",
                capturedRound: captured.recovery?.round,
                expectedSlotVersion: captured.recovery?.slots.stop,
                target: generation
                  ? { type: "generation", id: captured.recovery?.generation }
                  : { type: "execution", id: h.acceptance.executionId },
              }),
            ],
      );
      expect(readBackBeforeLoad).toBe(before);
    } finally {
      release.resolve();
      h.client.dispose();
      diagnostics.mockRestore();
      vi.doUnmock("../../src/core/intent");
      vi.resetModules();
    }
  },
);

it.each([false, true])(
  "another tab's replacement changes this tab's Stop only after local adoption (%s)",
  async (adopted) => {
    const h = interruptionClient();
    let remote = h.running;
    const observer = interruptionClient({ read: async () => remote });
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await Promise.all([h.ready, observer.ready]);
      const run = h.client.confirmPlan();
      await h.entered.promise;
      remote = h.replacement();
      h.publish(remote);
      await observer.client.readPlan();
      expect(observer.client.getSnapshot().plan?.recovery?.executionId).toBe(
        remote.recovery?.executionId,
      );
      if (adopted) await h.client.readPlan();
      expect(h.client.getSnapshot().plan?.recovery?.executionId).toBe(
        adopted ? remote.recovery?.executionId : h.acceptance.executionId,
      );
      h.step.reject(new Error("step failed"));
      await run;
      expect(h.intents).toEqual(
        adopted
          ? []
          : [
              expect.objectContaining({
                target: { type: "execution", id: h.acceptance.executionId },
              }),
            ],
      );
    } finally {
      h.client.dispose();
      observer.client.dispose();
      diagnostics.mockRestore();
    }
  },
);

it("an automatic Stop still targets the interrupted plan when another plan is displayed", async () => {
  const h = interruptionClient();
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await h.ready;
    const run = h.client.confirmPlan();
    const headers = await h.entered.promise;
    expect(headers["Waypoint-Execution"]).toBe(h.acceptance.executionId);
    const other = h.replacement("execution-of-plan-b");
    h.client.setPlan({
      ...other,
      id: "plan-b",
      plan: { ...other.plan, id: "plan-b" },
    });
    expect(h.client.getSnapshot().plan).toMatchObject({
      id: "plan-b",
      recovery: { executionId: other.recovery.executionId },
    });
    h.step.reject(new Error("step failed"));
    await run;
    expect(h.intents).toEqual([
      expect.objectContaining({
        kind: "stop",
        cause: "step-failed",
        planId: h.running.id,
        target: { type: "execution", id: h.acceptance.executionId },
      }),
    ]);
  } finally {
    h.client.dispose();
    diagnostics.mockRestore();
  }
});

it("a replacement agreement reads the new execution without stopping it for a retired run", async () => {
  let refuse = false;
  let record: PlanRecord | undefined;
  const h = interruptionClient({
    agreement: true,
    read: async () => {
      if (refuse) {
        refuse = false;
        throw { code: "agreement-expired" };
      }
      return record ?? h.running;
    },
  });
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await h.ready;
    const run = h.client.confirmPlan();
    await h.entered.promise;
    record = h.replacement();
    refuse = true;
    await h.client.readPlan();
    await until(
      () =>
        h.client.getSnapshot().plan?.recovery?.executionId ===
        record?.recovery?.executionId,
    );
    const start = h.observations.length;
    h.step.reject(new Error("retired step failed"));
    await run;
    expect(h.observations.slice(start)).toEqual([]);
    expect(h.intents).toEqual([]);
  } finally {
    h.client.dispose();
    diagnostics.mockRestore();
  }
});

it("a run without an acceptance retains automatic Stop for an adopted protected record", async () => {
  let current: PlanRecord = structuredClone(samples.PlanRecord) as PlanRecord;
  const h = interruptionClient({ legacy: true, read: async () => current });
  const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await h.ready;
    const run = h.client.runPlan(
      samples.PlanRecord.id,
      samples.PlanRecord.plan.digest,
    );
    expect((await h.entered.promise)["Waypoint-Execution"]).toBeUndefined();
    current = h.replacement();
    h.client.setPlan(current);
    h.step.reject(new Error("step failed"));
    await run;
    expect(h.intents).toEqual([
      expect.objectContaining({
        cause: "step-failed",
        target: { type: "execution", id: current.recovery?.executionId },
      }),
    ]);
  } finally {
    h.client.dispose();
    diagnostics.mockRestore();
  }
});
