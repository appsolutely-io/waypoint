import { it, expect } from "vitest";
import { createWaypointClient } from "../../src/core/client";
import {
  createScriptedTransport,
  createTestPlatform,
} from "../../src/testing/transport";
import { CAPABILITIES, SUPPORTED_PROTOCOLS } from "../../src/protocol/index";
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
it("under the negotiated profile the scripted host refuses a stop outside a reply-stop agreement", async () => {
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
  const stop = (clientReplyId: string, agreementId: string) =>
    transport.send(
      { kind: "stop", protocol: "1.0", clientReplyId, messageId: id },
      "conversation-a",
      { agreementId },
    );
  const without = await transport.negotiate(SUPPORTED_PROTOCOLS, {
    capabilities: ["widgets"],
  });
  await expect(stop("s-1", without.agreementId!)).rejects.toEqual({
    id: "s-1",
    code: "refused",
  });
  await expect(stop("s-2", "agreement-unknown")).rejects.toEqual({
    id: "s-2",
    code: "agreement-expired",
  });
  // An unknown agreement is refused before any work, for every reply.
  await expect(
    transport.send(
      {
        kind: "message",
        protocol: "1.0",
        clientReplyId: "m-2",
        clientMessageId: "m-2",
        content: "Again",
      },
      "conversation-a",
      { agreementId: "agreement-unknown" },
    ),
  ).rejects.toMatchObject({ code: "agreement-expired" });
  expect((await transport.read("conversation-a")).messages.at(-1)!.status).toBe(
    "writing",
  );
  const agreed = await transport.negotiate(SUPPORTED_PROTOCOLS, {
    capabilities: ["reply-stop"],
  });
  await stop("s-3", agreed.agreementId!);
  expect((await transport.read("conversation-a")).messages.at(-1)!.status).toBe(
    "stopped",
  );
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
