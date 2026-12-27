import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

for (const action of [
  "stopPlan",
  "send",
  "reply",
  "tool.call",
  "plan.final",
] as const)
  it(`preserves a synchronous intent adapter failure from ${action}`, () => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
        import { createWaypointClient } from "./src/core/client.ts";
        import { config, createManualClock, flush } from "./tests/support/client.ts";
        import { fresh, recordOf } from "./tests/support/host-plans.ts";
        import samples from "./tests/protocol/samples.json" with { type: "json" };
        const action = ${JSON.stringify(action)};
        const original = new Error("intent adapter");
        const unhandled = [];
        const diagnostics = [];
        process.on("unhandledRejection", error => unhandled.push(error === original));
        console.error = (name, error) => diagnostics.push([name, error === original]);
        const until = async check => {
          const end = Date.now() + 2000;
          while (!check()) {
            if (Date.now() > end) throw new Error("intent state not reached");
            await new Promise(resolve => setImmediate(resolve));
          }
        };
        const base = config();
        const clock = createManualClock(100);
        const record = recordOf(fresh());
        let calls = 0;
        const sends = [];
        let receive;
        const client = createWaypointClient({ ...base, conversationId: "c",
          platform: { ...base.platform, clock: clock.clock },
          transport: { ...base.transport,
            negotiate: async () => ({ protocol: "1.0", agreementId: "binding", capabilities: ["plans", "plan-recovery"] }),
            send: async reply => { sends.push(reply.kind); return { id: reply.clientReplyId }; },
            subscribe: (_id, listener) => { receive = listener; return () => {}; },
          },
          reads: { manifest: [samples.ManifestEntry], request: async () => ({ title: "Safe" }) },
          plans: {
            read: async () => structuredClone(record), request: async () => {}, heartbeat: async () => {},
            intent: () => {
              calls++;
              if (action !== "stopPlan" && calls === 1) return Promise.reject({ status: 401 });
              throw original;
            },
          },
        });
        await client.ready;
        client.setPlan(structuredClone(record));
        await until(() => {
          const review = client.keepChangesReview();
          return !("disabled" in review) || review.disabled !== "loading";
        });
        if (action !== "stopPlan") {
          await client.declinePlan();
          await until(() => client.getSnapshot().intentOverlays[record.id]?.lastProblem?.cause === "sign-in");
        }
        let outcome;
        try {
          if (action === "stopPlan") outcome = await client.stopPlan();
          if (action === "send") { await client.setDraft("Question"); outcome = await client.send(); }
          if (action === "reply") outcome = await client.reply({ kind: "message", clientReplyId: "direct", clientMessageId: "direct", content: "Question" });
          if (action === "tool.call") receive({ type: "frame", frame: { protocol: "1.0", sequence: 1, type: action, call: samples.ToolCall } });
          if (action === "plan.final") receive({ type: "frame", frame: { protocol: "1.0", sequence: 1, type: action, plan: record } });
          outcome = outcome === undefined ? "resolved" : outcome;
        } catch (error) { outcome = error === original ? "original" : "other error"; }
        await until(() => calls === (action === "stopPlan" ? 1 : 2));
        await flush(20);
        const snapshot = client.getSnapshot();
        const overlay = snapshot.intentOverlays[record.id];
        const output = { outcome, calls, delivery: overlay?.delivery, cause: overlay?.lastProblem?.cause ?? null,
          sends, unhandled, sending: snapshot.sending,
          intentDiagnostics: diagnostics.filter(([name]) => name === "Waypoint plans.intent failed").map(([, same]) => same),
        };
        client.dispose();
        console.log(JSON.stringify(output));
      `,
      ],
      {
        encoding: "utf8",
        timeout: 5000,
        cwd: fileURLToPath(new URL("../..", import.meta.url)),
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      outcome:
        action === "send" ? true : action === "reply" ? "original" : "resolved",
      calls: action === "stopPlan" ? 1 : 2,
      delivery: "sending",
      cause: action === "stopPlan" ? null : "sign-in",
      sends:
        action === "send" || action === "reply"
          ? ["message"]
          : action === "tool.call"
            ? ["tool-result"]
            : [],
      unhandled: action === "stopPlan" ? [true] : [],
      sending: false,
      intentDiagnostics: action === "stopPlan" ? [true] : [false, true],
    });
  });

it("keeps a startup clock failure ahead of connection and read work", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import { createWaypointClient } from "./src/core/client.ts";
    import { config, createManualClock, flush } from "./tests/support/client.ts";
    const base = config();
    const clock = createManualClock(100);
    const original = new Error("startup clock");
    const diagnostics = [];
    console.error = (name, error) => diagnostics.push([name, error === original]);
    let armed = false;
    let subscriptions = 0;
    let reads = 0;
    const client = createWaypointClient({ ...base,
      platform: { ...base.platform, clock: { ...clock.clock, now: () => {
        if (armed) { armed = false; throw original; }
        return clock.clock.now();
      } } },
      transport: { ...base.transport,
        negotiate: async () => {
          queueMicrotask(() => { armed = true; });
          return { protocol: "1.0", capabilities: [] };
        },
        subscribe: () => { subscriptions++; return () => {}; },
        read: (...args) => { reads++; return base.transport.read(...args); },
      },
    });
    await client.ready;
    const before = { subscriptions, reads, loaded: !!client.getSnapshot().conversation };
    await clock.advance(60000);
    await flush();
    const after = { subscriptions, reads, loaded: !!client.getSnapshot().conversation };
    client.dispose();
    console.log(JSON.stringify({ before, after, diagnostics }));
  `,
    ],
    {
      encoding: "utf8",
      timeout: 5000,
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    before: { subscriptions: 0, reads: 0, loaded: false },
    after: { subscriptions: 0, reads: 1, loaded: true },
    diagnostics: [["Waypoint platform.clock.now failed", true]],
  });
});

it("preserves a synchronous intent failure during authenticated renewal", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import { createWaypointClient } from "./src/core/client.ts";
    import { config, createManualClock, flush } from "./tests/support/client.ts";
    import { fresh, recordOf } from "./tests/support/host-plans.ts";
    const base = config();
    const clock = createManualClock(100);
    const record = recordOf(fresh());
    const original = new Error("renewal intent");
    const unhandled = [];
    const diagnostics = [];
    process.on("unhandledRejection", error => unhandled.push(error === original));
    console.error = (name, error) => diagnostics.push([name, error === original]);
    const until = async check => {
      const end = Date.now() + 2000;
      while (!check()) {
        if (Date.now() > end) throw new Error("renewal state not reached");
        await new Promise(resolve => setImmediate(resolve));
      }
    };
    let negotiations = 0;
    let subscriptions = 0;
    let intents = 0;
    let refuse = false;
    const client = createWaypointClient({ ...base, conversationId: "c",
      platform: { ...base.platform, clock: clock.clock },
      transport: { ...base.transport,
        negotiate: async () => ({ protocol: "1.0", agreementId: "binding-" + (++negotiations), capabilities: ["plans", "plan-recovery"] }),
        subscribe: () => { subscriptions++; return () => {}; },
        read: (...args) => {
          if (refuse) { refuse = false; return Promise.reject({ code: "agreement-expired", id: "read" }); }
          return base.transport.read(...args);
        },
      },
      plans: { read: async () => structuredClone(record), request: async () => {}, heartbeat: async () => {},
        intent: () => {
          intents++;
          if (intents === 1) return Promise.reject({ status: 401 });
          throw original;
        },
      },
    });
    await client.ready;
    client.setPlan(structuredClone(record));
    await until(() => client.keepChangesReview().disabled !== "loading");
    await client.declinePlan();
    await until(() => client.getSnapshot().intentOverlays[record.id]?.lastProblem?.cause === "sign-in");
    refuse = true;
    const outcome = await client.refresh();
    await until(() => intents === 2);
    await flush(20);
    const overlay = client.getSnapshot().intentOverlays[record.id];
    console.log(JSON.stringify({ outcome: outcome.kind, negotiations, subscriptions, intents,
      delivery: overlay?.delivery, cause: overlay?.lastProblem?.cause, unhandled,
      originalDiagnostics: diagnostics.filter(([name, same]) => name === "Waypoint plans.intent failed" && same).length,
    }));
    client.dispose();
  `,
    ],
    {
      encoding: "utf8",
      timeout: 5000,
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    outcome: "unavailable",
    negotiations: 2,
    subscriptions: 1,
    intents: 2,
    delivery: "sending",
    cause: "sign-in",
    unhandled: [true],
    originalDiagnostics: 1,
  });
});
