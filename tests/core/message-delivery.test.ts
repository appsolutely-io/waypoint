import { spawnSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createMemoryStorage,
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import type {
  ReplyDelivery,
  ReplyInput,
  TransportEvent,
} from "../../src/core/client";
import { MAX_ATTACHMENTS } from "../../src/core/attachment-shape";
import { webLocks } from "../support/web-locks";
import { config, createManualClock, flush } from "../support/client";

const captureCallbackErrors = `console.error = (message) => process.stderr.write(message + "\\n");`;
const subscriberDiagnostic = "Waypoint snapshot subscriber failed\n";

const clients: WaypointClient[] = [];
afterEach(() => {
  clients.splice(0).forEach((client) => client.dispose());
  vi.unstubAllGlobals();
});
const track = (client: WaypointClient) => {
  clients.push(client);
  return client;
};
const message = {
  kind: "message",
  clientReplyId: "direct",
  clientMessageId: "direct",
  content: "A direct message",
} as const;

it("contains an unawaited acknowledgement callback error after another storage writer", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import { createMemoryStorage, createWaypointClient } from "./src/core/client.ts";
    import { config, flush } from "./tests/support/client.ts";
    ${captureCallbackErrors}
    const unhandled = [];
    const original = new Error("ack-publication");
    process.on("unhandledRejection", error => unhandled.push(error.message));
    const base = config();
    const memory = createMemoryStorage();
    const key = JSON.stringify(["waypoint", base.accountId, base.conversationId]);
    let durable = { pending: [] };
    const storage = { ...memory, compareAndSet: async (key, expected, value) => {
      const committed = await memory.compareAndSet(key, expected, value);
      if (committed) durable = JSON.parse(value);
      return committed;
    }};
    const client = createWaypointClient({ ...base, storage, transport: { ...base.transport,
      read: async id => ({ protocol: "1.0", id, title: "Chat", messages: [{ id: "stored", clientMessageId: "known", role: "user", content: "Known", blocks: [], createdAt: 0 }] }),
    }});
    await client.ready;
    await memory.set(key, JSON.stringify({ revision: 100, draft: "", restored: [], pending: [{ id: "known", content: "Known", open: [], failure: { code: "refused", id: "known" } }] }));
    durable = { pending: [{}] };
    let thrown = false;
    const off = client.subscribe(() => {
      if (!thrown && durable.pending.length === 0) { thrown = true; throw original; }
    });
    await client.setDraft("Another writer");
    await flush(40);
    off();
    const pending = client.getSnapshot().pending;
    client.dispose();
    console.log(JSON.stringify({ thrown, unhandled, pending }));
  `,
    ],
    { encoding: "utf8", timeout: 4000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe(subscriberDiagnostic);
  expect(JSON.parse(result.stdout)).toEqual({
    thrown: true,
    unhandled: [],
    pending: [],
  });
});

for (const source of ["transport", "storage", "upload"] as const)
  it(`reports automatic ${source} failures before the late callback handler`, () => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
        import { Session } from "node:inspector/promises";
        import { createMemoryStorage, createWaypointClient } from "./src/core/client.ts";
        import { config, flush } from "./tests/support/client.ts";
    ${captureCallbackErrors}
        const source = ${JSON.stringify(source)};
        const expectedDiagnostics = [];
        const unhandled = [];
        process.on("unhandledRejection", error => unhandled.push(error.message));
        const session = new Session();
        session.connect();
        await session.post("Debugger.enable");
        await session.post("Profiler.enable");
        await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
        const calls = async () => {
          const { result } = await session.post("Profiler.takePreciseCoverage");
          let count = 0;
          for (const script of result) {
            if (!script.url.endsWith("/src/core/client.ts")) continue;
            const { scriptSource } = await session.post("Debugger.getScriptSource", { scriptId: script.scriptId });
            for (const fn of script.functions) {
              const range = fn.ranges[0];
              // The TypeScript loader can name an otherwise anonymous arrow after compilation.
              const suffix = scriptSource.slice(range.endOffset, range.endOffset + 64).replaceAll(" ", "");
              if (fn.functionName === "containAutomaticError" || suffix.startsWith(',"containAutomaticError")')) count += range.count;
            }
          }
          return count;
        };
        const base = config();
        const memory = createMemoryStorage();
        let armed = false;
        let accepted = false;
        let sends = 0;
        let uploads = 0;
        const client = createWaypointClient({ ...base,
          storage: { ...memory, compareAndSet: async (...args) => {
            if (armed && source === "storage") { expectedDiagnostics.push("storage.compareAndSet"); throw new Error("storage failure"); }
            return memory.compareAndSet(...args);
          }},
          attachments: { upload: async () => {
            uploads++;
            expectedDiagnostics.push("upload");
            throw { code: "rate-limited", retryAfter: 30 };
          }},
          transport: { ...base.transport, send: async reply => {
            sends++;
            if (armed && source === "transport") { expectedDiagnostics.push("transport.send"); throw { code: "refused" }; }
            accepted = true;
            return { id: reply.clientReplyId };
          }},
        });
        await client.ready;
        await client.setDraft("A message");
        await calls();
        armed = true;
        await client.send(source === "upload" ? [{ name: "report.txt", mediaType: "text/plain", data: new Uint8Array([1]) }] : undefined);
        await flush(50);
        const { pending, problem, sending } = client.getSnapshot();
        const failure = pending[0]?.failure?.code;
        const operationalCalls = await calls();
        armed = false;
        await client.setDraft("Callback control");
        let callbackThrown = false;
        const off = client.subscribe(() => {
          if (accepted && !callbackThrown) {
            callbackThrown = true;
            expectedDiagnostics.push("snapshot subscriber");
            throw new Error("late callback control");
          }
        });
        await client.send();
        await flush(50);
        off();
        const callbackCalls = await calls();
        client.dispose();
        await session.post("Profiler.stopPreciseCoverage");
        session.disconnect();
        console.log(JSON.stringify({ failure, problem: problem?.id, sending, sends, uploads, operationalCalls, callbackThrown, callbackCalls, unhandled, expectedDiagnostics }));
      `,
      ],
      { encoding: "utf8", timeout: 4000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const { expectedDiagnostics } = JSON.parse(result.stdout) as {
      expectedDiagnostics: string[];
    };
    expect(result.stderr).toBe(
      expectedDiagnostics.map((name) => `Waypoint ${name} failed\n`).join(""),
    );
    const output = JSON.parse(result.stdout);
    expect(output.operationalCalls).toBe(0);
    expect(output.callbackThrown).toBe(true);
    expect(output.callbackCalls).toBeGreaterThan(0);
    expect(output.unhandled).toEqual([]);
    expect(output.sending).toBe(false);
    expect(output.failure).toBe(
      source === "transport"
        ? "refused"
        : source === "upload"
          ? "rate-limited"
          : "unavailable",
    );
    if (source === "storage") expect(output.problem).toBe("storage-write");
    expect(output.sends).toBe(source === "transport" ? 2 : 1);
    expect(output.uploads).toBe(source === "upload" ? 1 : 0);
  });

for (const method of ["reply", "replyOutcome"] as const)
  for (const replaced of [false, true])
    it(`preserves current entries when ${method} preparation ${replaced ? "replaces an accepted id" : "adds a new id"} and a stream arrives`, async () => {
      const base = config();
      let receive!: (event: TransportEvent) => void;
      let firstStored = false;
      const send = vi.fn(
        async (reply: Parameters<typeof base.transport.send>[0]) => {
          if (reply.clientReplyId === "second") firstStored = true;
          return { id: reply.clientReplyId };
        },
      );
      const client = track(
        createWaypointClient({
          ...base,
          transport: {
            ...base.transport,
            negotiate: async () => ({
              protocol: "1.2",
              capabilities: ["client-message-ids"],
            }),
            read: async (id) => ({
              protocol: "1.2",
              id,
              title: "Chat",
              messages: firstStored
                ? [
                    {
                      id: "stored-first",
                      clientMessageId: "first",
                      role: "user" as const,
                      content: "First",
                      blocks: [],
                      createdAt: 0,
                    },
                  ]
                : [],
            }),
            send,
            subscribe: (_id, listener) => {
              receive = listener;
              return () => {};
            },
          },
        }),
      );
      await client.ready;
      const direct = (id: string) =>
        ({
          kind: "message",
          clientReplyId: id,
          clientMessageId: id,
          content: id,
        }) as const;
      await client.reply(direct("first"));
      await client.reply(direct("second"));
      expect(
        client
          .getSnapshot()
          .awaitedReplies?.map((entry) => [entry.id, entry.status]),
      ).toEqual([
        ["first", "stored"],
        ["second", "sent"],
      ]);
      const id = replaced ? "second" : "new";
      const original = new Error("entry-preparation");
      let armed = true;
      const off = client.subscribe(() => {
        if (
          !armed ||
          !client
            .getSnapshot()
            .awaitedReplies?.some(
              (entry) => entry.id === id && entry.status === "sending",
            )
        )
          return;
        armed = false;
        receive({
          type: "frame",
          frame: {
            type: "message.start",
            protocol: "1.2",
            sequence: 1,
            messageId: "streamed-second",
            clientMessageId: "second",
            role: "user",
          },
        });
        throw original;
      });
      await expect(client[method](direct(id))).rejects.toBe(original);
      off();
      expect(send).toHaveBeenCalledTimes(2);
      expect(client.getSnapshot().awaitedReplies).toEqual([
        expect.objectContaining({
          id: "second",
          status: "sent",
          streamedAs: "streamed-second",
        }),
      ]);
      expect(client.getSnapshot().conversation?.messages.at(-1)?.id).toBe(
        "streamed-second",
      );
      expect(client.getSnapshot().problem).toBeNull();
    });

for (const method of ["send", "retry"] as const)
  for (const echoes of [false, true])
    for (const phase of ["acceptance", "claim", "cleanup"] as const)
      it(`contains the automatic ${method} ${phase} publication error ${echoes ? "with" : "without"} client message ids`, () => {
        const result = spawnSync(
          process.execPath,
          [
            "--import",
            "tsx",
            "--input-type=module",
            "-e",
            `
          import { createMemoryStorage, createWaypointClient } from "./src/core/client.ts";
          import { config, flush } from "./tests/support/client.ts";
    ${captureCallbackErrors}
          const phase = ${JSON.stringify(phase)};
          const method = ${JSON.stringify(method)};
          const unhandled = [];
          process.on("unhandledRejection", error => unhandled.push(error.message));
          const original = new Error("automatic-publication");
          const cleanup = new Error("secondary-publication");
          const memory = createMemoryStorage();
          let durable = { pending: [] };
          const storage = { ...memory, compareAndSet: async (key, expected, value) => {
            const committed = await memory.compareAndSet(key, expected, value);
            if (committed) durable = JSON.parse(value);
            return committed;
          }};
          const base = config();
          let accepted = false;
          let sends = 0;
          let readsAfterAcceptance = 0;
          let failures = 0;
          const settings = { ...base, storage, transport: { ...base.transport,
            negotiate: async () => ({ protocol: "1.0", capabilities: ${echoes ? '["client-message-ids"]' : "[]"} }),
            send: async reply => { sends++; accepted = true; return { id: reply.clientReplyId }; },
            read: async id => { if (accepted) readsAfterAcceptance++; return { protocol: "1.0", id, title: "Chat", messages: [] }; },
          }};
          const client = createWaypointClient(settings);
          await client.ready;
          if (method === "retry") {
            await storage.set(JSON.stringify(["waypoint", base.accountId, base.conversationId]), JSON.stringify({ revision: 1, draft: "", pending: [{ id: "retry-row", content: "Retry", failure: { code: "refused", id: "retry-row" }, open: [] }], restored: [] }));
            await client.switchConversation(base.conversationId);
          } else await client.setDraft("Send");
          const off = client.subscribe(() => {
            const snapshot = client.getSnapshot();
            if (phase === "acceptance" && accepted && snapshot.pending.length === 0) {
              failures++;
              throw failures === 1 ? original : cleanup;
            }
            if (phase === "claim" && durable.pending.some(row => row.open.length > 0)) {
              failures++;
              throw failures === 1 ? original : cleanup;
            }
            if (phase === "cleanup" && accepted && !snapshot.sending) {
              failures++;
              throw failures === 1 ? original : cleanup;
            }
          });
          const admitted = method === "send" ? await client.send() : (await client.retry("retry-row"), true);
          await flush(50);
          off();
          const before = { sending: client.getSnapshot().sending, pending: client.getSnapshot().pending.map(row => ({ id: row.id, failure: row.failure?.code })) };
          client.dispose();
          accepted = false;
          const reopened = createWaypointClient(settings);
          await reopened.ready;
          const reload = reopened.getSnapshot().pending.map(row => ({ id: row.id, failure: row.failure?.code }));
          reopened.dispose();
          console.log(JSON.stringify({ admitted, sends, readsAfterAcceptance, failures, unhandled, before, reload }));
        `,
          ],
          { encoding: "utf8", timeout: 4000 },
        );
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toBe(
          subscriberDiagnostic.repeat(JSON.parse(result.stdout).failures),
        );
        const output = JSON.parse(result.stdout);
        expect(output.admitted).toBe(true);
        expect(output.failures).toBeGreaterThan(0);
        expect(output.unhandled).toEqual([]);
        expect(output.before.sending).toBe(false);
        expect(output.sends).toBe(phase === "claim" ? 0 : 1);
        if (phase === "claim") {
          expect(output.before.pending).toEqual([
            expect.objectContaining({ failure: "unavailable" }),
          ]);
          expect(output.reload).toEqual(output.before.pending);
        } else {
          expect(output.readsAfterAcceptance).toBe(1);
          expect(output.before.pending).toEqual([]);
          expect(output.reload).toEqual([]);
        }
      });

for (const continuous of [false, true])
  it(`releases withdraw ownership after ${continuous ? "continuous" : "one"} subscriber error and allows another withdraw`, async () => {
    const base = config();
    const client = track(
      createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          send: async () => {
            throw { code: "refused", id: "refused-send" };
          },
        },
      }),
    );
    await client.ready;
    await client.setDraft("Withdraw me");
    await client.send();
    await vi.waitFor(() =>
      expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
    );
    const id = client.getSnapshot().pending[0]!.id;
    const original = new Error("withdraw-publication");
    const cleanup = new Error("withdraw-cleanup");
    let failures = 0;
    const off = client.subscribe(() => {
      if (!failures && client.getSnapshot().withdrawing.includes(id)) {
        failures++;
        throw original;
      }
      if (continuous && failures) {
        failures++;
        throw cleanup;
      }
    });
    await expect(client.withdraw(id)).rejects.toBe(original);
    off();
    expect(client.getSnapshot().withdrawing).toEqual([]);
    expect(client.getSnapshot().pending.map((row) => row.id)).toEqual([id]);
    await client.setDraft("Unrelated edit");
    expect(client.getSnapshot().pending.map((row) => row.id)).toEqual([id]);
    expect(client.getSnapshot().restored).toEqual([]);
    await client.withdraw(id);
    expect(client.getSnapshot().withdrawing).toEqual([]);
    expect(client.getSnapshot().pending).toEqual([]);
    expect(client.getSnapshot().restored).toEqual([
      expect.objectContaining({ content: "Withdraw me" }),
    ]);
  });

for (const method of ["reply", "replyOutcome"] as const)
  for (const echoes of [false, true])
    for (const continuous of [false, true])
      it(`cleans unsent ${method} preparation after ${continuous ? "continuous" : "one"} subscriber error ${echoes ? "with" : "without"} client message ids`, async () => {
        const base = config();
        const manual = createManualClock(60_000);
        const send = vi.fn(base.transport.send);
        const client = track(
          createWaypointClient({
            ...base,
            platform: { ...base.platform, clock: manual.clock },
            transport: {
              ...base.transport,
              negotiate: async () => ({
                protocol: "1.2",
                capabilities: echoes ? ["client-message-ids"] : [],
              }),
              read: async (id) => ({
                protocol: "1.2",
                id,
                title: "Chat",
                messages: [],
              }),
              send,
            },
          }),
        );
        await client.ready;
        const before = client.getSnapshot();
        const original = new Error("preparation-subscriber");
        const cleanup = new Error("cleanup-subscriber");
        let failures = 0;
        const off = client.subscribe(() => {
          if (
            !failures &&
            echoes &&
            !client
              .getSnapshot()
              .awaitedReplies?.some((entry) => entry.status === "sending")
          )
            return;
          if (!continuous && failures) return;
          throw failures++ ? cleanup : original;
        });
        await expect(client[method](message)).rejects.toBe(original);
        off();
        expect(failures).toBeGreaterThan(0);
        if (continuous) expect(failures).toBeGreaterThan(1);
        expect(send).not.toHaveBeenCalled();
        expect(client.getSnapshot()).toMatchObject({
          pending: before.pending,
          replyState: before.replyState,
          sending: before.sending,
          toolSteps: before.toolSteps,
          problem: before.problem,
        });
        expect(client.getSnapshot().awaitedReplies).toEqual(
          before.awaitedReplies,
        );
        expect(client.getSnapshot().replying).toBe(before.replying);
        await manual.advance(60_000);
        expect(client.getSnapshot().replyState).toBe(before.replyState);
        expect(client.getSnapshot().awaitedReplies).toEqual(
          before.awaitedReplies,
        );
        await expect(client[method](message)).resolves.toEqual(
          method === "reply" ? true : { accepted: true },
        );
        expect(send).toHaveBeenCalledOnce();
      });

for (const method of ["reply", "replyOutcome"] as const)
  it(`preserves the original ${method} gate publication error when cleanup also throws`, async () => {
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = track(
      createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          negotiate: async () => ({
            protocol: "1.0",
            capabilities: ["client-message-ids"],
          }),
          send,
        },
      }),
    );
    await client.ready;
    const before = client.getSnapshot();
    const original = new Error("gate-publication");
    const cleanup = new Error("gate-cleanup");
    let failures = 0;
    const off = client.subscribe(() => {
      throw failures++ ? cleanup : original;
    });
    await expect(client[method](message)).rejects.toBe(original);
    off();
    expect(failures).toBe(2);
    expect(send).not.toHaveBeenCalled();
    expect(client.getSnapshot().replyState).toBe(before.replyState);
    expect(client.getSnapshot().replying).toBe(false);
    expect(client.getSnapshot().awaitedReplies).toEqual(before.awaitedReplies);
    await client[method](message);
    expect(send).toHaveBeenCalledOnce();
  });

for (const method of ["reply", "replyOutcome"] as const)
  for (const echoes of [false, true])
    it(`retains accepted ${method} ownership after a subscriber error ${echoes ? "with" : "without"} client message ids`, async () => {
      const base = config();
      let accepted = false;
      const send = vi.fn(
        async (reply: Parameters<typeof base.transport.send>[0]) => {
          accepted = true;
          return { id: reply.clientReplyId };
        },
      );
      const client = track(
        createWaypointClient({
          ...base,
          transport: {
            ...base.transport,
            negotiate: async () => ({
              protocol: "1.0",
              capabilities: echoes ? ["client-message-ids"] : [],
            }),
            send,
          },
        }),
      );
      await client.ready;
      const original = new Error("accepted-publication");
      let thrown = false;
      const off = client.subscribe(() => {
        if (!accepted || thrown) return;
        thrown = true;
        throw original;
      });
      await expect(client[method](message)).rejects.toBe(original);
      off();
      expect(thrown).toBe(true);
      expect(send).toHaveBeenCalledOnce();
      expect(client.getSnapshot().problem).toBeNull();
      expect(client.getSnapshot().pending).toEqual([]);
      expect(client.getSnapshot().awaitedReplies).toEqual(
        echoes
          ? [
              expect.objectContaining({
                id: message.clientMessageId,
                status: "sent",
              }),
            ]
          : undefined,
      );
      expect(client.getSnapshot().replying).toBe(echoes ? false : undefined);
      await client.refresh();
      expect(send).toHaveBeenCalledOnce();
      if (echoes)
        expect(client.getSnapshot().awaitedReplies?.[0]?.status).toBe("sent");
    });

for (const reply of [
  {
    kind: "confirm",
    clientReplyId: "confirm",
    planId: "plan",
    confirmationToken: "token",
  },
  { kind: "form", clientReplyId: "form", blockId: "block", values: {} },
  {
    kind: "action",
    clientReplyId: "action",
    blockId: "block",
    actionId: "action",
  },
  { kind: "tool-result", clientReplyId: "tool", callId: "call", result: null },
  { kind: "plan.values", clientReplyId: "values", planId: "plan", steps: [] },
  {
    kind: "form-fill",
    clientReplyId: "fill",
    request: {
      requestId: "fill",
      text: "Fill",
      references: [],
      attachments: [],
      fields: [{ name: "name", label: "Name", tier: "low", value: "" }],
    },
  },
  { kind: "stop", clientReplyId: "stop", messageId: "assistant" },
] as const satisfies readonly ReplyInput[])
  it(`releases an undispatched ${reply.kind} reply after observer publication fails`, async () => {
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = track(
      createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          negotiate: async () => ({
            protocol: "1.2",
            agreementId: "binding",
            capabilities: ["reply-stop", "form-fill", "client-message-ids"],
          }),
          read: async (id) => ({
            protocol: "1.2",
            id,
            title: "Chat",
            messages: [],
            ...(reply.kind === "form-fill" && { mode: "form-fill" as const }),
          }),
          send,
        },
      }),
    );
    await client.ready;
    const before = client.getSnapshot();
    const detach = client.on((event) => {
      if (event.type === "reply") throw new Error("observer");
    });
    const original = new Error("observer-publication");
    const off = client.subscribe(() => {
      throw original;
    });
    await expect(client.reply(reply)).rejects.toBe(original);
    off();
    detach();
    expect(send).not.toHaveBeenCalled();
    expect(client.getSnapshot().awaitedReplies).toEqual(before.awaitedReplies);
    expect(client.getSnapshot().replyState).toBe(before.replyState);
    expect(client.getSnapshot().problem).toBe(before.problem);
    await expect(client.reply(reply)).resolves.toBe(true);
    expect(send).toHaveBeenCalledOnce();
  });

for (const ending of ["switch", "revisit", "dispose"] as const)
  it(`settles a never-ending direct send when its visit ends by ${ending}`, async () => {
    const base = config();
    const send = vi.fn(() => new Promise<ReplyDelivery>(() => {}));
    const client = track(
      createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          negotiate: async () => ({
            protocol: "1.0",
            capabilities: ["client-message-ids"],
          }),
          send,
        },
      }),
    );
    await client.ready;
    let result: boolean | undefined;
    void client.reply(message).then((value) => {
      result = value;
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    if (ending === "dispose") client.dispose();
    else
      await client.switchConversation(
        ending === "switch" ? "conversation-b" : "conversation-a",
      );
    await vi.waitFor(() => expect(result).toBe(false));
  });

for (const outcome of ["success", "failure"] as const)
  it(`ignores a late direct ${outcome} after returning false locally`, async () => {
    const base = config();
    let accept!: (value: ReplyDelivery) => void;
    let reject!: (error: unknown) => void;
    const send = vi.fn(
      () =>
        new Promise<ReplyDelivery>((resolve, fail) => {
          accept = resolve;
          reject = fail;
        }),
    );
    const client = track(
      createWaypointClient({ ...base, transport: { ...base.transport, send } }),
    );
    await client.ready;
    let result: boolean | undefined;
    void client.reply(message).then((value) => {
      result = value;
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await client.switchConversation("conversation-b");
    await vi.waitFor(() => expect(result).toBe(false));
    const before = client.getSnapshot();
    const changed = vi.fn();
    const unsubscribe = client.subscribe(changed);
    if (outcome === "success") accept({ id: "late" });
    else reject({ code: "refused", id: "late" });
    await flush();
    expect(client.getSnapshot()).toBe(before);
    expect(changed).not.toHaveBeenCalled();
    unsubscribe();
  });

for (const method of ["send", "reply", "replyOutcome"] as const)
  it(`ignores transport acceptance after disposal through ${method}`, async () => {
    const base = config();
    let accept!: () => void;
    const read = vi.fn(base.transport.read);
    const send = vi.fn(
      (reply: Parameters<typeof base.transport.send>[0]) =>
        new Promise<{ id: string }>((resolve) => {
          accept = () => resolve({ id: reply.clientReplyId });
        }),
    );
    const client = track(
      createWaypointClient({
        ...base,
        transport: { ...base.transport, read, send },
      }),
    );
    await client.ready;
    await client.setDraft("Hi");
    const sent = method === "send" ? client.send() : client[method](message);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const changed = vi.fn();
    client.subscribe(changed);
    client.dispose();
    const snapshot = client.getSnapshot();
    const publications = changed.mock.calls.length;
    const reads = read.mock.calls.length;
    accept();
    await sent;
    await flush();
    expect(client.getSnapshot()).toBe(snapshot);
    expect(changed).toHaveBeenCalledTimes(publications);
    expect(read).toHaveBeenCalledTimes(reads);
    expect(send).toHaveBeenCalledTimes(1);
  });

it("ends the post-send read with the visit without reporting its timeout on the next conversation", async () => {
  const base = config();
  const manual = createManualClock();
  let blockRead = false;
  const read = vi.fn((id: string) =>
    blockRead && id === "conversation-a"
      ? new Promise<Awaited<ReturnType<typeof base.transport.read>>>(() => {})
      : base.transport.read(id),
  );
  const client = track(
    createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: manual.clock },
      transport: { ...base.transport, read },
    }),
  );
  await client.ready;
  blockRead = true;
  let result: boolean | undefined;
  void client.reply(message).then((value) => {
    result = value;
  });
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await client.switchConversation("conversation-b");
  await vi.waitFor(() => expect(result).toBe(false));
  await manual.advance(30000);
  expect(client.getSnapshot().problem).toBeNull();
});

it("settles a direct card answer locally even when it never settles at the transport", async () => {
  const base = config();
  const send = vi.fn(() => new Promise<ReplyDelivery>(() => {}));
  const client = track(
    createWaypointClient({ ...base, transport: { ...base.transport, send } }),
  );
  await client.ready;
  let accepted: boolean | undefined;
  void client
    .replyOutcome({
      kind: "action",
      clientReplyId: "card",
      blockId: "choice",
      actionId: "yes",
    })
    .then((outcome) => {
      accepted = outcome.accepted;
    });
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  await client.switchConversation("conversation-b");
  await vi.waitFor(() => expect(accepted).toBe(false));
});

it("preserves accepted delivery and contains a background subscriber error", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import { createWaypointClient } from "./src/core/client.ts";
    import { config, flush } from "./tests/support/client.ts";
    ${captureCallbackErrors}
    const unhandled = [];
    process.on("unhandledRejection", error => unhandled.push(error.message));
    let accepted = false;
    let sends = 0;
    const base = config();
    const client = createWaypointClient({ ...base, transport: {
      ...base.transport,
      send: async reply => { sends++; accepted = true; return { id: reply.clientReplyId }; },
    }});
    await client.ready;
    await client.setDraft("Hi");
    let thrown = false;
    client.subscribe(() => {
      if (!accepted || thrown) return;
      thrown = true;
      throw new Error("subscriber");
    });
    const admitted = await client.send();
    await flush();
    const { pending, problem, sending } = client.getSnapshot();
    client.dispose();
    console.log(JSON.stringify({ admitted, sends, unhandled, pending, problem, sending }));
  `,
    ],
    { encoding: "utf8", timeout: 4000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe(subscriberDiagnostic);
  expect(JSON.parse(result.stdout)).toEqual({
    admitted: true,
    sends: 1,
    unhandled: [],
    pending: [],
    problem: null,
    sending: false,
  });
});

for (const method of ["reply", "replyOutcome"] as const)
  it(`preserves accepted delivery when a subscriber throws through ${method}`, async () => {
    const base = config();
    let accepted = false;
    const client = track(
      createWaypointClient({
        ...base,
        transport: {
          ...base.transport,
          negotiate: async () => ({
            protocol: "1.0",
            capabilities: ["client-message-ids"],
          }),
          send: async (reply) => {
            accepted = true;
            return { id: reply.clientReplyId };
          },
        },
      }),
    );
    await client.ready;
    let thrown = false;
    client.subscribe(() => {
      if (!accepted || thrown) return;
      thrown = true;
      throw new Error("subscriber");
    });
    await expect(client[method](message)).rejects.toThrow("subscriber");
    expect(client.getSnapshot().problem).toBeNull();
    expect(client.getSnapshot().awaitedReplies?.[0]?.status).toBe("sent");
  });

for (const method of ["send", "reply", "replyOutcome"] as const)
  it(`keeps delivery accepted when only its following read publication throws through ${method}`, () => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `
      import { createMemoryStorage, createWaypointClient } from "./src/core/client.ts";
      import { config, flush } from "./tests/support/client.ts";
    ${captureCallbackErrors}
      const errors = [];
      process.on("unhandledRejection", error => errors.push(error.message));
      const storage = createMemoryStorage();
      const base = config();
      let accepted = false;
      let sends = 0;
      const settings = { ...base, storage, transport: {
        ...base.transport,
        negotiate: async () => ({ protocol: "1.0", capabilities: ["client-message-ids"] }),
        send: async reply => { sends++; accepted = true; return { id: reply.clientReplyId }; },
        read: async id => ({ protocol: "1.0", id, title: accepted ? "accepted-read" : "initial", messages: [] }),
      }};
      const client = createWaypointClient(settings);
      await client.ready;
      await client.setDraft("Hi");
      let acceptancePublications = 0;
      let readErrors = 0;
      client.subscribe(() => {
        const state = client.getSnapshot();
        if (!accepted) return;
        if (state.conversation?.title === "initial" && state.awaitedReplies?.some(row => row.status === "sent"))
          acceptancePublications++;
        if (state.conversation?.title === "accepted-read" && !readErrors) {
          readErrors++;
          throw new Error("read subscriber");
        }
      });
      let delivered = false;
      try {
        const outcome = await client.${method}(${method === "send" ? "" : '{ kind: "message", clientReplyId: "direct", clientMessageId: "direct", content: "Hi" }'});
        delivered = outcome === true || outcome.accepted === true;
      } catch (error) { errors.push(error.message); }
      await flush(20);
      const { conversation, problem, pending, awaitedReplies } = client.getSnapshot();
      const sent = awaitedReplies?.some(row => row.status === "sent") ?? false;
      client.dispose();
      const restored = createWaypointClient(settings);
      await restored.ready;
      await flush();
      const reloadedPending = restored.getSnapshot().pending;
      restored.dispose();
      console.log(JSON.stringify({ delivered, acceptancePublished: acceptancePublications > 0,
        readErrors, errors, sends, pending, reloadedPending, sent, problem, title: conversation?.title }));
    `,
      ],
      { encoding: "utf8", timeout: 4000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe(subscriberDiagnostic);
    expect(JSON.parse(result.stdout)).toEqual({
      delivered: true,
      acceptancePublished: true,
      readErrors: 1,
      errors: [],
      sends: 1,
      pending: [],
      reloadedPending: [],
      sent: true,
      problem: null,
      title: "accepted-read",
    });
  });

for (const echoes of [false, true])
  for (const scenario of [
    "acceptance",
    "claim",
    "claim-before-storage",
    "dispatch",
    "queued writes",
    "queued failures",
  ] as const)
    it(`recovers ${scenario} publication failures ${echoes ? "with" : "without"} client message ids`, () => {
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
        import { createMemoryStorage, createWaypointClient } from "./src/core/client.ts";
        import { config, flush } from "./tests/support/client.ts";
    ${captureCallbackErrors}
        const scenario = ${JSON.stringify(scenario)};
        const unhandled = [];
        process.on("unhandledRejection", error => unhandled.push(error.message));
        const memory = createMemoryStorage();
        let durable = { pending: [], draft: "" };
        let holdWrite = false;
        let release;
        const storage = { ...memory, compareAndSet: async (key, expected, value) => {
          if (holdWrite) {
            holdWrite = false;
            await new Promise(resolve => { release = resolve; });
          }
          const committed = await memory.compareAndSet(key, expected, value);
          if (committed) durable = JSON.parse(value);
          return committed;
        }};
        let accepted = false;
        let armed = false;
        let failures = 0;
        const contents = [];
        const base = config();
        const settings = { ...base, storage, transport: { ...base.transport,
          negotiate: async () => ({ protocol: "1.0", capabilities: ${echoes ? '["client-message-ids"]' : "[]"} }),
          send: async reply => { accepted = true; contents.push(reply.content); return { id: reply.clientReplyId }; },
        }};
        const client = createWaypointClient(settings);
        await client.ready;
        let output;
        if (scenario.startsWith("queued")) {
          const firstError = new Error("first-subscriber");
          const secondError = new Error("second-subscriber");
          holdWrite = true;
          const first = client.setDraft("first");
          const firstOutcome = first.then(() => "resolved", error => error === firstError ? "first error" : "wrong error");
          await flush(20);
          if (!release) throw new Error("write was not held");
          const second = client.setDraft("second");
          const secondOutcome = second.then(() => "resolved", error => error === secondError ? "second error" : "wrong error");
          const off = client.subscribe(() => {
            if (durable.draft === "first") { failures++; throw firstError; }
            if (scenario === "queued failures" && durable.draft === "second") { failures++; throw secondError; }
          });
          release();
          const outcomes = await Promise.all([firstOutcome, secondOutcome]);
          off();
          const recovery = await client.setDraft("third").then(() => "resolved", () => "rejected");
          const restored = createWaypointClient(settings);
          await restored.ready;
          output = { outcomes, recovery, durableDraft: durable.draft, restoredDraft: restored.getSnapshot().draft, contents };
          restored.dispose();
        } else {
          await client.setDraft("first");
          client.on(event => { if (event.type === "send") armed = true; });
          const off = client.subscribe(() => {
            const snapshot = client.getSnapshot();
            const claimed = durable.pending.some(row => row.open.length > 0);
            if ((scenario === "acceptance" && accepted) ||
                (scenario === "claim" && claimed) ||
                (scenario === "claim-before-storage" && snapshot.pending.some(row => row.failure === null)) ||
                (scenario === "dispatch" && armed && snapshot.sending)) {
              failures++;
              throw new Error("temporary-subscriber");
            }
          });
          const admitted = await client.send();
          await flush(40);
          off();
          const before = { contents: [...contents], sending: client.getSnapshot().sending,
            open: durable.pending.flatMap(row => row.open),
            failure: client.getSnapshot().pending[0]?.failure?.code ?? null };
          let recovery;
          if (scenario === "acceptance") {
            recovery = await client.setDraft("second").then(() => "resolved", () => "rejected");
            await client.send();
          } else {
            const id = client.getSnapshot().pending[0]?.id;
            if (!id) throw new Error("unsent row was lost");
            await client.retry(id);
          }
          await flush(40);
          const restored = createWaypointClient(settings);
          await restored.ready;
          output = { admitted, before, recovery: recovery ?? "retry", contents,
            sending: client.getSnapshot().sending, pending: client.getSnapshot().pending,
            restoredPending: restored.getSnapshot().pending, restoredDraft: restored.getSnapshot().draft,
          };
          restored.dispose();
        }
        client.dispose();
        console.log(JSON.stringify({ failures, output, unhandled }));
      `,
        ],
        { encoding: "utf8", timeout: 4000 },
      );
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toBe(
        subscriberDiagnostic.repeat(JSON.parse(result.stdout).failures),
      );
      const { failures, output, unhandled } = JSON.parse(result.stdout);
      expect(unhandled).toEqual([]);
      expect(failures).toBeGreaterThan(0);
      if (scenario.startsWith("queued")) {
        expect(output).toEqual({
          outcomes: [
            "first error",
            scenario === "queued failures" ? "second error" : "resolved",
          ],
          recovery: "resolved",
          durableDraft: "third",
          restoredDraft: "third",
          contents: [],
        });
      } else {
        expect(output.admitted).toBe(true);
        expect(output.before.sending).toBe(false);
        expect(output.before.open).toEqual([]);
        expect(output.before.contents).toEqual(
          scenario === "acceptance" ? ["first"] : [],
        );
        if (scenario !== "acceptance")
          expect(output.before.failure).toBe("unavailable");
        expect(output.recovery).toBe(
          scenario === "acceptance" ? "resolved" : "retry",
        );
        expect(output.contents).toEqual(
          scenario === "acceptance" ? ["first", "second"] : ["first"],
        );
        expect(output.sending).toBe(false);
        expect(output.pending).toEqual([]);
        expect(output.restoredPending).toEqual([]);
        expect(output.restoredDraft).toBe("");
      }
    });

for (const mode of ["ordinary", "attachment-only", "form-fill"] as const)
  it(`releases the ${mode} send gate when its initial publication throws`, async () => {
    const base = config();
    const send = vi.fn(base.transport.send);
    const { createFormSession } = await import("../../src/core/form-session");
    const session = createFormSession({
      fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
      ids: () => "form-request",
    });
    const client = track(
      createWaypointClient({
        ...base,
        formSession: session,
        attachments: { upload: async () => ({ id: "file" }) },
        transport: {
          ...base.transport,
          send,
          negotiate: async () => ({
            protocol: "1.1",
            capabilities: ["attachment-only-messages", "form-fill"],
          }),
          read: async (id) => ({
            protocol: "1.1",
            id,
            title: "Chat",
            messages: [],
            ...(mode === "form-fill" && { mode: "form-fill" as const }),
          }),
        },
      }),
    );
    await client.ready;
    if (mode !== "attachment-only") await client.setDraft("Hi");
    const files =
      mode === "attachment-only"
        ? [
            {
              name: "note.txt",
              mediaType: "text/plain",
              data: new Uint8Array([1]),
            },
          ]
        : undefined;
    const error = new Error("busy-subscriber");
    const off = client.subscribe(() => {
      if (client.getSnapshot().sending) throw error;
    });
    await expect(client.send(files)).rejects.toBe(error);
    off();
    expect(client.getSnapshot().sending).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(await client.send(files)).toBe(true);
    await flush(20);
    expect(send).toHaveBeenCalledOnce();
    expect(client.getSnapshot().sending).toBe(false);
  });

const reference = {
  id: "file-1",
  name: "report.txt",
  mediaType: "text/plain",
  size: 5,
};
const damaged = [
  ["invalid entry", [reference, { name: "broken.txt", size: -1 }]],
  ["invalid list", { name: "broken.txt" }],
  ["null list", null],
  [
    "over-limit list",
    Array.from({ length: MAX_ATTACHMENTS + 1 }, () => reference),
  ],
] as const;
async function restored(
  attachments: unknown,
  open: string[] = [],
  failure: "retryable" | "in-doubt" | null = "retryable",
) {
  const storage = createMemoryStorage();
  await storage.set(
    JSON.stringify(["waypoint", "account-a", "conversation-a"]),
    JSON.stringify({
      revision: 1,
      draft: "",
      pending: [
        {
          id: "restored",
          content: "Here is the report",
          failure: failure === null ? null : { code: failure, id: "restored" },
          open,
          attachments,
        },
      ],
    }),
  );
  const base = config();
  const send = vi.fn(base.transport.send);
  const settings = {
    ...base,
    storage,
    attachments: { upload: async () => ({ id: "new-file" }) },
    transport: { ...base.transport, send },
  };
  const client = track(createWaypointClient(settings));
  await client.ready;
  return { client, settings, send };
}

for (const [name, attachments] of damaged)
  it(`blocks a restored message with ${name}, including after another save`, async () => {
    const { client, settings, send } = await restored(attachments);
    expect(client.getSnapshot().pending[0]?.failure?.code).toBe(
      "attachments-lost",
    );
    expect(client.getSnapshot().pending[0]).toMatchObject({
      attachmentsUnavailable: true,
    });
    await client.retry("restored");
    await flush();
    expect(send).not.toHaveBeenCalled();
    await client.setDraft("Another draft");
    client.dispose();
    const reload = track(createWaypointClient(settings));
    await reload.ready;
    await reload.retry("restored");
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(reload.getSnapshot().pending[0]?.failure?.code).toBe(
      "attachments-lost",
    );
  });

for (const recovery of ["discard", "reselect"] as const)
  it(`keeps unavailable files blocking the edited draft across reload until ${recovery}`, async () => {
    const { client, settings, send } = await restored(null);
    await client.withdraw("restored");
    const item = client.getSnapshot().restored[0]!;
    expect(item).toBeDefined();
    await client.editRestored(item.id);
    expect(await client.send()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    await client.setDraft("Edited report");
    client.dispose();
    const reload = track(createWaypointClient(settings));
    await reload.ready;
    expect(await reload.send()).toBe(false);
    await reload.discardRestored("unrelated");
    expect(await reload.send()).toBe(false);
    if (recovery === "discard") {
      await reload.discardRestored(item.id);
      expect(reload.getSnapshot().draft).toBe("Edited report");
      expect(await reload.send()).toBe(true);
    } else {
      expect(
        await reload.send([
          {
            name: "replacement.txt",
            mediaType: "text/plain",
            data: new Uint8Array([1]),
          },
        ]),
      ).toBe(true);
    }
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]![0]).toMatchObject({ content: "Edited report" });
    expect(send.mock.calls[0]![0]).toMatchObject(
      recovery === "reselect"
        ? { attachments: [{ id: "new-file" }] }
        : { kind: "message" },
    );
  });

it("never retries or withdraws a damaged message with an unsettled delivery", async () => {
  const { client, send } = await restored(null, ["old-attempt"]);
  await client.retry("restored");
  await client.withdraw("restored");
  await flush();
  expect(send).not.toHaveBeenCalled();
  expect(client.getSnapshot().pending).toHaveLength(1);
  expect(client.getSnapshot().pending[0]).toMatchObject({
    attachmentsUnavailable: true,
    failure: { code: "in-doubt" },
  });
  expect(client.getSnapshot().restored).toEqual([]);
});

for (const failure of [null, "in-doubt"] as const)
  it(`preserves the unknown stored outcome ${failure} even when its open-attempt list is empty`, async () => {
    const { client, settings, send } = await restored(null, [], failure);
    expect(client.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
    await client.setDraft("An unrelated draft");
    client.dispose();
    const reload = track(createWaypointClient(settings));
    await reload.ready;
    await reload.retry("restored");
    await reload.withdraw("restored");
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(reload.getSnapshot().pending).toHaveLength(1);
    expect(reload.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
    expect(reload.getSnapshot().restored).toEqual([]);
  });

for (const attachments of [undefined, [], [reference]])
  it("keeps undamaged restored attachments sendable", async () => {
    const { client, send } = await restored(attachments);
    await client.retry("restored");
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]![0]).toMatchObject({
      content: "Here is the report",
    });
    if (attachments?.length)
      expect(send.mock.calls[0]![0]).toMatchObject({ attachments });
  });

for (const files of [
  null,
  ["report.txt", 7],
  Array.from({ length: MAX_ATTACHMENTS + 1 }, () => "report.txt"),
])
  it("retains damaged withdrawn-file requirements when editing a stored restored item", async () => {
    const storage = createMemoryStorage();
    await storage.set(
      JSON.stringify(["waypoint", "account-a", "conversation-a"]),
      JSON.stringify({
        revision: 1,
        draft: "",
        pending: [],
        restored: [{ id: "withdrawn", content: "A restored draft", files }],
      }),
    );
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = track(
      createWaypointClient({
        ...base,
        storage,
        transport: { ...base.transport, send },
      }),
    );
    await client.ready;
    await client.editRestored("withdrawn");
    expect(await client.send()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    await client.discardRestored("withdrawn");
    expect(await client.send()).toBe(true);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

for (const atomic of ["none", "compare-and-set", "web-locks"] as const)
  it(`reports concurrent storage as unsupported only with atomic capability ${atomic}`, async () => {
    vi.stubGlobal("navigator", {
      locks: atomic === "web-locks" ? webLocks() : undefined,
    });
    const memory = createMemoryStorage();
    const storage =
      atomic === "compare-and-set"
        ? memory
        : { get: memory.get, set: memory.set, remove: memory.remove };
    const client = track(createWaypointClient(config({ storage })));
    await client.ready;
    await client.setDraft("Kept with the available storage guarantees");
    expect(client.getSnapshot()).toMatchObject({
      storageConcurrencyUnsupported: atomic === "none",
      problem: null,
      draft: "Kept with the available storage guarantees",
    });
  });

it("keeps unsupported storage visible across successful sends and conversation switches", async () => {
  vi.stubGlobal("navigator", { locks: undefined });
  const memory = createMemoryStorage();
  const storage = { get: memory.get, set: memory.set, remove: memory.remove };
  const client = track(createWaypointClient(config({ storage })));
  await client.ready;
  await client.setDraft("A saved message");
  expect(await client.send()).toBe(true);
  await vi.waitFor(() => expect(client.getSnapshot().sending).toBe(false));
  expect(client.getSnapshot().storageConcurrencyUnsupported).toBe(true);
  expect(client.getSnapshot().problem).toBeNull();
  await client.switchConversation("conversation-b");
  expect(client.getSnapshot().storageConcurrencyUnsupported).toBe(true);
  expect(client.getSnapshot().problem).toBeNull();
});

it("does not replace a reply refusal with a storage capability warning", async () => {
  vi.stubGlobal("navigator", { locks: undefined });
  const memory = createMemoryStorage();
  const base = config();
  const client = track(
    createWaypointClient({
      ...base,
      storage: { get: memory.get, set: memory.set, remove: memory.remove },
      transport: {
        ...base.transport,
        send: async () => {
          throw { code: "refused" };
        },
      },
    }),
  );
  await client.ready;
  expect(await client.reply(message)).toBe(false);
  const refusal = client.getSnapshot().problem;
  expect(refusal?.code).toBe("refused");
  await client.setDraft("Keep the refusal visible");
  expect(client.getSnapshot().problem).toBe(refusal);
  expect(client.getSnapshot().storageConcurrencyUnsupported).toBe(true);
});

it("needs no storage coordination when no storage port is configured", async () => {
  const client = track(
    createWaypointClient({ ...config(), storage: undefined }),
  );
  await client.ready;
  expect(client.getSnapshot().storageConcurrencyUnsupported).toBe(false);
});

it("drops corrupt text-only restored items that no draft source references", async () => {
  const memory = createMemoryStorage();
  await memory.set(
    JSON.stringify(["waypoint", "account-a", "conversation-a"]),
    JSON.stringify({
      revision: 1,
      draft: "Keep this draft",
      pending: [],
      restored: [{ id: "r2", content: null }],
    }),
  );
  const client = track(createWaypointClient({ ...config(), storage: memory }));
  await client.ready;
  expect(client.getSnapshot().restored).toEqual([]);
  await client.editRestored("r2");
  expect(client.getSnapshot().draft).toBe("Keep this draft");
  expect(client.getSnapshot().draftAttachmentsUnavailable).toBe(false);
  expect(await client.send()).toBe(true);
});

for (const files of [["report.txt"], null])
  it("keeps corrupt restored text with file metadata discardable without a draft source", async () => {
    const memory = createMemoryStorage();
    await memory.set(
      JSON.stringify(["waypoint", "account-a", "conversation-a"]),
      JSON.stringify({
        revision: 1,
        draft: "Keep this draft",
        pending: [],
        restored: [{ id: "r2", content: null, files }],
      }),
    );
    const client = track(
      createWaypointClient({ ...config(), storage: memory }),
    );
    await client.ready;
    expect(client.getSnapshot().restored).toEqual([
      {
        id: "r2",
        content: "",
        files: Array.isArray(files) ? files : undefined,
        attachmentsUnavailable: true,
      },
    ]);
    await client.editRestored("r2");
    expect(await client.send()).toBe(false);
    await client.discardRestored("r2");
    expect(client.getSnapshot().draft).toBe("Keep this draft");
    expect(await client.send()).toBe(true);
  });

for (const restoredItems of [[{ id: "r1", content: 5 }], []])
  it("makes a damaged or missing restored source discardable without releasing its file requirement", async () => {
    const memory = createMemoryStorage();
    await memory.set(
      JSON.stringify(["waypoint", "account-a", "conversation-a"]),
      JSON.stringify({
        revision: 1,
        draft: "Keep this draft",
        pending: [],
        draftAttachmentSources: ["r1"],
        restored: restoredItems,
      }),
    );
    const settings = { ...config(), storage: memory };
    const client = track(createWaypointClient(settings));
    await client.ready;
    expect(client.getSnapshot().restored).toEqual([
      { id: "r1", content: "", attachmentsUnavailable: true, files: undefined },
    ]);
    expect(await client.send()).toBe(false);
    client.dispose();
    const reload = track(createWaypointClient(settings));
    await reload.ready;
    expect(reload.getSnapshot().draftAttachmentsUnavailable).toBe(true);
    await reload.discardRestored("r1");
    expect(reload.getSnapshot().draft).toBe("Keep this draft");
    expect(reload.getSnapshot().draftAttachmentsUnavailable).toBe(false);
    expect(await reload.send()).toBe(true);
  });

it("normalizes duplicate sources and invalid restored ids without orphaning a requirement", async () => {
  const memory = createMemoryStorage();
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  await memory.set(
    key,
    JSON.stringify({
      revision: 1,
      draft: "Keep this draft",
      pending: [],
      draftAttachmentSources: ["r1", "r1", "r2", null, 7],
      restored: [
        { id: "r1", content: 5 },
        { id: "r2", content: "Another message", files: ["report.txt"] },
        { id: 7, content: "Invalid id" },
      ],
    }),
  );
  const client = track(createWaypointClient({ ...config(), storage: memory }));
  await client.ready;
  expect(client.getSnapshot().restored.map((item) => item.id)).toEqual([
    "r1",
    "r2",
  ]);
  await client.discardRestored("r1");
  expect(await client.send()).toBe(false);
  await client.discardRestored("r2");
  expect(client.getSnapshot().draft).toBe("Keep this draft");
  expect(await client.send()).toBe(true);
});

it("preserves the conversation read problem when unavailable files cannot be retried", async () => {
  const { client, settings, send } = await restored(null, [], "in-doubt");
  settings.transport.read = async (id) => {
    throw new ConversationReadError(id, 404);
  };
  await client.refresh();
  expect(client.getSnapshot().conversationUnavailable).toBe(true);
  const problem = client.getSnapshot().problem;
  expect(problem).toMatchObject({
    code: "unavailable",
    id: "conversation-read",
  });
  await client.retry("restored");
  expect(client.getSnapshot().problem).toBe(problem);
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
  expect(send).not.toHaveBeenCalled();
});

for (const failure of [null, "in-doubt"] as const)
  it(`keeps uncertain ${failure} text after dismissing unavailable files`, async () => {
    const { client, settings, send } = await restored(null, [], failure);
    await client.retry("restored");
    expect(client.getSnapshot().problem).toMatchObject({
      code: "attachments-lost",
      id: "restored",
    });
    expect(client.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
    expect(send).not.toHaveBeenCalled();
    await client.dismiss("restored");
    expect(client.getSnapshot().pending).toEqual([]);
    const item = client.getSnapshot().restored[0]!;
    expect(item).toMatchObject({
      content: "Here is the report",
      attachmentsUnavailable: true,
    });
    await client.editRestored(item.id);
    expect(await client.send()).toBe(false);
    client.dispose();
    const reload = track(createWaypointClient(settings));
    await reload.ready;
    expect(reload.getSnapshot().draft).toBe("Here is the report");
    expect(await reload.send()).toBe(false);
    await reload.discardRestored(item.id);
    expect(await reload.send()).toBe(true);
  });

it("recovers unavailable text even while a remote attempt remains open", async () => {
  const { client } = await restored(null, ["remote-attempt"]);
  await client.dismiss("restored");
  expect(client.getSnapshot().pending).toEqual([]);
  expect(client.getSnapshot().restored[0]).toMatchObject({
    content: "Here is the report",
    attachmentsUnavailable: true,
  });
});

for (const [attachments, failure] of [
  [null, "retryable"],
  [[reference], "in-doubt"],
] as const)
  it("keeps ordinary dismissal semantics outside uncertain unavailable files", async () => {
    const { client } = await restored(attachments, [], failure);
    await client.dismiss("restored");
    expect(client.getSnapshot().pending).toEqual([]);
    expect(client.getSnapshot().restored).toEqual([]);
  });

it("does not expose dismissal recovery before commit or resurrect text acknowledged by another writer", async () => {
  const { client, settings } = await restored(null, [], "in-doubt");
  const memory = settings.storage;
  const compareAndSet = memory.compareAndSet!.bind(memory);
  let release!: () => void;
  let blocked = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  memory.compareAndSet = async (...args) => {
    blocked = true;
    await gate;
    return compareAndSet(...args);
  };
  const dismissal = client.dismiss("restored");
  try {
    await vi.waitFor(() => expect(blocked).toBe(true));
    expect(client.getSnapshot().pending).toHaveLength(1);
    expect(client.getSnapshot().restored).toEqual([]);
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    const record = JSON.parse((await memory.get(key))!);
    await memory.set(
      key,
      JSON.stringify({ ...record, revision: record.revision + 1, pending: [] }),
    );
  } finally {
    release();
    await dismissal;
  }
  expect(client.getSnapshot().pending).toEqual([]);
  expect(client.getSnapshot().restored).toEqual([]);
  expect(client.getSnapshot().draft).toBe("");
});

it("keeps unavailable text pending when dismissal cannot commit and allows recovery after storage returns", async () => {
  const { client, settings } = await restored(null, [], "in-doubt");
  const memory = settings.storage;
  const compareAndSet = memory.compareAndSet!;
  memory.compareAndSet = async () => {
    throw new Error("Storage unavailable");
  };
  await client.dismiss("restored");
  expect(client.getSnapshot().problem).toMatchObject({
    code: "unavailable",
    id: "storage-write",
  });
  expect(client.getSnapshot().pending[0]?.content).toBe("Here is the report");
  expect(client.getSnapshot().restored).toEqual([]);
  memory.compareAndSet = compareAndSet;
  await client.dismiss("restored");
  expect(client.getSnapshot().pending).toEqual([]);
  expect(client.getSnapshot().restored[0]).toMatchObject({
    content: "Here is the report",
    attachmentsUnavailable: true,
  });
});

it("uses the committed delivery and attachment state when dismissing a changed row", async () => {
  const { client, settings } = await restored([reference]);
  const memory = settings.storage;
  const compareAndSet = memory.compareAndSet!.bind(memory);
  let release!: () => void;
  let blocked = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  memory.compareAndSet = async (...args) => {
    blocked = true;
    await gate;
    return compareAndSet(...args);
  };
  const dismissal = client.dismiss("restored");
  try {
    await vi.waitFor(() => expect(blocked).toBe(true));
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    const record = JSON.parse((await memory.get(key))!);
    await memory.set(
      key,
      JSON.stringify({
        ...record,
        revision: record.revision + 1,
        pending: record.pending.map((row: { id: string }) => ({
          ...row,
          failure: { code: "in-doubt", id: row.id },
          attachments: null,
        })),
      }),
    );
  } finally {
    release();
    await dismissal;
  }
  expect(client.getSnapshot().pending).toEqual([]);
  expect(client.getSnapshot().restored[0]).toMatchObject({
    content: "Here is the report",
    attachmentsUnavailable: true,
  });
});

it("does not duplicate restored text when two dismissals race", async () => {
  const { client } = await restored(null, [], "in-doubt");
  await Promise.all([client.dismiss("restored"), client.dismiss("restored")]);
  expect(client.getSnapshot().pending).toEqual([]);
  expect(client.getSnapshot().restored).toHaveLength(1);
});

it("does not publish dismissal recovery after a refresh acknowledges the message during commit", async () => {
  const { client, settings } = await restored(null, [], "in-doubt");
  const memory = settings.storage;
  const read = settings.transport.read;
  settings.transport.read = async (id, ...args) => ({
    ...(await read(id, ...args)),
    messages: [
      {
        id: "accepted-message",
        role: "user",
        content: "Here is the report",
        blocks: [],
        createdAt: 0,
        clientMessageId: "restored",
      },
    ],
  });
  const compareAndSet = memory.compareAndSet!.bind(memory);
  let release!: () => void;
  let blocked = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  memory.compareAndSet = async (...args) => {
    blocked = true;
    await gate;
    return compareAndSet(...args);
  };
  const seen: number[] = [];
  const unsubscribe = client.subscribe(() => {
    seen.push(client.getSnapshot().restored.length);
  });
  const dismissal = client.dismiss("restored");
  let refresh: ReturnType<typeof client.refresh> | undefined;
  try {
    await vi.waitFor(() => expect(blocked).toBe(true));
    refresh = client.refresh();
    await vi.waitFor(() =>
      expect(
        client.getSnapshot().conversation?.messages[0]?.clientMessageId,
      ).toBe("restored"),
    );
  } finally {
    release();
    await Promise.all([dismissal, refresh]);
    unsubscribe();
  }
  expect(seen.every((count) => count === 0)).toBe(true);
  expect(client.getSnapshot().restored).toEqual([]);
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  expect(JSON.parse((await memory.get(key))!).restored).toEqual([]);
});
