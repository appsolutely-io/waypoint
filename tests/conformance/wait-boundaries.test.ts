import { expect, it, vi } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import {
  runConformance,
  type HttpRequest,
  type HttpResult,
} from "../../src/conformance/index";
import {
  sameOriginRequest,
  sameOriginStream,
} from "../../src/conformance/http";
import type { Conversation, PlanRecord } from "../../src/protocol/generated";

type Sent = {
  kind?: string;
  planScenario?: string;
  clientMessageId?: string;
  clientReplyId?: string;
  request?: { fields?: { tier?: string }[] };
};
type Around = (
  path: string,
  sent: Sent | undefined,
  method: string,
  go: () => Promise<HttpResult>,
) => Promise<HttpResult>;
async function probe(around: Around, deadline = 80, poll = 2) {
  const host = await createFixtureServer({ testMode: true });
  const real = sameOriginRequest(host.url);
  const request: HttpRequest = (path, init, options) =>
    around(
      path,
      init?.body ? (JSON.parse(init.body) as Sent) : undefined,
      init?.method ?? "GET",
      () => real(path, init, options),
    );
  try {
    return await runConformance({
      baseUrl: host.url,
      request,
      stream: sameOriginStream(host.url),
      clientIdDeadlineMs: deadline,
      clientIdPollMs: poll,
      runTimeoutMs: 30000,
    });
  } finally {
    await host.close();
  }
}
const conversation = (r: HttpResult) => r.body as Conversation;
const record = (r: HttpResult) => r.body as PlanRecord;

for (const target of ["run", "refuse", "undo"] as const)
  for (const status of [404, 500])
    for (const item of ["unavailable", "changed"] as const)
      it(`rejects ${target} awaiting then ${status} with ${item} item`, async () => {
        let mode = "",
          active = false,
          reads = 0;
        const result = await probe(async (p, b, m, go) => {
          if (b?.planScenario) {
            mode = b.planScenario;
            active = false;
          }
          const r = await go();
          if (
            target === "undo"
              ? p === "/plans/plan-a/stop" && mode === "run"
              : b?.clientReplyId?.startsWith("confirm-a-") &&
                mode === target &&
                r.status === 200
          )
            active = true;
          if (
            active &&
            p === (target === "undo" ? "/plans/undo-a" : "/plans/plan-a") &&
            m === "GET"
          ) {
            if (++reads === 1) record(r).state = "awaiting-confirmation";
            else return { status, body: null };
          }
          if (active && p === "/items/a" && m === "GET")
            return item === "unavailable"
              ? { status: 404, body: null }
              : { status: 200, body: { title: "After" } };
          return r;
        });
        expect(reads).toBeGreaterThan(1);
        expect(result.failures).toContain(
          `plan ${target === "refuse" ? "refuse" : "run"}: unreadable plan record`,
        );
      }, 20000);

for (const target of ["run", "refuse", "undo"] as const)
  for (const recovery of ["running", "awaiting"] as const)
    it(`keeps ${target} awaiting control ${recovery}`, async () => {
      let mode = "",
        active = false,
        reads = 0;
      const result = await probe(
        async (p, b, m, go) => {
          if (b?.planScenario) {
            mode = b.planScenario;
            active = false;
          }
          const r = await go();
          if (
            target === "undo"
              ? p === "/plans/plan-a/stop" && mode === "run"
              : b?.clientReplyId?.startsWith("confirm-a-") &&
                mode === target &&
                r.status === 200
          )
            active = true;
          if (
            active &&
            p === (target === "undo" ? "/plans/undo-a" : "/plans/plan-a") &&
            m === "GET"
          ) {
            reads++;
            if (recovery === "awaiting" || reads === 1)
              record(r).state = "awaiting-confirmation";
            else if (reads === 2) return { status: 500, body: null };
          }
          if (
            target === "undo" &&
            recovery === "awaiting" &&
            active &&
            p === "/items/a"
          )
            return { status: 200, body: { title: "Before" } };
          return r;
        },
        recovery === "running" ? 1000 : 80,
      );
      expect(reads).toBeGreaterThan(1);
      if (recovery === "running" || target === "undo")
        expect(result.failures).toEqual([]);
      else {
        expect(result.failures).toContain(`plan ${target}`);
        expect(result.failures).not.toContain(
          `plan ${target}: unreadable plan record`,
        );
      }
    }, 20000);

for (const target of ["form", "stop"] as const)
  for (const fault of ["once", "extended"] as const)
    it(`uses one observation bound for ${target} refusal ${fault}`, async () => {
      let start = 0,
        hits = 0,
        elapsed = 0,
        readPath = "";
      let restoreClock: (() => void) | undefined;
      const deadline = 80;
      const result = await probe(async (p, b, m, go) => {
        if (start && p !== readPath && hits > 0) {
          restoreClock?.();
          restoreClock = undefined;
          start = 0;
        }
        if (start && m === "GET" && p === readPath) {
          elapsed += deadline / 4;
          if (fault === "once" ? hits === 0 : elapsed < deadline * 1.5) {
            hits++;
            return { status: 503, body: null };
          }
        }
        const r = await go();
        if (
          target === "form"
            ? b?.kind === "form-fill" &&
              b.request?.fields?.some((f) => f.tier === "sensitive")
            : b?.clientReplyId?.startsWith("stop-a-other-version")
        ) {
          start = Date.now();
          readPath = p.replace(/\/replies$/, "");
          if (fault === "extended") {
            const clock = vi
              .spyOn(Date, "now")
              .mockImplementation(() => start + elapsed);
            restoreClock = () => clock.mockRestore();
          }
        }
        return r;
      }, deadline).finally(() => restoreClock?.());
      expect(hits).toBeGreaterThan(0);
      const check =
        target === "form" ? "form rejects non-low input" : "reply stop";
      if (fault === "extended") expect(result.failures).toContain(check);
      else expect(result.failures).toEqual([]);
    }, 20000);

for (const shape of ["blocks", "messages"] as const)
  it(`decides the first readable turn with missing ${shape}`, async () => {
    let active = false,
      hits = 0;
    const result = await probe(async (_p, b, m, go) => {
      if (b?.clientMessageId?.startsWith("blocks-a-")) active = true;
      else if (b?.kind === "message") active = false;
      const r = await go();
      if (
        active &&
        m === "GET" &&
        Array.isArray(conversation(r)?.messages) &&
        ++hits === 1
      ) {
        if (shape === "messages")
          delete (r.body as Partial<Conversation>).messages;
        else
          for (const message of conversation(r).messages)
            delete (message as Partial<Conversation["messages"][number]>)
              .blocks;
      }
      return r;
    });
    expect(hits).toBeGreaterThan(0);
    if (shape === "blocks")
      expect(result.failures).toContain("blocks and fallback");
    else expect(result.failures).toEqual([]);
  }, 20000);

it("retains a refused renewal cause in the refusal scenario", async () => {
  let mode = "",
    hits = 0;
  const result = await probe(async (p, b, _m, go) => {
    if (b?.planScenario) mode = b.planScenario;
    if (mode === "refuse" && p.endsWith("/heartbeat")) {
      hits++;
      return { status: 403, body: null };
    }
    return go();
  });
  expect(hits).toBeGreaterThan(0);
  expect(
    result.failures.filter((x) => x === "plan refuse: renewal-refused"),
  ).toHaveLength(1);
}, 20000);

it("keeps held-text time after the hundredth reread", async () => {
  let active = false,
    reads = 0,
    start = 0,
    arrived = 0;
  const deadline = 2000;
  const result = await probe(
    async (_p, b, m, go) => {
      if (b?.clientMessageId?.startsWith("stop-a-")) {
        active = true;
        start = Date.now();
      }
      if (b?.kind === "stop") active = false;
      const r = await go();
      if (active && m === "GET" && Array.isArray(conversation(r)?.messages)) {
        reads++;
        if (reads < 110) conversation(r).messages.at(-1)!.content = "";
        else if (!arrived) arrived = Date.now() - start;
      }
      return r;
    },
    deadline,
    1,
  );
  expect(reads).toBeGreaterThan(101);
  expect(arrived).toBeGreaterThan(0);
  expect(arrived).toBeLessThan(deadline);
  expect(result.failures).toEqual([]);
}, 20000);

it("settles an undefined custom adapter result without an unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const result = await runConformance({
      baseUrl: "http://example.test",
      request: (() => Promise.resolve(undefined)) as unknown as HttpRequest,
      requestTimeoutMs: 30,
    });
    expect(result.failures).not.toContain("request time limit");
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

it("names undefined card receipt coverage from a custom adapter", async () => {
  let hits = 0;
  const result = await probe(async (_p, b, _m, go) => {
    const r = await go();
    if (
      b?.clientReplyId?.startsWith("card-answer-a-") &&
      r.status >= 200 &&
      r.status < 300
    ) {
      hits++;
      return { ...r, body: undefined };
    }
    return r;
  });
  expect(hits).toBe(2);
  expect(result.failures).toEqual([]);
  expect(
    result.skipped?.filter((x) => x === "one answer per card"),
  ).toHaveLength(1);
}, 20000);

it("rejects a readable subject list with a missing conversation id", async () => {
  let active = false,
    hits = 0;
  const result = await probe(async (p, b, _m, go) => {
    if (b?.clientReplyId?.startsWith("form-fill-child-")) active = true;
    const r = await go();
    if (active && p.startsWith("/conversations?subject=") && ++hits === 1)
      r.body = [{}];
    return r;
  });
  expect(hits).toBeGreaterThan(0);
  expect(result.failures).toContain("form rejects wrong-subject child");
}, 20000);
