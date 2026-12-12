import { it, expect } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
} from "../../src/core/client";
import {
  createScriptedTransport,
  createTestPlatform,
} from "../../src/testing/transport";
import { CAPABILITIES, SUPPORTED_PROTOCOLS } from "../../src/protocol/index";
import type { TransportEvent } from "../../src/core/client";
it("a scripted send without an answer starts inside the reply grace period", async () => {
  const fixture = createScriptedTransport();
  const client = createWaypointClient({
    accountId: "fixture",
    conversationId: "conversation-a",
    platform: createTestPlatform(),
    transport: fixture.transport,
  });
  await client.ready;
  try {
    await client.setDraft("Hello");
    await client.send();
    expect(client.getSnapshot().replyState).toBe("writing");
  } finally {
    client.dispose();
  }
});
it("the scripted host takes one answer per card and marks the card answered", async () => {
  const fixture = createScriptedTransport();
  fixture.enqueue({
    blocks: [
      {
        type: "card",
        id: "card-a",
        fallback: "Card",
        body: {
          title: "Question",
          blocks: [
            {
              type: "buttons",
              id: "child-a",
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
  });
  const { transport } = fixture;
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "m-1",
      clientMessageId: "m-1",
      content: "Ask",
    },
    "conversation-a",
  );
  const answer = (actionId: string, clientReplyId: string) =>
    transport.send(
      {
        kind: "action",
        protocol: "1.0",
        clientReplyId,
        blockId: "child-a",
        actionId,
      },
      "conversation-a",
    );
  const first = await answer("accept", "r-1");
  // A replay of the applied request gets its first response.
  expect(await answer("accept", "r-1")).toEqual(first);
  // The same id with another body, or another answer, is a conflict.
  await expect(answer("decline", "r-1")).rejects.toMatchObject({
    code: "refused",
  });
  await expect(answer("decline", "r-2")).rejects.toMatchObject({
    code: "refused",
  });
  const read = await transport.read("conversation-a");
  const card = read.messages.at(-1)!.blocks[0]!;
  expect(card.answered).toBe(true);
  // The card names the answer it holds: the applied reply, no protocol.
  expect(card.answer).toEqual({
    kind: "action",
    clientReplyId: "r-1",
    blockId: "child-a",
    actionId: "accept",
  });
});
it("the scripted host compares a repeated reply by its content, not its key order", async () => {
  const { transport } = createScriptedTransport();
  const form = (clientReplyId: string, values: Record<string, unknown>) =>
    transport.send(
      { kind: "form", protocol: "1.0", clientReplyId, blockId: "b", values },
      "conversation-a",
    );
  const first = await form("r-1", {
    name: "Ada",
    tags: ["a", "b"],
    at: { x: 1, y: 2 },
  });
  // The same answer with its keys in another order is a replay.
  expect(
    await form("r-1", { at: { y: 2, x: 1 }, tags: ["a", "b"], name: "Ada" }),
  ).toEqual(first);
  await expect(
    transport.send(
      {
        blockId: "b",
        values: { name: "Ada", tags: ["a", "b"], at: { x: 1, y: 2 } },
        clientReplyId: "r-1",
        protocol: "1.0",
        kind: "form",
      },
      "conversation-a",
    ),
  ).resolves.toEqual(first);
  // Array order and real content changes are still another body.
  await expect(
    form("r-1", { name: "Ada", tags: ["b", "a"], at: { x: 1, y: 2 } }),
  ).rejects.toMatchObject({ code: "refused" });
  await expect(
    form("r-1", { name: "Ada", tags: ["a", "b"], at: { x: 1, y: 3 } }),
  ).rejects.toMatchObject({ code: "refused" });
  await expect(
    form("r-1", { name: "Ada", tags: ["a", "b"] }),
  ).rejects.toMatchObject({ code: "refused" });
  // Compared as the reply's JSON: a key set to undefined is a key left
  // out, while null is a value of its own.
  const second = await form("r-2", { name: "Ada" });
  expect(await form("r-2", { name: "Ada", note: undefined })).toEqual(second);
  await expect(form("r-2", { name: "Ada", note: null })).rejects.toMatchObject({
    code: "refused",
  });
  const third = await form("r-3", { name: "Ada", note: null });
  expect(await form("r-3", { note: null, name: "Ada" })).toEqual(third);
  await expect(form("r-3", { name: "Ada" })).rejects.toMatchObject({
    code: "refused",
  });
});
it("reconciles a repeated card answer while the first send is still applying", async () => {
  const fixture = createScriptedTransport();
  const { transport } = fixture;
  fixture.enqueue({
    blocks: [
      {
        type: "buttons",
        id: "question",
        fallback: "Choose",
        body: {
          actions: [{ id: "yes", label: "Yes" }],
        },
      },
    ],
  });
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "ask",
      clientMessageId: "ask",
      content: "Choose",
    },
    "conversation-a",
  );
  fixture.enqueue({
    content: "Applied",
    events: [
      {
        type: "frame",
        frame: {
          protocol: "1.0",
          sequence: 1,
          type: "stale",
          reads: ["conversation"],
        },
      },
    ],
  });
  fixture.enqueue({ content: "Duplicate effect" });
  const answer = {
    kind: "action",
    protocol: "1.0",
    clientReplyId: "answer",
    blockId: "question",
    actionId: "yes",
  } as const;
  let finished = false;
  let duringApplication = false;
  let repeated: Promise<{ id: string } | { code: string }> | undefined;
  const unsubscribe = transport.subscribe("conversation-a", () => {
    if (repeated) return;
    duringApplication = !finished;
    repeated = transport
      .send(answer, "conversation-a")
      .catch((error: { code: string }) => error);
  });
  try {
    const first = await transport.send(answer, "conversation-a");
    finished = true;
    expect(duringApplication).toBe(true);
    expect(repeated).toBeDefined();
    const outcome = await repeated!;
    if ("code" in outcome) expect(outcome.code).toBe("refused");
    else expect(outcome).toEqual(first);
    const read = await transport.read("conversation-a");
    expect(
      read.messages.filter((message) => message.content === "Applied"),
    ).toHaveLength(1);
    expect(
      read.messages.some((message) => message.content === "Duplicate effect"),
    ).toBe(false);
    expect(read.messages[1]?.blocks[0]).toMatchObject({
      answered: true,
      answer: {
        kind: "action",
        clientReplyId: "answer",
        blockId: "question",
        actionId: "yes",
      },
    });
    await expect(transport.send(answer, "conversation-a")).resolves.toEqual(
      first,
    );
  } finally {
    unsubscribe();
  }
});

it("the scripted host's default negotiation is the legacy one", async () => {
  const { transport } = createScriptedTransport();
  const legacy = {
    protocol: "1.0",
    capabilities: ["plans", "flows", "widgets"],
  };
  expect(await transport.negotiate(SUPPORTED_PROTOCOLS)).toStrictEqual(legacy);
  expect(
    await transport.negotiate(SUPPORTED_PROTOCOLS, {
      capabilities: CAPABILITIES,
    }),
  ).toStrictEqual(legacy);
  expect(
    await createScriptedTransport(Date.now, {
      profile: "legacy",
    }).transport.negotiate(SUPPORTED_PROTOCOLS, { capabilities: CAPABILITIES }),
  ).toStrictEqual(legacy);
});
it("the scripted host's negotiated profile answers only what both sides offer, under an agreement", async () => {
  const { transport } = createScriptedTransport(Date.now, {
    profile: "negotiated",
  });
  const all = await transport.negotiate(SUPPORTED_PROTOCOLS, {
    capabilities: CAPABILITIES,
  });
  expect(all).toEqual({
    protocol: "1.0",
    capabilities: [
      "plans",
      "flows",
      "widgets",
      "reply-stop",
      "client-message-ids",
      "attachment-only-messages",
    ],
    agreementId: expect.any(String),
  });
  const some = await transport.negotiate(SUPPORTED_PROTOCOLS, {
    capabilities: ["widgets"],
  });
  expect(some.capabilities).toEqual(["widgets"]);
  expect(some.agreementId).not.toBe(all.agreementId);
  await expect(transport.negotiate(["2.0"])).rejects.toThrow("update-required");
});
it("a client negotiating through the scripted host's negotiated profile can stop a reply", async () => {
  const fixture = createScriptedTransport(() => 5, { profile: "negotiated" });
  const { transport } = fixture;
  fixture.enqueue({ content: "Half an answer", writing: true });
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "m",
      clientMessageId: "m",
      content: "Hi",
    },
    "conversation-a",
  );
  const client = createWaypointClient({
    accountId: "fixture",
    conversationId: "conversation-a",
    platform: createTestPlatform(),
    transport,
  });
  await client.ready;
  try {
    expect(client.getSnapshot().capabilities).toContain("reply-stop");
    expect(client.canStopReply()).toBe(true);
    await client.stopReply();
    const reply = (await transport.read("conversation-a")).messages.at(-1)!;
    expect(reply.status).toBe("stopped");
    expect(reply.content).toBe("Half an answer");
    // A reader whose agreement lacks reply-stop is told the reply failed,
    // with the text it kept.
    const older = await transport.negotiate(SUPPORTED_PROTOCOLS, {
      capabilities: ["widgets"],
    });
    const seen = (
      await transport.read("conversation-a", {
        agreementId: older.agreementId!,
      })
    ).messages.at(-1)!;
    expect(seen.status).toBe("failed");
    expect(seen.content).toBe("Half an answer");
  } finally {
    client.dispose();
  }
});
it("the scripted host refuses a profile it does not know", () => {
  expect(() =>
    createScriptedTransport(Date.now, {
      profile: "Legacy" as "legacy",
    }),
  ).toThrow('Unknown scripted host profile "Legacy"');
});
it("under the negotiated profile a stop outside a reply-stop agreement is taken, and that reader sees the reply failed", async () => {
  const fixture = createScriptedTransport(() => 5, { profile: "negotiated" });
  const { transport } = fixture;
  fixture.enqueue({ content: "Half an answer", writing: true });
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "m",
      clientMessageId: "m",
      content: "Hi",
    },
    "conversation-a",
  );
  const id = (await transport.read("conversation-a")).messages.at(-1)!.id;
  const without = await transport.negotiate(SUPPORTED_PROTOCOLS, {
    capabilities: ["widgets"],
  });
  const agreed = await transport.negotiate(SUPPORTED_PROTOCOLS, {
    capabilities: ["reply-stop"],
  });
  await transport.send(
    { kind: "stop", protocol: "1.0", clientReplyId: "s-1", messageId: id },
    "conversation-a",
    { agreementId: without.agreementId! },
  );
  const seen = (agreementId: string) =>
    transport
      .read("conversation-a", { agreementId })
      .then((read) => read.messages.at(-1)!);
  expect(await seen(without.agreementId!)).toMatchObject({
    status: "failed",
    content: "Half an answer",
  });
  expect((await seen(agreed.agreementId!)).status).toBe("stopped");
  // A stopped message.end reaches a stream under that agreement as failed.
  const events: TransportEvent[] = [];
  const stopped: TransportEvent[] = [];
  const offA = transport.subscribe(
    "conversation-a",
    (event) => events.push(event),
    { agreementId: without.agreementId! },
  );
  const offB = transport.subscribe(
    "conversation-a",
    (event) => stopped.push(event),
    { agreementId: agreed.agreementId! },
  );
  const end = {
    type: "message.end",
    protocol: "1.0",
    sequence: 1,
    messageId: id,
    status: "stopped",
  } as const;
  fixture.emit("conversation-a", { type: "frame", frame: end });
  expect(events).toEqual([
    { type: "frame", frame: { ...end, status: "failed" } },
  ]);
  expect(stopped).toEqual([{ type: "frame", frame: end }]);
  offA();
  offB();
});
it("under the negotiated profile an agreement the host never issued is refused on every route", async () => {
  const fixture = createScriptedTransport(() => 5, { profile: "negotiated" });
  const { transport } = fixture;
  const unknown = { agreementId: "agreement-unknown" };
  await expect(
    transport.send(
      {
        kind: "message",
        protocol: "1.0",
        clientReplyId: "m",
        clientMessageId: "m",
        content: "Hi",
      },
      "conversation-a",
      unknown,
    ),
  ).rejects.toMatchObject({ code: "agreement-expired" });
  const refusal = await transport.read("conversation-a", unknown).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refusal).toBeInstanceOf(ConversationReadError);
  expect(refusal).toMatchObject({
    conversationId: "conversation-a",
    status: 409,
    problem: { code: "agreement-expired" },
  });
  const events: TransportEvent[] = [];
  transport.subscribe("conversation-a", (event) => events.push(event), unknown);
  await Promise.resolve();
  expect(events).toEqual([{ type: "status", status: "unavailable" }]);
  fixture.emit("conversation-a", { type: "invalidate" });
  expect(events).toHaveLength(1);
  expect(fixture.activeStreams()).toBe(0);
  // Nothing was stored for the refused send.
  expect((await transport.read("conversation-a")).messages).toEqual([]);
});
it("under the negotiated profile a negotiation without an offer gets the legacy answer", async () => {
  const { transport } = createScriptedTransport(Date.now, {
    profile: "negotiated",
  });
  // A host that issues no agreement must not answer reply-stop.
  expect(await transport.negotiate(SUPPORTED_PROTOCOLS)).toStrictEqual({
    protocol: "1.0",
    capabilities: ["plans", "flows", "widgets"],
  });
});
it("under the negotiated profile a negotiation without an offer stores no agreement, and its reads are reads without one", async () => {
  const fixture = createScriptedTransport(() => 5, { profile: "negotiated" });
  const { transport } = fixture;
  fixture.enqueue({ content: "Half an answer", writing: true });
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "m",
      clientMessageId: "m",
      content: "Hi",
    },
    "conversation-a",
  );
  const id = (await transport.read("conversation-a")).messages.at(-1)!.id;
  expect(await transport.negotiate(SUPPORTED_PROTOCOLS)).toStrictEqual({
    protocol: "1.0",
    capabilities: ["plans", "flows", "widgets"],
  });
  await transport.send(
    { kind: "stop", protocol: "1.0", clientReplyId: "s", messageId: id },
    "conversation-a",
  );
  // A read that presents no agreement may be sent stopped.
  expect(
    (await transport.read("conversation-a")).messages.at(-1),
  ).toMatchObject({ status: "stopped", content: "Half an answer" });
  // Nothing was stored: the id an agreement would have had is unknown.
  await expect(
    transport.read("conversation-a", { agreementId: "agreement-1" }),
  ).rejects.toMatchObject({ status: 409 });
  // An offer still gets an agreement.
  const offered = await transport.negotiate(SUPPORTED_PROTOCOLS, {
    capabilities: ["reply-stop"],
  });
  expect(offered.agreementId).toEqual(expect.any(String));
});
it("under the negotiated profile a repeated stop gets its first response and changes nothing", async () => {
  const fixture = createScriptedTransport(() => 5, { profile: "negotiated" });
  const { transport } = fixture;
  fixture.enqueue({ content: "Half an answer", writing: true });
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "m",
      clientMessageId: "m",
      content: "Hi",
    },
    "conversation-a",
  );
  const id = (await transport.read("conversation-a")).messages.at(-1)!.id;
  const { agreementId } = await transport.negotiate(SUPPORTED_PROTOCOLS, {
    capabilities: ["reply-stop"],
  });
  const context = { agreementId: agreementId! };
  const stop = () =>
    transport.send(
      { kind: "stop", protocol: "1.0", clientReplyId: "s-1", messageId: id },
      "conversation-a",
      context,
    );
  const first = await stop();
  expect(
    (await transport.read("conversation-a", context)).messages.at(-1)!.status,
  ).toBe("stopped");
  // A new reply is being written when the stop is repeated.
  fixture.enqueue({ content: "Another answer", writing: true });
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "m-2",
      clientMessageId: "m-2",
      content: "Again",
    },
    "conversation-a",
    context,
  );
  const before = (await transport.read("conversation-a", context)).messages;
  expect(before.at(-1)!).toMatchObject({
    content: "Another answer",
    status: "writing",
  });
  expect(await stop()).toEqual(first);
  const after = (await transport.read("conversation-a", context)).messages;
  expect(after).toEqual(before);
  expect(after.at(-1)!.status).toBe("writing");
});
it("the scripted host refuses a null profile", () => {
  expect(() =>
    createScriptedTransport(Date.now, {
      profile: null as unknown as "legacy",
    }),
  ).toThrow("Unknown scripted host profile null");
});
it("under the legacy profile the scripted host takes a stop whatever agreement it names", async () => {
  const fixture = createScriptedTransport(() => 5);
  const { transport } = fixture;
  fixture.enqueue({ content: "Half an answer", writing: true });
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "m",
      clientMessageId: "m",
      content: "Hi",
    },
    "conversation-a",
  );
  const id = (await transport.read("conversation-a")).messages.at(-1)!.id;
  await transport.send(
    { kind: "stop", protocol: "1.0", clientReplyId: "s", messageId: id },
    "conversation-a",
    { agreementId: "agreement-unknown" },
  );
  expect((await transport.read("conversation-a")).messages.at(-1)!.status).toBe(
    "stopped",
  );
});
it("the scripted host returns a message's attachments in its read", async () => {
  const { transport } = createScriptedTransport();
  const attachment = {
    id: "file-1",
    name: "report.txt",
    mediaType: "text/plain",
    size: 5,
  };
  await transport.send(
    {
      kind: "message",
      protocol: "1.0",
      clientReplyId: "files",
      clientMessageId: "files",
      content: "",
      attachments: [attachment],
    },
    "conversation-a",
  );
  const read = await transport.read("conversation-a");
  const message = read.messages.find(
    (each) => each.clientMessageId === "files",
  );
  expect(message?.attachments).toEqual([attachment]);
});
