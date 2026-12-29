import { expect, it, vi } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import {
  runConformance,
  type HttpResult,
  type HttpRequest,
} from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
import type { Conversation, PlanRecord } from "../../src/protocol/generated";

type Envelope = {
  kind?: string;
  clientMessageId?: string;
  clientReplyId?: string;
  clientCreationId?: string;
  title?: string;
  planScenario?: string;
  parentConversationId?: string;
  request?: { requestId?: string };
  confirmationToken?: string;
  messageId?: string;
};
type Around = (
  path: string,
  sent: Envelope | undefined,
  method: string,
  go: () => Promise<HttpResult>,
) => Promise<HttpResult>;
async function probe(
  around: Around,
  options: {
    stream?: "empty";
    runTimeoutMs?: number;
    attachment?: boolean;
  } = {},
) {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  const request: HttpRequest = (path, init, signal) => {
    const sent = init?.body ? (JSON.parse(init.body) as Envelope) : undefined;
    return around(path, sent, init?.method ?? "GET", () => {
      if (init?.body && sent) init.body = JSON.stringify(sent);
      return real(path, init, signal);
    });
  };
  try {
    return await runConformance({
      baseUrl: host.url,
      request,
      stream:
        options.stream === "empty"
          ? async () => (async function* () {})()
          : sameOriginStream(host.url),
      clientIdDeadlineMs: 80,
      clientIdPollMs: 2,
      runTimeoutMs: options.runTimeoutMs ?? 30000,
      attachmentReference: options.attachment
        ? () => ({
            id: "file-a",
            name: "a.txt",
            mediaType: "text/plain",
            size: 1,
          })
        : undefined,
    });
  } finally {
    await host.close();
  }
}
const view = (r: HttpResult) => r.body as Conversation;
const record = (r: HttpResult) => r.body as PlanRecord;
const bodyId = (r: HttpResult) => r.body as { id?: string; code?: string };
const isTurn = (sent: Envelope | undefined, prefix: string) =>
  sent?.clientMessageId?.startsWith(prefix) === true;

for (const target of [
  "blocks",
  "drop",
  "card",
  "stop",
  "fill",
  "metadata",
  "list",
  "draft",
  "final",
  "forward",
  "undo",
] as const)
  it(`retries an unreadable ${target} observation through the full runner`, async () => {
    let armed = false,
      hit = false,
      confirms = 0;
    const result = await probe(async (p, b, m, go) => {
      if (
        isTurn(b, `${target}-`) ||
        (target === "card" && isTurn(b, "card-message-")) ||
        (target === "stop" &&
          b?.clientReplyId?.startsWith("stop-a-reply-2-")) ||
        (target === "fill" && b?.kind === "form-fill") ||
        (target === "metadata" &&
          b?.clientCreationId?.startsWith("form-create-a-")) ||
        (target === "draft" && b?.title === "Plan") ||
        (target === "final" && b?.kind === "plan.values") ||
        (target === "undo" && p === "/plans/plan-a/stop")
      )
        armed = true;
      if (
        target === "forward" &&
        b?.clientReplyId?.startsWith("confirm-a-") &&
        ++confirms === 1
      )
        armed = true;
      const r = await go();
      const route =
        target === "list"
          ? p.startsWith("/conversations?subject=")
          : ["draft", "final", "forward"].includes(target)
            ? p === "/plans/plan-a"
            : target === "undo"
              ? p === "/plans/undo-a"
              : Array.isArray(view(r)?.messages);
      if (!hit && m === "GET" && route && (armed || target === "list")) {
        hit = true;
        return { status: 503, body: null };
      }
      return r;
    });
    expect(hit).toBe(true);
    expect(result.failures).toEqual([]);
  }, 20000);

for (const target of ["blocks", "drop"] as const)
  for (const state of [
    "slow",
    "absent",
    "no-status",
    "never",
    "final",
    "busy-final",
    "good-busy",
    "good-writing",
  ] as const)
    it(`judges ${target} with its own reply ${state}`, async () => {
      let active = false,
        hits = 0;
      const result = await probe(async (_p, b, m, go) => {
        const r = await go();
        if (isTurn(b, `${target}-a-`)) active = true;
        else if (b?.kind === "message") active = false;
        if (active && m === "GET" && Array.isArray(view(r)?.messages)) {
          const c = view(r),
            x = c.messages.at(-1)!;
          hits++;
          if (state === "good-busy") c.replyStatus = "expected";
          else if (state === "good-writing") x.status = "writing";
          else if (
            (state !== "slow" && state !== "absent" && state !== "no-status") ||
            hits === 1
          ) {
            if (target === "blocks") x.blocks = [];
            else x.content = "";
            if (state === "absent") {
              c.messages.pop();
              c.replyStatus = "expected";
            } else if (state === "no-status") {
              delete x.status;
              c.replyStatus = "expected";
            } else
              x.status =
                state === "final" || state === "busy-final"
                  ? "completed"
                  : "writing";
            if (state === "busy-final") c.replyStatus = "expected";
          }
        }
        return r;
      });
      expect(hits).toBeGreaterThan(0);
      expect(
        result.failures.includes(
          target === "blocks" ? "blocks and fallback" : "drop then refetch",
        ),
      ).toBe(["never", "final", "busy-final"].includes(state));
      if (
        state.startsWith("good") ||
        state === "final" ||
        state === "busy-final"
      )
        expect(hits).toBe(1);
    }, 20000);

for (const target of [
  "message",
  "card",
  "fill",
  "stop",
  "values",
  "confirm",
  "root",
  "child",
] as const)
  it(`retries the same ${target} envelope after an unknown answer`, async () => {
    let hit = false,
      retried = false,
      first = "";
    const matches = (p: string, b: Envelope | undefined) =>
      target === "message"
        ? isTurn(b, "blocks-a-")
        : target === "card"
          ? b?.clientReplyId?.startsWith("card-answer-a-")
          : target === "fill"
            ? b?.kind === "form-fill"
            : target === "stop"
              ? b?.clientReplyId?.startsWith("stop-a-reply-")
              : target === "values"
                ? b?.kind === "plan.values"
                : target === "confirm"
                  ? b?.clientReplyId?.startsWith("confirm-a-")
                  : target === "root"
                    ? b?.clientCreationId?.startsWith("form-create-a-")
                    : p === "/conversations" &&
                      b?.clientCreationId?.startsWith("form-child-a-");
    const result = await probe(async (p, b, _m, go) => {
      const r = await go();
      if (matches(p, b)) {
        if (!hit) {
          hit = true;
          first = JSON.stringify(b);
          return { status: 503, body: null };
        }
        if (!retried) {
          expect(JSON.stringify(b)).toBe(first);
          retried = true;
        }
      }
      return r;
    });
    expect(hit).toBe(true);
    expect(retried).toBe(true);
    expect(result.failures).toEqual([]);
  }, 20000);

for (const status of [400, 422, 409])
  it(`accepts missing confirmation token refusal ${status}`, async () => {
    let hits = 0;
    const result = await probe(async (_p, b, _m, go) => {
      const r = await go();
      if (b?.clientReplyId?.startsWith("no-token-")) {
        hits++;
        return { status, body: null };
      }
      return r;
    });
    expect(hits).toBe(2);
    expect(result.failures).toEqual([]);
  }, 20000);

for (const status of [403, 503, 404, 405, 501, 204])
  it(`judges heartbeat ${status} without hiding it behind item coverage`, async () => {
    let hits = 0,
      refused = false,
      laterWrites = 0;
    const result = await probe(async (p, b, m, go) => {
      if (b?.planScenario) refused = false;
      if (p.endsWith("/heartbeat")) {
        hits++;
        refused = status === 403 || status === 503;
        return { status, body: null };
      }
      if (refused && m === "PATCH") laterWrites++;
      return go();
    });
    expect(hits).toBeGreaterThan(0);
    expect(laterWrites).toBe(0);
    expect(
      result.failures.some(
        (x) => x.startsWith("plan run") || x.startsWith("plan refuse"),
      ),
    ).toBe(status === 403 || status === 503);
    expect(
      result.skipped?.filter((x) => x === "plan renewal route").length,
    ).toBe([404, 405, 501].includes(status) ? 1 : 0);
  }, 20000);

for (const value of ["missing", "negative", "fraction", "zero"] as const)
  it(`validates message createdAt ${value}`, async () => {
    const result = await probe(async (_p, _b, m, go) => {
      const r = await go();
      if (m === "GET" && Array.isArray(view(r)?.messages))
        for (const x of view(r).messages) {
          if (value === "missing") Reflect.deleteProperty(x, "createdAt");
          else
            x.createdAt =
              value === "negative" ? -1 : value === "fraction" ? 0.5 : 0;
        }
      return r;
    });
    expect(result.failures.some((x) => x.includes("createdAt"))).toBe(
      value !== "zero",
    );
  }, 20000);

it("rejects a reused receipt for a distinct message", async () => {
  const result = await probe(async (_p, b, _m, go) => {
    const r = await go();
    if (b?.kind === "message" && r.status >= 200 && r.status < 300)
      bodyId(r).id = "shared-receipt";
    return r;
  });
  expect(result.failures).toContain("message id reused");
}, 20000);

it("rejects a forbidden fill stored under another request id", async () => {
  let forbidden = false,
    hits = 0;
  const result = await probe(async (_p, b, m, go) => {
    if (b?.clientReplyId?.startsWith("forbidden-")) forbidden = true;
    const r = await go();
    if (forbidden && m === "GET" && Array.isArray(view(r)?.messages)) {
      const block = view(r)
        .messages.flatMap((x) => x.blocks)
        .find((x) => x.type === "form.fill");
      if (block) {
        hits++;
        const copy = structuredClone(block);
        copy.id = "forbidden-result";
        (copy.body as { requestId: string }).requestId = "another-request";
        view(r).messages.at(-1)!.blocks.push(copy);
      }
      forbidden = false;
    }
    return r;
  });
  expect(hits).toBeGreaterThan(0);
  expect(result.failures).toContain("form rejects non-low input");
}, 20000);

for (const n of [3, 4, 6])
  it(`names the unjudged negotiation coverage at answer ${n}`, async () => {
    let count = 0;
    const result = await probe(async (p, _b, _m, go) => {
      const r = await go();
      return p === "/negotiate" && ++count === n
        ? { status: 503, body: null }
        : r;
    });
    expect(result.failures).toEqual([]);
    expect(
      result.skipped?.filter(
        (x) => x === (n === 6 ? "reply stop" : "agreement keeps its answer"),
      ),
    ).toHaveLength(1);
  }, 20000);

it("names stream coverage when EOF precedes a user start", async () => {
  const result = await probe(async (_p, _b, _m, go) => go(), {
    stream: "empty",
  });
  expect(result.failures).toEqual([]);
  expect(result.skipped).toContain("client message ids stream");
}, 20000);

for (const state of [
  "undone",
  "submitted",
  "awaiting-confirmation",
  "undoing",
  "completed",
] as const)
  it(`lets the item decide when the host handles Undo as ${state}`, async () => {
    let done = false,
      hits = 0,
      writes = 0;
    const result = await probe(async (p, b, m, go) => {
      if (b?.planScenario) done = false;
      if (done && m === "PATCH") writes++;
      const r = await go();
      if (p === "/plans/plan-a/stop") done = true;
      if (done && p === "/plans/undo-a" && m === "GET") {
        hits++;
        record(r).state = state;
      }
      if (done && p === "/items/a" && m === "GET")
        r.body = JSON.parse(
          JSON.stringify(r.body).replaceAll("After", "Before"),
        );
      return r;
    });
    expect(hits).toBeGreaterThan(0);
    expect(writes).toBe(0);
    expect(result.failures).toEqual([]);
  }, 20000);

it("does not skip client id stream coverage after observing its user start", async () => {
  const result = await probe(async (_p, _b, _m, go) => go());
  expect(result.failures).toEqual([]);
  expect(result.skipped).not.toContain("client message ids stream");
}, 20000);

it("reports unavailable second-subject coverage exactly once", async () => {
  const result = await probe(async (_p, b, _m, go) =>
    b?.clientCreationId?.startsWith("form-create-b-")
      ? { status: 403, body: null }
      : go(),
  );
  expect(result.failures).toEqual([]);
  expect(
    result.skipped?.filter((x) => x === "form subject filtering"),
  ).toHaveLength(1);
}, 20000);

for (const target of ["blocks", "drop"] as const)
  it(`finds the ${target} reply by its accepted user id without an echo`, async () => {
    let active = false,
      hits = 0;
    const result = await probe(async (_p, b, m, go) => {
      const r = await go();
      if (isTurn(b, `${target}-a-`)) active = true;
      else if (b?.kind === "message") active = false;
      if (active && m === "GET" && Array.isArray(view(r)?.messages)) {
        const c = view(r);
        for (const x of c.messages) delete x.clientMessageId;
        if (++hits === 1) {
          const x = c.messages.at(-1)!;
          x.status = "writing";
          if (target === "blocks") x.blocks = [];
          else x.content = "";
        }
      }
      return r;
    });
    expect(hits).toBeGreaterThanOrEqual(2);
    expect(result.failures).not.toContain(
      target === "blocks" ? "blocks and fallback" : "drop then refetch",
    );
  }, 20000);

for (const fault of ["first", "second", "always"] as const)
  it(`replays an envelope after ${fault} message errors`, async () => {
    let hits = 0;
    const result = await probe(async (_p, b, _m, go) => {
      const r = await go();
      if (isTurn(b, "replay-a-")) {
        hits++;
        if (fault === "always" || hits === (fault === "first" ? 1 : 2))
          return { status: 503, body: null };
      }
      return r;
    });
    expect(hits).toBeGreaterThanOrEqual(2);
    expect(result.failures.includes("optimistic replay")).toBe(
      fault === "always",
    );
  }, 20000);

for (const target of [
  "blocks",
  "drop",
  "client-id",
  "card",
  "held",
  "values",
  "plan-stop",
  "script",
  "root",
  "child",
  "fixture",
  "plan",
] as const)
  it(`judges the effect of an unjudged ${target} send after persistent 503`, async () => {
    let hits = 0;
    const result = await probe(async (p, b, _m, go) => {
      const r = await go();
      const matched =
        target === "values"
          ? b?.kind === "plan.values"
          : target === "plan-stop"
            ? p === "/plans/plan-a/stop"
            : target === "script"
              ? p === "/__conformance/script"
              : target === "root"
                ? b?.clientCreationId?.startsWith("form-create-a-")
                : target === "child"
                  ? b?.clientCreationId?.startsWith("form-child-a-")
                  : target === "fixture"
                    ? b?.title === "Fixture"
                    : target === "plan"
                      ? b?.title === "Plan"
                      : isTurn(
                          b,
                          target === "card"
                            ? "card-message-"
                            : target === "held"
                              ? "stop-a-"
                              : `${target}-`,
                        );
      if (matched) {
        hits++;
        return { ...r, status: 503 };
      }
      return r;
    });
    expect(hits).toBeGreaterThan(0);
    expect(result.failures).toEqual([]);
  }, 20000);

for (const status of [400, 422, 503])
  it(`still refuses a wrong confirmation token with status ${status}`, async () => {
    let hits = 0;
    const result = await probe(async (_p, b, _m, go) => {
      const r = await go();
      if (b?.clientReplyId?.startsWith("wrong-token-")) {
        hits++;
        return { status, body: null };
      }
      return r;
    });
    expect(hits).toBeGreaterThan(0);
    expect(result.failures).toContain("plan run");
    expect(result.failures).toContain("plan refuse");
  }, 20000);

for (const n of [3, 4, 6])
  it(`keeps an unjudged negotiation without an agreement silent at ${n}`, async () => {
    let hits = 0;
    const result = await probe(async (p, _b, _m, go) => {
      const r = await go();
      return p === "/negotiate" && ++hits === n
        ? { status: 200, body: { protocol: "1.1", capabilities: [] } }
        : r;
    });
    expect(hits).toBeGreaterThanOrEqual(n);
    expect(result.failures).toEqual([]);
    expect(result.skipped).not.toContain(
      n === 6 ? "reply stop" : "agreement keeps its answer",
    );
  }, 20000);

it("fails the judged binding negotiation on a 503", async () => {
  let hits = 0;
  const result = await probe(async (p, _b, _m, go) => {
    const r = await go();
    return p === "/negotiate" && ++hits === 2
      ? { status: 503, body: r.body }
      : r;
  });
  expect(hits).toBeGreaterThanOrEqual(2);
  expect(result.failures).toContain("agreement binding");
}, 20000);

it("does not accept a refusal scenario that was already completed without running", async () => {
  let mode = "",
    confirmed = false,
    hits = 0,
    writes = 0;
  const result = await probe(async (p, b, m, go) => {
    if (b?.planScenario) {
      mode = b.planScenario;
      confirmed = false;
    }
    if (mode === "refuse" && m === "PATCH") writes++;
    const r = await go();
    if (
      mode === "refuse" &&
      b?.clientReplyId?.startsWith("confirm-a-") &&
      r.status === 200
    )
      confirmed = true;
    if (confirmed && m === "GET" && p === "/plans/plan-a") {
      hits++;
      record(r).state = "completed";
    }
    return r;
  });
  expect(hits).toBeGreaterThan(0);
  expect(writes).toBe(0);
  expect(result.failures).toContain("plan refuse");
}, 20000);

for (const shape of [null, [], 7, { applied: true }] as const)
  it(`keeps JSON card receipt compatibility for ${JSON.stringify(shape)}`, async () => {
    let hits = 0;
    const result = await probe(async (_p, b, _m, go) => {
      const r = await go();
      if (
        b?.clientReplyId?.startsWith("card-answer-a-") &&
        r.status >= 200 &&
        r.status < 300
      ) {
        hits++;
        r.body = shape;
      }
      return r;
    });
    expect(hits).toBe(2);
    expect(result.failures).toEqual([]);
  }, 20000);

it("rejects mixed card receipt bodies", async () => {
  let hits = 0;
  const result = await probe(async (_p, b, _m, go) => {
    const r = await go();
    if (
      b?.clientReplyId?.startsWith("card-answer-a-") &&
      r.status >= 200 &&
      r.status < 300
    )
      r.body = ++hits === 1 ? null : { applied: true };
    return r;
  });
  expect(hits).toBe(2);
  expect(result.failures).toContain("one answer per card");
}, 20000);

it("keeps a missing optional card answer", async () => {
  const result = await probe(async (_p, _b, m, go) => {
    const r = await go();
    if (m === "GET" && Array.isArray(view(r)?.messages))
      for (const b of view(r).messages.flatMap((x) => x.blocks))
        if (b.type === "card") Reflect.deleteProperty(b, "answer");
    return r;
  });
  expect(result.failures).toEqual([]);
}, 20000);

it("keeps distinct conversations separate in the receipt registry", async () => {
  const ids = new Map<string, Map<string, string>>();
  const result = await probe(async (p, b, m, go) => {
    const key = p.split("/")[2] ?? "";
    const idMap = ids.get(key) ?? new Map<string, string>();
    ids.set(key, idMap);
    if (b?.kind === "stop")
      b.messageId =
        [...idMap].find(([, mapped]) => mapped === b.messageId)?.[0] ??
        b.messageId;
    const r = await go();
    const id = (value: string) => {
      if (!idMap.has(value)) idMap.set(value, `m${idMap.size}`);
      return idMap.get(value)!;
    };
    if (
      b?.kind === "message" &&
      r.status >= 200 &&
      r.status < 300 &&
      typeof bodyId(r).id === "string"
    )
      bodyId(r).id = id(bodyId(r).id!);
    if (m === "GET" && Array.isArray(view(r)?.messages))
      for (const x of view(r).messages) x.id = id(x.id);
    return r;
  });
  expect(result.failures).toEqual([]);
}, 20000);

it("keeps known failures when a later form observation exceeds the run limit", async () => {
  let blocked = false,
    endRun = () => {};
  const schedule = globalThis.setTimeout;
  const timer = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation((callback, ms, ...args) => {
      if (ms === 100) {
        endRun = () => callback(...args);
        return schedule(() => {}, 0);
      }
      return schedule(callback, ms, ...args);
    });
  try {
    const result = await probe(
      async (p, b, m, go) => {
        const r = await go();
        if (b?.clientCreationId?.startsWith("form-create-a-") && bodyId(r))
          bodyId(r).id = "other-root";
        if (m === "GET" && p.startsWith("/conversations?subject=")) {
          blocked = true;
          endRun();
          await new Promise<void>(() => {});
        }
        return r;
      },
      { runTimeoutMs: 100 },
    );
    expect(blocked).toBe(true);
    expect(result.failures).toContain("run time limit");
    expect(result.failures.some((x) => x.startsWith("form"))).toBe(true);
  } finally {
    timer.mockRestore();
  }
}, 20000);

for (const target of [
  "card",
  "fill",
  "stop",
  "undo",
  "metadata",
  "list",
  "values",
] as const)
  it(`keeps the first readable bad ${target} verdict`, async () => {
    let active = false,
      hits = 0;
    const result = await probe(async (p, b, m, go) => {
      if (
        (target === "card" && b?.clientReplyId?.startsWith("card-answer-a-")) ||
        (target === "fill" && b?.kind === "form-fill") ||
        (target === "stop" &&
          b?.clientReplyId?.startsWith("stop-a-reply-2-")) ||
        (target === "undo" && p === "/plans/plan-a/stop") ||
        (target === "metadata" &&
          b?.clientCreationId?.startsWith("form-create-a-")) ||
        (target === "values" && b?.kind === "plan.values")
      )
        active = true;
      const r = await go();
      if (m !== "GET" || hits) return r;
      if (target === "list" && p.startsWith("/conversations?subject=")) {
        hits++;
        r.body = [];
      }
      if (target === "values" && active && p === "/plans/plan-a") {
        hits++;
        (record(r).plan as { stage: string }).stage = "draft";
      }
      if (target === "undo" && active && p === "/items/a") {
        hits++;
        r.body = { title: "After" };
      }
      if (active && Array.isArray(view(r)?.messages)) {
        if (target === "card") {
          for (const x of view(r).messages.flatMap((x) => x.blocks))
            if (x.type === "card") Reflect.deleteProperty(x, "answered");
        } else if (target === "fill")
          for (const x of view(r).messages)
            x.blocks = x.blocks.filter((x) => x.type !== "form.fill");
        else if (target === "stop") view(r).messages.at(-1)!.status = "writing";
        else if (target === "metadata") Reflect.deleteProperty(view(r), "mode");
        else return r;
        hits++;
      }
      return r;
    });
    const scenario = {
      card: "one answer per card",
      fill: "form values and validation replay",
      stop: "reply stop",
      undo: "plan run",
      metadata: "form mode survives refetch",
      list: "form subject filtering",
      values: "plan run",
    }[target];
    expect(hits).toBe(1);
    expect(result.failures).toContain(scenario);
  }, 20000);

for (const target of ["blocks", "drop"] as const)
  it(`does not wait for an older ${target} reply or an unidentified reply`, async () => {
    let active = false,
      hits = 0;
    const result = await probe(async (_p, b, m, go) => {
      const r = await go();
      if (isTurn(b, `${target}-a-`)) {
        active = true;
        if (r.body) bodyId(r).id = "not-stored";
      } else if (b?.kind === "message") active = false;
      if (active && m === "GET" && Array.isArray(view(r)?.messages)) {
        const c = view(r);
        hits++;
        c.messages = [];
        c.replyStatus = "expected";
      }
      return r;
    });
    expect(hits).toBe(1);
    expect(result.failures).toContain(
      target === "blocks" ? "blocks and fallback" : "drop then refetch",
    );
  }, 20000);

for (const status of [401, 408, 425, 429, 500, 503])
  it(`recovers a heartbeat after ${status} without dispatching twice`, async () => {
    let hits = 0,
      pending = false,
      beforeRenewalWrites = 0;
    const result = await probe(async (p, _b, m, go) => {
      if (p.endsWith("/heartbeat") && !hits++) {
        pending = true;
        return { status, body: null };
      }
      if (pending && p.endsWith("/heartbeat")) pending = false;
      if (pending && m === "PATCH") beforeRenewalWrites++;
      return go();
    });
    expect(hits).toBeGreaterThan(1);
    expect(beforeRenewalWrites).toBe(0);
    expect(result.failures).toEqual([]);
  }, 20000);

for (const status of [302, 400, 409, 422])
  it(`does not treat heartbeat ${status} as renewed`, async () => {
    let hits = 0;
    const result = await probe(async (p, _b, _m, go) =>
      p.endsWith("/heartbeat") ? (hits++, { status, body: null }) : go(),
    );
    expect(hits).toBeGreaterThan(0);
    expect(result.failures).toContain("plan run");
    expect(result.failures).toContain("plan refuse");
  }, 20000);

for (const type of [
  "draft",
  "awaiting-confirmation",
  "completed",
  "running-late",
] as const)
  it(`waits at the forward boundary for ${type} without restarting the runner`, async () => {
    let mode = "",
      confirmed = false,
      hits = 0,
      writes = 0;
    const result = await probe(async (p, b, m, go) => {
      if (b?.planScenario) {
        mode = b.planScenario;
        confirmed = false;
      }
      if (mode === "run" && confirmed && m === "PATCH") writes++;
      const r = await go();
      if (
        mode === "run" &&
        b?.clientReplyId?.startsWith("confirm-a-") &&
        r.status === 200
      )
        confirmed = true;
      if (mode === "run" && confirmed && p === "/plans/plan-a" && m === "GET") {
        hits++;
        if (type === "completed") record(r).state = "completed";
        else if (hits === 1) {
          if (type === "draft")
            (record(r).plan as { stage: string }).stage = "draft";
          else if (type === "awaiting-confirmation")
            record(r).state = "awaiting-confirmation";
        }
        if (
          type === "running-late" &&
          record(r).state === "completed" &&
          hits < 8
        )
          record(r).state = "running";
      }
      return r;
    });
    expect(hits).toBeGreaterThan(1);
    expect(result.failures).toEqual([]);
    if (type === "completed") expect(writes).toBe(0);
  }, 20000);

for (const shape of ["empty", "truncated"] as const)
  it(`keeps a received heartbeat status with ${shape} JSON`, async () => {
    let hits = 0;
    const fetcher = globalThis.fetch;
    const patched = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const r = await fetcher(input, init);
        if (String(input).endsWith("/heartbeat")) {
          hits++;
          await r.body?.cancel();
          return new Response(shape === "empty" ? "" : "{", { status: 200 });
        }
        return r;
      });
    try {
      const result = await probe(async (_p, _b, _m, go) => go());
      expect(hits).toBeGreaterThan(0);
      expect(result.failures).toEqual([]);
    } finally {
      patched.mockRestore();
    }
  }, 20000);

it("keeps object key order out of receipt identity", async () => {
  let hits = 0;
  const result = await probe(async (_p, b, _m, go) => {
    if (isTurn(b, "replay-a-") && ++hits === 2) {
      const pairs = Object.entries(b!);
      for (const k of Object.keys(b!)) Reflect.deleteProperty(b!, k);
      Object.assign(b!, Object.fromEntries(pairs.reverse()));
    }
    return go();
  });
  expect(hits).toBe(2);
  expect(result.failures).toEqual([]);
}, 20000);

it("leaves Stop and card receipt ids out of the message registry", async () => {
  let used = "",
    hits = 0;
  const result = await probe(async (_p, b, _m, go) => {
    const r = await go();
    if (b?.kind === "message" && r.status === 200 && bodyId(r).id)
      used = bodyId(r).id!;
    if ((b?.kind === "stop" || b?.kind === "action") && r.status === 200) {
      hits++;
      r.body = { id: used };
    }
    return r;
  });
  expect(hits).toBeGreaterThan(0);
  expect(result.failures).toEqual([]);
}, 20000);

it("keeps closed typed 503 failures single-shot", async () => {
  let hits = 0;
  const result = await probe(async (_p, b, _m, go) => {
    const r = await go();
    if (isTurn(b, "failure-")) {
      hits++;
      r.status = 503;
    }
    return r;
  });
  expect(hits).toBe(8);
  expect(result.failures).toEqual([]);
}, 20000);

it("retains the final held-text opportunity after the deadline", async () => {
  let active = false,
    hits = 0;
  const result = await probe(async (_p, b, m, go) => {
    if (isTurn(b, "stop-a-")) active = true;
    const r = await go();
    if (active && m === "GET" && Array.isArray(view(r)?.messages)) {
      if (++hits <= 100) view(r).messages.at(-1)!.content = "";
      else active = false;
    }
    return r;
  });
  expect(hits).toBe(101);
  expect(result.failures).toEqual([]);
}, 20000);

for (const target of ["blocks", "drop"] as const)
  it(`finds a new ${target} assistant id in the existing pre-send read`, async () => {
    let active = false,
      hits = 0;
    const result = await probe(async (_p, b, m, go) => {
      const r = await go();
      if (isTurn(b, `${target}-a-`)) {
        active = true;
        r.body = null;
      } else if (b?.kind === "message") active = false;
      if (active && m === "GET" && Array.isArray(view(r)?.messages)) {
        const c = view(r);
        for (const x of c.messages) delete x.clientMessageId;
        if (++hits === 1) {
          const x = c.messages.at(-1)!;
          x.status = "writing";
          x.content = "";
          x.blocks = [];
        }
      }
      return r;
    });
    expect(hits).toBeGreaterThanOrEqual(2);
    expect(result.failures).toEqual([]);
  }, 20000);

it("does not wait on a previously read assistant that is still writing", async () => {
  let active = false,
    hits = 0;
  const result = await probe(async (_p, b, m, go) => {
    const r = await go();
    if (isTurn(b, "drop-a-")) {
      active = true;
      r.body = null;
    } else if (b?.kind === "message") active = false;
    if (active && m === "GET" && Array.isArray(view(r)?.messages)) {
      hits++;
      const c = view(r);
      c.messages = c.messages.slice(0, -2);
      for (const x of c.messages)
        if (x.role === "assistant") {
          x.status = "writing";
          x.content = "";
        }
      c.replyStatus = "expected";
    }
    return r;
  });
  expect(hits).toBe(1);
  expect(result.failures).toContain("drop then refetch");
}, 20000);

for (const suffix of ["?unused=yes", "#unused"])
  it(`leaves custom adapter base metadata ${suffix} unused`, async () => {
    const host = await createFixtureServer({ testMode: true });
    try {
      const result = await runConformance({
        baseUrl: host.url + suffix,
        request: sameOriginRequest(host.url),
        stream: sameOriginStream(host.url),
        clientIdDeadlineMs: 80,
        clientIdPollMs: 2,
      });
      expect(result.failures).toEqual([]);
    } finally {
      await host.close();
    }
  }, 20000);

for (const status of [403, 503])
  for (const dirty of [false, true])
    it(`fails Undo renewal ${status} with an initially ${dirty ? "unclean" : "clean"} item`, async () => {
      let mode = "",
        undo = false,
        hits = 0,
        refused = false,
        writes = 0;
      const result = await probe(async (p, b, m, go) => {
        if (b?.planScenario) {
          mode = b.planScenario;
          undo = refused = false;
        }
        if (refused && m === "PATCH") writes++;
        if (mode === "run" && undo && p.endsWith("/heartbeat")) {
          hits++;
          refused = true;
          return { status, body: null };
        }
        const r = await go();
        if (mode === "run" && p === "/plans/plan-a/stop") undo = true;
        if (dirty && mode === "run" && !undo && p === "/items/a" && m === "GET")
          r.body = { ...(r.body as object), note: "After" };
        return r;
      });
      expect(hits).toBeGreaterThan(0);
      expect(writes).toBe(0);
      expect(result.failures).toContain("plan run: renewal-refused");
    }, 20000);

it("accepts an ordinary form policy refusal without a typed refused code", async () => {
  let hits = 0;
  const result = await probe(async (_p, b, _m, go) => {
    const r = await go();
    if (isTurn(b, "form-general-message-")) {
      hits++;
      r.body = { id: "policy", code: "closed" };
    }
    return r;
  });
  expect(hits).toBeGreaterThan(0);
  expect(result.failures).toEqual([]);
}, 20000);

for (const shape of ["stopped", "blank", "other"] as const)
  it(`rejects a readable legacy Stop view with ${shape}`, async () => {
    let negotiations = 0,
      legacy = false,
      hits = 0;
    const result = await probe(async (p, _b, m, go) => {
      const r = await go();
      if (p === "/negotiate" && ++negotiations === 6) legacy = true;
      if (legacy && m === "GET" && Array.isArray(view(r)?.messages)) {
        hits++;
        const x = view(r).messages.at(-1)!;
        if (shape === "stopped") x.status = "stopped";
        else x.content = shape === "blank" ? "" : "Another version";
      }
      return r;
    });
    expect(hits).toBe(1);
    expect(result.failures).toContain("reply stop");
  }, 20000);

it("keeps null positive Stop receipts when the stopped text and views are correct", async () => {
  let hits = 0;
  const result = await probe(async (_p, b, _m, go) => {
    const r = await go();
    if (
      b?.kind === "stop" &&
      b.clientReplyId?.startsWith("stop-a-reply") &&
      r.status >= 200 &&
      r.status < 300
    ) {
      hits++;
      r.body = null;
    }
    return r;
  });
  expect(hits).toBe(3);
  expect(result.failures).toEqual([]);
}, 20000);

it("still fails an unavailable root creation instead of skipping its checks", async () => {
  let hits = 0;
  const result = await probe(async (_p, b, _m, go) => {
    if (b?.clientCreationId?.startsWith("form-create-a-")) {
      hits++;
      throw new Error("No creation answer");
    }
    return go();
  });
  expect(hits).toBeGreaterThan(0);
  expect(result.failures).toContain("form create");
  expect(result.skipped).not.toContain("form create");
}, 20000);

for (const target of ["heartbeat", "item", "card"] as const)
  it(`does not validate an unrelated ${target} messages property as conversation messages`, async () => {
    let hits = 0;
    const result = await probe(async (p, b, m, go) => {
      const r = await go();
      if (
        (target === "heartbeat" && p.endsWith("/heartbeat")) ||
        (target === "item" && p === "/items/a" && m === "GET") ||
        (target === "card" &&
          b?.clientReplyId?.startsWith("card-answer-a-") &&
          r.status === 200)
      ) {
        hits++;
        r.body = {
          ...(r.body as object),
          messages: ["Not a conversation message"],
        };
      }
      return r;
    });
    expect(hits).toBeGreaterThan(0);
    expect(result.failures).toEqual([]);
  }, 20000);

for (const [planId, selectedMode] of [
  ["undo-a", "run"],
  ["plan-a", "run"],
  ["plan-a", "refuse"],
] as const)
  for (const fault of [404, 500, "missing plan"] as const)
    it(`fails ${selectedMode} when ${planId} stays unreadable with ${fault}`, async () => {
      let mode = "",
        active = false,
        reads = 0,
        items = 0;
      const result = await probe(async (p, b, m, go) => {
        if (b?.planScenario) {
          mode = b.planScenario;
          active = false;
        }
        const r = await go();
        if (
          mode === selectedMode &&
          (planId === "undo-a"
            ? p === "/plans/plan-a/stop"
            : b?.clientReplyId?.startsWith("confirm-a-"))
        )
          active = true;
        if (active && m === "GET" && p === `/plans/${planId}`) {
          reads++;
          return fault === "missing plan"
            ? { status: 200, body: { state: "running" } }
            : { status: fault, body: null };
        }
        if (active && m === "GET" && p === "/items/a") {
          items++;
          return { status: 503, body: null };
        }
        return r;
      });
      expect(reads).toBeGreaterThan(0);
      expect(result.failures).toContain(`plan ${selectedMode}`);
      expect(result.failures).toContain(
        `plan ${selectedMode}: unreadable plan record`,
      );
      expect(items).toBe(0);
    }, 20000);

it("recovers an unreadable Undo plan before allowing an unavailable item check", async () => {
  let undo = false,
    reads = 0,
    items = 0;
  const result = await probe(async (p, b, m, go) => {
    if (b?.planScenario) undo = false;
    const r = await go();
    if (p === "/plans/plan-a/stop") undo = true;
    if (undo && p === "/plans/undo-a" && m === "GET" && ++reads === 1)
      return { status: 500, body: null };
    if (undo && p === "/items/a" && m === "GET") {
      items++;
      return { status: 503, body: null };
    }
    return r;
  });
  expect(reads).toBeGreaterThan(1);
  expect(items).toBeGreaterThan(0);
  expect(result.failures).toEqual([]);
  expect(result.skipped).toContain("plan undo item");
}, 20000);

for (const refusal of ["step", "renewal"] as const)
  it(`retains the failed Undo ${refusal} interruption exactly once`, async () => {
    let undo = false,
      hits = 0;
    const result = await probe(async (p, b, m, go) => {
      if (b?.planScenario) undo = false;
      if (
        undo &&
        (refusal === "step"
          ? p === "/items/a" && m === "PATCH"
          : p === "/plans/undo-a/heartbeat")
      ) {
        hits++;
        return { status: 403, body: null };
      }
      const r = await go();
      if (p === "/plans/plan-a/stop") undo = true;
      return r;
    });
    expect(hits).toBeGreaterThan(0);
    expect(result.failures).toContain("plan run");
    expect(
      result.failures.filter(
        (name) =>
          name ===
          `plan run: ${refusal === "step" ? "step-failed" : "renewal-refused"}`,
      ),
    ).toHaveLength(1);
  }, 20000);

it("does not report an expected refusal interruption as a failure cause", async () => {
  let mode = "",
    refused = false,
    hits = 0;
  const result = await probe(async (p, b, m, go) => {
    if (b?.planScenario) {
      mode = b.planScenario;
      refused = false;
    }
    const r = await go();
    if (mode === "refuse" && p === "/items/a" && m === "PATCH") {
      refused = true;
      hits++;
    }
    if (refused && p === "/items/a" && m === "GET") r.body = { note: "After" };
    return r;
  });
  expect(hits).toBeGreaterThan(0);
  expect(result.failures).toEqual(["plan refuse"]);
}, 20000);

for (const [target, names] of [
  ["blocks", ["blocks and fallback"]],
  ["drop", ["drop then refetch"]],
  ["client-id", ["client message ids"]],
  ["card", ["one answer per card"]],
  ["held", ["reply stop"]],
  ["values", ["plan run", "plan refuse"]],
  ["second-subject", ["form subject filtering"]],
] as const)
  for (const fault of [
    "executed-no-answer",
    "not-executed",
    "503",
    "empty",
  ] as const)
    it(`judges persistent ${fault} for ${target} by whether a send answered`, async () => {
      let hits = 0;
      const result = await probe(async (_path, body, _method, go) => {
        const selected =
          target === "values"
            ? body?.kind === "plan.values"
            : target === "second-subject"
              ? body?.clientCreationId?.startsWith("form-create-b-")
              : isTurn(
                  body,
                  target === "card"
                    ? "card-message-"
                    : target === "held"
                      ? "stop-a-"
                      : `${target}-`,
                );
        if (!selected) return go();
        hits++;
        if (fault !== "not-executed") await go();
        if (fault === "not-executed" || fault === "executed-no-answer")
          throw new Error("Connection closed");
        return { status: fault === "503" ? 503 : 200, body: null };
      });
      expect(hits).toBeGreaterThan(0);
      const unanswered =
        fault === "not-executed" || fault === "executed-no-answer";
      expect(result.failures).toEqual(unanswered ? [...names] : []);
      for (const name of names) {
        expect(result.failures.filter((value) => value === name)).toHaveLength(
          unanswered ? 1 : 0,
        );
        expect(result.skipped?.includes(name) ?? false).toBe(
          target === "second-subject" && fault === "503",
        );
      }
    });

for (const target of ["attachment-only", "general-message"] as const)
  it(`detects duplicated stored ${target} messages after an unavailable answer`, async () => {
    let injected = false;
    let original = "";
    let copies = 0;
    const result = await probe(
      async (_path, body, method, go) => {
        if (!injected && body?.clientMessageId?.startsWith(target + "-")) {
          injected = true;
          original = body.clientMessageId;
          body.clientMessageId = "forgotten-" + original;
          await go();
          body.clientMessageId = original;
          return { status: 503, body: null };
        }
        const response = await go();
        const messages = view(response)?.messages;
        if (method === "GET" && Array.isArray(messages)) {
          for (const message of messages)
            if (message.clientMessageId === "forgotten-" + original)
              message.clientMessageId = original;
          copies = Math.max(
            copies,
            messages.filter((message) => message.clientMessageId === original)
              .length,
          );
        }
        return response;
      },
      { attachment: true },
    );
    expect(injected).toBe(true);
    expect(result.failures).toEqual([
      target === "attachment-only"
        ? "attachment-only message"
        : "form refuses general replies",
    ]);
    expect(copies).toBe(2);
  });

it("does not let a later read replace a stored list with a null message", async () => {
  let conversation = "";
  let shaped = 0;
  const result = await probe(async (path, body, method, go) => {
    if (isTurn(body, "general-message-"))
      conversation = path.replace(/\/messages$/, "");
    const response = await go();
    if (method === "GET" && path === conversation && shaped++ === 0)
      (view(response).messages as unknown[]).push(null);
    return response;
  });
  expect(shaped).toBeGreaterThan(0);
  expect(result.failures).toContain("form refuses general replies");
});

for (const shape of [
  "no returned client id",
  "one late read",
  "a second copy without an id",
] as const)
  it(`counts the stored general message with ${shape}`, async () => {
    let sent: Envelope | undefined;
    let conversation = "";
    let shaped = 0;
    const result = await probe(async (path, body, method, go) => {
      if (!sent && isTurn(body, "general-message-")) {
        sent = structuredClone(body);
        conversation = path.replace(/\/messages$/, "");
        if (shape === "a second copy without an id") {
          body!.clientMessageId = "forgotten-" + sent!.clientMessageId;
          await go();
          body!.clientMessageId = sent!.clientMessageId;
          return { status: 503, body: null };
        }
        return go();
      }
      const response = await go();
      if (!sent || method !== "GET" || path !== conversation) return response;
      const messages = view(response).messages;
      if (shape === "one late read") {
        if (shaped++ === 0) view(response).messages = [];
        return response;
      }
      for (const message of messages)
        if (
          shape === "no returned client id" ||
          message.clientMessageId?.startsWith("forgotten-")
        ) {
          shaped++;
          delete message.clientMessageId;
        }
      return response;
    });
    expect(shaped).toBeGreaterThan(0);
    expect(result.failures).toEqual(
      shape === "a second copy without an id"
        ? ["form refuses general replies"]
        : [],
    );
  });
