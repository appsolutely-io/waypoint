import { afterEach, expect, it, vi } from "vitest";
import {
  createMemoryStorage,
  createWaypointClient,
  type WaypointClient,
} from "../../src/core/client";
import type { ReplyDelivery } from "../../src/core/client";
import { MAX_ATTACHMENTS } from "../../src/core/attachment-shape";
import { webLocks } from "../support/web-locks";
import { config, createManualClock, flush } from "../support/client";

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
    if (atomic === "none") {
      expect(client.getSnapshot().problem).toMatchObject({
        code: "unavailable",
        id: "storage-concurrency",
      });
      expect(client.getSnapshot().draft).toBe(
        "Kept with the available storage guarantees",
      );
    } else expect(client.getSnapshot().problem).toBeNull();
  });
