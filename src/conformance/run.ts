import { runFormFillConformance, runFormFillSuite } from "./form-fill";
import { supportsFormFill } from "../protocol/version";
import { runPlanConformance, runPlanSuite } from "./plans";
import { namesAppliedAnswer } from "./card-answer";
import { isStoredMessage, messageReply } from "./message";
import {
  readAvailable,
  unanswered,
  readObservation,
  readResponse,
  readStatus,
  skipOnce,
  sendAvailable,
  refusalMessagesUnchanged,
  waitFor,
} from "./observe";
import {
  createConformanceRun,
  CONFORMANCE_TIMING,
  CONFORMANCE_RUN_TIMEOUT_MS,
} from "./run-context";
import {
  conversationPath,
  noteRefusedId,
  streamPath,
} from "./conversation-path";
import { authenticateSession, authFailure } from "./auth";
import type {
  Conversation,
  FrameMessageStart,
  Message,
  ReplyMessage,
  Problem,
} from "../protocol/generated";
import { decodeFrames } from "../core/frame-decoder";
import type { ScopeSignal } from "../core/scope";
import { SUPPORTED_PROTOCOLS } from "../protocol/index";
import type {
  ConformanceConfig,
  ConformanceResult,
  HttpRequest,
  HttpResult,
} from "./index";
import {
  CAPABILITY_SCENARIOS,
  CLIENT_ID_CHECK_CONTENT,
  COMPATIBILITY_REPLAY_CONTENT,
  OPTIMISTIC_REPLAY_CONTENT,
  ATTACHMENT_ONLY_SCENARIO,
  CLIENT_ID_SCENARIO,
  CLIENT_ID_STREAM_SCENARIO,
  CONFORMANCE_CAPABILITIES,
  REPLY_STOP_SCENARIO,
  DROP_STREAM_SCENARIO,
} from "./scenarios";
// The runner's timers; the core libraries it is checked against name no
// host timers.
declare const setTimeout: (callback: () => void, ms: number) => unknown;
declare const clearTimeout: (timer: unknown) => void;
// The standard one, declared as the core declares it.
declare const AbortController: new () => {
  signal: ScopeSignal;
  abort(): void;
};
// Loaded on first use by the conformance entry points, outside the core
// bundle.
export { runFormFillConformance, runPlanConformance };
const REQUEST_LIMIT = "request time limit";
const RUN_LIMIT = "run time limit";
const COMPATIBILITY_SCENARIO = "unbound 1.0 compatibility";
const CARD_ANSWER_SCENARIO = "one answer per card";
// An id outside the agreement id grammar, which a host refuses with 400.
const MALFORMED_AGREEMENT = "conformance/malformed";
const UNKNOWN_AGREEMENT = "conformance-unknown";
const positive = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
export async function runConformance(
  config: ConformanceConfig,
): Promise<ConformanceResult> {
  const requestLimit = config.requestTimeoutMs ?? 10000;
  const runLimit = config.runTimeoutMs ?? CONFORMANCE_RUN_TIMEOUT_MS;
  if (!positive(requestLimit) || !positive(runLimit))
    return {
      passed: false,
      failures: ["time limit bounds"],
      scenarios: [],
      skipped: [],
    };
  const failures: string[] = [];
  const scenarios: string[] = [];
  const skipped: string[] = [];
  // Ends every request still open, and every later one at once, when the
  // run reaches its limit.
  const run = new AbortController();
  let requestTimedOut = false;
  const receipts = new Map<string, string>();
  const fail = (name: string) => {
    if (!failures.includes(name)) failures.push(name);
  };
  // Each request is bounded by the runner itself, so a request function
  // that ignores its signal still cannot hold the run.
  const limited: HttpRequest = (path, init) =>
    new Promise((resolve, reject) => {
      const controller = new AbortController();
      if (run.signal.aborted) {
        controller.abort();
        reject(new Error("Conformance run time limit"));
        return;
      }
      const end = () => {
        clearTimeout(timer);
        run.signal.removeEventListener("abort", stop);
      };
      const stop = () => {
        end();
        controller.abort();
        reject(new Error("Conformance run time limit"));
      };
      const timer = setTimeout(() => {
        end();
        requestTimedOut = true;
        controller.abort();
        reject(new Error("Conformance request time limit"));
      }, requestLimit);
      run.signal.addEventListener("abort", stop, { once: true });
      try {
        config
          .request(path, init, { signal: controller.signal })
          .then(
            (result) => {
              end();
              if (result.status >= 200 && result.status < 300) {
                const messages =
                  (init?.method ?? "GET") === "GET" &&
                  /^\/conversations\/[^/?]+(?:\?|$)/.test(path)
                    ? (result.body as Conversation | null)?.messages
                    : undefined;
                if (
                  Array.isArray(messages) &&
                  messages.some(
                    (message) =>
                      !Number.isInteger(message?.createdAt) ||
                      message.createdAt < 0,
                  )
                )
                  fail("message createdAt");
                const sent =
                  path.endsWith("/messages") && init?.body
                    ? (JSON.parse(init.body) as { kind?: string })
                    : undefined;
                const receipt = (result.body as { id?: unknown } | null)?.id;
                if (sent?.kind === "message" && typeof receipt === "string") {
                  const key = JSON.stringify([path.split("/")[2], receipt]);
                  const envelope = JSON.stringify(ordered(sent));
                  if (receipts.has(key) && receipts.get(key) !== envelope)
                    fail("message id reused");
                  receipts.set(key, envelope);
                }
              }
              resolve(result);
            },
            (error: unknown) => {
              end();
              reject(error);
            },
          )
          .catch(reject);
      } catch (error) {
        end();
        reject(error);
      }
    });
  let limit: unknown;
  const result = await Promise.race([
    runSuite({ ...config, request: limited }, run.signal, {
      failures,
      scenarios,
      skipped,
    }),
    new Promise<ConformanceResult>((resolve) => {
      // Cancellation can finish checks, so capture progress before cleanup.
      limit = setTimeout(
        () =>
          resolve({
            passed: false,
            failures: [...failures, RUN_LIMIT],
            scenarios: [...scenarios],
            skipped: [...skipped],
          }),
        runLimit,
      );
    }),
  ]).finally(() => {
    clearTimeout(limit);
    run.abort();
  });
  if (!requestTimedOut || result.failures.includes(REQUEST_LIMIT))
    return result;
  return {
    ...result,
    passed: false,
    failures: [...result.failures, REQUEST_LIMIT],
  };
}
async function runSuite(
  config: ConformanceConfig,
  runSignal: ScopeSignal,
  found: { failures: string[]; scenarios: string[]; skipped: string[] },
): Promise<ConformanceResult> {
  const { failures, scenarios, skipped } = found;
  // Shared progress keeps earlier suite findings when the whole-run limit fires.
  const collect = (result: ConformanceResult) => {
    if (result.failures !== failures) failures.push(...result.failures);
    if (result.scenarios !== scenarios) scenarios.push(...result.scenarios);
    if (result.skipped !== skipped) skipped.push(...(result.skipped ?? []));
  };
  const offered = Object.keys(CAPABILITY_SCENARIOS).filter(
    (capability) =>
      config.profile !== "app-host" ||
      capability !== CONFORMANCE_CAPABILITIES.plans,
  );
  const withoutStop = offered.filter(
    (capability) => capability !== CONFORMANCE_CAPABILITIES.replyStop,
  );
  const enabled = (capability: string, peer: Peer) =>
    offered.includes(capability) && peer.capabilities.includes(capability);
  const deadline = config.clientIdDeadlineMs ?? CONFORMANCE_TIMING.deadlineMs;
  const poll = config.clientIdPollMs ?? CONFORMANCE_TIMING.pollMs;
  if (!positive(deadline) || !positive(poll) || poll > deadline)
    return {
      passed: false,
      failures: ["client id check bounds"],
      scenarios: [],
      skipped: [],
    };

  const context = createConformanceRun({
    pollMs: poll,
    deadlineMs: deadline,
    signal: runSignal,
  });
  context.progress = found;
  const session = await authenticateSession(config.request, config);
  if (!session) return authFailure();
  const { request, headers } = session;
  // Negotiation and the test script carry no agreement and protocol 1.0,
  // as a client's negotiation does.
  const control = (path: string, value: unknown) =>
    request(path, {
      method: "POST",
      headers,
      body: JSON.stringify({ protocol: "1.0", ...(value as object) }),
    });
  // Ordinary requests go out as a client's do once it has negotiated: under
  // the negotiated protocol, and bound to the agreement when the host
  // issued one.
  let protocol = "1.0";
  let bound = headers;
  const post = (path: string, value: unknown) =>
    request(path, {
      method: "POST",
      headers: bound,
      body: JSON.stringify({ protocol, ...(value as object) }),
    });
  const postMessage = (
    path: string,
    value: Parameters<typeof messageReply>[1],
  ) =>
    value.clientMessageId?.startsWith("failure-")
      ? post(path, messageReply(protocol, value))
      : sendAvailable(() => post(path, messageReply(protocol, value)), context);
  let lastMessages: ReadonlySet<string> | undefined;
  const readBound = async (path: string) => {
    const result = await request(path, { headers: bound });
    const messages = (result.body as Conversation | null)?.messages;
    if (result.status >= 200 && result.status < 300 && Array.isArray(messages))
      lastMessages = new Set(messages.map((message) => message.id));
    return result;
  };
  const readUserMessages = async (
    conversationId: string,
    content: string,
    read: typeof readBound,
  ): Promise<Message[] | undefined> => {
    const result = await read(conversationPath(conversationId)).catch((error) =>
      unanswered(error, true),
    );
    const messages = (result?.body as { messages?: unknown } | null)?.messages;
    return result &&
      result.status >= 200 &&
      result.status < 300 &&
      Array.isArray(messages)
      ? (messages as Message[]).filter(
          (message) => message?.role === "user" && message.content === content,
        )
      : undefined;
  };
  const waitForUserMessages = async (
    conversationId: string,
    content: string,
    read: typeof readBound,
    posted: number,
  ): Promise<Message[] | undefined> => {
    return readAvailable(
      async () => {
        const copies = await readUserMessages(conversationId, content, read);
        return copies?.length ? copies : undefined;
      },
      context,
      posted,
    );
  };
  const replayedOnce = async (
    conversationId: string,
    value: ReturnType<typeof messageReply>,
    send: typeof control,
    read: typeof readBound,
  ) => {
    const path = conversationPath(conversationId, "messages");
    const first = await sendAvailable(() => send(path, value), context);
    const next = await sendAvailable(() => send(path, value), context);
    const firstId = (first.body as { id?: unknown } | null)?.id;
    const nextId = (next.body as { id?: unknown } | null)?.id;
    if (
      first.status < 200 ||
      first.status >= 300 ||
      next.status < 200 ||
      next.status >= 300 ||
      typeof firstId !== "string" ||
      typeof nextId !== "string" ||
      firstId !== nextId
    )
      return false;
    const posted = Date.now();
    // Sucrase corrupts awaited optional chains that minification inlines here.
    const copies = await waitForUserMessages(
      conversationId,
      value.content,
      read,
      posted,
    );
    if (copies === undefined || copies.length !== 1 || runSignal.aborted)
      return false;
    await waitFor(poll, context).promise;
    if (runSignal.aborted) return false;
    const verified = await waitForUserMessages(
      conversationId,
      value.content,
      read,
      posted,
    );
    return verified?.length === 1;
  };
  const check = async (name: string, run: () => Promise<boolean>) => {
    scenarios.push(name);
    try {
      if (runSignal.aborted || !(await run())) failures.push(name);
    } catch (error) {
      failures.push(name);
      noteRefusedId(error, failures);
    }
  };
  // Traffic from a client that predates negotiation: protocol 1.0 and no
  // agreement, which a host still answers.
  await check(COMPATIBILITY_SCENARIO, async () => {
    const created = await control("/conversations", {
      title: "Compatibility",
    });
    const conversationId = (created.body as { id?: unknown } | null)?.id;
    if (created.status < 200 || created.status >= 300) return false;
    if (typeof conversationId !== "string") return false;
    return replayedOnce(
      conversationId,
      messageReply("1.0", {
        clientMessageId: context.id("compatibility-a"),
        content: context.content(COMPATIBILITY_REPLAY_CONTENT),
      }),
      control,
      (path) => request(path, { headers }),
    );
  });
  let peer: Peer | undefined;
  await check("negotiation", async () => {
    peer = negotiatedPeer(
      await control("/negotiate", {
        supported: SUPPORTED_PROTOCOLS,
        offer: { capabilities: offered },
      }),
    );
    return peer !== undefined;
  });
  if (!peer)
    return {
      passed: false,
      failures,
      scenarios,
      skipped: Object.values(CAPABILITY_SCENARIOS).flat(),
    };
  if (
    supportsFormFill(peer.protocol) &&
    enabled(CONFORMANCE_CAPABILITIES.forms, peer)
  ) {
    const forms = await runFormFillSuite(
      config.request,
      config,
      peer.protocol,
      peer.agreementId,
      context,
    );
    collect(forms);
  } else skipped.push(...CAPABILITY_SCENARIOS[CONFORMANCE_CAPABILITIES.forms]);
  protocol = peer.protocol;
  const agreementId = peer.agreementId;
  if (agreementId !== undefined)
    bound = { ...headers, "Waypoint-Agreement": agreementId };
  const created = await post("/conversations", { title: "Fixture" }).catch(
    () => undefined,
  );
  const createdId = (created?.body as { id?: unknown } | null | undefined)?.id;
  if (typeof createdId !== "string")
    return {
      passed: false,
      failures: [...failures, "conversation creation"],
      scenarios,
      skipped,
    };
  const id = createdId;
  await check("optimistic replay", async () => {
    return replayedOnce(
      id,
      messageReply(protocol, {
        clientMessageId: context.id("replay-a"),
        content: context.content(OPTIMISTIC_REPLAY_CONTENT),
      }),
      post,
      readBound,
    );
  });
  await check("closed failures", async () => {
    for (const code of [
      "in-doubt",
      "replaced",
      "retryable",
      "refused",
      "closed",
      "full",
      "declined",
      "unavailable",
    ]) {
      await control("/__conformance/script", {
        turns: [
          { problem: { id: context.id(`failure-problem-${code}`), code } },
        ],
      });
      const r = await postMessage(conversationPath(id, "messages"), {
        clientMessageId: context.id(`failure-${code}`),
        content: context.content("Request"),
      });
      if (r.status < 400 || (r.body as Problem).code !== code) return false;
    }
    return true;
  });
  const turnRead = (
    clientMessageId: string,
    good: (value: Conversation) => boolean,
    acceptedId?: string,
  ) => {
    const before = lastMessages;
    return readAvailable(
      () =>
        readObservation(
          () => readBound(conversationPath(id)),
          (r) => {
            const c = r.body as Conversation | null;
            const status = readStatus(r.status);
            if (status === undefined) return undefined;
            if (!Array.isArray(c?.messages))
              return status === false ? false : undefined;
            if (good(c)) return true;
            if (status === false) return false;
            const user = c.messages.findIndex(
              (message) =>
                message.role === "user" &&
                (message.clientMessageId === clientMessageId ||
                  message.id === acceptedId),
            );
            const own =
              user >= 0
                ? c.messages
                    .slice(user + 1)
                    .find((message) => message.role === "assistant")
                : before
                  ? c.messages.find(
                      (message) =>
                        message.role === "assistant" && !before.has(message.id),
                    )
                  : undefined;
            if (user < 0 && !own) return false;
            return own?.status === "writing" ||
              (!own?.status && c.replyStatus === "expected")
              ? undefined
              : false;
          },
        ),
      context,
    );
  };
  await check("blocks and fallback", async () => {
    const types = [
      "markdown",
      "card",
      "details",
      "list",
      "table",
      "form",
      "choice",
      "buttons",
      "diff",
      "plan",
      "route-link",
      "notice",
      "example/future",
    ];
    const blocks = types.map((type) => ({
      type,
      id: context.id(type),
      fallback: "Readable",
      body: bodyFor(type),
    }));
    await control("/__conformance/script", { turns: [{ blocks }] });
    const clientMessageId = context.id("blocks-a");
    const sent = await postMessage(conversationPath(id, "messages"), {
      clientMessageId,
      content: context.content("Request"),
    });
    return (
      (await turnRead(
        clientMessageId,
        (conversation) =>
          types.every((type) =>
            conversation.messages.some((message) =>
              message.blocks.some(
                (block) => block.type === type && block.fallback === "Readable",
              ),
            ),
          ),
        sent.status >= 200 && sent.status < 300
          ? (sent.body as { id?: string } | null)?.id
          : undefined,
      )) === true
    );
  });
  const openStream = async (conversationId: string) => {
    const stream = config.stream;
    const controller = new AbortController();
    const stop = () => controller.abort();
    const close = () => {
      runSignal.removeEventListener("abort", stop);
      controller.abort();
    };
    if (!stream || runSignal.aborted) {
      close();
      return { chunks: undefined, close };
    }
    runSignal.addEventListener("abort", stop, { once: true });
    const waiting = waitFor(deadline, context);
    const chunks = await Promise.race([
      Promise.resolve()
        .then(() =>
          controller.signal.aborted
            ? undefined
            : stream(streamPath(conversationId, agreementId), {
                headers,
                signal: controller.signal,
              }),
        )
        .catch((error) => unanswered(error, true)),
      waiting.promise.then(() => undefined),
    ]);
    waiting.cancel();
    if (!chunks) close();
    return { chunks, close };
  };
  await check("drop then refetch", async () => {
    await control("/__conformance/script", {
      turns: [{ content: context.content("Authoritative after drop") }],
    });
    const clientMessageId = context.id("drop-a");
    const sent = await postMessage(conversationPath(id, "messages"), {
      clientMessageId,
      content: context.content("Request"),
    });
    const opened = await openStream(id);
    if (!opened.chunks) skipped.push(DROP_STREAM_SCENARIO);
    opened.close();
    return (
      (await turnRead(
        clientMessageId,
        (conversation) =>
          conversation.messages.some(
            (message) =>
              message.content === context.content("Authoritative after drop"),
          ),
        sent.status >= 200 && sent.status < 300
          ? (sent.body as { id?: string } | null)?.id
          : undefined,
      )) === true
    );
  });
  // The user starts the conversation stream carries, kept from before the
  // check's post; none when no stream was given or it cannot be opened.
  const userStarts = async (conversationId: string) => {
    const seen: Partial<FrameMessageStart>[] = [];
    const { chunks, close } = await openStream(conversationId);
    if (!chunks) skipped.push(CLIENT_ID_STREAM_SCENARIO);
    let arrived = () => {};
    let ended = false;
    let closed = false;
    let checkedId: string | undefined;
    const finish = () => {
      ended = true;
      arrived();
    };
    if (chunks) {
      const source = chunks;
      const checkedChunks = (async function* () {
        let first = true;
        for await (const chunk of source) {
          if (first && chunk.trimStart()) {
            first = false;
            // A proxy can label HTML as SSE; event payloads must remain untouched.
            if (chunk.trimStart().startsWith("<"))
              throw new Error("Markup stream");
          }
          yield chunk;
        }
      })();
      void (async () => {
        for await (const frame of decodeFrames(checkedChunks, "sse")) {
          const start = frame as Partial<FrameMessageStart> | null;
          if (start?.type !== "message.start" || start.role !== "user")
            continue;
          seen.push(start);
          arrived();
        }
      })().then(finish, () => {
        finish();
      });
    }
    return {
      // A message's starts so far, or, with none yet, the first that
      // arrives within `wait` ms.
      async of(messageId: string, wait: number) {
        checkedId = messageId;
        const of = () => seen.filter((start) => start.messageId === messageId);
        if (chunks && !ended && !of().length) {
          const waiting = waitFor(wait, context);
          await Promise.race([
            new Promise<void>((resolve) => {
              arrived = () => {
                if (of().length || ended) resolve();
              };
            }),
            waiting.promise,
          ]);
          waiting.cancel();
        }
        return of();
      },
      close: (completed = true) => {
        if (
          completed &&
          !closed &&
          !runSignal.aborted &&
          (checkedId === undefined ||
            !seen.some((start) => start.messageId === checkedId))
        )
          skipOnce(skipped, CLIENT_ID_STREAM_SCENARIO);
        closed = true;
        close();
      },
    };
  };
  if (enabled(CONFORMANCE_CAPABILITIES.clientMessageIds, peer))
    await check(CLIENT_ID_SCENARIO, async () => {
      // Only this message has this content, so no other check's copy is
      // ever taken for it.
      const clientMessageId = context.id("client-id");
      const starts = await userStarts(id);
      let completed = false;
      try {
        const result = await clientIdCopy(clientMessageId, starts);
        completed = true;
        return result;
      } finally {
        starts.close(completed);
      }
    });
  else
    skipped.push(
      ...CAPABILITY_SCENARIOS[CONFORMANCE_CAPABILITIES.clientMessageIds],
    );
  // Right after the client id check, with no scripted turn set between:
  // this message takes no turn meant for a later check.
  if (
    config.attachmentReference &&
    enabled(CONFORMANCE_CAPABILITIES.attachmentOnlyMessages, peer) &&
    enabled(CONFORMANCE_CAPABILITIES.clientMessageIds, peer)
  ) {
    const supply = config.attachmentReference;
    await check(ATTACHMENT_ONLY_SCENARIO, async () => {
      const reference = await supply();
      const clientMessageId = context.id("attachment-only");
      const sent = await postMessage(conversationPath(id, "messages"), {
        clientMessageId,
        content: "",
        attachments: [reference],
      });
      // A host that refuses the message has answered: nothing to read.
      if (sent.status < 200 || sent.status >= 300) return false;
      const copies = await readAvailable(
        async () => {
          const read = await readBound(conversationPath(id));
          const messages = (read.body as { messages?: unknown } | null)
            ?.messages;
          if (
            read.status < 200 ||
            read.status >= 300 ||
            !Array.isArray(messages)
          )
            return undefined;
          const matches = (messages as Message[]).filter(
            (message) => message?.clientMessageId === clientMessageId,
          );
          return matches.length ? matches : undefined;
        },
        context,
        undefined,
        true,
      );
      const copy = copies?.[0];
      return (
        copies?.length === 1 &&
        copy !== undefined &&
        copy.content === "" &&
        (copy.attachments ?? []).some(
          (attachment) => attachment?.id === reference.id,
        )
      );
    });
  } else
    skipped.push(
      ...CAPABILITY_SCENARIOS[CONFORMANCE_CAPABILITIES.attachmentOnlyMessages],
    );
  async function clientIdCopy(
    clientMessageId: string,
    starts: Awaited<ReturnType<typeof userStarts>>,
  ) {
    await postMessage(conversationPath(id, "messages"), {
      clientMessageId,
      content: context.content(CLIENT_ID_CHECK_CONTENT),
    });
    const copies = await waitForUserMessages(
      id,
      context.content(CLIENT_ID_CHECK_CONTENT),
      readBound,
      Date.now(),
    );
    const copy = copies?.[0];
    return (
      copy !== undefined &&
      copy.clientMessageId === clientMessageId &&
      (await starts.of(copy.id, poll)).every(
        (start) => start.clientMessageId === clientMessageId,
      )
    );
  }

  await check(CARD_ANSWER_SCENARIO, async () => {
    const cardId = context.id("card-answer");
    const applied = {
      kind: "action" as const,
      clientReplyId: context.id("card-answer-a"),
      blockId: context.id("card-answer-choice"),
      actionId: "accept",
    };
    await control("/__conformance/script", {
      turns: [
        {
          // A card: the answer goes to a block nested in it.
          blocks: [
            {
              type: "card",
              id: cardId,
              fallback: "Answer",
              body: {
                title: "Question",
                blocks: [
                  {
                    type: "buttons",
                    id: applied.blockId,
                    fallback: "Answer",
                    body: {
                      actions: [
                        { id: "accept", label: "Accept" },
                        { id: "decline", label: "Decline" },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    await postMessage(conversationPath(id, "messages"), {
      clientMessageId: context.id("card-message"),
      content: context.content("Request"),
    });
    const answer = (clientReplyId: string, actionId: string) =>
      post(conversationPath(id, "replies"), {
        ...applied,
        clientReplyId,
        actionId,
      });
    const refused = (r: { status: number; body: unknown }) =>
      r.status === 409 && (r.body as Problem).code === "refused";
    const first = await sendAvailable(
      () => answer(applied.clientReplyId, applied.actionId),
      context,
      true,
    );
    const replay = await sendAvailable(
      () => answer(applied.clientReplyId, applied.actionId),
      context,
      true,
    );
    // The same id with another body, and another answer under a new id.
    const changed = await answer(applied.clientReplyId, "decline");
    const other = await answer(context.id("card-answer-b"), "decline");
    const accepted =
      first.status >= 200 &&
      first.status < 300 &&
      replay.status === first.status &&
      JSON.stringify(replay.body) === JSON.stringify(first.body) &&
      (refused(changed) || changed.status === 422) &&
      refused(other) &&
      (await refusalMessagesUnchanged(
        () => readBound(conversationPath(id)),
        (messages) => {
          const card = messages
            .flatMap((message) => message.blocks)
            .find((block) => block.id === cardId);
          return (
            card?.answered === true && namesAppliedAnswer(card.answer, applied)
          );
        },
        context,
      ));
    if (accepted && first.body == null) skipped.push(CARD_ANSWER_SCENARIO);
    return accepted;
  });
  const absentMessage = (
    sent: Pick<ReplyMessage, "clientMessageId" | "content">,
  ) =>
    refusalMessagesUnchanged(
      () => readBound(conversationPath(id)),
      (messages) => !messages.some((message) => isStoredMessage(message, sent)),
      context,
    );
  await check("agreement binding", async () => {
    const bound = await control("/negotiate", {
      supported: SUPPORTED_PROTOCOLS,
      offer: { capabilities: withoutStop },
    });
    const answer = bound.body as { agreementId?: unknown };
    // A host that issues no agreement is a legacy host for this check.
    if (bound.status === 200 && answer.agreementId === undefined) return true;
    if (bound.status !== 200 || typeof answer.agreementId !== "string")
      return false;
    const unknown = { ...headers, "Waypoint-Agreement": UNKNOWN_AGREEMENT };
    const read = await request(conversationPath(id), {
      headers: unknown,
    });
    const forbidden = messageReply(protocol, {
      clientMessageId: context.id("binding-a"),
      content: context.content("Unknown agreement request"),
    });
    const refused = await request(conversationPath(id, "messages"), {
      method: "POST",
      headers: unknown,
      body: JSON.stringify(forbidden),
    });
    const unchanged = await absentMessage(forbidden);
    const validAgreement = answer.agreementId;
    const valid = await readResponse(
      () =>
        request(conversationPath(id), {
          headers: { ...headers, "Waypoint-Agreement": validAgreement },
        }),
      context,
      () => true,
    );
    return (
      read.status === 409 &&
      (read.body as Problem).code === "agreement-expired" &&
      refused.status === 409 &&
      (refused.body as Problem).code === "agreement-expired" &&
      unchanged &&
      valid?.status === 200
    );
  });
  // Each route an agreement binds refuses a malformed id with 400, and an
  // unknown one with 409 and `agreement-expired`, before admitting anything.
  // A host that issues no agreement is a legacy host for these checks.
  const presenting = (agreement: string) => ({
    ...headers,
    "Waypoint-Agreement": agreement,
  });
  const expired = (r: HttpResult) =>
    r.status === 409 &&
    (r.body as Problem | null)?.code === "agreement-expired";
  await check("agreement malformed id", async () => {
    if (agreementId === undefined) return true;
    const readRefused = await request(conversationPath(id), {
      headers: presenting(MALFORMED_AGREEMENT),
    });
    const forbidden = messageReply(protocol, {
      clientMessageId: context.id("malformed-a"),
      content: context.content("Malformed agreement request"),
    });
    const sendRefused = await request(conversationPath(id, "messages"), {
      method: "POST",
      headers: presenting(MALFORMED_AGREEMENT),
      body: JSON.stringify(forbidden),
    });
    return (
      readRefused.status === 400 &&
      sendRefused.status === 400 &&
      (await absentMessage(forbidden))
    );
  });
  await check("agreement bound stream", async () => {
    if (agreementId === undefined) return true;
    const unknown = await request(streamPath(id, UNKNOWN_AGREEMENT), {
      headers,
    });
    const malformed = await request(streamPath(id, MALFORMED_AGREEMENT), {
      headers,
    });
    return expired(unknown) && malformed.status === 400;
  });
  await check("agreement bound replies", async () => {
    if (agreementId === undefined) return true;
    const reply = (agreement: string, clientReplyId: string) =>
      request(conversationPath(id, "replies"), {
        method: "POST",
        headers: presenting(agreement),
        body: JSON.stringify({
          protocol,
          kind: "stop",
          clientReplyId: context.id(clientReplyId),
          messageId: context.id("conformance-none"),
        }),
      });
    const unknown = await reply(UNKNOWN_AGREEMENT, "binding-reply-unknown");
    const malformed = await reply(
      MALFORMED_AGREEMENT,
      "binding-reply-malformed",
    );
    return expired(unknown) && malformed.status === 400;
  });
  await check("agreement keeps its answer", async () => {
    const first = await control("/negotiate", {
      supported: ["1.0"],
      offer: { capabilities: withoutStop },
    });
    const second = await control("/negotiate", {
      supported: SUPPORTED_PROTOCOLS,
      offer: { capabilities: withoutStop },
    });
    if (first.status !== 200 || second.status !== 200) {
      skipOnce(skipped, "agreement keeps its answer");
      return true;
    }
    const a = first.body as { agreementId?: string; protocol?: string };
    const b = second.body as { agreementId?: string; protocol?: string };
    // Legacy hosts, and hosts whose answers cannot differ, have nothing to
    // compare.
    if (!a.agreementId || !b.agreementId || a.protocol === b.protocol)
      return true;
    const keptAgreement = a.agreementId;
    const read = await readResponse(
      () =>
        request(conversationPath(id), {
          headers: { ...headers, "Waypoint-Agreement": keptAgreement },
        }),
      context,
      (body) => body != null,
    );
    return (
      read?.status === 200 &&
      (read.body as Conversation).protocol === a.protocol
    );
  });
  let stopAnswer: Peer | undefined;
  let stopResult: HttpResult | undefined;
  await check("reply stop negotiation", async () => {
    stopResult = await control("/negotiate", {
      supported: SUPPORTED_PROTOCOLS,
      offer: { capabilities: [CONFORMANCE_CAPABILITIES.replyStop] },
    });
    stopAnswer = negotiatedPeer(stopResult);
    return stopAnswer !== undefined;
  });
  const stopPeer = stopResult;
  if (
    stopPeer &&
    stopAnswer &&
    enabled(CONFORMANCE_CAPABILITIES.replyStop, stopAnswer)
  )
    await check(REPLY_STOP_SCENARIO, async () => {
      // A reply left being written, as the script asks.
      await control("/__conformance/script", {
        turns: [
          {
            chunks: [context.content("Partial answer")],
            interval: 0,
            ending: "held",
          },
        ],
      });
      await postMessage(conversationPath(id, "messages"), {
        clientMessageId: context.id("stop-a"),
        content: context.content("Request"),
      });
      // Read as the client that negotiated reply-stop, or as one that did
      // not.
      const as = (agreementId?: string) =>
        agreementId
          ? { ...headers, "Waypoint-Agreement": agreementId }
          : headers;
      const stopAgreement = (stopPeer.body as { agreementId?: string })
        .agreementId;
      const read = async (agreementId = stopAgreement, held = false) => {
        const get = () =>
          request(conversationPath(id), {
            headers: as(agreementId),
          });
        const result = held
          ? await get().catch(unanswered)
          : await readResponse(get, context, (body) =>
              Array.isArray((body as Conversation | null)?.messages),
            );
        const messages = (result?.body as Conversation | null)?.messages;
        if (result?.status !== 200 || !Array.isArray(messages)) {
          if (
            held &&
            (readStatus(result?.status ?? 0) === undefined ||
              result?.status === 200)
          )
            return undefined;
          throw new Error("Unreadable reply");
        }
        return messages.at(-1);
      };
      // Keep the bounded read opportunities even when the deadline has elapsed.
      const started = Date.now();
      let reply = await read(stopAgreement, true);
      for (
        let tries = 0;
        reply?.content !== context.content("Partial answer") &&
        (tries < 100 || Date.now() - started < deadline) &&
        !runSignal.aborted;
        tries++
      ) {
        await waitFor(poll, context).promise;
        reply = await read(stopAgreement, true);
      }
      // Only a host that issues agreements can tell which clients
      // negotiated reply-stop.
      if (
        !stopAgreement ||
        reply?.role !== "assistant" ||
        reply.status !== "writing"
      )
        return false;
      const version = reply.versionIndex ?? 1;
      // A stop of another version, as one that arrives late does, leaves
      // the version being written alone.
      const other = await post(conversationPath(id, "replies"), {
        kind: "stop",
        clientReplyId: context.id("stop-a-other-version"),
        messageId: reply.id,
        versionIndex: version + 1,
      });
      const untouched = await refusalMessagesUnchanged(
        () => request(conversationPath(id), { headers: as(stopAgreement) }),
        (messages) => {
          const current = messages.at(-1);
          return (
            current?.id === reply.id &&
            current.status === "writing" &&
            current.content === reply.content &&
            (current.versionIndex ?? 1) === version
          );
        },
        context,
      );
      if (!untouched) return false;
      const stop = {
        kind: "stop",
        clientReplyId: context.id("stop-a-reply"),
        messageId: reply.id,
        versionIndex: version,
      };
      const first = await sendAvailable(
        () => post(conversationPath(id, "replies"), stop),
        context,
      );
      const replay = await sendAvailable(
        () => post(conversationPath(id, "replies"), stop),
        context,
      );
      // Each version of a reply is stopped with its own id: a new stop of
      // the same message is a new request, accepted, changing nothing once
      // the message has ended. This one names no version: it is for the
      // version being written when it arrives.
      const again = await sendAvailable(
        () =>
          post(conversationPath(id, "replies"), {
            kind: "stop",
            clientReplyId: context.id("stop-a-reply-2"),
            messageId: reply.id,
          }),
        context,
      );
      const after = await read();
      // A client that did not negotiate reply-stop never sees `stopped`: it
      // sees `failed`, with the text kept. Told apart only by agreement.
      const plainAnswer = await control("/negotiate", {
        supported: SUPPORTED_PROTOCOLS,
        offer: { capabilities: withoutStop },
      });
      if (plainAnswer.status !== 200) skipOnce(skipped, REPLY_STOP_SCENARIO);
      if (
        plainAnswer.status === 200 &&
        (plainAnswer.body === null ||
          typeof plainAnswer.body !== "object" ||
          Array.isArray(plainAnswer.body))
      )
        return false;
      const plain =
        plainAnswer.status === 200
          ? (plainAnswer.body as { agreementId?: string }).agreementId
          : undefined;
      const older = plain ? await read(plain) : undefined;
      return (
        other.status < 500 &&
        (!older ||
          (older.status === "failed" &&
            older.content === context.content("Partial answer"))) &&
        first.status >= 200 &&
        first.status < 300 &&
        replay.status === first.status &&
        JSON.stringify(replay.body) === JSON.stringify(first.body) &&
        again.status >= 200 &&
        again.status < 300 &&
        after?.id === reply.id &&
        after.status === "stopped" &&
        after.content === context.content("Partial answer")
      );
    });
  else
    skipped.push(...CAPABILITY_SCENARIOS[CONFORMANCE_CAPABILITIES.replyStop]);
  if (enabled(CONFORMANCE_CAPABILITIES.plans, peer)) {
    const plans = await runPlanSuite(
      config.request,
      config,
      {
        protocol: peer.protocol,
        ...(peer.agreementId === undefined
          ? {}
          : { agreementId: peer.agreementId }),
      },
      context,
    );
    collect(plans);
  } else skipped.push(...CAPABILITY_SCENARIOS[CONFORMANCE_CAPABILITIES.plans]);
  return { passed: failures.length === 0, failures, scenarios, skipped };
}
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, ordered(item)]),
    );
  return value;
}
function bodyFor(type: string): unknown {
  const bodies: Record<string, unknown> = {
    markdown: { text: "Readable" },
    card: { title: "Card", blocks: [] },
    details: { summary: "Details", blocks: [] },
    list: { items: [] },
    table: { columns: [], rows: [] },
    form: { fields: [] },
    choice: { mode: "single", options: [] },
    buttons: { actions: [] },
    diff: { before: "Before", after: "After" },
    plan: { planId: "plan-a" },
    "route-link": { label: "View", route: "/items/a" },
    notice: { text: "Ready" },
  };
  return bodies[type] ?? {};
}

interface Peer {
  protocol: string;
  capabilities: string[];
  agreementId?: string;
}
function negotiatedPeer(result: HttpResult): Peer | undefined {
  if (result.status !== 200 || !result.body || typeof result.body !== "object")
    return;
  const peer = result.body as Partial<Peer>;
  if (
    !SUPPORTED_PROTOCOLS.some((protocol) => protocol === peer.protocol) ||
    !Array.isArray(peer.capabilities) ||
    !peer.capabilities.every((capability) => typeof capability === "string") ||
    // A client refuses an answer whose agreement id it could not send back.
    (peer.agreementId !== undefined &&
      (typeof peer.agreementId !== "string" ||
        !/^[A-Za-z0-9._~-]{1,128}$/.test(peer.agreementId)))
  )
    return;
  return {
    protocol: peer.protocol!,
    capabilities: peer.capabilities,
    ...(peer.agreementId === undefined
      ? {}
      : { agreementId: peer.agreementId }),
  };
}
