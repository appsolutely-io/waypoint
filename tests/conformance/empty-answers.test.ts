import { FAST, useFastConformance } from "../support/conformance";
import { expect, it } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import {
  runConformance,
  type HttpInit,
  type HttpRequest,
} from "../../src/conformance/index";
import { runFormFillConformance } from "../../src/conformance/form-fill";
import { sameOriginRequest } from "../../src/conformance/http";
import { runPlanConformance } from "../../src/conformance/plans";

// One request kind per endpoint and, where bodies differ, per purpose.
function kindOf(path: string, init?: HttpInit): string {
  const sent = init?.body ? JSON.parse(init.body) : undefined;
  const route = path
    .replace(/\?.*/, (query) => (query.includes("subject") ? "?subject" : ""))
    .replace(/^(\/conversations|\/plans)\/[^/?]+/, "$1/:id");
  const purpose = sent?.parentConversationId
    ? "child"
    : String(sent?.clientReplyId).startsWith("binding-reply")
      ? "stop under a refused agreement"
      : init?.method === "PATCH"
        ? undefined
        : (sent?.title ?? sent?.kind);
  return [init?.method ?? "GET", route, purpose].filter(Boolean).join(" ");
}

const FAILS = {
  "POST /__conformance/session": ["test authentication unavailable"],
  "POST /negotiate": ["negotiation"],
  "POST /conversations Compatibility": ["unbound 1.0 compatibility"],
  "POST /conversations Fixture": ["conversation creation"],
  "POST /conversations Form fixture": ["form creation replay"],
  "POST /conversations child": ["form child inherits mode and values"],
  "POST /conversations Ordinary fixture": ["form refuses general replies"],
  "POST /conversations Plan": ["plan run", "plan refuse"],
  "GET /conversations?subject": ["form subject filtering"],
  "GET /conversations/:id": ["optimistic replay"],
  "GET /conversations/:id/stream": ["agreement bound stream"],
  "POST /conversations/:id/messages message": ["optimistic replay"],
  "POST /conversations/:id/replies form-fill": [
    "form values and validation replay",
  ],
  "POST /conversations/:id/replies action": ["one answer per card"],
  "POST /conversations/:id/replies stop under a refused agreement": [
    "agreement bound replies",
  ],
  "GET /plans/:id": ["plan run", "plan refuse"],
  "GET /items/a": ["plan run", "plan refuse"],
} as const;
const FINE = {
  "POST /__conformance/script": "the effects are read, not the answer",
  "POST /conversations/:id/replies stop": "the reply is read afterwards",
  "POST /conversations/:id/replies plan.values": "the plan is read afterwards",
  "POST /conversations/:id/replies confirm": "the status decides",
  "PATCH /items/a": "the plan is read afterwards",
  "POST /plans/:id/heartbeat": "the plan is read afterwards",
  "POST /plans/:id/stop": "the plan is read afterwards",
} as const;

const runs = {
  "the whole run": (
    request: HttpRequest,
    baseUrl: string,
    timing: {
      clientIdDeadlineMs: number;
      clientIdPollMs: number;
    } = FAST,
  ) => runConformance({ ...timing, baseUrl, request }),
  "the form suite": (request: HttpRequest) => runFormFillConformance(request),
  "the plan suite": (request: HttpRequest) => runPlanConformance(request),
};

async function runWithout(
  run: keyof typeof runs,
  emptied?: string,
): Promise<{ failures: string[]; kinds: Set<string> }> {
  const host = await createFixtureServer({ testMode: true });
  const send = sameOriginRequest(host.url);
  const kinds = new Set<string>();
  try {
    const { failures } = await runs[run](
      async (path, init, options) => {
        const kind = kindOf(path, init);
        kinds.add(kind);
        const answer = await send(path, init, options);
        return kind === emptied
          ? { status: answer.status, body: null }
          : answer;
      },
      host.url,
      emptied === "GET /conversations/:id"
        ? { clientIdDeadlineMs: 100, clientIdPollMs: 1 }
        : FAST,
    );
    return { failures, kinds };
  } finally {
    await host.close();
  }
}

it("lists every request kind the suites send", async () => {
  const { failures, kinds } = await runWithout("the whole run");
  expect(failures).toEqual([]);
  expect([...kinds].sort()).toEqual(
    [...Object.keys(FAILS), ...Object.keys(FINE)].sort(),
  );
}, 20000);

for (const [kind, names] of Object.entries(FAILS))
  it(`names a failure when ${kind} is answered without a body`, async () => {
    const { failures } = await runWithout("the whole run", kind);
    expect(failures).toEqual(expect.arrayContaining([...names]));
  }, 20000);

for (const [kind, reason] of Object.entries(FINE))
  it(`accepts ${kind} without a body: ${reason}`, async () => {
    const { failures } = await runWithout("the whole run", kind);
    expect(failures).toEqual([]);
  }, 20000);

for (const run of ["the form suite", "the plan suite"] as const)
  it(`resolves ${run} when any one answer has no body`, async () => {
    const { failures, kinds } = await runWithout(run);
    expect(failures).toEqual([]);
    for (const kind of kinds) {
      const result = await runWithout(run, kind);
      if (
        kind in FINE ||
        (run === "the form suite" &&
          kind === "POST /conversations/:id/messages message")
      )
        expect(result.failures, kind).toEqual([]);
      else expect(result.failures, kind).not.toEqual([]);
    }
  }, 60000);

for (const [after, skip] of [
  ["PATCH", "plan refuse item"],
  ["stop", "plan undo item"],
] as const)
  it(`reports ${skip} as skipped when later item reads have no body`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const send = sameOriginRequest(host.url);
    let mode: unknown;
    let empty = false;
    try {
      const result = await runPlanConformance(async (path, init, options) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (sent?.planScenario) {
          mode = sent.planScenario;
          empty = false;
        }
        const answer = await send(path, init, options);
        if (
          after === "PATCH"
            ? mode === "refuse" && init?.method === "PATCH"
            : path.endsWith("/stop")
        )
          empty = true;
        return empty && path === "/items/a" && init?.method !== "PATCH"
          ? { status: answer.status, body: null }
          : answer;
      });
      expect(result.failures).toEqual([]);
      expect(result.skipped).toEqual([skip]);
    } finally {
      await host.close();
    }
  });

useFastConformance();
