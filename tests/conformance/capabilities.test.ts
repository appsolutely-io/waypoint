import { FAST } from "../support/conformance";
import { expect, it } from "vitest";
import {
  createFixtureServer,
  type FixtureFault,
} from "../../fixtures/server/index";
import {
  runConformance,
  type ConformanceConfig,
  type ConformanceStream,
  type HttpInit,
  type HttpResult,
} from "../../src/conformance/index";
import { sameOriginStream } from "../../src/conformance/http";
import { isClientIdCheckContent } from "../../src/conformance/scenarios";

type Selection = {
  profile?: ConformanceConfig["profile"];
  plans?: boolean;
  protocol?: string;
  form?: boolean;
  malformed?: unknown;
  brokenPlans?: boolean;
  unsolicitedPlans?: boolean;
  fault?: FixtureFault;
  clientIdDeadlineMs?: number;
  clientIdPollMs?: number;
  // Leaves out the stored file reference the attachment-only check posts.
  noAttachmentReference?: boolean;
  // Takes the place of the fixture's stream.
  stream?: ConformanceStream;
  // Stands between the runner and the fixture; `inner` makes the request.
  wrap?: (
    path: string,
    init: HttpInit | undefined,
    inner: () => Promise<HttpResult>,
  ) => Promise<HttpResult>;
};
async function run(options: Selection = {}) {
  const host = await createFixtureServer({
    testMode: true,
    ...(options.fault && { fault: options.fault }),
  });
  const offers: string[][] = [];
  const planRequests: string[] = [];
  const formRequests: string[] = [];
  const streams: string[] = [];
  try {
    const config = {
      baseUrl: host.url,
      ...(options.profile && { profile: options.profile }),
      ...(options.clientIdDeadlineMs !== undefined && {
        clientIdDeadlineMs: options.clientIdDeadlineMs,
      }),
      ...(options.clientIdPollMs !== undefined && {
        clientIdPollMs: options.clientIdPollMs,
      }),
      ...(!options.noAttachmentReference && {
        attachmentReference: () => ({
          id: "fixture-file",
          name: "report.txt",
          mediaType: "text/plain",
          size: 5,
        }),
      }),
      request: async (path: string, init?: HttpInit) =>
        options.wrap
          ? options.wrap(path, init, () => send(path, init))
          : send(path, init),
      stream: (path: string, init: Parameters<ConformanceStream>[1]) => {
        streams.push(path);
        return (options.stream ?? sameOriginStream(host.url))(path, init);
      },
    };
    const result = await runConformance({ ...FAST, ...config });
    return { result, offers, planRequests, formRequests, streams };
  } finally {
    await host.close();
  }
  async function send(path: string, init: HttpInit | undefined) {
    {
      const body = init?.body
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
      if (
        path.startsWith("/plans/") ||
        (path === "/__conformance/script" && body?.planScenario)
      ) {
        planRequests.push(path);
        if (options.brokenPlans) return { status: 500, body: {} };
      }
      if (path === "/conversations" && body?.mode === "form-fill")
        formRequests.push(path);
      if (path === "/negotiate")
        offers.push(
          (body?.offer as { capabilities?: string[] } | undefined)
            ?.capabilities ?? [],
        );
      const response = await fetch(host.url + path, init);
      const value: HttpResult = {
        status: response.status,
        body: await response.json(),
      };
      if (path !== "/negotiate") return value;
      if (options.malformed !== undefined)
        return { status: 200, body: options.malformed };
      const peer = value.body as { protocol: string; capabilities: string[] };
      if (options.protocol) peer.protocol = options.protocol;
      if (options.plans === false)
        peer.capabilities = peer.capabilities.filter(
          (capability) => capability !== "plans",
        );
      if (options.form === false)
        peer.capabilities = peer.capabilities.filter(
          (capability) => capability !== "form-fill",
        );
      if (options.unsolicitedPlans && !peer.capabilities.includes("plans"))
        peer.capabilities.push("plans");
      return value;
    }
  }
}
it("a host without plans passes without any plan endpoint request", async () => {
  const h = await run({ plans: false });
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.planRequests).toEqual([]);
  expect(h.result.scenarios).not.toContain("plan run");
  expect(h.result.skipped).toEqual(
    expect.arrayContaining(["plan run", "plan refuse"]),
  );
});
it("offered and negotiated plans run and detect a broken plan host", async () => {
  const h = await run({ brokenPlans: true });
  expect(h.offers[0]).toContain("plans");
  expect(h.planRequests.length).toBeGreaterThan(0);
  expect(h.result.passed).toBe(false);
  expect(h.result.failures).toContain("plan run");
});
it("admin-host offers the implemented plan scenarios", async () => {
  const h = await run({ profile: "admin-host" });
  expect(h.offers[0]).toContain("plans");
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.result.scenarios).toContain("plan run");
});
it("app-host omits plan scenarios and reports their skipped names", async () => {
  const h = await run({ profile: "app-host" });
  expect(
    h.offers.every(
      (offer) =>
        !offer.some((capability) =>
          [
            "plans",
            "plan-recovery",
            "plan-leave",
            "plan-keep",
            "step-up",
            "scheduled",
          ].includes(capability),
        ),
    ),
  ).toBe(true);
  expect(h.planRequests).toEqual([]);
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.result.skipped).toEqual(
    expect.arrayContaining(["plan run", "plan refuse"]),
  );
});
it("unsolicited plans not offered by the profile are skipped", async () => {
  const h = await run({ profile: "app-host", unsolicitedPlans: true });
  expect(h.planRequests).toEqual([]);
  expect(h.result.skipped).toEqual(
    expect.arrayContaining(["plan run", "plan refuse"]),
  );
});
it.each([
  null,
  {},
  { protocol: "1.0", capabilities: [5] },
  { protocol: "9.0", capabilities: ["plans"] },
])(
  "malformed negotiation fails without plan writes (%j)",
  async (malformed) => {
    const h = await run({ malformed });
    expect(h.result.passed).toBe(false);
    expect(h.result.failures).toContain("negotiation");
    expect(h.planRequests).toEqual([]);
    expect(h.formRequests).toEqual([]);
  },
);
it.each([{ form: false }, { protocol: "1.0" }])(
  "form-fill scenarios require their negotiated capability and protocol (%j)",
  async (options) => {
    const h = await run({ ...options, plans: false });
    expect(h.formRequests).toEqual([]);
    expect(h.result.scenarios).not.toContain("form creation replay");
    expect(h.result.skipped).toContain("form creation replay");
  },
);
it("legacy default fixture runs all its existing scenarios", async () => {
  const h = await run();
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.result.scenarios).toEqual(
    expect.arrayContaining([
      "negotiation",
      "optimistic replay",
      "form creation replay",
      "reply stop",
      "client message ids",
      "plan run",
      "plan refuse",
    ]),
  );
  expect(h.result.skipped).toEqual([]);
});
const CLIENT_ID_SCENARIO = "client message ids";
const isCheckPost = (path: string, init: HttpInit | undefined) =>
  path.endsWith("/messages") &&
  init?.method === "POST" &&
  isClientIdCheckContent(
    (JSON.parse(init.body ?? "{}") as { content?: unknown }).content,
  );
const isRead = (path: string, init: HttpInit | undefined) =>
  /^\/conversations\/[^/]+$/.test(path) && (init?.method ?? "GET") === "GET";
// Counts the conversation reads the runner makes after the check's post.
function readsAfterPost(
  answer?: (
    read: number,
    inner: () => Promise<HttpResult>,
  ) => Promise<HttpResult>,
) {
  let posted = false;
  let reads = 0;
  return {
    reads: () => reads,
    wrap: async (
      path: string,
      init: HttpInit | undefined,
      inner: () => Promise<HttpResult>,
    ) => {
      if (isCheckPost(path, init)) posted = true;
      else if (posted && isRead(path, init)) {
        reads++;
        if (answer) return answer(reads, inner);
      }
      return inner();
    },
  };
}
it("a host with client-message-ids passes the client id check", async () => {
  const h = await run(FAST);
  expect(h.offers[0]).toContain("client-message-ids");
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.result.scenarios).toContain(CLIENT_ID_SCENARIO);
  // The drop check opens the stream once, and the client id check once.
  expect(h.streams).toHaveLength(2);
});
it("a host without client-message-ids skips the client id check and passes", async () => {
  const counter = readsAfterPost();
  const h = await run({
    ...FAST,
    fault: "no-client-message-ids",
    wrap: counter.wrap,
  });
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.result.scenarios).not.toContain(CLIENT_ID_SCENARIO);
  expect(h.result.skipped).toContain(CLIENT_ID_SCENARIO);
  expect(counter.reads()).toBe(0);
  // Only the drop check opens the stream.
  expect(h.streams).toHaveLength(1);
});
it.each<[FixtureFault, boolean, number?]>([
  ["store-late", true],
  ["no-client-id-read", false],
  ["no-client-id-start", false],
  ["no-store", false],
  ["reads-fail-after-post", false, 1],
  ["reads-without-messages-after-post", false, 1],
])(
  "the client id check with %s passes: %s",
  async (fault, passes, poll = FAST.clientIdPollMs) => {
    const h = await run({ ...FAST, fault, clientIdPollMs: poll });
    expect(h.result.scenarios).toContain(CLIENT_ID_SCENARIO);
    expect(h.result.failures.includes(CLIENT_ID_SCENARIO)).toBe(!passes);
    expect(h.result.passed).toBe(passes);
  },
);
it("a stream that never answers counts as unopened, and the reads alone pass", async () => {
  const h = await run({ ...FAST, stream: () => new Promise(() => {}) });
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.streams).toHaveLength(2);
});
it("a read answered 429 counts as not yet, and the next read passes", async () => {
  const counter = readsAfterPost();
  const h = await run({
    ...FAST,
    fault: "rate-limit-once",
    wrap: counter.wrap,
  });
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(counter.reads()).toBeGreaterThanOrEqual(2);
});
it("a rejected read counts as not yet, and the next read passes", async () => {
  const counter = readsAfterPost(async (read, inner) => {
    if (read === 1) throw new SyntaxError("Unexpected token < in JSON");
    return inner();
  });
  const h = await run({ ...FAST, wrap: counter.wrap });
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(counter.reads()).toBeGreaterThanOrEqual(2);
});
it("reads that always reject fail the client id check at its deadline", async () => {
  const counter = readsAfterPost(async () => {
    throw new SyntaxError("Unexpected token < in JSON");
  });
  const h = await run({ ...FAST, clientIdPollMs: 1, wrap: counter.wrap });
  expect(h.result.passed).toBe(false);
  expect(h.result.failures).toContain(CLIENT_ID_SCENARIO);
  expect(counter.reads()).toBeGreaterThanOrEqual(2);
});
it("a copy stored at the deadline is found by the last read", async () => {
  const deadline = 340;
  const poll = 50;
  let postedAt: number | undefined;
  const calls: number[] = [];
  const h = await run({
    clientIdDeadlineMs: deadline,
    clientIdPollMs: poll,
    wrap: async (path, init, inner) => {
      const calledAt = Date.now();
      if (isCheckPost(path, init)) {
        const response = await inner();
        // Taken after the inner request resolves, so it is never later
        // than the runner's own time for the post's response.
        postedAt = Date.now();
        return response;
      }
      if (postedAt === undefined || !isRead(path, init)) return inner();
      calls.push(calledAt);
      const response = await inner();
      if (calledAt >= postedAt + deadline) return response;
      const body = response.body as { messages?: { content?: string }[] };
      return {
        ...response,
        body: {
          ...body,
          messages: (body.messages ?? []).filter(
            (message) => !isClientIdCheckContent(message.content),
          ),
        },
      };
    },
  });
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(calls[0]! - postedAt!).toBeLessThan(poll);
  expect(calls.at(-1)! - postedAt!).toBeGreaterThanOrEqual(deadline);
});
it.each([
  { clientIdPollMs: 0 },
  { clientIdDeadlineMs: 0 },
  { clientIdDeadlineMs: Number.NaN },
  { clientIdPollMs: Number.POSITIVE_INFINITY },
  { clientIdDeadlineMs: 100, clientIdPollMs: 200 },
])(
  "invalid client id check bounds fail before any request (%j)",
  async (bounds) => {
    const requests: string[] = [];
    const h = await run({
      ...bounds,
      wrap: async (path, _init, inner) => {
        requests.push(path);
        return inner();
      },
    });
    expect(h.result.passed).toBe(false);
    expect(requests).toEqual([]);
  },
);
const ATTACHMENT_ONLY_SCENARIO = "attachment-only message";
it("a host with attachment-only-messages passes the attachment-only check", async () => {
  const h = await run(FAST);
  expect(h.offers[0]).toContain("attachment-only-messages");
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.result.scenarios).toContain(ATTACHMENT_ONLY_SCENARIO);
});
it("a host that offers attachment-only-messages but refuses empty content fails the check at once", async () => {
  let posted = false;
  let readsAfter = 0;
  const h = await run({
    ...FAST,
    fault: "refuses-attachment-only",
    wrap: async (path, init, inner) => {
      if (init?.method === "POST")
        // Reads count only until the next check posts anything.
        posted =
          path.endsWith("/messages") &&
          (JSON.parse(init.body ?? "{}") as { content?: unknown }).content ===
            "";
      else if (posted && isRead(path, init)) readsAfter++;
      return inner();
    },
  });
  expect(h.result.passed).toBe(false);
  expect(h.result.failures).toContain(ATTACHMENT_ONLY_SCENARIO);
  // A refused post is the answer: the check reads nothing after it.
  expect(readsAfter).toBe(0);
});
it("a host without attachment-only-messages skips the check and passes", async () => {
  const h = await run({ ...FAST, fault: "no-attachment-only-messages" });
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.result.scenarios).not.toContain(ATTACHMENT_ONLY_SCENARIO);
  expect(h.result.skipped).toContain(ATTACHMENT_ONLY_SCENARIO);
});
it("a run without attachmentReference skips the attachment-only check", async () => {
  const h = await run({ ...FAST, noAttachmentReference: true });
  expect(h.result.passed, h.result.failures.join(", ")).toBe(true);
  expect(h.result.scenarios).not.toContain(ATTACHMENT_ONLY_SCENARIO);
  expect(h.result.skipped).toContain(ATTACHMENT_ONLY_SCENARIO);
});

for (const fault of ["html", "json", "read-error"] as const)
  it(`reports unreadable client-id stream ${fault} once without failing the read check`, async () => {
    const h = await run({
      ...FAST,
      plans: false,
      form: false,
      noAttachmentReference: true,
      stream: async () => ({
        async *[Symbol.asyncIterator]() {
          if (fault === "read-error")
            throw new Error("Synthetic stream read error");
          yield fault === "html"
            ? "<html>Not a stream</html>\n"
            : "data: {broken json\n\n";
        },
      }),
    });
    expect(h.result.failures).toEqual([]);
    expect(
      h.result.skipped?.filter((name) => name === "client message ids stream"),
    ).toHaveLength(1);
    expect(h.result.skipped).not.toContain("drop then refetch stream");
  });

it("does not skip a checked start when decoding fails after it arrived", async () => {
  let arrive: (value: {
    id: string;
    clientMessageId: string;
  }) => void = () => {};
  const sent = new Promise<{ id: string; clientMessageId: string }>(
    (resolve) => {
      arrive = resolve;
    },
  );
  const h = await run({
    ...FAST,
    plans: false,
    form: false,
    noAttachmentReference: true,
    wrap: async (path, init, inner) => {
      const result = await inner();
      if (isCheckPost(path, init))
        arrive({
          id: (result.body as { id: string }).id,
          clientMessageId: JSON.parse(init!.body!).clientMessageId,
        });
      return result;
    },
    stream: async () => ({
      async *[Symbol.asyncIterator]() {
        const message = await sent;
        yield `data: ${JSON.stringify({ type: "message.start", role: "user", messageId: message.id, clientMessageId: message.clientMessageId })}\n\n`;
        yield "data: {broken json\n\n";
      },
    }),
  });
  expect(h.result.failures).toEqual([]);
  expect(h.result.skipped).not.toContain("client message ids stream");
});
