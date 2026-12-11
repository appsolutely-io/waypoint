import { afterEach, expect, it, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  type TransportEvent,
} from "../../src/core/client";
import { readConfirmation } from "../../src/core/read-confirmation";
import { createFormSession } from "../../src/core/form-session";
import { createPopupMaterial } from "../../src/react/form-material";
import type { Conversation } from "../../src/protocol/generated";
import { config, createManualClock, flush } from "../support/client";

const conversation = (id = "conversation-a"): Conversation => ({
  protocol: "1.1",
  id,
  title: "Chat",
  messages: [],
});
const defer = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

it("read-confirmation-tracks-accepted-results", async () => {
  const cfg = config();
  const client = createWaypointClient(cfg);
  afterEach(() => client.dispose());
  const publications: unknown[] = [];
  client.subscribe(() => publications.push(readConfirmation(client)));
  await client.ready;
  const initial = readConfirmation(client);
  expect(initial).toMatchObject({
    kind: "loaded",
    conversationId: cfg.conversationId,
  });
  expect(publications).toContain(initial);
  expect(readConfirmation({ ...client })).toBeUndefined();
  const read = vi.spyOn(cfg.transport, "read");
  read.mockRejectedValueOnce(
    new ConversationReadError(cfg.conversationId, 503),
  );
  expect((await client.refresh()).kind).toBe("unavailable");
  expect(readConfirmation(client)).toBe(initial);
  const held = defer<Conversation>();
  read.mockImplementationOnce(() => held.promise);
  const older = client.refresh();
  const latest = await client.refresh();
  expect(latest.kind).toBe("loaded");
  expect(readConfirmation(client)).toBe(latest);
  expect(latest).not.toBe(initial);
  held.resolve(conversation());
  expect(await older).toBe(latest);
  expect(readConfirmation(client)).toBe(latest);
  read.mockRejectedValueOnce(new ConversationReadError("missing", 404));
  const missing = await client.switchConversation("missing");
  expect(missing.kind).toBe("missing");
  expect(readConfirmation(client)).toBe(missing);
  read.mockRejectedValueOnce(new ConversationReadError("missing", 503));
  expect((await client.refresh()).kind).toBe("unavailable");
  expect(readConfirmation(client)).toBe(missing);
  const loaded = await client.switchConversation("other");
  expect(loaded).toMatchObject({ kind: "loaded", conversationId: "other" });
  expect(readConfirmation(client)).toBe(loaded);
});

it("read-confirmation-ignores-non-read-publications", async () => {
  const cfg = config();
  cfg.transport.negotiate = async () => ({ protocol: "1.1", capabilities: [] });
  cfg.transport.read = vi.fn(async (id) => conversation(id));
  let emit: (event: TransportEvent) => void = () => {};
  cfg.transport.subscribe = (_id, listener) => {
    emit = listener;
    return () => {};
  };
  const client = createWaypointClient(cfg);
  afterEach(() => client.dispose());
  await client.ready;
  const initial = readConfirmation(client);
  const before = client.getSnapshot().conversation;
  await client.setDraft("draft publication");
  expect(readConfirmation(client)).toBe(initial);
  emit({
    type: "frame",
    frame: {
      protocol: "1.1",
      sequence: 1,
      type: "message.start",
      messageId: "streamed",
      role: "assistant",
    },
  });
  await flush();
  expect(client.getSnapshot().conversation).not.toBe(before);
  expect(cfg.transport.read).toHaveBeenCalledTimes(1);
  expect(readConfirmation(client)).toBe(initial);
});

it("read-confirmation-waits-for-the-published-subject", async () => {
  const cfg = config();
  cfg.transport.negotiate = vi.fn(async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
    agreementId: "agreement-a",
  }));
  const subject = {
    key: "item-a",
    resource: "items",
    label: "Item",
    route: "/items/new",
    state: "pending" as const,
  };
  cfg.transport.read = vi.fn(async (id) => ({
    ...conversation(id),
    mode: "form-fill" as const,
    subject,
  }));
  const client = createWaypointClient(cfg);
  afterEach(() => client.dispose());
  await client.ready;
  const form = createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: cfg.platform.ids,
  });
  const material = createPopupMaterial(() => {});
  material.bind(form, client);
  material.invalidate(material.getSnapshot().revision);
  material.text("provisional", material.getSnapshot().revision);
  const during: Pick<
    ReturnType<typeof material.getSnapshot>,
    "ready" | "text"
  >[] = [];
  client.subscribe(() => {
    material.check();
    const confirmed = readConfirmation(client);
    if (
      confirmed?.kind === "loaded" &&
      confirmed.conversation.subject?.key === "item-b" &&
      client.getSnapshot().conversation?.subject?.key === "item-a"
    )
      during.push({
        ready: material.getSnapshot().ready,
        text: material.getSnapshot().text,
      });
  });
  vi.mocked(cfg.transport.negotiate).mockRejectedValueOnce(
    new Error("negotiation failed"),
  );
  vi.mocked(cfg.transport.read).mockRejectedValueOnce(
    new ConversationReadError(cfg.conversationId, 409, {
      code: "agreement-expired",
      id: "agreement",
    }),
  );
  await client.refresh();
  await flush();
  expect(client.getSnapshot().problem?.id).toBe("agreement");
  vi.mocked(cfg.transport.read).mockResolvedValueOnce({
    ...conversation(),
    mode: "form-fill",
    subject: { ...subject, key: "item-b" },
  });
  expect((await client.refresh()).kind).toBe("loaded");
  expect(during).toHaveLength(1);
  expect(during[0]).toEqual({ ready: false, text: "provisional" });
  expect(material.getSnapshot()).toMatchObject({ ready: true, text: "" });
});

it.each(["loaded", "failed"] as const)(
  "stream-recovery-confirms-accepted-reads-before-reopening (%s)",
  async (outcome) => {
    const manual = createManualClock(1000);
    const cfg = config();
    cfg.platform = { ...cfg.platform, clock: manual.clock };
    cfg.transport.negotiate = async () => ({
      protocol: "1.1",
      capabilities: ["form-fill"],
      agreementId: "agreement-a",
    });
    const subject = {
      key: "item-a",
      resource: "items",
      label: "Item",
      route: "/items/new",
      state: "pending" as const,
    };
    const initialConversation = {
      ...conversation(),
      mode: "form-fill" as const,
      subject,
    };
    const recoveredConversation = {
      ...initialConversation,
      title: "Recovery read",
    };
    const recovery = defer<void>();
    const reopened = defer<Conversation>();
    const connections: ((event: TransportEvent) => void)[] = [];
    const agreements: (string | undefined)[] = [];
    const order: string[] = [];
    let reads = 0;
    cfg.transport.read = async (id, context) => {
      agreements.push(context?.agreementId);
      order.push(`read:${++reads}`);
      if (reads === 1) return initialConversation;
      if (reads === 2) {
        await recovery.promise;
        if (outcome === "failed") throw new ConversationReadError(id, 503);
        return recoveredConversation;
      }
      if (reads === 3) return reopened.promise;
      throw new Error("Unexpected conversation read");
    };
    cfg.transport.subscribe = (_id, listener) => {
      const connection = connections.push(listener);
      order.push(`connect:${connection}`);
      if (connection === 2) listener({ type: "status", status: "open" });
      return () => order.push(`close:${connection}`);
    };
    const client = createWaypointClient(cfg);
    try {
      await manual.advance(0);
      await client.ready;
      const initial = readConfirmation(client);
      expect(initial).toMatchObject({
        kind: "loaded",
        conversationId: cfg.conversationId,
      });
      expect(reads).toBe(1);
      expect(connections).toHaveLength(1);
      const form = createFormSession({
        fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
        ids: cfg.platform.ids,
      });
      const material = createPopupMaterial(() => {});
      material.bind(form, client);
      material.invalidate(material.getSnapshot().revision);
      material.text("provisional", material.getSnapshot().revision);
      type Observation = {
        confirmation: ReturnType<typeof readConfirmation>;
        reads: number;
        connections: number;
        material: Pick<
          ReturnType<typeof material.getSnapshot>,
          "ready" | "text"
        >;
      };
      let publication: Observation | undefined;
      let failure: Observation | undefined;
      client.subscribe(() => {
        material.check();
        const observed = {
          confirmation: readConfirmation(client),
          reads,
          connections: connections.length,
          material: material.getSnapshot(),
        };
        if (
          !publication &&
          client.getSnapshot().conversation?.title ===
            recoveredConversation.title
        ) {
          publication = observed;
          order.push("recovery-publication");
        }
        if (
          !failure &&
          client.getSnapshot().problem?.id === "conversation-read"
        ) {
          failure = observed;
          order.push("failed-publication");
        }
      });
      connections[0]!({ type: "status", status: "reconnecting" });
      await manual.advance(249);
      expect(reads).toBe(1);
      await manual.advance(1);
      expect(reads).toBe(2);
      expect(readConfirmation(client)).toBe(initial);
      recovery.resolve(undefined);
      await flush();
      if (outcome === "loaded") {
        expect(publication).toBeDefined();
        expect(publication?.reads).toBe(2);
        expect(publication?.connections).toBe(1);
        expect(publication?.confirmation).not.toBe(initial);
        expect(publication?.confirmation).toMatchObject({
          kind: "loaded",
          conversation: { title: recoveredConversation.title },
        });
        expect(publication?.material).toMatchObject({ ready: true, text: "" });
        expect(reads).toBe(3);
        expect(connections).toHaveLength(2);
        expect(order.indexOf("recovery-publication")).toBeLessThan(
          order.indexOf("connect:2"),
        );
        expect(order.indexOf("connect:2")).toBeLessThan(
          order.indexOf("read:3"),
        );
        expect(readConfirmation(client)).toBe(publication?.confirmation);
        expect(agreements).toEqual([
          "agreement-a",
          "agreement-a",
          "agreement-a",
        ]);
      } else {
        expect(failure).toBeDefined();
        expect(failure?.reads).toBe(2);
        expect(failure?.connections).toBe(1);
        expect(failure?.confirmation).toBe(initial);
        expect(failure?.material).toMatchObject({
          ready: false,
          text: "provisional",
        });
        expect(publication).toBeUndefined();
        expect(reads).toBe(2);
        expect(connections).toHaveLength(1);
        expect(readConfirmation(client)).toBe(initial);
        expect(agreements).toEqual(["agreement-a", "agreement-a"]);
      }
    } finally {
      client.dispose();
      recovery.resolve(undefined);
      reopened.resolve(conversation());
      await flush();
    }
  },
);

it("read-confirmation-is-not-a-public-export", async () => {
  for (const entry of [
    await import("../../src/index"),
    await import("../../src/react/index"),
    await import("../../src/hooks/index"),
  ]) {
    expect(entry).not.toHaveProperty("readConfirmation");
    expect(entry).not.toHaveProperty("registerReadConfirmation");
  }
});
