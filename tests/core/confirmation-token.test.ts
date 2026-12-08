import { describe, expect, it } from "vitest";
import {
  asProblem,
  confirmationOf,
  ConversationReadError,
  createWaypointClient,
} from "../../src/core/client";
import { createSseTransport } from "../../src/core/transports";
import type { PlanRecord, Reply } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { config, platform } from "../support/client";
import { refusalBody } from "../../src/host/confirmation";
import { protectedHost, stopBody, until } from "../support/protected";
import { createFixtureServer } from "../../fixtures/server/index";

const awaiting = (confirmation = true) => {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  if (!confirmation) delete record.confirmation;
  return record;
};
const capture = (answer: (reply: Reply) => unknown = () => ({ id: "x" })) => {
  const sent: Reply[] = [];
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async (reply) => {
        sent.push(reply);
        const result = answer(reply);
        if (result instanceof Error || (result as { code?: string }).code)
          throw result;
        return result as never;
      },
    },
  });
  return { client, sent };
};
type Host = Awaited<ReturnType<typeof protectedHost>>;
type Acceptance = { planId: string; executionId: string; fence: number };
// A client confirming a protected plan whose first acceptance response is
// lost after the host committed it; the dropped body is kept for the test.
async function lostAcceptance(h: Host) {
  let drop = true;
  let dropped: { acceptance: Acceptance } | undefined;
  const replies: { acceptance?: Acceptance }[] = [];
  const writes: string[] = [];
  const heartbeats: string[] = [];
  const intents: string[] = [];
  const lossy: typeof h.request = async (path, init) => {
    const result = await h.request(path, init);
    if (path.endsWith("/replies")) {
      if (drop) {
        drop = false;
        dropped = result.body as { acceptance: Acceptance };
        throw new Error("connection lost after the host committed");
      }
      replies.push(result.body as { acceptance?: Acceptance });
    }
    return result;
  };
  const client = createWaypointClient({
    accountId: "account-a",
    conversationId: h.conversation,
    platform,
    transport: createSseTransport(lossy, { subscribe: () => () => {} }),
    plans: {
      read: (id) => h.read(id),
      heartbeat: async (id, acceptance) => {
        heartbeats.push(id);
        const result = await h.post(`/plans/${id}/heartbeat`, acceptance ?? {});
        if (result.status !== 200) throw new Error("renewal refused");
      },
      request: async (canonical, context) => {
        writes.push(canonical.path);
        const result = await h.request(canonical.path, {
          method: canonical.method,
          headers: {
            "Content-Type": "application/json",
            ...canonical.headers,
            ...context.headers,
          },
          body: canonical.body,
        });
        if (result.status >= 400) throw new Error("step refused");
      },
      intent: async (body) => {
        intents.push(body.kind);
        return (await h.post(`/plans/${body.planId}/safety-control`, body))
          .body as never;
      },
    },
  });
  await client.ready;
  const shown = await h.read();
  client.setPlan(shown);
  await client.confirmPlan();
  return {
    client,
    shown,
    writes,
    heartbeats,
    intents,
    replies,
    dropped: () => dropped!.acceptance,
  };
}
// A step write of the accepted execution made outside the client.
const step = (h: Host, acceptance: Acceptance, row: string, position: number) =>
  h.request(`/protected-items/${row}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      "Waypoint-Step": `plan-p.${position}`,
      "Waypoint-Execution": acceptance.executionId,
      "Waypoint-Fence": String(acceptance.fence),
    },
    body: '{"title":"After"}',
  });
// Calls to a reference host over HTTP, as the owner unless another
// principal's session is given.
async function httpCalls(host: { url: string }) {
  const sessionFor = async (principal?: string) =>
    (await (
      await fetch(
        host.url +
          "/__conformance/session" +
          (principal ? `?principal=${principal}` : ""),
        { method: "POST" },
      )
    ).json()) as { session: string; csrf: string };
  const owner = await sessionFor();
  const call = async (
    path: string,
    options: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
      session?: string;
    } = {},
  ) => {
    const response = await fetch(host.url + path, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: {
        "Content-Type": "application/json",
        Cookie: `waypoint=${options.session ?? owner.session}`,
        "X-CSRF-Token": owner.csrf,
        ...options.headers,
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text ? (JSON.parse(text) as unknown) : null,
      text,
    };
  };
  return { call, sessionFor };
}
type Call = Awaited<ReturnType<typeof httpCalls>>["call"];
// The legacy immediate plan made final from the item's values, as the
// conformance kit drives it, with a confirmation of its issued token.
async function legacyPlan(call: Call) {
  await call("/__conformance/script", { body: { planScenario: "run" } });
  const values = (await call("/items/a")).body as object;
  await call("/conversations/conversation-a/replies", {
    body: {
      kind: "plan.values",
      clientReplyId: "values-a",
      planId: "plan-a",
      steps: [{ stepId: "step-a", ...values }],
    },
  });
  const record = (await call("/plans/plan-a")).body as PlanRecord;
  const confirm = (session?: string) =>
    call("/conversations/conversation-a/replies", {
      session,
      body: {
        kind: "confirm",
        protocol: "1.0",
        clientReplyId: "confirm-a",
        planId: "plan-a",
        digest: (record.plan as { digest: string }).digest,
        confirmationToken: record.confirmation!.token,
      },
    });
  return { record, confirm };
}

describe("confirming with the host's token", () => {
  it("CK-E1 a plan without a confirmation record sends nothing", async () => {
    const { client, sent } = capture();
    await client.ready;
    client.setPlan(awaiting(false));
    await client.confirmPlan();
    expect(sent).toEqual([]);
    client.dispose();
  });
  it.each([
    ["another conversation", { conversationId: "conversation-b" }],
    ["another plan", { planId: "plan-b" }],
  ])("CK-R3-wire a record issued for %s sends nothing", async (_, over) => {
    const { client, sent } = capture();
    await client.ready;
    const record = awaiting();
    Object.assign(record.confirmation!, over);
    client.setPlan(record);
    await client.confirmPlan();
    expect(sent).toEqual([]);
    client.dispose();
  });
  it("CK-R-revision a protected plan's record for another revision is not its confirmation; its own revision is", () => {
    const record = awaiting();
    record.recovery = {
      ...(structuredClone(samples.RecoveryView) as NonNullable<
        PlanRecord["recovery"]
      >),
      phase: "initial-review",
      revision: 3,
    };
    record.confirmation!.revision = 2;
    expect(confirmationOf(record, "conversation-a")).toBeUndefined();
    record.confirmation!.revision = 3;
    expect(confirmationOf(record, "conversation-a")).toBe(record.confirmation);
    expect(confirmationOf(record, "conversation-b")).toBeUndefined();
  });
  it("CK-A1-wire an immediate plan sends its token and its digest", async () => {
    const { client, sent } = capture();
    await client.ready;
    client.setPlan(awaiting());
    await client.confirmPlan();
    expect(sent).toEqual([
      expect.objectContaining({
        kind: "confirm",
        planId: "plan-a",
        confirmationToken: "confirmation-token",
        digest: "plan-digest",
      }),
    ]);
    client.dispose();
  });
  it("CK-sched-timed a timed plan sends only its token, through the same confirmation", async () => {
    const { client, sent } = capture();
    await client.ready;
    const record = awaiting();
    record.plan = structuredClone(samples.TimedPlan) as PlanRecord["plan"];
    client.setPlan(record);
    await client.confirmPlan();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: "confirm",
      confirmationToken: "confirmation-token",
    });
    expect(sent[0]).not.toHaveProperty("digest");
    client.dispose();
  });
  it.each(["expired", "used", "stale", "mismatch", "missing"] as const)(
    "CK-H-reason a %s refusal keeps its reason through problem normalization",
    async (reason) => {
      const { client } = capture(() => ({
        code: "refused",
        id: "host",
        confirmation: { reason },
      }));
      await client.ready;
      client.setPlan(awaiting());
      await client.confirmPlan();
      expect(client.getSnapshot().problem).toMatchObject({
        code: "refused",
        confirmation: { reason },
      });
      client.dispose();
    },
  );
  it("CK-P-rate-wire a refused reply keeps the host's wait", async () => {
    const { client } = capture(() => ({
      code: "rate-limited",
      id: "host",
      retryAfter: 60,
    }));
    await client.ready;
    client.setPlan(awaiting());
    await client.confirmPlan();
    expect(client.getSnapshot().problem).toMatchObject({
      code: "rate-limited",
      retryAfter: 60,
    });
    client.dispose();
  });
  it.each([-1, 1.5, "60", Number.NaN, null])(
    "CK-P-rate-malformed a wait of %s is dropped",
    (retryAfter) => {
      expect(
        asProblem({ code: "rate-limited", id: "h", retryAfter }, "r"),
      ).toEqual({ code: "rate-limited", id: "r" });
    },
  );
  it("CK-P-rate-read a refused read keeps the host's wait too", () => {
    expect(
      new ConversationReadError("conversation-a", 429, {
        code: "rate-limited",
        id: "read",
        retryAfter: 5,
      }).problem,
    ).toEqual({ code: "rate-limited", id: "read", retryAfter: 5 });
  });
  it("CK-P-rate-zero a wait of zero is kept", () => {
    expect(
      asProblem({ code: "rate-limited", id: "h", retryAfter: 0 }, "r"),
    ).toEqual({ code: "rate-limited", id: "r", retryAfter: 0 });
  });
  it.each([
    [
      "an unknown reason",
      { code: "refused", id: "h", confirmation: { reason: "other" } },
    ],
    [
      "a reason on another code",
      { code: "unavailable", id: "h", confirmation: { reason: "used" } },
    ],
    ["a malformed reason", { code: "refused", id: "h", confirmation: "used" }],
  ])("CK-H-unknown %s is an ordinary problem", async (_, body) => {
    const { client } = capture(() => body);
    await client.ready;
    client.setPlan(awaiting());
    await client.confirmPlan();
    expect(client.getSnapshot().problem).not.toHaveProperty("confirmation");
    client.dispose();
  });
});

describe("the reference host through the HTTP transport", () => {
  it("CK-H-e2e a token another caller consumed is refused as used, and the reason reaches the client", async () => {
    const h = await protectedHost();
    try {
      // This window adopts the record before another caller confirms it.
      const client = await h.open();
      const record = client.getSnapshot().plan!;
      expect(record.confirmation?.token).toBeDefined();
      await h.post(`/conversations/${h.conversation}/replies`, {
        kind: "confirm",
        protocol: "1.0",
        clientReplyId: "elsewhere",
        planId: "plan-p",
        digest: (record.plan as { digest: string }).digest,
        confirmationToken: record.confirmation?.token,
      });
      await client.confirmPlan();
      expect(client.getSnapshot().problem).toMatchObject({
        code: "refused",
        confirmation: { reason: "used" },
      });
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("CK-M1 a lost acceptance response: the retry gets the original acceptance and the accepted run completes once", async () => {
    const h = await protectedHost();
    try {
      const run = await lostAcceptance(h);
      expect((await h.read()).recovery?.phase).toBe("forward-active");
      await run.client.confirmPlan();
      await until(async () => (await h.read()).state === "completed");
      expect(run.client.getSnapshot().problem).toBeNull();
      expect(run.writes).toEqual(["/protected-items/a", "/protected-items/b"]);
      expect(run.replies).toHaveLength(1);
      expect(run.replies[0]!.acceptance).toEqual(run.dropped());
      const replies = h.calls.filter((call) => call.path.endsWith("/replies"));
      expect(replies).toHaveLength(2);
      expect(JSON.parse(replies[0]!.body!).clientReplyId).toBe(
        JSON.parse(replies[1]!.body!).clientReplyId,
      );
      expect((await h.read()).outcomes).toEqual([
        { stepId: "step-a", status: 200, attributed: true },
        { stepId: "step-b", status: 200, attributed: true },
      ]);
      run.client.dispose();
    } finally {
      await h.close();
    }
  });
  it("CK-M1b a step committed while the acceptance response was lost: the retry writes only the remaining step", async () => {
    const h = await protectedHost();
    try {
      const run = await lostAcceptance(h);
      expect((await step(h, run.dropped(), "a", 0)).status).toBe(200);
      await run.client.confirmPlan();
      await until(async () => (await h.read()).state === "completed");
      expect(run.writes).toEqual(["/protected-items/b"]);
      expect(
        h.calls.filter((call) => call.path === "/protected-items/a"),
      ).toHaveLength(1);
      run.client.dispose();
    } finally {
      await h.close();
    }
  });
  it("CK-M1c a replay after the accepted run completed sends nothing", async () => {
    const h = await protectedHost();
    try {
      const run = await lostAcceptance(h);
      expect((await step(h, run.dropped(), "a", 0)).status).toBe(200);
      expect((await step(h, run.dropped(), "b", 1)).status).toBe(200);
      expect((await h.read()).state).toBe("completed");
      // The confirmation resolves once the run it started has returned; a
      // read after it settles anything that run left behind.
      await run.client.confirmPlan();
      await run.client.readPlan();
      expect(run.client.getSnapshot().sending).toBe(false);
      expect(run.replies).toHaveLength(1);
      expect(run.replies[0]!.acceptance).toEqual(run.dropped());
      expect(run.writes).toEqual([]);
      expect(run.heartbeats).toEqual([]);
      expect(run.intents).toEqual([]);
      run.client.dispose();
    } finally {
      await h.close();
    }
  });
  it.each(["stop", "cancel-initial", "cancel-review"] as const)(
    "CK-M1d a replay after a %s that fenced the accepted execution sends nothing",
    async (kind) => {
      const h = await protectedHost();
      try {
        const run = await lostAcceptance(h);
        const record = await h.read();
        const intent =
          kind === "stop"
            ? stopBody(record)
            : {
                ...stopBody(record),
                kind,
                cause: "user",
                target:
                  kind === "cancel-initial"
                    ? { type: "generation", id: record.recovery!.generation }
                    : { type: "review", id: run.shown.recovery!.reviewId! },
                expectedSlotVersion: record.recovery!.slots[kind],
              };
        expect(
          (await h.post("/plans/plan-p/safety-control", intent)).status,
        ).toBe(200);
        expect((await h.read()).recovery?.phase).toBe("readback");
        await run.client.confirmPlan();
        await run.client.readPlan();
        expect(run.client.getSnapshot().sending).toBe(false);
        expect(run.replies).toHaveLength(1);
        expect(run.replies[0]!.acceptance).toEqual(run.dropped());
        expect(run.writes).toEqual([]);
        expect(run.heartbeats).toEqual([]);
        expect((await h.read()).recovery?.phase).toBe("readback");
        run.client.dispose();
      } finally {
        await h.close();
      }
    },
  );
  it("CK-M1-reread after a refusal, reading the plan again shows its factual state and runs nothing", async () => {
    const h = await protectedHost();
    try {
      const steps: string[] = [];
      const client = await h.open({
        request: async (canonical) => {
          steps.push(canonical.path);
        },
      });
      const shown = client.getSnapshot().plan!;
      await h.post(`/conversations/${h.conversation}/replies`, {
        kind: "confirm",
        protocol: "1.0",
        clientReplyId: "elsewhere",
        planId: "plan-p",
        digest: (shown.plan as { digest: string }).digest,
        confirmationToken: shown.confirmation?.token,
      });
      await client.confirmPlan();
      expect(client.getSnapshot().plan?.recovery?.phase).toBe("initial-review");
      await client.readPlan();
      expect(client.getSnapshot().plan?.recovery?.phase).toBe("forward-active");
      expect(client.getSnapshot().plan?.confirmation).toBeUndefined();
      expect(steps).toEqual([]);
      client.dispose();
    } finally {
      await h.close();
    }
  });
  it("CK-M3 a lost schedule response: the exact retry is answered with the original reply, never enrolled twice, and clears the lost attempt's in-doubt problem", async () => {
    let enrolled = 0;
    const consumed = new Map<string, string>();
    const { client, sent } = capture((reply) => {
      if (reply.kind !== "confirm") return { id: "x" };
      const by = consumed.get(reply.confirmationToken);
      if (by === reply.clientReplyId) return { id: reply.clientReplyId };
      if (by !== undefined)
        return {
          code: "refused",
          id: reply.clientReplyId,
          confirmation: { reason: "used" },
        };
      consumed.set(reply.confirmationToken, reply.clientReplyId);
      enrolled++;
      return new Error("connection lost after enrollment");
    });
    await client.ready;
    const record = awaiting();
    record.plan = structuredClone(samples.TimedPlan) as PlanRecord["plan"];
    client.setPlan(record);
    await client.confirmPlan();
    await client.confirmPlan();
    expect(enrolled).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.clientReplyId).toBe(sent[0]!.clientReplyId);
    expect(client.getSnapshot().problem).toBeNull();
    client.dispose();
  });
  it.each([
    { code: "refused", id: "unrelated" },
    { code: "in-doubt", id: "other" },
  ] as const)(
    "CK-M3-other an answered retry leaves the problem $code $id, which is not its own in-doubt one",
    async (other) => {
      let lost = true;
      const { client, sent } = capture((reply) => {
        if (reply.kind !== "confirm") return { id: "x" };
        if (lost) {
          lost = false;
          return new Error("connection lost after enrollment");
        }
        return { id: reply.clientReplyId };
      });
      await client.ready;
      const record = awaiting();
      record.plan = structuredClone(samples.TimedPlan) as PlanRecord["plan"];
      client.setPlan(record);
      await client.confirmPlan();
      expect(client.getSnapshot().problem).toEqual({
        code: "in-doubt",
        id: sent[0]!.clientReplyId,
      });
      client.report(other);
      await client.confirmPlan();
      expect(sent).toHaveLength(2);
      expect(client.getSnapshot().problem).toEqual(other);
      client.dispose();
    },
  );
});

describe("the reference host's timed plan", () => {
  it("CK-I-issue-timed CK-M3-host a timed plan's record carries every field; its token enrolls it once, the readback shows it scheduled, an exact retry gets the original reply and another reply is refused as used", async () => {
    const host = await createFixtureServer({ testMode: true });
    try {
      const { call } = await httpCalls(host);
      await call("/__conformance/script", { body: { planScenario: "timed" } });
      const record = (await call("/plans/plan-a")).body as PlanRecord;
      expect(record.state).toBe("awaiting-confirmation");
      expect(Object.keys(record.confirmation!).sort()).toEqual([
        "actionLabel",
        "conversationId",
        "expiresAt",
        "heading",
        "irreversible",
        "items",
        "planId",
        "revision",
        "schedule",
        "token",
        "undo",
        "verificationCount",
      ]);
      expect(record.confirmation).toMatchObject({
        planId: "plan-a",
        conversationId: "conversation-a",
        heading: "Schedule 1 change in items",
        schedule: {
          start: "2026-12-01T10:30:00.000Z",
          end: null,
          startText: "1 Dec 2026, 10:30 UTC",
          endText: "No end date",
        },
        actionLabel: "Schedule 1 change",
      });
      const confirm = (clientReplyId: string) =>
        call("/conversations/conversation-a/replies", {
          body: {
            kind: "confirm",
            protocol: "1.0",
            clientReplyId,
            planId: "plan-a",
            confirmationToken: record.confirmation!.token,
          },
        });
      const first = await confirm("schedule-a");
      expect(first).toMatchObject({
        status: 200,
        body: { id: "schedule-a" },
      });
      const enrolled = (await call("/plans/plan-a")).body as PlanRecord;
      expect(enrolled.state).toBe("submitted");
      expect(enrolled.confirmation).toBeUndefined();
      const again = await confirm("schedule-a");
      expect(again.status).toBe(200);
      expect(again.text).toBe(first.text);
      expect(await confirm("schedule-b")).toMatchObject({
        status: 409,
        body: {
          code: "refused",
          id: "schedule-b",
          confirmation: { reason: "used" },
        },
      });
      expect(((await call("/plans/plan-a")).body as PlanRecord).state).toBe(
        "submitted",
      );
    } finally {
      await host.close();
    }
  });
});

describe("the reference host's legacy immediate plan", () => {
  it("CK-M4-host an exact confirmation replay gets the first response; the same body from another principal is refused as used", async () => {
    const host = await createFixtureServer({ testMode: true });
    try {
      const { call, sessionFor } = await httpCalls(host);
      const { confirm } = await legacyPlan(call);
      const first = await confirm();
      expect(first.status).toBe(200);
      const again = await confirm();
      expect(again.status).toBe(200);
      expect(again.text).toBe(first.text);
      expect(((await call("/plans/plan-a")).body as PlanRecord).state).toBe(
        "running",
      );
      const bob = await sessionFor("bob");
      expect(await confirm(bob.session)).toMatchObject({
        status: 409,
        body: refusalBody("confirm-a", "used"),
      });
    } finally {
      await host.close();
    }
  });
  it("CK-M4b-host a replay after the accepted step was committed writes nothing more", async () => {
    const host = await createFixtureServer({ testMode: true });
    try {
      const { call } = await httpCalls(host);
      const { record } = await legacyPlan(call);
      let drop = true;
      const writes: string[] = [];
      const base = config();
      const client = createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          send: async (reply) => {
            const result = await call("/conversations/conversation-a/replies", {
              body: reply,
            });
            if (drop) {
              drop = false;
              throw new Error("connection lost after the host committed");
            }
            if (result.status >= 400) throw result.body;
            return result.body as never;
          },
        },
        plans: {
          read: async (id) => (await call(`/plans/${id}`)).body as PlanRecord,
          heartbeat: async () => {},
          request: async (canonical, context) => {
            writes.push(canonical.path);
            const result = await call(canonical.path, {
              method: canonical.method,
              body: JSON.parse(canonical.body),
              headers: { ...canonical.headers, ...context.headers },
            });
            if (result.status >= 400) throw new Error("step refused");
          },
        },
      });
      await client.ready;
      client.setPlan(record);
      await client.confirmPlan();
      expect(
        (
          await call("/items/a", {
            method: "PATCH",
            body: { title: "After" },
            headers: { "If-Match": "v1" },
          })
        ).status,
      ).toBe(200);
      await client.confirmPlan();
      await client.readPlan();
      expect(client.getSnapshot().sending).toBe(false);
      expect(writes).toEqual([]);
      expect(client.getSnapshot().problem).toBeNull();
      expect((await call("/items/a")).body).toMatchObject({
        versions: { a: "v2" },
      });
      expect(
        (
          await call("/items/a", {
            method: "PATCH",
            body: { title: "After" },
            headers: { "If-Match": "v1" },
          })
        ).status,
      ).toBe(412);
      client.dispose();
    } finally {
      await host.close();
    }
  });
});

describe("bindings that hold until the answer", () => {
  it("CK-R-revision-missing a record without a revision is no plan's confirmation and sends nothing; a legacy record with one is", async () => {
    const valid = awaiting();
    expect(confirmationOf(valid, "conversation-a")).toBe(valid.confirmation);
    const missing = awaiting();
    delete (missing.confirmation as { revision?: number }).revision;
    expect(confirmationOf(missing, "conversation-a")).toBeUndefined();
    const fractional = awaiting();
    fractional.confirmation!.revision = 1.5;
    expect(confirmationOf(fractional, "conversation-a")).toBeUndefined();
    const { client, sent } = capture();
    await client.ready;
    client.setPlan(missing);
    await client.confirmPlan();
    expect(sent).toEqual([]);
    client.dispose();
  });
  it.each([
    ["a conversation read", "conversation-read"],
    ["a plan read", "plan-read"],
  ])(
    "CK-P-rate-%s a refused read keeps the host's wait on the problem it reports",
    async (_, id) => {
      const refusal = {
        code: "rate-limited",
        id: "host",
        retryAfter: 60,
      };
      const base = config();
      let failRead = false;
      const client = createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          read: async (...args) => {
            if (failRead && id === "conversation-read")
              throw new ConversationReadError("conversation-a", 429, refusal);
            return base.transport.read(...args);
          },
        },
        plans: {
          read: async () => {
            throw refusal;
          },
          request: async () => {},
          heartbeat: async () => {},
        },
      });
      await client.ready;
      client.setPlan(awaiting());
      failRead = true;
      if (id === "conversation-read") await client.refresh();
      else await client.readPlan();
      expect(client.getSnapshot().problem).toEqual({
        code: "rate-limited",
        id,
        retryAfter: 60,
      });
      client.dispose();
    },
  );
  it("CK-P-rate-read-plain a refused read without a valid wait stays an ordinary unavailable read", async () => {
    const base = config();
    let failRead = false;
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        read: async (...args) => {
          if (failRead)
            throw new ConversationReadError("conversation-a", 429, {
              code: "rate-limited",
              id: "host",
              retryAfter: 1.5,
            });
          return base.transport.read(...args);
        },
      },
    });
    await client.ready;
    failRead = true;
    await client.refresh();
    expect(client.getSnapshot().problem).toEqual({
      code: "unavailable",
      id: "conversation-read",
    });
    client.dispose();
  });
  it("CK-H-own the client records a refusal only for the confirmation attempt that received it", async () => {
    let release!: () => void;
    const { client } = capture((reply) =>
      reply.clientReplyId === "unrelated"
        ? { code: "refused", id: "unrelated", confirmation: { reason: "used" } }
        : new Promise((resolve) => {
            release = () => resolve({ id: "x" });
          }),
    );
    await client.ready;
    client.setPlan(awaiting());
    const pressed = client.confirmPlan();
    await until(() => release !== undefined);
    await client.reply({
      kind: "confirm",
      clientReplyId: "unrelated",
      planId: "plan-a",
      confirmationToken: "confirmation-token",
    } as never);
    // Another reply's refusal arrives while this attempt is in flight.
    expect(client.getSnapshot().problem?.id).toBe("unrelated");
    release();
    await pressed;
    expect(client.getSnapshot().confirmationRefusal).toBeUndefined();
    client.dispose();
  });
  it("CK-H-own-positive a refusal of the attempt itself is recorded with its token", async () => {
    const { client } = capture(() => ({
      code: "refused",
      id: "host",
      confirmation: { reason: "used" },
    }));
    await client.ready;
    client.setPlan(awaiting());
    await client.confirmPlan();
    expect(client.getSnapshot().confirmationRefusal).toEqual({
      token: "confirmation-token",
      problemId: client.getSnapshot().problem!.id,
    });
    client.dispose();
  });
});

describe("an undo retry is bound at its press", () => {
  const harness = async () => {
    const calls: string[] = [];
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    const client = createWaypointClient({
      ...config(),
      plans: {
        read: async () => structuredClone(record),
        request: async () => {},
        heartbeat: async () => {},
        retryUndo: async (id) => {
          calls.push(id);
          return structuredClone(record);
        },
      },
    });
    await client.ready;
    client.setPlan(structuredClone(record));
    return { client, calls, record };
  };
  it("CK-U-bound the press dispatches for the plan it was made on", async () => {
    const { client, calls } = await harness();
    await client.retryUndo();
    expect(calls).toEqual(["plan-a"]);
    client.dispose();
  });
  it("CK-U-switch a conversation change while its code loads refuses it", async () => {
    const { client, calls } = await harness();
    const retrying = client.retryUndo();
    const switching = client.switchConversation("conversation-b");
    await retrying;
    await switching;
    expect(calls).toEqual([]);
    client.dispose();
  });
  it("CK-U-republished a newer record of the same plan published while its code loads refuses it", async () => {
    const { client, calls, record } = await harness();
    const retrying = client.retryUndo();
    client.setPlan({ ...structuredClone(record), state: "completed" });
    await retrying;
    expect(calls).toEqual([]);
    client.dispose();
  });
  it("CK-U-replaced another plan shown while its code loads refuses it", async () => {
    const { client, calls, record } = await harness();
    const retrying = client.retryUndo();
    client.setPlan({ ...structuredClone(record), id: "plan-b" });
    await retrying;
    expect(calls).toEqual([]);
    client.dispose();
  });
});
