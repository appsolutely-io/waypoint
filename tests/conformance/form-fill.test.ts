import { FAST, useFastConformance } from "../support/conformance";
import { it, expect } from "vitest";
import { createFixtureServer } from "../../fixtures/server/index";
import {
  runFormFillConformance,
  runFormFillSuite,
} from "../../src/conformance/form-fill";
import { createConformanceRun } from "../../src/conformance/run-context";
import { FORM_SCENARIOS } from "../../src/conformance/scenarios";
import type { HttpInit } from "../../src/conformance/index";
for (const fault of [
  undefined,
  "form-mode",
  "form-fields",
  "form-parent",
  "form-dedupe",
  "form-filter",
  "form-general",
] as const)
  it(`form protocol detects ${fault ?? "clean peer"}`, async () => {
    const host = await createFixtureServer({ testMode: true, fault });
    try {
      const result = await runFormFillConformance(async (path, init) => {
        const r = await fetch(host.url + path, init);
        return { status: r.status, body: await r.json() };
      });
      if (fault === "form-general")
        expect(result.failures).toContain("form refuses general replies");
      expect(result.passed, result.failures.join(", ")).toBe(
        fault === undefined,
      );
    } finally {
      await host.close();
    }
  });
it("does not mistake a global idempotency conflict for form refusal", async () => {
  const host = await createFixtureServer({
    testMode: true,
    fault: "form-general",
  });
  const seen = new Map<string, string>();
  try {
    const result = await runFormFillConformance(async (path, init) => {
      if (path.endsWith("/messages") && init?.body) {
        const body = JSON.parse(String(init.body)) as {
          clientReplyId: string;
          clientMessageId: string;
        };
        for (const id of [body.clientReplyId, body.clientMessageId]) {
          if (seen.has(id) && seen.get(id) !== path)
            return { status: 409, body: { code: "idempotency-conflict" } };
          seen.set(id, path);
        }
      }
      const response = await fetch(host.url + path, init);
      return { status: response.status, body: await response.json() };
    });
    expect(seen.size).toBe(4);
    expect(result.failures).toContain("form refuses general replies");
  } finally {
    await host.close();
  }
});
it("requires a typed form refusal rather than an unrelated server error", async () => {
  const host = await createFixtureServer({ testMode: true });
  try {
    const result = await runFormFillConformance(async (path, init) => {
      if (/\/conversations\/form-[^/]+\/messages$/.test(path))
        return { status: 503, body: { code: "unavailable" } };
      const response = await fetch(host.url + path, init);
      return { status: response.status, body: await response.json() };
    });
    expect(result.failures).toContain("form refuses general replies");
  } finally {
    await host.close();
  }
});

for (const scenario of ["sensitive", "subject", "general"] as const)
  for (const fault of ["server-error", "stored"] as const)
    it(`rejects a ${scenario} refusal with ${fault}`, async () => {
      const host = await createFixtureServer({ testMode: true });
      let attempted = false;
      let requestId = "";
      let messageId = "";
      let messageContent = "";
      const scenarioName = {
        sensitive: "form rejects non-low input",
        subject: "form rejects wrong-subject child",
        general: "form refuses general replies",
      }[scenario];
      try {
        const result = await runFormFillConformance(async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          const target =
            scenario === "sensitive"
              ? sent?.request?.fields?.some(
                  (field: { tier: string }) => field.tier === "sensitive",
                )
              : scenario === "subject"
                ? sent?.parentConversationId &&
                  String(sent?.subject?.key).startsWith("another-")
                : path.includes("/form-") && path.endsWith("/messages");
          if (target) {
            attempted = true;
            requestId = sent?.request?.requestId ?? "";
            messageId = sent?.clientMessageId ?? "";
            messageContent = sent?.content ?? "";
          }
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          if (target && fault === "server-error") return { status: 500, body };
          if (fault === "stored" && attempted && init?.method !== "POST") {
            if (scenario === "subject" && Array.isArray(body))
              body.push({
                id: "forbidden-child",
                mode: "form-fill",
                subject: { key: "form-fixture-a" },
                parentConversationId: "form-1",
                field: "title",
                messages: [],
              });
            if (scenario === "sensitive" && Array.isArray(body?.messages))
              body.messages.push({
                id: "forbidden-result",
                role: "assistant",
                content: "",
                blocks: [
                  { type: "form.fill", body: { requestId, values: {} } },
                ],
                createdAt: 0,
              });
            if (scenario === "general" && Array.isArray(body?.messages))
              body.messages.push({
                id: "forbidden-message",
                role: "user",
                clientMessageId: messageId,
                content: messageContent,
                blocks: [],
                createdAt: 0,
              });
          }
          return { status: response.status, body };
        });
        expect(attempted).toBe(true);
        expect(result.failures).toContain(scenarioName);
      } finally {
        await host.close();
      }
    });

for (const status of [400, 403, 409, 422, 499])
  it(`accepts deliberate form refusals with HTTP ${status}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    try {
      const result = await runFormFillConformance(async (path, init) => {
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        return {
          status:
            response.status >= 400 && response.status < 500
              ? status
              : response.status,
          body,
        };
      });
      expect(result.failures).toEqual([]);
    } finally {
      await host.close();
    }
  });

for (const [subject, status] of [
  ["another", 403],
  ["another", 404],
  ["another", 500],
  ["another", 401],
  ["another", 408],
  ["another", 425],
  ["another", 429],
  ["form-fixture-a", 403],
  ["form-fixture-a", 500],
] as const)
  it(`judges subject-list HTTP ${status} for ${subject === "another" ? "an inaccessible other subject" : "the root subject"}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let denied = 0;
    try {
      const result = await runFormFillSuite(
        async (path, init) => {
          if (path.startsWith(`/conversations?subject=${subject}-`)) {
            denied++;
            return { status, body: {} };
          }
          const response = await fetch(host.url + path, init);
          return { status: response.status, body: await response.json() };
        },
        undefined,
        "1.1",
        undefined,
        createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
      );
      expect(denied).toBeGreaterThan(0);
      if (subject === "another" && (status === 403 || status === 404))
        expect(result.failures).toEqual([]);
      else
        expect(result.failures).toContain("form rejects wrong-subject child");
    } finally {
      await host.close();
    }
  });

it("detects a refused but stored wrong-subject child on every run against the same store", async () => {
  const host = await createFixtureServer({
    testMode: true,
    fault: "form-parent",
  });
  const attempts: string[] = [];
  const storedIds: string[] = [];
  try {
    const request = async (path: string, init?: HttpInit) => {
      const sent = init?.body ? JSON.parse(init.body) : undefined;
      const response = await fetch(host.url + path, init);
      const body = await response.json();
      if (
        sent?.parentConversationId &&
        String(sent?.subject?.key).startsWith("another-")
      ) {
        attempts.push(sent.clientCreationId);
        storedIds.push(body.id);
        return { status: 400, body: {} };
      }
      return { status: response.status, body };
    };
    for (let run = 0; run < 2; run++) {
      const result = await runFormFillConformance(request);
      expect(result.failures).toEqual(["form rejects wrong-subject child"]);
    }
    expect(new Set(attempts).size).toBe(2);
    expect(new Set(storedIds).size).toBe(2);
  } finally {
    await host.close();
  }
});

it("detects a refused child that becomes visible after 30 ms", async () => {
  const host = await createFixtureServer({
    testMode: true,
    fault: "form-parent",
  });
  let childId = "";
  let visibleAt = 0;
  try {
    const result = await runFormFillSuite(
      async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        const response = await fetch(host.url + path, init);
        let body = await response.json();
        if (
          sent?.parentConversationId &&
          String(sent?.clientCreationId).startsWith("form-child-wrong")
        ) {
          childId = body.id;
          visibleAt = Date.now() + 30;
          return { status: 400, body: {} };
        }
        if (Array.isArray(body) && Date.now() < visibleAt)
          body = body.filter((item: { id: string }) => item.id !== childId);
        return { status: response.status, body };
      },
      undefined,
      "1.1",
      undefined,
      createConformanceRun({
        deadlineMs: FAST.clientIdDeadlineMs,
        pollMs: FAST.clientIdPollMs * 2,
      }),
    );
    expect(childId).not.toBe("");
    expect(result.failures).toEqual(["form rejects wrong-subject child"]);
  } finally {
    await host.close();
  }
});

for (const fault of ["server-error", "numeric-id", "missing-id"] as const)
  it(`rejects a form-fill replay with ${fault}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    const seen = new Set<string>();
    try {
      const result = await runFormFillConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (
          sent?.kind === "form-fill" &&
          sent.request.fields[0]?.tier === "low"
        ) {
          const replay = seen.has(sent.clientReplyId);
          seen.add(sent.clientReplyId);
          if (fault === "server-error" && replay) return { status: 500, body };
          if (fault === "numeric-id") body.id = 7;
          if (fault === "missing-id") delete body.id;
        }
        return { status: response.status, body };
      });
      expect(result.failures).toContain(FORM_SCENARIOS.validation);
    } finally {
      await host.close();
    }
  });

for (const transient of [false, true])
  it(`allows a legitimate child listed late with transient read ${transient}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let childId = "";
    let visibleAt = Infinity;
    let attempted = false;
    let failedOnce = false;
    try {
      const result = await runFormFillConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (String(sent?.clientCreationId).startsWith("form-child-wrong-"))
          attempted = true;
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (String(sent?.clientCreationId).startsWith("form-child-a-")) {
          childId = body.id;
          visibleAt = Date.now() + FAST.clientIdPollMs / 2;
        }
        if (Array.isArray(body) && path.startsWith("/conversations?subject=")) {
          if (attempted && transient && !failedOnce) {
            failedOnce = true;
            return { status: 503, body };
          }
          return {
            status: response.status,
            body:
              Date.now() < visibleAt
                ? body.filter((item: { id: string }) => item.id !== childId)
                : body,
          };
        }
        return { status: response.status, body };
      });
      expect(childId).not.toBe("");
      expect(result.failures).toEqual([]);
    } finally {
      await host.close();
    }
  });

for (const order of ["known-first", "unknown-first"] as const)
  it(`preserves a known forbidden child with ${order} subject observations`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let attempted = false;
    let rootReads = 0;
    let otherReads = 0;
    try {
      const result = await runFormFillConformance(async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (String(sent?.clientCreationId).startsWith("form-child-wrong-"))
          attempted = true;
        const response = await fetch(host.url + path, init);
        const body = await response.json();
        if (attempted && path.startsWith("/conversations?subject=")) {
          const other = path.startsWith("/conversations?subject=another-");
          if (!other) rootReads++;
          else otherReads++;
          if (order === "known-first") {
            if (other && otherReads === 1) return { status: 503, body };
            if (!other && rootReads === 1)
              body.push({ id: "forbidden-once", messages: [] });
          } else {
            if (!other && rootReads === 1) return { status: 503, body };
            if (other && rootReads === 1)
              body.push({ id: "forbidden-once", messages: [] });
          }
        }
        return { status: response.status, body };
      });
      expect(attempted).toBe(true);
      expect(result.failures).toContain(FORM_SCENARIOS.wrongSubject);
    } finally {
      await host.close();
    }
  });

for (const status of [401, 408, 425, 429]) {
  it(`retries other-subject HTTP ${status} before counting readable observations`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let checking = false;
    let reads = 0;
    try {
      const result = await runFormFillSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (
            init?.method === "POST" &&
            String(sent?.subject?.key).startsWith("another-")
          )
            checking = true;
          if (
            checking &&
            path.startsWith("/conversations?subject=another-") &&
            ++reads === 1
          )
            return { status, body: {} };
          const response = await fetch(host.url + path, init);
          return { status: response.status, body: await response.json() };
        },
        undefined,
        "1.1",
        undefined,
        createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
      );
      expect(result.failures).toEqual([]);
      expect(reads).toBeGreaterThanOrEqual(3);
    } finally {
      await host.close();
    }
  });
  it(`does not count HTTP ${status} as a deliberate form policy refusal`, async () => {
    const host = await createFixtureServer({ testMode: true });
    try {
      const result = await runFormFillSuite(
        async (path, init) => {
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          return {
            status:
              response.status >= 400 && response.status < 500
                ? status
                : response.status,
            body,
          };
        },
        undefined,
        "1.1",
        undefined,
        createConformanceRun({ pollMs: 10, deadlineMs: 100 }),
      );
      expect(result.failures).toEqual(
        expect.arrayContaining([
          FORM_SCENARIOS.sensitive,
          FORM_SCENARIOS.wrongSubject,
          FORM_SCENARIOS.general,
        ]),
      );
    } finally {
      await host.close();
    }
  });
}

for (const scenario of ["sensitive", "wrongSubject", "general"] as const)
  for (const status of [401, 408, 425, 429, "no-answer"] as const)
    it(`retries an unknown ${scenario} POST with ${status} using the same envelope`, async () => {
      const host = await createFixtureServer({ testMode: true });
      const bodies: string[] = [];
      try {
        const result = await runFormFillSuite(
          async (path, init) => {
            const sent = init?.body ? JSON.parse(init.body) : undefined;
            const target =
              scenario === "sensitive"
                ? String(sent?.clientReplyId).startsWith("forbidden-")
                : scenario === "wrongSubject"
                  ? String(sent?.clientCreationId).startsWith(
                      "form-child-wrong-",
                    )
                  : String(sent?.clientMessageId).startsWith(
                      "form-general-message-",
                    );
            if (target) bodies.push(init?.body ?? "");
            if (target && bodies.length === 1 && status === "no-answer")
              throw new Error("No response");
            const response = await fetch(host.url + path, init);
            const body = await response.json();
            return {
              status:
                target && bodies.length === 1 && typeof status === "number"
                  ? status
                  : response.status,
              body,
            };
          },
          undefined,
          "1.1",
          undefined,
          createConformanceRun({ pollMs: 10, deadlineMs: 250 }),
        );
        expect(result.failures).toEqual([]);
        expect(bodies).toHaveLength(2);
        expect(new Set(bodies).size).toBe(1);
      } finally {
        await host.close();
      }
    });

for (const storage of ["changed", "empty", "without-id"] as const)
  it(`detects refused general form message storage with ${storage} text or identity`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let sent: { clientMessageId: string; content: string } | undefined;
    let parent = "";
    try {
      const result = await runFormFillSuite(
        async (path, init) => {
          const value = init?.body ? JSON.parse(init.body) : undefined;
          const response = await fetch(host.url + path, init);
          const body = await response.json();
          if (
            String(value?.clientMessageId).startsWith(
              "form-general-message-",
            ) &&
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
            body.messages.unshift({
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
            });
          }
          return { status: response.status, body };
        },
        undefined,
        "1.1",
        undefined,
        createConformanceRun({ pollMs: 5, deadlineMs: 100 }),
      );
      expect(sent).toBeDefined();
      expect(result.failures).toEqual([FORM_SCENARIOS.general]);
    } finally {
      await host.close();
    }
  });

useFastConformance();

for (const variant of [
  "root-duplicate",
  "child-duplicate",
  "root-deduplicated",
  "child-deduplicated",
  "clean",
  "hidden-children",
] as const)
  it(`checks stored creation identities with ${variant}`, async () => {
    const host = await createFixtureServer({ testMode: true });
    let injected = false;
    const stored = new Set<string>();
    try {
      const result = await runFormFillSuite(
        async (path, init) => {
          const body = init?.body ? JSON.parse(init.body) : undefined;
          const target = String(body?.clientCreationId).startsWith(
            variant.startsWith("child-") ? "form-child-a-" : "form-create-a-",
          );
          if (
            target &&
            variant !== "clean" &&
            variant !== "hidden-children" &&
            !injected
          ) {
            injected = true;
            const sent = variant.endsWith("duplicate")
              ? {
                  ...body,
                  clientCreationId: `forgotten-${body.clientCreationId}`,
                }
              : body;
            const response = await fetch(host.url + path, {
              ...init,
              body: JSON.stringify(sent),
            });
            stored.add((await response.json()).id);
            return { status: 503, body: null };
          }
          const response = await fetch(host.url + path, init);
          let value = await response.json();
          if (target && typeof value?.id === "string") stored.add(value.id);
          if (
            variant === "hidden-children" &&
            path.startsWith("/conversations?subject=") &&
            Array.isArray(value)
          )
            value = value.filter(
              (item: { parentConversationId?: string }) =>
                !item.parentConversationId,
            );
          return { status: response.status, body: value };
        },
        undefined,
        "1.1",
        undefined,
        createConformanceRun({ pollMs: 2, deadlineMs: 100 }),
      );
      const failures =
        variant === "root-duplicate"
          ? [FORM_SCENARIOS.filtering, FORM_SCENARIOS.child]
          : variant === "child-duplicate"
            ? [FORM_SCENARIOS.child]
            : [];
      expect(result.failures).toEqual(failures);
      if (variant.includes("duplicate")) {
        expect(injected).toBe(true);
        expect(stored.size).toBe(variant.endsWith("duplicate") ? 2 : 1);
      }
    } finally {
      await host.close();
    }
  });

it("uses a fresh creation subject when the same store is checked again", async () => {
  const host = await createFixtureServer({ testMode: true });
  const keys = new Set<string>();
  try {
    for (let run = 0; run < 2; run++) {
      const result = await runFormFillSuite(
        async (path, init) => {
          const sent = init?.body ? JSON.parse(init.body) : undefined;
          if (String(sent?.clientCreationId).startsWith("form-create-a-"))
            keys.add(sent.subject.key);
          const response = await fetch(host.url + path, init);
          return { status: response.status, body: await response.json() };
        },
        undefined,
        "1.1",
        undefined,
        createConformanceRun({ pollMs: 2, deadlineMs: 100 }),
      );
      expect(result.failures).toEqual([]);
    }
    expect(keys.size).toBe(2);
  } finally {
    await host.close();
  }
});
it("rereads an unavailable child creation list within its observation bound", async () => {
  const host = await createFixtureServer({ testMode: true });
  let child = false;
  let unavailable = 0;
  try {
    const result = await runFormFillSuite(
      async (path, init) => {
        const sent = init?.body ? JSON.parse(init.body) : undefined;
        if (String(sent?.clientCreationId).startsWith("form-child-a-"))
          child = true;
        if (
          child &&
          path.startsWith("/conversations?subject=") &&
          unavailable++ === 0
        )
          return { status: 503, body: null };
        const response = await fetch(host.url + path, init);
        return { status: response.status, body: await response.json() };
      },
      undefined,
      "1.1",
      undefined,
      createConformanceRun({ pollMs: 2, deadlineMs: 100 }),
    );
    expect(result.failures).toEqual([]);
    expect(unavailable).toBeGreaterThan(1);
  } finally {
    await host.close();
  }
});
