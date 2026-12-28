import { FAST, useFastConformance } from "../support/conformance";
import { it, expect } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import { runConformance } from "../../src/conformance/index";
import type {
  Conversation,
  Message,
  Reply,
} from "../../src/protocol/generated";
import type {
  ConformanceStream,
  HttpRequest,
} from "../../src/conformance/index";
import { runFormFillConformance } from "../../src/conformance/form-fill";
import { runPlanConformance } from "../../src/conformance/plans";
import Ajv2020 from "ajv/dist/2020.js";
import schema from "../../src/protocol/schema.json";
for (const fault of [
  undefined,
  "version",
  "dedupe",
  "failure",
  "fallback",
  "refetch",
  "binding",
  "shared-answer",
  "second-answer",
  "wrong-answer",
  "malformed-answer",
  "null-answer",
] as const)
  it(`HTTP protocol ${fault ?? "clean"}`, async () => {
    const host = await createFixtureServer({ testMode: true, fault });
    try {
      const result = await runConformance({
        ...FAST,
        clientIdPollMs: fault === "refetch" ? 2 : FAST.clientIdPollMs,
        baseUrl: host.url,
        request: async (path, init) => {
          const response = await fetch(host.url + path, init);
          return { status: response.status, body: await response.json() };
        },
        profile: "admin-host",
      });
      expect(result.passed, result.failures.join(",")).toBe(
        fault === undefined,
      );
    } finally {
      await host.close();
    }
  }, 20000);
for (const fault of ["reordered-answer", "extended-answer"] as const)
  it(`a host whose card answer is ${fault === "reordered-answer" ? "in another key order" : "extended by an allowed field"} conforms`, async () => {
    const host = await createFixtureServer({ testMode: true, fault });
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "admin-host",
        request: async (path, init) => {
          const r = await fetch(host.url + path, init);
          return { status: r.status, body: await r.json() };
        },
      });
      expect(result.passed, result.failures.join(", ")).toBe(true);
    } finally {
      await host.close();
    }
  }, 20000);
it("uses the negotiated 1.2 protocol for the form-fill suite", async () => {
  const host = await createFixtureServer({ testMode: true });
  const protocols: unknown[] = [];
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      request: async (path, init) => {
        const body =
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        if (body?.mode === "form-fill") protocols.push(body.protocol);
        const response = await fetch(host.url + path, init);
        return { status: response.status, body: await response.json() };
      },
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
    expect(protocols.length).toBeGreaterThan(0);
    expect(protocols.every((p) => p === "1.2")).toBe(true);
  } finally {
    await host.close();
  }
}, 20000);

it("test-only endpoints are absent outside test mode", async () => {
  const host = await createFixtureServer({ testMode: false });
  try {
    for (const path of [
      "/__conformance/session",
      "/__conformance/script",
      "/__conformance/agreements",
    ])
      expect((await fetch(host.url + path, { method: "POST" })).status).toBe(
        404,
      );
  } finally {
    await host.close();
  }
});
it("keeps the complete ordinary protocol suite working with a 1.0-only peer", async () => {
  const host = await createFixtureServer({ testMode: true, protocol: "1.0" });
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "admin-host",
      request: async (path, init) => {
        const r = await fetch(host.url + path, init);
        return { status: r.status, body: await r.json() };
      },
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
    expect(result.scenarios).not.toContain("form creation replay");
  } finally {
    await host.close();
  }
}, 20000);
it("uses negotiated 1.1 for ordinary conversation reads and stream frames", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const session = await fetch(host.url + "/__conformance/session", {
      method: "POST",
    }).then((r) => r.json());
    const headers = {
      "Content-Type": "application/json",
      Cookie: `waypoint=${session.session}`,
      "X-CSRF-Token": session.csrf,
    };
    const negotiation = await fetch(host.url + "/negotiate", {
      method: "POST",
      headers,
      body: JSON.stringify({ protocol: "1.0", supported: ["1.1"] }),
    });
    expect(negotiation.status).toBe(200);
    const conversation = await fetch(host.url + "/conversations", {
      method: "POST",
      headers,
      body: JSON.stringify({ protocol: "1.1", title: "Ordinary" }),
    }).then((r) => r.json());
    const read = await fetch(`${host.url}/conversations/${conversation.id}`, {
      headers,
    }).then((r) => r.json());
    const stream = await fetch(
      `${host.url}/conversations/${conversation.id}/stream`,
      { headers },
    ).then((r) => r.json());
    expect(read.protocol).toBe("1.1");
    expect(stream.protocol).toBe("1.1");
  } finally {
    await host.close();
  }
});

it("the reference host refuses an unknown or malformed agreement before admitting anything", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const session = (await (
      await fetch(host.url + "/__conformance/session", { method: "POST" })
    ).json()) as { session: string; csrf: string };
    const headers = {
      "Content-Type": "application/json",
      Cookie: `waypoint=${session.session}`,
      "X-CSRF-Token": session.csrf,
    };
    const call = async (
      path: string,
      init: { method?: string; body?: unknown; agreement?: string } = {},
    ) => {
      const r = await fetch(host.url + path, {
        method: init.method ?? "GET",
        headers: {
          ...headers,
          ...(init.agreement ? { "Waypoint-Agreement": init.agreement } : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      });
      return { status: r.status, body: (await r.json()) as never };
    };
    const legacy = await call("/negotiate", {
      method: "POST",
      body: { protocol: "1.0", supported: ["1.0"] },
    });
    expect((legacy.body as { agreementId?: string }).agreementId).toBe(
      undefined,
    );
    const bound = await call("/negotiate", {
      method: "POST",
      body: {
        protocol: "1.0",
        supported: ["1.0"],
        offer: { capabilities: ["plans"] },
      },
    });
    const answer = bound.body as {
      agreementId: string;
      capabilities: string[];
    };
    expect(answer.capabilities).toEqual(["plans"]);
    expect(answer.agreementId).toMatch(/^[A-Za-z0-9-]+$/);
    const created = await call("/conversations", {
      method: "POST",
      body: { protocol: "1.0", title: "Binding" },
    });
    const id = (created.body as { id: string }).id;
    expect((await call(`/conversations/${id}`)).status).toBe(200);
    expect(
      (await call(`/conversations/${id}`, { agreement: answer.agreementId }))
        .status,
    ).toBe(200);
    expect(
      (await call(`/conversations/${id}/stream?waypointAgreement=unknown-a`))
        .status,
    ).toBe(409);
    const unknown = await call(`/conversations/${id}`, {
      agreement: "unknown-a",
    });
    expect(unknown).toEqual({
      status: 409,
      body: { protocol: "1.0", code: "agreement-expired", id: "agreement" },
    });
    expect(
      (await call(`/conversations/${id}`, { agreement: "bad id!" })).status,
    ).toBe(400);
    const refused = await call(`/conversations/${id}/messages`, {
      method: "POST",
      agreement: "unknown-a",
      body: { protocol: "1.0", clientMessageId: "bound-a", content: "Hi" },
    });
    expect(refused.status).toBe(409);
    const read = await call(`/conversations/${id}`);
    expect(
      (read.body as Conversation).messages.some(
        (message) => message.clientMessageId === "bound-a",
      ),
    ).toBe(false);
    expect(
      (
        await call("/__conformance/agreements", {
          method: "POST",
          body: { operation: "reset" },
        })
      ).status,
    ).toBe(200);
    expect(
      (await call(`/conversations/${id}`, { agreement: answer.agreementId }))
        .status,
    ).toBe(409);
  } finally {
    await host.close();
  }
});

it("each reference-host agreement keeps its own negotiated answer", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const session = (await (
      await fetch(host.url + "/__conformance/session", { method: "POST" })
    ).json()) as { session: string; csrf: string };
    const headers = {
      "Content-Type": "application/json",
      Cookie: `waypoint=${session.session}`,
      "X-CSRF-Token": session.csrf,
    };
    const post = async (path: string, body: unknown) =>
      (await (
        await fetch(host.url + path, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        })
      ).json()) as { agreementId: string; protocol: string; id: string };
    const offer = { capabilities: ["plans", "form-fill"] };
    const a = await post("/negotiate", {
      protocol: "1.0",
      supported: ["1.0"],
      offer,
    });
    const created = await post("/conversations", {
      protocol: "1.0",
      title: "Answers",
    });
    const b = await post("/negotiate", {
      protocol: "1.0",
      supported: ["1.1", "1.0"],
      offer,
    });
    expect([a.protocol, b.protocol]).toEqual(["1.0", "1.1"]);
    const read = async (agreement: string) =>
      (
        (await (
          await fetch(host.url + `/conversations/${created.id}`, {
            headers: { ...headers, "Waypoint-Agreement": agreement },
          })
        ).json()) as { protocol: string }
      ).protocol;
    expect(await read(a.agreementId)).toBe("1.0");
    expect(await read(b.agreementId)).toBe("1.1");
  } finally {
    await host.close();
  }
});
it("a host that answers a changed reply body with 422, as the Idempotency-Key draft does, conforms", async () => {
  const host = await createFixtureServer({
    testMode: true,
    fault: "changed-422",
  });
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "admin-host",
      request: async (path, init) => {
        const r = await fetch(host.url + path, init);
        return { status: r.status, body: await r.json() };
      },
    });
    expect(result.passed, result.failures.join(", ")).toBe(true);
  } finally {
    await host.close();
  }
}, 20000);

for (const entry of ["negotiated", "forms", "plans"] as const)
  it(`sends schema-valid replies through the ${entry} entry point`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const ajv = new Ajv2020({ strict: false, logger: false });
    ajv.addSchema(schema);
    const valid = ajv.getSchema(
      "https://waypoint.example/schema#/$defs/Reply",
    )!;
    const invalid: string[] = [];
    const sent: Reply[] = [];
    const compatibility: { protocol: string; agreement?: string }[] = [];
    const request: HttpRequest = async (path, init) => {
      if (init?.body && /\/(messages|replies)$/.test(path)) {
        const body = JSON.parse(init.body) as Reply;
        const negativeProbe =
          (body.kind === "confirm" &&
            body.clientReplyId.startsWith("no-token-")) ||
          (body.kind === "form-fill" &&
            body.clientReplyId.startsWith("forbidden-"));
        if (valid(body) === negativeProbe)
          invalid.push(
            `${body.kind ?? "missing kind"}:${body.clientReplyId ?? "missing id"}`,
          );
        sent.push(body);
        if (
          body.kind === "message" &&
          body.clientMessageId.startsWith("compatibility-a-")
        )
          compatibility.push({
            protocol: body.protocol,
            agreement: init.headers?.["Waypoint-Agreement"],
          });
        if (path.endsWith("/messages") && !valid(body))
          return { status: 400, body: { code: "refused" } };
      }
      const response = await fetch(host.url + path, init);
      return { status: response.status, body: await response.json() };
    };
    try {
      const result =
        entry === "forms"
          ? await runFormFillConformance(request)
          : entry === "plans"
            ? await runPlanConformance(request)
            : await runConformance({
                ...FAST,
                baseUrl: host.url,
                request,
                attachmentReference: () => ({
                  id: "file-a",
                  name: "a.txt",
                  mediaType: "text/plain",
                  size: 1,
                }),
              });
      expect(invalid).toEqual([]);
      expect(sent.length).toBeGreaterThan(0);
      expect(result.failures).toEqual([]);
      if (entry === "negotiated") {
        expect(compatibility).toEqual([
          { protocol: "1.0", agreement: undefined },
          { protocol: "1.0", agreement: undefined },
        ]);
        expect(new Set(sent.map((reply) => reply.kind))).toEqual(
          new Set([
            "message",
            "action",
            "stop",
            "form-fill",
            "plan.values",
            "confirm",
          ]),
        );
        expect(
          sent.some(
            (reply) =>
              reply.kind === "message" &&
              reply.content === "" &&
              reply.attachments?.length,
          ),
        ).toBe(true);
      }
      const messages = sent.filter((reply) => reply.kind === "message");
      const owners = new Map<string, string>();
      const ids = new Map<string, string>();
      for (const message of messages) {
        expect(
          owners.get(message.clientReplyId) ?? message.clientMessageId,
        ).toBe(message.clientMessageId);
        expect(ids.get(message.clientMessageId) ?? message.clientReplyId).toBe(
          message.clientReplyId,
        );
        owners.set(message.clientReplyId, message.clientMessageId);
        ids.set(message.clientMessageId, message.clientReplyId);
      }
    } finally {
      await host.close();
    }
  }, 20000);

for (const [clientMessageId, scenario] of [
  ["replay-a", "optimistic replay"],
  ["compatibility-a", "unbound 1.0 compatibility"],
] as const)
  for (const fault of [
    "duplicate",
    "first-error",
    "second-error",
    "missing-id",
    "number-id",
  ] as const)
    it(`${scenario} judges ${fault} with stable replay identities`, async () => {
      const host = await createFixtureServer({ testMode: true });
      let posts = 0;
      let actualId = "";
      try {
        const result = await runConformance({
          ...FAST,
          baseUrl: host.url,
          profile: "app-host",
          request: async (path, init) => {
            const response = await fetch(host.url + path, init);
            const body = await response.json();
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            if (
              path.endsWith("/messages") &&
              String(sent?.clientMessageId).startsWith(clientMessageId + "-")
            ) {
              actualId = sent.clientMessageId;
              posts++;
              if (
                (fault === "first-error" && posts === 1) ||
                (fault === "second-error" && posts === 2)
              )
                return { status: 500, body };
              if (fault === "missing-id")
                return { status: response.status, body: {} };
              if (fault === "number-id")
                return { status: response.status, body: { id: 1 } };
            }
            if (
              fault === "duplicate" &&
              init?.method !== "POST" &&
              Array.isArray(body?.messages)
            ) {
              const copy = body.messages.find(
                (message: Conversation["messages"][number]) =>
                  message.clientMessageId === actualId,
              );
              if (copy)
                body.messages.splice(body.messages.indexOf(copy) + 1, 0, {
                  ...copy,
                  id: copy.id + "-duplicate",
                });
            }
            return { status: response.status, body };
          },
        });
        if (fault === "first-error" || fault === "second-error")
          expect(result.failures).not.toContain(scenario);
        else expect(result.failures).toContain(scenario);
      } finally {
        await host.close();
      }
    }, 20000);

for (const mode of ["missing", "rejects", "held", "opens"] as const)
  it(`reports the drop stream check when its stream ${mode}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const signals: AbortSignal[] = [];
    const stream: ConformanceStream = async (_path, init) => {
      const signal = init.signal as AbortSignal;
      signals.push(signal);
      if (mode === "rejects") throw new Error("not open");
      if (mode === "held")
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new Error("cancelled")),
            { once: true },
          );
        });
      return (async function* () {
        yield ": open\n\n";
      })();
    };
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "app-host",
        clientIdDeadlineMs: 100,
        clientIdPollMs: 10,
        ...(mode !== "missing" && { stream }),
        request: async (path, init) => {
          const response = await fetch(host.url + path, init);
          return { status: response.status, body: await response.json() };
        },
      });
      expect(result.failures).toEqual([]);
      expect(result.scenarios).toContain("drop then refetch");
      expect(result.skipped?.includes("drop then refetch stream")).toBe(
        mode !== "opens",
      );
      expect(signals.every((signal) => signal.aborted)).toBe(true);
    } finally {
      await host.close();
    }
  }, 20000);

for (const [clientMessageId, scenario] of [
  ["compatibility-a", "unbound 1.0 compatibility"],
  ["replay-a", "optimistic replay"],
] as const)
  for (const mode of [
    "delayed",
    "at-bound",
    "without-ids",
    "duplicate-without-id",
    "late-duplicate",
  ] as const)
    it(`${scenario} judges ${mode} storage by the scenario's own user content`, async () => {
      const host = await createFixtureServer({ testMode: true });
      const poll = 20;
      const deadline = 120;
      let conversationPath = "";
      let actualId = "";
      let content = "";
      let accepted = 0;
      let reads = 0;
      let phaseEnded = false;
      let observedReads = 0;
      let lastObserved = 0;
      let firstRead = 0;
      const sentContent = new Map<string, string>();
      try {
        const result = await runConformance({
          ...FAST,
          baseUrl: host.url,
          profile: "app-host",
          clientIdDeadlineMs: deadline,
          clientIdPollMs: poll,
          request: async (path, init) => {
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            if (
              !phaseEnded &&
              accepted &&
              (clientMessageId === "compatibility-a"
                ? path === "/negotiate"
                : path === "/__conformance/script")
            ) {
              phaseEnded = true;
              observedReads = reads;
            }
            const response = await fetch(host.url + path, init);
            const body = await response.json();
            if (path.endsWith("/messages") && sent?.clientMessageId)
              sentContent.set(sent.clientMessageId, sent.content);
            if (
              path.endsWith("/messages") &&
              String(sent?.clientMessageId).startsWith(clientMessageId + "-")
            ) {
              actualId = sent.clientMessageId;
              conversationPath = path.slice(0, -"/messages".length);
              content = sent.content;
              accepted = Date.now();
            }
            if (path === "/negotiate" && mode === "without-ids")
              body.capabilities = body.capabilities.filter(
                (value: string) => value !== "client-message-ids",
              );
            if (
              path === conversationPath &&
              init?.method !== "POST" &&
              Array.isArray(body?.messages)
            ) {
              if (!phaseEnded) {
                reads++;
                lastObserved = Date.now() - accepted;
                if (reads === 1) firstRead = Date.now();
              }
              const copy = body.messages.find(
                (message: Conversation["messages"][number]) =>
                  message.clientMessageId === actualId,
              );
              if (
                (mode === "delayed" && reads < 3) ||
                (mode === "at-bound" && Date.now() - accepted < deadline)
              )
                body.messages = body.messages.filter(
                  (message: Conversation["messages"][number]) =>
                    message.clientMessageId !== actualId,
                );
              else if (
                copy &&
                (mode === "duplicate-without-id" ||
                  (mode === "late-duplicate" && Date.now() - firstRead >= poll))
              )
                body.messages.splice(body.messages.indexOf(copy) + 1, 0, {
                  ...copy,
                  id: copy.id + "-extra",
                  clientMessageId: undefined,
                });
              if (mode === "without-ids")
                body.messages = body.messages.map(
                  (message: Conversation["messages"][number]) => ({
                    ...message,
                    clientMessageId: undefined,
                  }),
                );
            }
            return { status: response.status, body };
          },
        });
        if (mode === "duplicate-without-id" || mode === "late-duplicate")
          expect(result.failures).toContain(scenario);
        else {
          expect(result.failures).toEqual([]);
          if (mode === "delayed")
            expect(observedReads).toBeGreaterThanOrEqual(4);
          if (mode === "at-bound")
            expect(lastObserved).toBeGreaterThanOrEqual(deadline);
          if (mode === "without-ids")
            expect(result.scenarios).not.toContain("client message ids");
        }
        expect(content.length).toBeGreaterThan(0);
        expect(
          [...sentContent].filter(
            ([id, text]) => id !== actualId && text === content,
          ),
        ).toEqual([]);
      } finally {
        await host.close();
      }
    }, 20000);

it("passes twice against one persistent host with store-wide reply deduplication", async () => {
  const host = await createFixtureServer({ testMode: true });
  const stored = new Map<
    string,
    { input: string; result: { status: number; body: unknown } }
  >();
  const runIds: Set<string>[] = [];
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ids = new Set<string>();
      let token = "";
      runIds.push(ids);
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        clientIdPollMs: 10,
        clientIdDeadlineMs: 500,
        request: async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const id = sent?.clientReplyId;
          if (
            typeof sent?.clientMessageId === "string" &&
            sent.clientMessageId.startsWith("compatibility-a-")
          )
            token = sent.clientMessageId.slice("compatibility-a-".length);
          for (const value of [
            id,
            sent?.clientMessageId,
            sent?.clientCreationId,
            sent?.request?.requestId,
          ])
            if (typeof value === "string") ids.add(value);
          const input = JSON.stringify([path, sent]);
          if (typeof id === "string") {
            ids.add(id);
            expect(id.length).toBeLessThanOrEqual(128);
            const prior = stored.get(id);
            if (prior)
              return prior.input === input
                ? structuredClone(prior.result)
                : { status: 409, body: { code: "refused" } };
          }
          const response = await fetch(host.url + path, init);
          const result = {
            status: response.status,
            body: await response.json(),
          };
          if (typeof id === "string" && response.ok)
            stored.set(id, { input, result: structuredClone(result) });
          return result;
        },
      });
      expect(result.failures).toEqual([]);
      expect(token.length).toBeGreaterThan(0);
      expect(
        [...ids].every((id) => id.endsWith(token) && id.length <= 128),
      ).toBe(true);
    }
    expect([...runIds[0]!].filter((id) => runIds[1]!.has(id))).toEqual([]);
  } finally {
    await host.close();
  }
}, 20000);

it("passes a repaired host without inheriting a forbidden message from its previous run", async () => {
  const host = await createFixtureServer({ testMode: true });
  const saved = new Map<string, Conversation["messages"][number]>();
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "app-host",
        clientIdPollMs: 10,
        clientIdDeadlineMs: 500,
        request: async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (
            attempt === 0 &&
            path.includes("/form-") &&
            path.endsWith("/messages")
          )
            saved.set(path.slice(0, -"/messages".length), {
              id: "forbidden-saved",
              role: "user",
              clientMessageId: sent.clientMessageId,
              content: sent.content,
              blocks: [],
              createdAt: 0,
            });
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          const copy = saved.get(path);
          if (copy && Array.isArray(body?.messages)) body.messages.push(copy);
          return { status: response.status, body };
        },
      });
      if (attempt === 0)
        expect(result.failures).toContain("form refuses general replies");
      else expect(result.failures).toEqual([]);
    }
  } finally {
    await host.close();
  }
}, 20000);

for (const [probe, failure] of [
  ["form", "form refuses general replies"],
  ["binding", "agreement binding"],
  ["malformed", "agreement malformed id"],
] as const)
  it(`detects a stored ${probe} refusal without a client message id`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const saved = new Map<string, Conversation["messages"][number]>();
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "app-host",
        clientIdPollMs: 10,
        clientIdDeadlineMs: 500,
        request: async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const target =
            path.endsWith("/messages") &&
            (probe === "form"
              ? path.includes("/form-")
              : String(sent?.clientMessageId).startsWith(
                  probe === "binding" ? "binding-a" : "malformed-a",
                ));
          if (target)
            saved.set(path.slice(0, -"/messages".length), {
              id: "forbidden-idless",
              role: "user",
              content: sent.content,
              blocks: [],
              createdAt: 0,
            });
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          const copy = saved.get(path);
          if (copy && Array.isArray(body?.messages)) body.messages.push(copy);
          return { status: response.status, body };
        },
      });
      expect(result.failures).toContain(failure);
    } finally {
      await host.close();
    }
  }, 20000);

it("retries a transient 503 on the replay verification read", async () => {
  const host = await createFixtureServer({ testMode: true });
  let target = "";
  let reads = 0;
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      profile: "app-host",
      clientIdPollMs: 10,
      clientIdDeadlineMs: 500,
      request: async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (
          path.endsWith("/messages") &&
          String(sent?.clientMessageId).startsWith("replay-a")
        )
          target = path.slice(0, -"/messages".length);
        if (path === target && init?.method !== "POST" && ++reads === 2)
          return { status: 503, body: {} };
        const response = await fetch(host.url + path, init);
        return { status: response.status, body: await response.json() };
      },
    });
    expect(reads).toBeGreaterThanOrEqual(3);
    expect(result.failures).toEqual([]);
  } finally {
    await host.close();
  }
}, 20000);

for (const scenario of [
  "sensitive",
  "general",
  "binding",
  "malformed",
] as const)
  for (const fault of ["late", "correct", "transient", "unreadable"] as const)
    it(`checks ${scenario} refusal with ${fault} storage observations`, async () => {
      const host = await createFixtureServer({ testMode: true });
      let targetPath = "";
      let visibleAt = Infinity;
      let reads = 0;
      let copy: Conversation["messages"][number] | undefined;
      const poll =
        (scenario === "binding" || scenario === "malformed") &&
        (fault === "late" || fault === "unreadable")
          ? 10
          : 60;
      const name = {
        sensitive: "form rejects non-low input",
        general: "form refuses general replies",
        binding: "agreement binding",
        malformed: "agreement malformed id",
      }[scenario];
      try {
        const result = await runConformance({
          ...FAST,
          baseUrl: host.url,
          profile: "app-host",
          clientIdPollMs: poll,
          clientIdDeadlineMs: 300,
          request: async (path, init) => {
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            const target =
              scenario === "sensitive"
                ? sent?.kind === "form-fill" &&
                  sent.request.fields[0]?.tier === "sensitive"
                : scenario === "general"
                  ? path.includes("/form-") && path.endsWith("/messages")
                  : String(sent?.clientMessageId).startsWith(
                      `${scenario === "binding" ? "binding-a" : "malformed-a"}-`,
                    );
            if (target) {
              targetPath = path.replace(/\/(messages|replies)$/, "");
              visibleAt = Date.now() + poll / 2;
              copy = {
                id: "late-refusal",
                role: scenario === "sensitive" ? "assistant" : "user",
                content: sent.content ?? "",
                createdAt: 0,
                blocks:
                  scenario === "sensitive"
                    ? [
                        {
                          id: "late-result",
                          type: "form.fill",
                          fallback: "Unexpected form result",
                          body: {
                            requestId: sent.request.requestId,
                            values: {},
                          },
                        },
                      ]
                    : [],
              };
            }
            const response = await fetch(host.url + path, init);
            const body = await response.json();
            if (path === targetPath && (init?.method ?? "GET") === "GET") {
              reads++;
              if (
                fault === "unreadable" ||
                (fault === "transient" && reads === 1)
              )
                return { status: 503, body };
              if (fault === "late" && Date.now() >= visibleAt && copy)
                body.messages.push(copy);
            }
            return { status: response.status, body };
          },
        });
        if (fault === "late" || fault === "unreadable")
          expect(result.failures).toContain(name);
        else expect(result.failures).toEqual([]);
      } finally {
        await host.close();
      }
    }, 15000);

for (const fault of ["stale once", "gone", "second copy"] as const)
  it(`judges a replay verification read with ${fault}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let target = "";
    let content = "";
    let reads = 0;
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        profile: "app-host",
        clientIdPollMs: 10,
        clientIdDeadlineMs: 300,
        request: async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (String(sent?.clientMessageId).startsWith("replay-a-")) {
            target = path.slice(0, -"/messages".length);
            content = sent.content;
          } else if (sent) target = "";
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          if (path === target && ++reads > 1) {
            const copy = body.messages.find(
              (message: Message) => message.content === content,
            );
            if (fault === "second copy")
              body.messages.push({ ...copy, id: "second-copy" });
            else if (fault === "gone" || reads === 2)
              body.messages = body.messages.filter(
                (message: Message) => message.content !== content,
              );
          }
          return { status: response.status, body };
        },
      });
      expect(result.failures).toEqual(
        fault === "stale once" ? [] : ["optimistic replay"],
      );
      if (fault === "gone") expect(reads).toBeGreaterThan(3);
      else expect(reads).toBe(fault === "stale once" ? 3 : 2);
    } finally {
      await host.close();
    }
  });

it("spaces replay retries after a late first copy", async () => {
  const host = await createFixtureServer({ testMode: true });
  let target = "";
  let active = false;
  const times: number[] = [];
  try {
    const result = await runConformance({
      ...FAST,
      baseUrl: host.url,
      clientIdPollMs: 20,
      clientIdDeadlineMs: 400,
      request: async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (String(sent?.clientMessageId).startsWith("replay-a-")) {
          target = path.slice(0, -"/messages".length);
          active = true;
        }
        if (active && path === target && (init?.method ?? "GET") === "GET") {
          times.push(Date.now());
          if (times.length === 1)
            await new Promise<void>((resolve) => setTimeout(resolve, 100));
          if (times.length >= 2 && times.length <= 4)
            return { status: 503, body: {} };
          if (times.length === 5) active = false;
        }
        const response = await fetch(host.url + path, init);
        return { status: response.status, body: await response.json() };
      },
    });
    expect(result.failures).toEqual([]);
    expect(times).toHaveLength(5);
    for (let index = 2; index < times.length; index++)
      expect(times[index]! - times[index - 1]!).toBeGreaterThanOrEqual(18);
  } finally {
    await host.close();
  }
});

for (const scenario of ["card", "stop"] as const)
  it(`detects a delayed effect of the refused ${scenario} request`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let visibleAt = Infinity;
    let targetPath = "";
    let declined: Record<string, unknown> | undefined;
    let validStop = false;
    try {
      const result = await runConformance({
        ...FAST,
        baseUrl: host.url,
        clientIdPollMs: 60,
        clientIdDeadlineMs: 300,
        request: async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const badCard =
            scenario === "card" &&
            sent?.kind === "action" &&
            sent.actionId === "decline";
          const badStop =
            scenario === "stop" &&
            String(sent?.clientReplyId).startsWith("stop-a-other-version-");
          if (badCard || badStop) {
            visibleAt = Date.now() + 30;
            targetPath = path.slice(0, -"/replies".length);
            declined = sent;
          }
          if (
            scenario === "stop" &&
            String(sent?.clientReplyId).startsWith("stop-a-reply-")
          )
            validStop = true;
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          if (
            path === targetPath &&
            (init?.method ?? "GET") === "GET" &&
            Date.now() >= visibleAt
          ) {
            if (scenario === "card") {
              for (const message of body.messages)
                for (const block of message.blocks)
                  if (String(block.id).startsWith("card-answer-"))
                    block.answer = declined;
            } else if (!validStop) body.messages.at(-1).status = "stopped";
          }
          return { status: response.status, body };
        },
      });
      expect(result.failures).toContain(
        scenario === "card" ? "one answer per card" : "reply stop",
      );
    } finally {
      await host.close();
    }
  });

for (const scenario of ["agreement binding", "agreement malformed id"] as const)
  for (const storage of ["changed", "empty", "without-id"] as const)
    it(`detects refused ${scenario} storage with ${storage} text or identity`, async () => {
      const host = await createFixtureServer({ testMode: true });
      let sent: { clientMessageId: string; content: string } | undefined;
      let parent = "";
      try {
        const result = await runConformance({
          ...FAST,
          baseUrl: host.url,
          clientIdPollMs: 5,
          clientIdDeadlineMs: 100,
          request: async (path, init) => {
            const value = init?.body ? JSON.parse(init.body) : undefined;
            const response = await fetch(host.url + path, init);
            const body = await response.json();
            const prefix =
              scenario === "agreement binding" ? "binding-a-" : "malformed-a-";
            if (
              String(value?.clientMessageId).startsWith(prefix) &&
              response.status >= 400
            ) {
              sent = value;
              parent = path.slice(0, -"/messages".length);
            }
            if (
              sent &&
              path === parent &&
              (init?.method ?? "GET") === "GET" &&
              response.status === 200
            ) {
              const stored: Message = {
                id: "refused-copy",
                role: "user",
                blocks: [],
                createdAt: Date.now(),
                content:
                  storage === "changed"
                    ? sent.content + "\n"
                    : storage === "empty"
                      ? ""
                      : sent.content,
                ...(storage === "without-id"
                  ? {}
                  : { clientMessageId: sent.clientMessageId }),
              };
              body.messages.unshift(stored);
            }
            return { status: response.status, body };
          },
        });
        expect(sent).toBeDefined();
        expect(result.failures).toEqual([scenario]);
      } finally {
        await host.close();
      }
    });

useFastConformance();
