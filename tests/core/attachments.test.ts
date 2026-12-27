import { it, expect, vi } from "vitest";
import {
  ConversationReadError,
  createWaypointClient,
  createMemoryStorage,
  type AttachmentPort,
  type AttachmentUpload,
  type ClientConfig,
  type StoragePort,
  type TransportEvent,
  type TransportPort,
} from "../../src/core/client";
import type { Frame, Reply, ReplyMessage } from "../../src/protocol/generated";
import {
  acceptsMediaType,
  MAX_ATTACHMENTS,
} from "../../src/core/attachment-shape";
import { config, deferred, flush } from "../support/client";
import { memoryStorage } from "../support/storage";

// Pauses in the upload chunk: a test that sets one holds the send at the
// moment the files are checked or staged, and counts that it got there.
const pauses = vi.hoisted(() => ({
  check: undefined as Promise<void> | undefined,
  stage: undefined as Promise<void> | undefined,
  checked: 0,
  staged: 0,
}));
vi.mock("../../src/core/attachment-upload", async (importOriginal) => {
  const chunk =
    await importOriginal<typeof import("../../src/core/attachment-upload")>();
  return {
    ...chunk,
    filesSendable: (...args: Parameters<typeof chunk.filesSendable>) => {
      const result = chunk.filesSendable(...args);
      if (!pauses.check) return result;
      pauses.checked++;
      return pauses.check.then(() => result);
    },
    stage: (...args: Parameters<typeof chunk.stage>) => {
      const result = chunk.stage(...args);
      if (!pauses.stage) return result;
      pauses.staged++;
      return pauses.stage.then(() => result);
    },
  };
});
const pause = (at: "check" | "stage") => {
  let resume!: () => void;
  pauses[at] = new Promise<void>((resolve) => {
    resume = resolve;
  });
  pauses.checked = 0;
  pauses.staged = 0;
  return () => {
    pauses[at] = undefined;
    resume();
  };
};

const file = (name: string, text: string): AttachmentUpload => ({
  name,
  mediaType: "text/plain",
  data: new TextEncoder().encode(text),
});

function harness(
  options: {
    /** The host's upload port; null is a client without one. */
    port?: AttachmentPort | null;
    storage?: StoragePort;
    send?: TransportPort["send"];
    read?: TransportPort["read"];
    subscribe?: TransportPort["subscribe"];
    /** The capabilities the host answers: always the whole list. */
    capabilities?: readonly string[];
    /**
     * With it, every negotiation issues a new agreement, and every one
     * after the first answers this list instead of `capabilities`.
     */
    renegotiate?: readonly string[];
    contributions?: ClientConfig["contributions"];
    beforeSend?: ClientConfig["beforeSend"];
    formSession?: ClientConfig["formSession"];
  } = {},
) {
  const base = config();
  const offers: (readonly string[] | undefined)[] = [];
  const answer = options.capabilities ?? [
    "plans",
    "flows",
    "widgets",
    "attachment-only-messages",
  ];
  const negotiate: TransportPort["negotiate"] = async (_supported, offer) => {
    offers.push(offer?.capabilities);
    const calls = offers.length;
    if (!options.renegotiate)
      return { protocol: "1.0", capabilities: [...answer] };
    return {
      protocol: "1.0",
      capabilities: [...(calls === 1 ? answer : options.renegotiate)],
      agreementId: `agreement-${calls}`,
    };
  };
  const sent: Reply[] = [];
  const stored: {
    data: Uint8Array;
    context: Parameters<AttachmentPort["upload"]>[1];
  }[] = [];
  const port: AttachmentPort = options.port ?? {
    upload: async (data, context) => {
      stored.push({ data, context });
      return { id: `file-${stored.length}` };
    },
  };
  const client = createWaypointClient({
    ...base,
    ...(options.port === null ? {} : { attachments: port }),
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.contributions ? { contributions: options.contributions } : {}),
    ...(options.beforeSend ? { beforeSend: options.beforeSend } : {}),
    ...(options.formSession ? { formSession: options.formSession } : {}),
    transport: {
      ...base.transport,
      negotiate,
      ...(options.read ? { read: options.read } : {}),
      ...(options.subscribe ? { subscribe: options.subscribe } : {}),
      send:
        options.send ??
        (async (reply) => {
          sent.push(reply as Reply);
          return { id: "stored" };
        }),
    },
  });
  return { client, sent, stored, offers };
}

const references = [
  { id: "file-1", name: "report.txt", mediaType: "text/plain", size: 5 },
];

it("stores every file with the message's id and sends the references", async () => {
  const { client, sent, stored } = harness();
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(stored).toHaveLength(1);
  expect(stored[0]?.context.clientMessageId).toBe(
    (sent[0] as ReplyMessage).clientMessageId,
  );
  expect(stored[0]?.context.conversationId).toBe("conversation-a");
  expect(stored[0]?.context.fileName).toBe("report.txt");
  expect(stored[0]?.context.contentType).toBe("text/plain");
  expect((sent[0] as ReplyMessage).attachments).toEqual(references);
  client.dispose();
});

it("keeps the references in the outbox", async () => {
  const values = new Map<string, string>();
  const storage: StoragePort = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  // The message stays queued: its references stay with it.
  const { client } = harness({
    storage,
    send: async () => {
      throw { code: "in-doubt", id: "p" };
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  const record = JSON.parse([...values.values()][0]!);
  expect(record.pending[0].attachments).toEqual(references);
  client.dispose();
});

it("retries under the same id with the same references", async () => {
  let calls = 0;
  const sent: Reply[] = [];
  const { client, stored } = harness({
    send: async (reply) => {
      sent.push(reply as Reply);
      if (calls++ === 0) throw { code: "in-doubt", id: "p" };
      return { id: "stored" };
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
  await client.retry(sent[0]!.clientReplyId);
  // The retried row is queued; the request settles after.
  await flush();
  expect(stored).toHaveLength(1);
  expect((sent[1] as ReplyMessage).attachments).toEqual(references);
  expect((sent[1] as ReplyMessage).clientMessageId).toBe(
    (sent[0] as ReplyMessage).clientMessageId,
  );
  client.dispose();
});

it("fails the message itself when the upload fails", async () => {
  const { client, sent } = harness({
    port: {
      upload: async () => {
        throw new Error("no storage");
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(sent).toHaveLength(0);
  const pending = client.getSnapshot().pending[0];
  expect(pending?.failure?.code).toBe("unavailable");
  expect(pending?.failure?.id).toBe(pending?.id);
  expect(client.getSnapshot().problem?.id).toBe(pending?.id);
  client.dispose();
});

it("refuses a message whose files it cannot store", async () => {
  const { client, sent } = harness({ port: null });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(sent).toHaveLength(0);
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused");
  client.dispose();
});

it("refuses a file the host does not take", async () => {
  const { client, stored } = harness({
    port: {
      upload: async (data, context) => {
        stored.push({ data, context });
        return { id: "file-1" };
      },
      accept: ["image/png"],
      maxBytes: 4,
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(stored).toHaveLength(0);
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused");
  client.dispose();
});

it("keeps the references of a restored row and does not store them again", async () => {
  const values = new Map<string, string>();
  const storage: StoragePort = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  const sent: Reply[] = [];
  let calls = 0;
  const first = harness({
    storage,
    send: async (reply) => {
      sent.push(reply as Reply);
      if (calls++ === 0) throw { code: "in-doubt", id: "p" };
      return { id: "stored" };
    },
  });
  await first.client.ready;
  await first.client.setDraft("Here is the report");
  await first.client.send([file("report.txt", "hello")]);
  await flush();
  const id = (sent[0] as ReplyMessage).clientReplyId;
  first.client.dispose();
  const second = harness({
    storage,
    send:
      first.client &&
      (async (reply) => {
        sent.push(reply as Reply);
        return { id: "stored" };
      }),
  });
  await second.client.ready;
  await flush();
  expect(second.client.getSnapshot().pending[0]?.attachments).toEqual(
    references,
  );
  await second.client.retry(id);
  // The retried row is queued; the request settles after.
  await flush();
  expect(second.stored).toHaveLength(0);
  expect((sent.at(-1) as ReplyMessage).attachments).toEqual(references);
  second.client.dispose();
});

it("keeps each stored file on the row, so a retry sends only what is missing", async () => {
  const sent: Reply[] = [];
  const uploaded: string[] = [];
  let failed = false;
  const { client } = harness({
    send: async (reply) => {
      sent.push(reply as Reply);
      return { id: "stored" };
    },
    port: {
      upload: async (data, context) => {
        if (context.fileName === "second.txt" && !failed) {
          failed = true;
          throw new Error("no storage");
        }
        uploaded.push(context.fileName);
        return { id: `file-${context.fileName}` };
      },
    },
  });
  await client.ready;
  await client.setDraft("Two files");
  await client.send([file("first.txt", "one"), file("second.txt", "two")]);
  await flush();
  expect(uploaded).toEqual(["first.txt"]);
  const pending = client.getSnapshot().pending[0];
  expect(pending?.attachments?.map((each) => each.id ?? null)).toEqual([
    "file-first.txt",
    null,
  ]);
  expect(pending?.failure?.code).toBe("unavailable");
  await client.retry(pending!.id);
  // The retried row is queued; the upload and the request settle after.
  await flush();
  expect(uploaded).toEqual(["first.txt", "second.txt"]);
  expect((sent.at(-1) as ReplyMessage).attachments).toEqual([
    {
      id: "file-first.txt",
      name: "first.txt",
      mediaType: "text/plain",
      size: 3,
    },
    {
      id: "file-second.txt",
      name: "second.txt",
      mediaType: "text/plain",
      size: 3,
    },
  ]);
  client.dispose();
});

it("tells the host which file of the message it stores", async () => {
  const { client, stored } = harness();
  await client.ready;
  await client.setDraft("Two files");
  await client.send([file("first.txt", "one"), file("second.txt", "two")]);
  await flush();
  expect(stored.map((each) => each.context.index)).toEqual([0, 1]);
  client.dispose();
});

it("does not queue a message whose conversation changed while its files were being read", async () => {
  const sent: Reply[] = [];
  const { client } = harness({
    send: async (reply) => {
      sent.push(reply as Reply);
      return { id: "stored" };
    },
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [],
    }),
  });
  await client.ready;
  await client.setDraft("Here is the report");
  const sending = client.send([file("report.txt", "hello")]);
  await client.switchConversation("conversation-b");
  await sending;
  expect(sent).toHaveLength(0);
  client.dispose();
});

it("sends one message with both files after a switch away and back", async () => {
  const values = new Map<string, string>();
  const storage: StoragePort = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  const sent: Reply[] = [];
  const uploads: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started: () => void = () => {};
  const uploading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const { client } = harness({
    storage,
    send: async (reply) => {
      sent.push(reply as Reply);
      return { id: "stored" };
    },
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [],
    }),
    port: {
      upload: async (data, context) => {
        uploads.push(context.fileName);
        if (context.fileName === "a.txt") {
          started();
          await gate;
        }
        return { id: `file-${context.fileName}` };
      },
    },
  });
  await client.ready;
  await client.setDraft("Two files");
  const sending = client.send([file("a.txt", "a"), file("b.txt", "b")]);
  await uploading;
  const switched = client.switchConversation("conversation-b");
  release();
  await sending;
  await switched;
  await flush();
  // The message belongs to the conversation before: nothing was sent
  // into the new one, and the first file was not uploaded again.
  expect(sent).toHaveLength(0);
  await client.switchConversation("conversation-a");
  await flush();
  const row = client.getSnapshot().pending[0]!;
  // The attempt the switch abandoned settled on the row's own conversation;
  // it does not hang open as an answer that never came.
  expect(row.failure?.code).toBe("unavailable");
  // The settle wrote the id the host gave onto the row's own record, so a
  // reload never reads a host-stored file as one still waiting; the retry
  // asks the host only for the file it never got.
  expect(row.attachments?.map((each) => each.id ?? null)).toEqual([
    "file-a.txt",
    null,
  ]);
  await client.retry(row.id);
  // The retried row is queued; the upload and the request settle after.
  await flush();
  expect(uploads).toEqual(["a.txt", "b.txt"]);
  expect(sent).toHaveLength(1);
  expect((sent[0] as ReplyMessage).attachments).toEqual([
    { id: "file-a.txt", name: "a.txt", mediaType: "text/plain", size: 1 },
    { id: "file-b.txt", name: "b.txt", mediaType: "text/plain", size: 1 },
  ]);
  client.dispose();
});

it("refuses a file the host stored without an id", async () => {
  const { client, sent } = harness({
    port: {
      upload: async () => ({ id: "" }),
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(sent).toHaveLength(0);
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused");
  client.dispose();
});

it("keeps the host's own problem when the store refuses a file", async () => {
  const { client, sent } = harness({
    port: {
      upload: async () => {
        throw { code: "rate-limited", retryAfter: 30 };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(sent).toHaveLength(0);
  const failure = client.getSnapshot().pending[0]?.failure;
  expect(failure?.code).toBe("rate-limited");
  expect(failure?.retryAfter).toBe(30);
  client.dispose();
});

it("a file store that fails with an outcome the client cannot place leaves the message's outcome definite", async () => {
  const { client, sent } = harness({
    port: {
      upload: async () => {
        throw { code: "in-doubt", id: "store" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(sent).toHaveLength(0);
  // The message was never handed to the transport, so it was not sent:
  // its outcome is a refusal, not an unknown one.
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused");
  client.dispose();
});

it("takes a file whose media type the host takes as a wildcard", async () => {
  const { client, stored } = harness({
    port: {
      upload: async (data, context) => {
        stored.push({ data, context });
        return { id: "file-1" };
      },
      accept: ["image/*"],
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([
    { name: "shot.png", mediaType: "image/png", data: new Uint8Array([1]) },
  ]);
  await flush();
  expect(stored).toHaveLength(1);
  expect(client.getSnapshot().pending).toHaveLength(0);
  client.dispose();
});

it("marks malformed restored files unavailable while retaining valid metadata", async () => {
  const record = JSON.stringify({
    revision: 1,
    draft: "",
    pending: [
      {
        id: "m1",
        content: "Here is the report",
        failure: null,
        open: [],
        attachments: [
          {
            id: "file-1",
            name: "report.txt",
            mediaType: "text/plain",
            size: 5,
          },
          { name: "broken.txt", mediaType: "text/plain", size: -1 },
          { name: "unstaged.txt", mediaType: "text/plain", size: 5 },
        ],
      },
    ],
  });
  const storage: StoragePort = {
    get: () => record,
    set: () => {},
    remove: () => {},
  };
  const { client } = harness({ storage });
  await client.ready;
  await flush();
  expect(client.getSnapshot().pending[0]?.attachments).toEqual([
    { id: "file-1", name: "report.txt", mediaType: "text/plain", size: 5 },
    { name: "unstaged.txt", mediaType: "text/plain", size: 5 },
  ]);
  client.dispose();
});

it("reports whether it queued the message", async () => {
  const held = harness({
    send: async () => ({ id: "stored" }),
  });
  await held.client.ready;
  await held.client.setDraft("Held");
  // A contribution that holds the draft keeps the message unqueued.
  const holding = createWaypointClient({
    ...config(),
    attachments: {
      upload: async () => ({ id: "file-1" }),
    },
    contributions: [{ id: "hold", evaluate: async () => ({ hold: "hold" }) }],
    transport: {
      ...config().transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await holding.ready;
  await holding.setDraft("Held");
  expect(await holding.send([file("report.txt", "hello")])).toBe(false);
  expect(holding.getSnapshot().pending).toHaveLength(0);
  holding.dispose();
  const refused = createWaypointClient({
    ...config(),
    attachments: { upload: async () => ({ id: "file-1" }) },
    beforeSend: () => false,
    transport: {
      ...config().transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await refused.ready;
  await refused.setDraft("Refused");
  expect(await refused.send([file("report.txt", "hello")])).toBe(false);
  expect(refused.getSnapshot().pending).toHaveLength(0);
  refused.dispose();
  const queued = harness();
  await queued.client.ready;
  await queued.client.setDraft("Here is the report");
  expect(await queued.client.send([file("report.txt", "hello")])).toBe(true);
  queued.client.dispose();
  held.client.dispose();
});

it("fails a retried row whose files are no longer held", async () => {
  const values = new Map<string, string>();
  const storage: StoragePort = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  const sent: Reply[] = [];
  const first = harness({
    storage,
    send: async (reply) => {
      sent.push(reply as Reply);
      return { id: "stored" };
    },
    port: {
      upload: async () => {
        throw new Error("no storage");
      },
    },
  });
  await first.client.ready;
  await first.client.setDraft("Here is the report");
  await first.client.send([file("report.txt", "hello")]);
  await flush();
  expect(sent).toHaveLength(0);
  const id = first.client.getSnapshot().pending[0]!.id;
  first.client.dispose();
  const second = harness({ storage });
  await second.client.ready;
  await flush();
  await second.client.retry(id);
  expect(sent).toHaveLength(0);
  // The retried row is queued; the upload settles the row after.
  await vi.waitFor(() =>
    expect(second.client.getSnapshot().pending[0]?.failure?.code).toBe(
      "attachments-lost",
    ),
  );
  second.client.dispose();
});

it("refuses a message with more files than the protocol allows", async () => {
  const { client, sent, stored } = harness();
  await client.ready;
  await client.setDraft("Too many");
  const many = Array.from({ length: 21 }, (_, at) =>
    file(`report-${at}.txt`, "x"),
  );
  expect(await client.send(many)).toBe(false);
  expect(sent).toHaveLength(0);
  expect(stored).toHaveLength(0);
  client.dispose();
});

it("keeps a host's binding problem out of the row's failure", async () => {
  const { client, sent } = harness({
    port: {
      upload: async () => {
        throw { code: "agreement-expired", id: "binding" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(sent).toHaveLength(0);
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused");
  client.dispose();
});

it("resolves the send once the row is queued, not once it is delivered", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sent: Reply[] = [];
  const { client } = harness({
    send: async (reply) => {
      sent.push(reply as Reply);
      await gate;
      return { id: "stored" };
    },
  });
  await client.ready;
  await client.setDraft("Two steps");
  expect(await client.send([file("report.txt", "hello")])).toBe(true);
  // The row is queued and the composer's sending state holds while the
  // delivery is still on its way.
  expect(client.getSnapshot().pending).toHaveLength(1);
  expect(client.getSnapshot().sending).toBe(true);
  expect(sent).toHaveLength(0);
  release();
  await flush();
  expect(sent).toHaveLength(1);
  client.dispose();
});

it("releases the staged bytes when a read confirms an in-doubt row", async () => {
  const spy = vi.spyOn(Map.prototype, "delete");
  let rowId = "";
  const { client } = harness({
    send: async () => {
      throw new Error("connection lost");
    },
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [
        {
          id: "host-1",
          role: "user" as const,
          content: "Here is the report",
          blocks: [],
          createdAt: 0,
          ...(rowId ? { clientMessageId: rowId } : {}),
        },
      ],
    }),
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  rowId = client.getSnapshot().pending[0]!.id;
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
  await client.refresh();
  await flush();
  expect(client.getSnapshot().pending).toHaveLength(0);
  // The bytes the row's files held leave with the row itself.
  expect(spy).toHaveBeenCalledWith(rowId);
  spy.mockRestore();
  client.dispose();
});

it("refuses too many files under the message's id, before the middleware", async () => {
  const base = config();
  const beforeSend = vi.fn();
  const client = createWaypointClient({
    ...base,
    beforeSend,
    attachments: { upload: async () => ({ id: "file-1" }) },
    transport: {
      ...base.transport,
      send: async () => ({ id: "stored" }),
    },
  });
  await client.ready;
  await client.setDraft("Too many");
  const many = Array.from({ length: 21 }, (_, at) =>
    file("report-" + at + ".txt", "x"),
  );
  expect(await client.send(many)).toBe(false);
  expect(beforeSend).not.toHaveBeenCalled();
  const problem = client.getSnapshot().problem;
  expect(problem?.code).toBe("refused");
  expect(problem?.id).not.toBe("before-send");
  client.dispose();
});

it("takes a file whatever case its media type is written in", async () => {
  const { client, stored } = harness({
    port: {
      accept: ["Text/Plain"],
      upload: async (data, context) => {
        stored.push({ data, context });
        return { id: "file-1" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(stored).toHaveLength(1);
  client.dispose();
});

it("names the withdrawn message's files on the restored item", async () => {
  const { client } = harness({
    port: {
      upload: async () => {
        throw { code: "refused", id: "store" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello"), file("notes.txt", "n")]);
  await flush();
  const id = client.getSnapshot().pending[0]!.id;
  await client.withdraw(id);
  await flush();
  const restored = client.getSnapshot().restored[0];
  expect(restored?.files).toEqual(["report.txt", "notes.txt"]);
  client.dispose();
});

it("marks an over-limit restored attachment list unavailable and prevents delivery", async () => {
  const record = JSON.stringify({
    revision: 1,
    draft: "",
    pending: [
      {
        id: "m1",
        content: "Too many",
        failure: { code: "retryable", id: "m1" },
        open: [],
        attachments: Array.from({ length: 21 }, (_, at) => ({
          id: `file-${at}`,
          name: `report-${at}.txt`,
          mediaType: "text/plain",
          size: 1,
        })),
      },
    ],
  });
  const storage: StoragePort = {
    get: () => record,
    set: () => {},
    remove: () => {},
  };
  const { client, sent } = harness({ storage });
  await client.ready;
  await flush();
  const row = client.getSnapshot().pending[0]!;
  expect(row.attachments).toHaveLength(MAX_ATTACHMENTS);
  expect(row.attachmentsUnavailable).toBe(true);
  expect(row.failure?.code).toBe("attachments-lost");
  await client.retry(row.id);
  await flush();
  expect(sent).toEqual([]);
  client.dispose();
});

it("takes every file when the host names the bare wildcard", async () => {
  const { client, stored } = harness({
    port: {
      accept: ["*/*"],
      upload: async (data, context) => {
        stored.push({ data, context });
        return { id: "file-1" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  expect(stored).toHaveLength(1);
  client.dispose();
});

it("keeps a commit that lands during the abroad settle", async () => {
  const at = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  const values = new Map<string, string>([[at, "{}"]]);
  let armed = false;
  let raced = false;
  let injectedRevision = 0;
  const storage = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => {
      values.set(key, value);
    },
    remove: (key: string) => {
      values.delete(key);
    },
    compareAndSet: async (key: string, expected: string, value: string) => {
      if (armed && !raced) {
        // Another runtime commits between the settle's read and its write:
        // it read the same record and added its own row.
        raced = true;
        const theirs = JSON.parse(values.get(key) ?? "{}") as Record<
          string,
          unknown
        > & { pending?: unknown[]; revision?: number };
        injectedRevision = (theirs.revision ?? 0) + 1;
        values.set(
          key,
          JSON.stringify({
            ...theirs,
            revision: injectedRevision,
            pending: [
              ...(Array.isArray(theirs.pending) ? theirs.pending : []),
              { id: "theirs", content: "Theirs", failure: null, open: [] },
            ],
          }),
        );
        return false;
      }
      if (values.get(key) !== expected) return false;
      values.set(key, value);
      return true;
    },
  } as StoragePort;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { client } = harness({
    storage,
    send: async () => ({ id: "stored" }),
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [],
    }),
    port: {
      upload: async () => {
        await gate;
        return { id: "file-a.txt" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Two files");
  const sending = client.send([file("a.txt", "a")]);
  await flush();
  const rowId = client.getSnapshot().pending[0]!.id;
  const switched = client.switchConversation("conversation-b");
  await flush();
  armed = true;
  release();
  await sending;
  await switched;
  await flush();
  await client.switchConversation("conversation-a");
  await flush();
  const record = JSON.parse(values.get(at) ?? "{}") as {
    revision: number;
    pending: {
      id: string;
      failure?: { code: string } | null;
      attachments?: { id?: string | null }[];
    }[];
  };
  const rows = record.pending.map((row) => row.id).sort();
  expect(rows).toEqual([rowId, "theirs"]);
  // The settle carries the writer's revision forward by exactly one.
  expect(record.revision).toBe(injectedRevision + 1);
  const ours = record.pending.find((row) => row.id === rowId);
  expect(ours?.failure?.code).toBe("unavailable");
  client.dispose();
});

it("keeps an abroad settle failure out of the current conversation", async () => {
  const values = new Map<string, string>();
  // Writes work until the settle is armed, so the row is stored; then the
  // disk goes away under exactly the settle's own write.
  let armed = false;
  const storage: StoragePort = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      if (armed) throw new Error("disk gone");
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // A pending read cannot hide the previous conversation's misreported failure.
  let releaseRead: () => void = () => {};
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const { client } = harness({
    storage,
    send: async () => ({ id: "stored" }),
    read: async (id) => {
      if (id === "conversation-b") await readGate;
      return {
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [],
      };
    },
    port: {
      upload: async () => {
        await gate;
        return { id: "file-a.txt" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Two files");
  const sending = client.send([file("a.txt", "a")]);
  await flush();
  const switched = client.switchConversation("conversation-b");
  await flush();
  armed = true;
  release();
  await sending;
  await flush();
  expect(client.getSnapshot().conversationId).toBe("conversation-b");
  expect(client.getSnapshot().problem).toBeNull();
  releaseRead();
  await switched;
  client.dispose();
});

it("settles a host refusal the switch met, keeping the file it stored", async () => {
  const at = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  const values = new Map<string, string>();
  const storage: StoragePort = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  let started: () => void = () => {};
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { client } = harness({
    storage,
    send: async () => ({ id: "stored" }),
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [],
    }),
    port: {
      // The first file is stored; the refusal lands on the second while
      // the conversation already moved on.
      upload: async (_data, meta) => {
        if (meta.index === 0) return { id: "file-a.txt" };
        started();
        await gate;
        throw { code: "refused", id: "m1" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  const sending = client.send([
    file("a.txt", "a"),
    file("report.txt", "hello"),
  ]);
  await new Promise<void>((resolve) => {
    started = resolve;
  });
  const switched = client.switchConversation("conversation-b");
  await flush();
  release();
  await sending;
  await switched;
  await flush();
  // The settle writes the refusal the upload met while aborted, not a
  // blanket unavailable, and keeps the id the host gave the first file.
  const record = JSON.parse(values.get(at) ?? "{}") as {
    pending: {
      id: string;
      failure?: { code: string } | null;
      attachments?: { id?: string | null }[];
    }[];
  };
  const row = record.pending[0]!;
  expect(row.attachments?.map((each) => each.id ?? null)).toEqual([
    "file-a.txt",
    null,
  ]);
  expect(row.failure?.code).toBe("refused");
  client.dispose();
});

it("settles a host rate limit the switch met, keeping the file it stored", async () => {
  const at = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  const values = new Map<string, string>();
  const storage: StoragePort = {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
  };
  let started: () => void = () => {};
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { client } = harness({
    storage,
    send: async () => ({ id: "stored" }),
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [],
    }),
    port: {
      upload: async (_data, meta) => {
        if (meta.index === 0) return { id: "file-a.txt" };
        started();
        await gate;
        throw { code: "rate-limited", id: "m1" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  const sending = client.send([
    file("a.txt", "a"),
    file("report.txt", "hello"),
  ]);
  await new Promise<void>((resolve) => {
    started = resolve;
  });
  const switched = client.switchConversation("conversation-b");
  await flush();
  release();
  await sending;
  await switched;
  await flush();
  const record = JSON.parse(values.get(at) ?? "{}") as {
    pending: {
      id: string;
      failure?: { code: string } | null;
      attachments?: { id?: string | null }[];
    }[];
  };
  const row = record.pending[0]!;
  expect(row.attachments?.map((each) => each.id ?? null)).toEqual([
    "file-a.txt",
    null,
  ]);
  expect(row.failure?.code).toBe("rate-limited");
  client.dispose();
});

it("treats a host's attachments-lost as a refusal on the row", async () => {
  const { client } = harness({
    port: {
      upload: async () => {
        throw { code: "attachments-lost", id: "host-side" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  const row = client.getSnapshot().pending[0]!;
  expect(row.failure?.code).toBe("refused");
  client.dispose();
});

it("takes a host's attachments-lost answer to a send as a refusal", async () => {
  const { client } = harness({
    send: async () => {
      throw { code: "attachments-lost", id: "host-side" };
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  const row = client.getSnapshot().pending[0]!;
  expect(row.failure?.code).toBe("refused");
  client.dispose();
});

it("takes a wildcard prefix only for the types under it", async () => {
  const plain = acceptsMediaType(["x/*"], "application/pdf");
  expect(plain).toBe(false);
  expect(acceptsMediaType(["x/*"], "x/anything")).toBe(true);
  expect(acceptsMediaType(["*/*"], "application/pdf")).toBe(true);
});

it("a host's own detail survives the refusal of a file", async () => {
  const { client } = harness({
    port: {
      upload: async () => {
        throw { code: "attachments-lost", host: { code: "availability" } };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  const failure = client.getSnapshot().pending[0]?.failure;
  expect(failure?.code).toBe("refused");
  expect(failure?.host).toEqual({ code: "availability" });
  client.dispose();
});

it("a navigate inside the same conversation shows the settled failure", async () => {
  const values = new Map<string, string>();
  const storage: StoragePort = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value);
    },
    remove: async (key) => {
      values.delete(key);
    },
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { client } = harness({
    storage,
    port: {
      upload: async () => {
        await held;
        return { id: "file-a.txt" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Here is the report");
  await client.send([file("report.txt", "hello")]);
  await flush();
  // The conversation moves on while the file is on its way.
  const switched = client.switchConversation("conversation-a");
  await flush();
  release();
  await switched;
  await flush();
  // The row settled on the record; the view follows it instead of reading
  // the row as one of unknown outcome.
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("unavailable");
  client.dispose();
});

// Messages that carry files and no text: sent only to a host that
// negotiated attachment-only-messages, and only when every file is one
// the host takes.
const png = (name: string): AttachmentUpload => ({
  name,
  mediaType: "image/png",
  data: new Uint8Array([1, 2, 3]),
});
const spies = () => {
  const evaluate = vi.fn(async () => ({}));
  const beforeSend = vi.fn((reply: Reply) => reply);
  return {
    evaluate,
    beforeSend,
    contributions: [{ id: "spy", evaluate }],
  };
};
const WITH_IDS = [
  "plans",
  "flows",
  "widgets",
  "client-message-ids",
  "attachment-only-messages",
];

it("sends a message that carries files and no text", async () => {
  const { client, sent, stored } = harness();
  await client.ready;
  await client.setDraft("");
  expect(await client.send([file("report.txt", "hello")])).toBe(true);
  const id = client.getSnapshot().pending[0]?.id;
  expect(client.getSnapshot().pending[0]?.content).toBe("");
  await flush();
  expect(sent[0]).toEqual(
    expect.objectContaining({
      kind: "message",
      content: "",
      clientMessageId: id,
      attachments: references,
    }),
  );
  expect(stored[0]?.context.clientMessageId).toBe(id);
  expect(stored[0]?.context.index).toBe(0);
  client.dispose();
});

it("sends whitespace-only text with files as a message of files", async () => {
  const { client, sent } = harness();
  await client.ready;
  await client.setDraft("  \n");
  expect(await client.send([file("report.txt", "hello")])).toBe(true);
  await flush();
  expect((sent[0] as ReplyMessage).content).toBe("  \n");
  client.dispose();
});

it("sends exactly 20 files without text", async () => {
  const { client, sent, stored } = harness();
  await client.ready;
  const twenty = Array.from({ length: MAX_ATTACHMENTS }, (_, at) =>
    file(`report-${at}.txt`, "x"),
  );
  expect(await client.send(twenty)).toBe(true);
  await flush();
  expect(stored.map((each) => each.context.index)).toEqual(
    Array.from({ length: MAX_ATTACHMENTS }, (_, at) => at),
  );
  expect((sent[0] as ReplyMessage).attachments).toHaveLength(MAX_ATTACHMENTS);
  client.dispose();
});

it("still refuses a message with neither text nor files", async () => {
  const watch = spies();
  const { client, sent } = harness({ contributions: watch.contributions });
  await client.ready;
  expect(await client.send()).toBe(false);
  expect(await client.send([])).toBe(false);
  expect(client.getSnapshot().pending).toHaveLength(0);
  expect(client.getSnapshot().problem).toBeFalsy();
  expect(watch.evaluate).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  client.dispose();
});

const refusedBeforeRunning = async (
  options: Parameters<typeof harness>[0],
  files: readonly AttachmentUpload[],
) => {
  const watch = spies();
  const { client, sent, stored } = harness({
    ...options,
    contributions: watch.contributions,
    beforeSend: watch.beforeSend,
  });
  await client.ready;
  await client.setDraft("");
  expect(await client.send(files)).toBe(false);
  await flush();
  expect(client.getSnapshot().pending).toHaveLength(0);
  expect(client.getSnapshot().problem).toEqual({
    code: "refused",
    id: "attachments",
  });
  expect(watch.evaluate).not.toHaveBeenCalled();
  expect(watch.beforeSend).not.toHaveBeenCalled();
  expect(stored).toHaveLength(0);
  expect(sent).toHaveLength(0);
  // The picked files and the empty draft stay for the person to change.
  expect(client.getSnapshot().draft).toBe("");
  client.dispose();
};

it("refuses a textless message whose file the host does not take, before contributions and middleware", async () => {
  const uploaded: number[] = [];
  await refusedBeforeRunning(
    {
      port: {
        accept: ["image/png"],
        upload: async (_data, context) => {
          uploaded.push(context.index);
          return { id: "file-1" };
        },
      },
    },
    [file("report.txt", "hello")],
  );
  expect(uploaded).toEqual([]);
});

it("refuses a textless message when no upload port was given", async () => {
  await refusedBeforeRunning({ port: null }, [file("report.txt", "hello")]);
});

it.each([
  ["an empty name", { name: "" }],
  ["a name over 300 code units", { name: "x".repeat(301) }],
  ["an empty media type", { mediaType: "" }],
  ["a media type over 255 code units", { mediaType: "x".repeat(256) }],
])("refuses a textless message with a file of %s", async (_label, change) => {
  await refusedBeforeRunning({}, [
    { ...file("report.txt", "hello"), ...change },
  ]);
});

it("refuses more than 20 files without text, before contributions and middleware", async () => {
  await refusedBeforeRunning(
    {},
    Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, at) =>
      file(`report-${at}.txt`, "x"),
    ),
  );
});

it("refuses the whole textless message when one of its files is illegal, uploading none", async () => {
  const uploaded: string[] = [];
  const upload: AttachmentPort["upload"] = async (_data, context) => {
    uploaded.push(context.fileName);
    return { id: `file-${context.index}` };
  };
  await refusedBeforeRunning({ port: { accept: ["image/png"], upload } }, [
    png("photo.png"),
    file("report.txt", "hello"),
  ]);
  await refusedBeforeRunning({ port: { maxBytes: 3, upload } }, [
    png("photo.png"),
    file("report.txt", "hello"),
  ]);
  expect(uploaded).toEqual([]);
});

it("does not send a textless message in a form-fill conversation", async () => {
  const cfg = config();
  const send = vi.fn(async () => ({ id: "stored" }));
  const client = createWaypointClient({
    ...cfg,
    attachments: { upload: async () => ({ id: "file-1" }) },
    transport: {
      ...cfg.transport,
      negotiate: async () => ({
        protocol: "1.1",
        capabilities: ["form-fill", "attachment-only-messages"],
      }),
      read: async (id) => ({
        protocol: "1.1",
        id,
        title: "Form",
        messages: [],
        mode: "form-fill",
        subject: {
          key: "draft-a",
          resource: "items",
          label: "Item",
          route: "/items/new",
          state: "pending",
        },
      }),
      send,
    },
  });
  await client.ready;
  expect(await client.send([file("report.txt", "hello")])).toBe(false);
  await flush();
  expect(send).not.toHaveBeenCalled();
  expect(client.getSnapshot().problem).toBeFalsy();
  client.dispose();
});

it("an attachment-only message waits for the send gate", async () => {
  const { client, stored } = harness({
    capabilities: WITH_IDS,
    send: () => new Promise(() => {}),
  });
  await client.ready;
  void client.reply({
    kind: "message",
    clientReplyId: "direct",
    clientMessageId: "direct",
    content: "A direct message",
  });
  await flush();
  const before = client.getSnapshot().problem;
  expect(await client.send([file("report.txt", "hello")])).toBe(false);
  await flush();
  expect(stored).toHaveLength(0);
  // The gate refused it, not the files or the capability.
  expect(client.getSnapshot().problem).toEqual(before);
  client.dispose();
});

it("does not queue an attachment-only message whose conversation changed while its files were being staged", async () => {
  const { client, sent, stored } = harness();
  await client.ready;
  await client.setDraft("");
  const resume = pause("stage");
  const sending = client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.staged).toBe(1));
  // The switch lands while the files are being staged.
  await client.switchConversation("conversation-b");
  resume();
  expect(await sending).toBe(false);
  await flush();
  expect(pauses.staged).toBe(1);
  expect(sent).toHaveLength(0);
  expect(stored).toHaveLength(0);
  expect(client.getSnapshot().conversationId).toBe("conversation-b");
  expect(client.getSnapshot().pending).toHaveLength(0);
  expect(client.getSnapshot().problem).toBeFalsy();
  client.dispose();
});

it("does not queue an attachment-only message in the conversation it switched to while its files were checked", async () => {
  const watch = spies();
  const { client, sent, stored } = harness({
    contributions: watch.contributions,
  });
  await client.ready;
  await client.setDraft("");
  const resume = pause("check");
  const sending = client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.checked).toBe(1));
  // The switch lands while the files are being checked.
  await client.switchConversation("conversation-b");
  resume();
  expect(await sending).toBe(false);
  await flush();
  expect(pauses.checked).toBe(1);
  expect(watch.evaluate).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  expect(stored).toHaveLength(0);
  expect(client.getSnapshot().pending).toHaveLength(0);
  expect(client.getSnapshot().problem).toBeFalsy();
  client.dispose();
});

it("does not send a textless message whose conversation turned to form-fill while its files were checked", async () => {
  let form = false;
  const begin = vi.fn(() => ({ requestId: "form-1" }));
  const { client, sent, stored } = harness({
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: [],
      ...(form
        ? {
            mode: "form-fill" as const,
            subject: {
              key: "draft-a",
              resource: "items",
              label: "Item",
              route: "/items/new",
              state: "pending" as const,
            },
          }
        : {}),
    }),
    formSession: {
      begin,
      getSnapshot: () => ({ fields: {} }),
      dispose: () => {},
    } as unknown as ClientConfig["formSession"],
  });
  await client.ready;
  await client.setDraft("");
  const resume = pause("check");
  const sending = client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.checked).toBe(1));
  // A read of the same conversation turns it to form-fill meanwhile.
  form = true;
  await client.refresh();
  resume();
  expect(await sending).toBe(false);
  await flush();
  expect(begin).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  expect(stored).toHaveLength(0);
  expect(client.getSnapshot().pending).toHaveLength(0);
  client.dispose();
});

const formRead =
  (form: () => boolean): TransportPort["read"] =>
  async (id) => ({
    protocol: "1.0",
    id,
    title: "Chat",
    messages: [],
    ...(form()
      ? {
          mode: "form-fill" as const,
          subject: {
            key: "draft-a",
            resource: "items",
            label: "Item",
            route: "/items/new",
            state: "pending" as const,
          },
        }
      : {}),
  });

it.each([
  [
    "a textless message with a file, during a contribution",
    "",
    true,
    "contribution",
  ],
  [
    "a message with text and a file, during the middleware",
    "Hello",
    true,
    "middleware",
  ],
  [
    "a message with text and no files, during the middleware",
    "Hello",
    false,
    "middleware",
  ],
] as const)(
  "does not queue %s when the conversation turns to form-fill",
  async (_label, text, withFile, during) => {
    let form = false;
    const begin = vi.fn(() => ({ requestId: "form-1" }));
    const flip = async () => {
      form = true;
      await h.client.refresh();
    };
    const h = harness({
      read: formRead(() => form),
      formSession: {
        begin,
        getSnapshot: () => ({ fields: {} }),
        dispose: () => {},
      } as unknown as ClientConfig["formSession"],
      ...(during === "contribution"
        ? {
            contributions: [
              {
                id: "flip",
                evaluate: async () => {
                  await flip();
                  return {};
                },
              },
            ],
          }
        : {
            beforeSend: async (reply: Reply) => {
              await flip();
              return reply;
            },
          }),
    });
    const { client } = h;
    await client.ready;
    await client.setDraft(text);
    expect(
      await client.send(withFile ? [file("report.txt", "hello")] : undefined),
    ).toBe(false);
    await flush();
    expect(begin).not.toHaveBeenCalled();
    expect(h.sent).toHaveLength(0);
    expect(h.stored).toHaveLength(0);
    expect(client.getSnapshot().pending).toHaveLength(0);
    client.dispose();
  },
);

it("refuses a textless message whose capability was withdrawn while its files were checked", async () => {
  let expire = false;
  const evaluate = vi.fn(async () => ({}));
  const h = harness({
    renegotiate: ["plans", "flows", "widgets"],
    contributions: [{ id: "spy", evaluate }],
    send: async () => {
      if (expire) {
        expire = false;
        throw { code: "agreement-expired", id: "binding" };
      }
      return { id: "stored" };
    },
  });
  await h.client.ready;
  await h.client.setDraft("");
  const resume = pause("check");
  const sending = h.client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.checked).toBe(1));
  // An earlier message meets an expired agreement; the new agreement
  // drops the capability while the files are being checked.
  expire = true;
  await h.client.reply({
    kind: "message",
    clientReplyId: "earlier",
    clientMessageId: "earlier",
    content: "Earlier",
  });
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().capabilities).not.toContain(
      "attachment-only-messages",
    ),
  );
  resume();
  expect(await sending).toBe(false);
  await flush();
  expect(evaluate).not.toHaveBeenCalled();
  expect(h.stored).toHaveLength(0);
  expect(h.client.getSnapshot().pending).toHaveLength(0);
  expect(h.client.getSnapshot().problem).toEqual({
    code: "refused",
    id: "attachments",
  });
  h.client.dispose();
});

it("refuses a textless message whose capability was withdrawn while its files were staged", async () => {
  let expire = false;
  let messageId: string | undefined;
  const h = harness({
    renegotiate: ["plans", "flows", "widgets"],
    beforeSend: async (reply: Reply) => {
      if (reply.kind === "message") messageId = reply.clientMessageId;
      return reply;
    },
    send: async () => {
      if (expire) {
        expire = false;
        throw { code: "agreement-expired", id: "binding" };
      }
      return { id: "stored" };
    },
  });
  await h.client.ready;
  await h.client.setDraft("");
  const resume = pause("stage");
  const sending = h.client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.staged).toBe(1));
  expire = true;
  await h.client.reply({
    kind: "message",
    clientReplyId: "earlier",
    clientMessageId: "earlier",
    content: "Earlier",
  });
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().capabilities).not.toContain(
      "attachment-only-messages",
    ),
  );
  resume();
  expect(await sending).toBe(false);
  await flush();
  expect(h.stored).toHaveLength(0);
  expect(h.client.getSnapshot().pending).toHaveLength(0);
  // Refused like a message the middleware leaves without text: under its
  // own id, since the files were already checked.
  expect(messageId).toBeDefined();
  expect(h.client.getSnapshot().problem).toEqual({
    code: "refused",
    id: messageId,
  });
  h.client.dispose();
});

it("does not queue a message whose conversation became unavailable while its files were staged, and keeps the draft", async () => {
  let missing = false;
  const h = harness({
    read: async (id) => {
      if (missing)
        throw new ConversationReadError(id, 404, {
          code: "unavailable",
          id: "conversation-read",
        });
      return { protocol: "1.0", id, title: "Chat", messages: [] };
    },
  });
  await h.client.ready;
  await h.client.setDraft("Hello");
  const resume = pause("stage");
  const sending = h.client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.staged).toBe(1));
  missing = true;
  await h.client.refresh();
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().conversationUnavailable).toBe(true),
  );
  resume();
  expect(await sending).toBe(false);
  await flush();
  expect(h.sent).toHaveLength(0);
  expect(h.stored).toHaveLength(0);
  expect(h.client.getSnapshot().pending).toHaveLength(0);
  expect(h.client.getSnapshot().draft).toBe("Hello");
  // The read reported the conversation; the send adds no problem of its own.
  expect(h.client.getSnapshot().problem).toEqual({
    code: "unavailable",
    id: "conversation-read",
  });
  h.client.dispose();
});

it("retries an attachment-only message under the same id, sending only the missing file", async () => {
  const uploaded: number[] = [];
  let failed = false;
  const { client, sent } = harness({
    port: {
      upload: async (_data, context) => {
        if (context.index === 1 && !failed) {
          failed = true;
          throw new Error("no storage");
        }
        uploaded.push(context.index);
        return { id: `file-${context.index + 1}` };
      },
    },
  });
  await client.ready;
  expect(
    await client.send([file("first.txt", "one"), file("second.txt", "two")]),
  ).toBe(true);
  await flush();
  const id = client.getSnapshot().pending[0]!.id;
  expect(client.getSnapshot().pending[0]?.failure?.code).toBe("unavailable");
  await client.retry(id);
  await flush();
  expect(uploaded).toEqual([0, 1]);
  expect(sent[0]).toEqual(
    expect.objectContaining({
      clientMessageId: id,
      content: "",
      attachments: [
        expect.objectContaining({ id: "file-1" }),
        expect.objectContaining({ id: "file-2" }),
      ],
    }),
  );
  client.dispose();
});

it("fails an attachment-only row restored without its bytes with attachments-lost", async () => {
  const { storage } = memoryStorage();
  const first = harness({
    storage,
    port: {
      upload: async () => {
        throw new Error("no storage");
      },
    },
  });
  await first.client.ready;
  expect(await first.client.send([file("report.txt", "hello")])).toBe(true);
  await flush();
  const id = first.client.getSnapshot().pending[0]!.id;
  first.client.dispose();
  const second = harness({ storage });
  await second.client.ready;
  await flush();
  await second.client.retry(id);
  await vi.waitFor(() =>
    expect(second.client.getSnapshot().pending[0]?.failure?.code).toBe(
      "attachments-lost",
    ),
  );
  expect(second.sent).toHaveLength(0);
  second.client.dispose();
});

it("withdrawing an attachment-only message keeps its file names on the restored item", async () => {
  const { client } = harness({
    port: {
      upload: async () => {
        throw { code: "refused", id: "store" };
      },
    },
  });
  await client.ready;
  expect(await client.send([file("report.txt", "hello")])).toBe(true);
  await flush();
  await client.withdraw(client.getSnapshot().pending[0]!.id);
  await flush();
  const restored = client.getSnapshot().restored[0];
  expect(restored?.content).toBe("");
  expect(restored?.files).toEqual(["report.txt"]);
  client.dispose();
});

it("refuses a message the middleware leaves without text and without files", async () => {
  const { client, sent } = harness({
    beforeSend: (reply) => ({ ...reply, content: "" }) as Reply,
  });
  await client.ready;
  await client.setDraft("Hello");
  expect(await client.send()).toBe(false);
  await flush();
  expect(sent).toHaveLength(0);
  expect(client.getSnapshot().pending).toHaveLength(0);
  const problem = client.getSnapshot().problem;
  expect(problem?.code).toBe("refused");
  expect(problem?.id).toMatch(/^id-/);
  client.dispose();
});

it("sends a message the middleware leaves without text when it carries legal files", async () => {
  const { client, sent } = harness({
    beforeSend: (reply) => ({ ...reply, content: "" }) as Reply,
  });
  await client.ready;
  await client.setDraft("Hello");
  expect(await client.send([file("report.txt", "hello")])).toBe(true);
  await flush();
  expect((sent[0] as ReplyMessage).content).toBe("");
  expect((sent[0] as ReplyMessage).attachments).toEqual(references);
  client.dispose();
});

it("refuses a textless message whose capability was lost while a contribution was awaited", async () => {
  let rebind: () => Promise<void> = async () => {};
  const evaluate = vi.fn(async () => {
    await rebind();
    return {};
  });
  let expire = false;
  const sent: Reply[] = [];
  const h = harness({
    renegotiate: ["plans", "flows", "widgets"],
    contributions: [{ id: "rebind", evaluate }],
    send: async (reply) => {
      if (expire) {
        expire = false;
        throw { code: "agreement-expired", id: "binding" };
      }
      sent.push(reply as Reply);
      return { id: "stored" };
    },
  });
  await h.client.ready;
  // While the contribution is awaited, a text message sent earlier meets
  // an expired agreement and the client negotiates again.
  rebind = async () => {
    rebind = async () => {};
    expire = true;
    await h.client.reply({
      kind: "message",
      clientReplyId: "earlier",
      clientMessageId: "earlier",
      content: "Earlier",
    });
    await vi.waitFor(() => expect(h.offers).toHaveLength(2));
    await flush();
  };
  await h.client.setDraft("");
  expect(await h.client.send([file("report.txt", "hello")])).toBe(false);
  await flush();
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(h.client.getSnapshot().capabilities).not.toContain(
    "attachment-only-messages",
  );
  expect(h.stored).toHaveLength(0);
  expect(h.client.getSnapshot().pending).toHaveLength(0);
  const problem = h.client.getSnapshot().problem;
  expect(problem?.code).toBe("refused");
  expect(problem?.id).toMatch(/^id-/);
  expect(sent.some((reply) => (reply as ReplyMessage).content === "")).toBe(
    false,
  );
  h.client.dispose();
});

it.each([
  [
    "an empty list of files",
    (row: Record<string, unknown>) => {
      row.attachments = [];
    },
  ],
  [
    "no files",
    (row: Record<string, unknown>) => {
      delete row.attachments;
    },
  ],
])(
  "never sends a stored row that has no text and %s",
  async (_label, damage) => {
    const { values, storage } = memoryStorage();
    const first = harness({
      storage,
      capabilities: WITH_IDS,
      send: async () => {
        throw { code: "refused", id: "host" };
      },
    });
    await first.client.ready;
    await first.client.setDraft("Hello");
    expect(await first.client.send()).toBe(true);
    await flush();
    const id = first.client.getSnapshot().pending[0]!.id;
    first.client.dispose();
    const [key, raw] = [...values.entries()][0]!;
    const record = JSON.parse(raw) as { pending: Record<string, unknown>[] };
    record.pending[0]!.content = "";
    damage(record.pending[0]!);
    values.set(key, JSON.stringify(record));
    const second = harness({ storage, capabilities: WITH_IDS });
    await second.client.ready;
    await flush();
    expect(second.client.getSnapshot().pending[0]?.id).toBe(id);
    await second.client.retry(id);
    await flush();
    expect(second.sent).toHaveLength(0);
    expect(second.stored).toHaveLength(0);
    expect(second.client.getSnapshot().problem).toEqual({
      code: "refused",
      id,
    });
    expect(second.client.getSnapshot().pending[0]?.failure).toEqual({
      code: "refused",
      id,
    });
    expect(
      (second.client.getSnapshot().awaitedReplies ?? []).some(
        (entry) => entry.id === id,
      ),
    ).toBe(false);
    second.client.dispose();
  },
);

it("does not send a textless message to a host without attachment-only-messages", async () => {
  await refusedBeforeRunning({ capabilities: ["plans", "flows", "widgets"] }, [
    file("report.txt", "hello"),
  ]);
  const { client, sent } = harness({
    capabilities: ["plans", "flows", "widgets"],
  });
  await client.ready;
  await client.setDraft("Here is the report");
  expect(await client.send([file("report.txt", "hello")])).toBe(true);
  await flush();
  expect((sent[0] as ReplyMessage).attachments).toEqual(references);
  client.dispose();
});

it("offers attachment-only-messages only with an upload port", async () => {
  const withPort = harness();
  await withPort.client.ready;
  expect(withPort.offers[0]).toContain("attachment-only-messages");
  expect(withPort.client.getSnapshot().capabilities).toContain(
    "attachment-only-messages",
  );
  withPort.client.dispose();
  const without = harness({ port: null });
  await without.client.ready;
  expect(without.offers[0]).not.toContain("attachment-only-messages");
  // A host that answers it anyway does not enable it.
  expect(without.client.getSnapshot().capabilities).not.toContain(
    "attachment-only-messages",
  );
  without.client.dispose();
});

it("a textless row whose host stopped offering attachment-only-messages is refused before any upload, after a rebind", async () => {
  const uploaded: number[] = [];
  let failed = false;
  let expire = false;
  const sent: Reply[] = [];
  const h = harness({
    renegotiate: ["plans", "flows", "widgets"],
    port: {
      upload: async (_data, context) => {
        if (context.index === 1 && !failed) {
          failed = true;
          throw new Error("no storage");
        }
        uploaded.push(context.index);
        return { id: `file-${context.index + 1}` };
      },
    },
    send: async (reply) => {
      if (expire) {
        expire = false;
        throw { code: "agreement-expired", id: "binding" };
      }
      sent.push(reply as Reply);
      return { id: "stored" };
    },
  });
  await h.client.ready;
  expect(
    await h.client.send([file("first.txt", "one"), file("second.txt", "two")]),
  ).toBe(true);
  await flush();
  const rowId = h.client.getSnapshot().pending[0]!.id;
  expect(h.client.getSnapshot().pending[0]?.failure?.code).toBe("unavailable");
  expect(uploaded).toEqual([0]);
  expire = true;
  await h.client.setDraft("Hello");
  expect(await h.client.send()).toBe(true);
  await vi.waitFor(() => expect(h.offers).toHaveLength(2));
  await vi.waitFor(() =>
    expect(h.client.getSnapshot().capabilities).not.toContain(
      "attachment-only-messages",
    ),
  );
  await flush();
  await h.client.retry(rowId);
  await flush();
  expect(uploaded).toEqual([0]);
  expect(sent.some((reply) => (reply as ReplyMessage).content === "")).toBe(
    false,
  );
  expect(h.client.getSnapshot().problem).toEqual({
    code: "refused",
    id: rowId,
  });
  h.client.dispose();
});

it("a textless row whose host stopped offering attachment-only-messages is refused before any upload, after a reload", async () => {
  const { storage } = memoryStorage();
  const uploaded: number[] = [];
  const first = harness({
    storage,
    port: {
      upload: async (_data, context) => {
        if (context.index === 1) throw new Error("no storage");
        uploaded.push(context.index);
        return { id: `file-${context.index + 1}` };
      },
    },
  });
  await first.client.ready;
  expect(
    await first.client.send([
      file("first.txt", "one"),
      file("second.txt", "two"),
    ]),
  ).toBe(true);
  await flush();
  const rowId = first.client.getSnapshot().pending[0]!.id;
  first.client.dispose();
  const second = harness({
    storage,
    capabilities: ["plans", "flows", "widgets"],
  });
  await second.client.ready;
  await flush();
  await second.client.retry(rowId);
  await flush();
  expect(second.stored).toHaveLength(0);
  expect(second.sent).toHaveLength(0);
  expect(second.client.getSnapshot().problem).toEqual({
    code: "refused",
    id: rowId,
  });
  second.client.dispose();
});

it("keeps text typed during the file check of a send without text in the draft", async () => {
  const { client, sent } = harness();
  await client.ready;
  await client.setDraft("");
  const resume = pause("check");
  const sending = client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.checked).toBe(1));
  await client.setDraft("Note");
  resume();
  expect(await sending).toBe(true);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  // The message is what was there when Send was pressed: no text.
  expect((sent[0] as ReplyMessage).content).toBe("");
  expect((sent[0] as ReplyMessage).attachments).toEqual(references);
  expect(client.getSnapshot().draft).toBe("Note");
  client.dispose();
});

it("refuses a second send while the files of a message without text are checked", async () => {
  const { client, sent, stored } = harness();
  await client.ready;
  await client.setDraft("");
  const resume = pause("check");
  const first = client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.checked).toBe(1));
  const second = client.send([file("report.txt", "hello")]);
  // The second send answers at once: the gate is busy with the first.
  expect(
    await Promise.race([second, flush().then(() => "waiting" as const)]),
  ).toBe(false);
  expect(client.getSnapshot().sending).toBe(true);
  resume();
  expect(await first).toBe(true);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  await flush();
  expect(sent).toHaveLength(1);
  expect(stored).toHaveLength(1);
  client.dispose();
});

/** A stream whose frames the test pushes, and a read the test can hold. */
function heldStream() {
  let listener: ((event: TransportEvent) => void) | undefined;
  let hold: Promise<void> | undefined;
  return {
    subscribe: ((_id, fn) => {
      listener = fn;
      return () => {};
    }) as TransportPort["subscribe"],
    read: (async (id) => {
      if (hold) await hold;
      return { protocol: "1.0", id, title: "Chat", messages: [] };
    }) as TransportPort["read"],
    /** Every read from now on waits until the returned release(). */
    holdReads() {
      let release!: () => void;
      hold = new Promise<void>((resolve) => {
        release = () => {
          hold = undefined;
          resolve();
        };
      });
      return release;
    },
    /** As many sensitive frames as the client holds before it gives up. */
    overflow() {
      for (let sequence = 1; sequence <= 128; sequence++)
        listener!({
          type: "frame",
          frame: {
            protocol: "1.0",
            sequence,
            type: "tool.call",
            call: { id: `call-${sequence}`, name: "read", arguments: {} },
          } as unknown as Frame,
        });
    },
  };
}

const releaseCauses = [
  "unavailable",
  "form-fill",
  "chunk failure",
  "illegal file",
  "capability withdrawn",
] as const;
for (const cause of releaseCauses)
  it(`releases the send gate when a message without text stops at its file check: ${cause}`, async () => {
    let missing = false;
    let form = false;
    let expire = false;
    const h = harness({
      ...(cause === "illegal file"
        ? {
            port: {
              accept: ["image/png"],
              upload: async () => ({ id: "file-1" }),
            },
          }
        : {}),
      ...(cause === "capability withdrawn"
        ? { renegotiate: ["plans", "flows", "widgets"] }
        : {}),
      send: async (reply) => {
        if (expire) {
          expire = false;
          throw { code: "agreement-expired", id: "binding" };
        }
        h.sent.push(reply as Reply);
        return { id: "stored" };
      },
      read: async (id) => {
        if (missing)
          throw new ConversationReadError(id, 404, {
            code: "unavailable",
            id: "conversation-read",
          });
        return {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [],
          ...(form
            ? {
                mode: "form-fill" as const,
                subject: {
                  key: "draft-a",
                  resource: "items",
                  label: "Item",
                  route: "/items/new",
                  state: "pending" as const,
                },
              }
            : {}),
        };
      },
      formSession: {
        begin: () => ({ requestId: "form-1" }),
        getSnapshot: () => ({ fields: {} }),
        cancel: () => {},
        dispose: () => {},
      } as unknown as ClientConfig["formSession"],
    });
    await h.client.ready;
    await h.client.setDraft("");
    let fail!: () => void;
    const resume = pause("check");
    if (cause === "chunk failure")
      pauses.check = new Promise<void>((_resolve, reject) => {
        fail = () => reject(new Error("The upload chunk could not be loaded."));
      });
    const sending = h.client.send([
      cause === "illegal file"
        ? file("report.txt", "hello")
        : file("a.txt", "x"),
    ]);
    await vi.waitFor(() => expect(pauses.checked).toBe(1));
    if (cause === "unavailable") {
      missing = true;
      await h.client.refresh();
    } else if (cause === "form-fill") {
      form = true;
      await h.client.refresh();
    } else if (cause === "capability withdrawn") {
      expire = true;
      await h.client.reply({
        kind: "message",
        clientReplyId: "earlier",
        clientMessageId: "earlier",
        content: "Earlier",
      });
      await vi.waitFor(() =>
        expect(h.client.getSnapshot().capabilities).not.toContain(
          "attachment-only-messages",
        ),
      );
    }
    if (cause === "chunk failure") {
      pauses.check = undefined;
      fail();
    } else resume();
    expect(await sending).toBe(false);
    await flush();
    expect(h.client.getSnapshot().sending).toBe(false);
    // The cause passes; a message with text goes out as before.
    missing = false;
    form = false;
    await h.client.refresh();
    const before = h.sent.length;
    await h.client.setDraft("Hello");
    expect(await h.client.send()).toBe(true);
    await vi.waitFor(() => expect(h.sent).toHaveLength(before + 1));
    h.client.dispose();
  });

it("leaves the next conversation's send gate alone when a message without text stops because the conversation switched", async () => {
  let settle: (() => void) | undefined;
  let holdInB = false;
  const h = harness({
    contributions: [
      {
        id: "slow",
        evaluate: () =>
          holdInB
            ? new Promise((resolve) => {
                settle = () => resolve({});
              })
            : Promise.resolve({}),
      },
    ],
  });
  await h.client.ready;
  await h.client.setDraft("");
  const resume = pause("check");
  const sending = h.client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.checked).toBe(1));
  await h.client.switchConversation("conversation-b");
  expect(h.client.getSnapshot().sending).toBe(false);
  // A message with text in the conversation switched to holds the gate.
  holdInB = true;
  await h.client.setDraft("Hi");
  const sendingInB = h.client.send();
  await vi.waitFor(() => expect(settle).toBeDefined());
  expect(h.client.getSnapshot().sending).toBe(true);
  // The stopped send of the conversation before leaves that gate as it is.
  resume();
  expect(await sending).toBe(false);
  await flush();
  expect(h.client.getSnapshot().sending).toBe(true);
  expect(await h.client.send()).toBe(false);
  settle!();
  expect(await sendingInB).toBe(true);
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  expect((h.sent[0] as ReplyMessage).content).toBe("Hi");
  h.client.dispose();
});

it("releases the send gate when the stream overflows during the file check of a message without text", async () => {
  const stream = heldStream();
  const h = harness({ subscribe: stream.subscribe, read: stream.read });
  await h.client.ready;
  // Frames are held while the switched-to conversation's read waits.
  const release = stream.holdReads();
  void h.client.switchConversation("conversation-b");
  await flush();
  await h.client.setDraft("");
  const resume = pause("check");
  const sending = h.client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.checked).toBe(1));
  stream.overflow();
  expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
  resume();
  expect(await sending).toBe(false);
  expect(h.client.getSnapshot().sending).toBe(false);
  release();
  await h.client.refresh();
  expect(h.client.getSnapshot().conversationUnavailable).toBe(false);
  expect(h.client.getSnapshot().sending).toBe(false);
  await h.client.setDraft("Hello");
  expect(await h.client.send()).toBe(true);
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  h.client.dispose();
});

it("releases the send gate when the stream overflows during a text send", async () => {
  const stream = heldStream();
  let settle!: () => void;
  let holding = true;
  const h = harness({
    subscribe: stream.subscribe,
    read: stream.read,
    contributions: [
      {
        id: "slow",
        evaluate: () =>
          holding
            ? new Promise((resolve) => {
                settle = () => {
                  holding = false;
                  resolve({});
                };
              })
            : Promise.resolve({}),
      },
    ],
  });
  await h.client.ready;
  const release = stream.holdReads();
  void h.client.switchConversation("conversation-b");
  await flush();
  await h.client.setDraft("Hello");
  const sending = h.client.send();
  await vi.waitFor(() => expect(settle).toBeDefined());
  stream.overflow();
  expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
  settle();
  expect(await sending).toBe(false);
  // The stopped send releases the gate at once, not only when the
  // conversation is read again.
  expect(h.client.getSnapshot().sending).toBe(false);
  release();
  await h.client.refresh();
  expect(h.client.getSnapshot().conversationUnavailable).toBe(false);
  expect(h.client.getSnapshot().sending).toBe(false);
  expect(await h.client.send()).toBe(true);
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  h.client.dispose();
});

/** A storage port holding withdrawn messages whose files are not kept. */
function restoredStorage(
  restored: { id: string; content: string | null; files: string[] }[],
) {
  const { values, storage } = memoryStorage();
  values.set(
    JSON.stringify(["waypoint", "account-a", "conversation-a"]),
    JSON.stringify({ revision: 1, draft: "", pending: [], restored }),
  );
  return storage;
}

it("keeps the restored files record when text is typed during a send with re-picked files, and lets the user recover", async () => {
  const h = harness({
    storage: restoredStorage([
      { id: "A", content: "Report", files: ["report.txt"] },
    ]),
  });
  await h.client.ready;
  await h.client.editRestored("A");
  expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(true);
  const resume = pause("stage");
  const sending = h.client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.staged).toBe(1));
  await h.client.setDraft("Report Note");
  resume();
  expect(await sending).toBe(true);
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  expect((h.sent[0] as ReplyMessage).attachments).toEqual(references);
  await vi.waitFor(() => expect(h.client.getSnapshot().sending).toBe(false));
  expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(true);
  expect(await h.client.send()).toBe(false);
  expect(h.client.getSnapshot().problem).toEqual({
    code: "attachments-lost",
    id: "A",
  });
  await h.client.discardRestored("A");
  expect(await h.client.send()).toBe(true);
  await vi.waitFor(() => expect(h.sent).toHaveLength(2));
  expect((h.sent[1] as ReplyMessage).content).toBe("Report Note");
  h.client.dispose();
});

it("clears the restored files record and keeps typed text when text is typed during the file check of a send without text", async () => {
  const h = harness({
    storage: restoredStorage([
      { id: "A", content: null, files: ["report.txt"] },
    ]),
  });
  await h.client.ready;
  await h.client.editRestored("A");
  expect(h.client.getSnapshot().draft).toBe("");
  expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(true);
  const resume = pause("check");
  const sending = h.client.send([file("report.txt", "hello")]);
  await vi.waitFor(() => expect(pauses.checked).toBe(1));
  await h.client.setDraft("Note");
  resume();
  expect(await sending).toBe(true);
  await vi.waitFor(() => expect(h.sent).toHaveLength(1));
  expect((h.sent[0] as ReplyMessage).content).toBe("");
  expect((h.sent[0] as ReplyMessage).attachments).toEqual(references);
  expect(h.client.getSnapshot().draft).toBe("Note");
  expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(false);
  h.client.dispose();
});

for (const content of ["Other", null])
  it(`keeps the files record of a restored message ${content ? "with" : "without"} text edited in during a send`, async () => {
    const h = harness({
      storage: restoredStorage([
        { id: "A", content: "Report", files: ["report.txt"] },
        { id: "B", content, files: ["other.txt"] },
      ]),
    });
    await h.client.ready;
    await h.client.editRestored("A");
    const resume = pause("stage");
    const sending = h.client.send([file("report.txt", "hello")]);
    await vi.waitFor(() => expect(pauses.staged).toBe(1));
    await h.client.editRestored("B");
    resume();
    expect(await sending).toBe(true);
    await vi.waitFor(() => expect(h.sent).toHaveLength(1));
    await vi.waitFor(() => expect(h.client.getSnapshot().sending).toBe(false));
    expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(true);
    if (content) {
      // B's text changed the draft during the send: every requirement
      // stays, A's first.
      expect(await h.client.send()).toBe(false);
      expect(h.client.getSnapshot().problem).toEqual({
        code: "attachments-lost",
        id: "A",
      });
    } else {
      // The unchanged draft went out with A's files; only B's requirement
      // is left, so discarding B alone clears it.
      expect(h.client.getSnapshot().draft).toBe("");
      await h.client.discardRestored("B");
      expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(false);
    }
    h.client.dispose();
  });

for (const write of ["normal", "failed", "landed then failed"] as const) {
  for (const recovery of ["refresh", "return"] as const) {
    it(`consumes only sent restored sources while preserving a foreign draft (${write}, ${recovery})`, async () => {
      const memory = createMemoryStorage();
      const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
      await memory.set(
        key,
        JSON.stringify({
          revision: 1,
          draft: "",
          pending: [],
          restored: [
            { id: "sent", content: "Report", files: ["report.txt"] },
            { id: "foreign", content: "Other", files: ["other.txt"] },
          ],
        }),
      );
      const checking = deferred<void>();
      const beforeSend = vi.fn(() => checking.promise);
      let inject = write !== "normal";
      const other = createWaypointClient(config({ storage: memory }));
      const storage = {
        ...memory,
        compareAndSet: async (
          at: string,
          expected: string | null,
          value: string,
        ) => {
          if (inject && JSON.parse(value).pending.length) {
            inject = false;
            if (write === "landed then failed")
              await memory.compareAndSet!(at, expected, value);
            await other.setDraft("Foreign");
            await other.editRestored("foreign");
            throw new Error("Synthetic write failure");
          }
          return memory.compareAndSet!(at, expected, value);
        },
      };
      const h = harness({ storage, beforeSend });
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await Promise.all([h.client.ready, other.ready]);
        await h.client.editRestored("sent");
        const sending = h.client.send([file("report.txt", "hello")]);
        await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
        if (write === "normal") {
          await other.setDraft("Foreign");
          await other.editRestored("foreign");
          await h.client.refresh();
        }
        checking.resolve();
        expect(await sending).toBe(true);
        await vi.waitFor(() =>
          expect(h.client.getSnapshot().sending).toBe(false),
        );
        if (recovery === "return") {
          await h.client.switchConversation("other");
          await h.client.switchConversation("conversation-a");
        } else await h.client.refresh();
        const saved = JSON.parse((await memory.get(key))!);
        expect(saved.draft).toBe("Foreign\n\nOther");
        expect(saved.draftAttachmentSources).toEqual(["foreign"]);
        expect(h.client.getSnapshot().draft).toBe("Foreign\n\nOther");
        expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(true);
        await h.client.discardRestored("foreign");
        expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(false);
        expect(
          h.client.getSnapshot().restored.find((item) => item.id === "sent")
            ?.content,
        ).toBe("Report");
      } finally {
        checking.resolve();
        h.client.dispose();
        other.dispose();
        error.mockRestore();
      }
    });
  }
}

for (const disposed of [false, true]) {
  it(`clears accepted text after discarding its restored source during the check (disposed=${disposed})`, async () => {
    const memory = createMemoryStorage();
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    await memory.set(
      key,
      JSON.stringify({
        revision: 1,
        draft: "",
        pending: [],
        restored: [{ id: "sent", content: "Report", files: ["report.txt"] }],
      }),
    );
    const checking = deferred<void>();
    const entered = deferred<void>();
    const release = deferred<void>();
    let hold = false;
    const storage = {
      ...memory,
      get: async (at: string) => {
        if (hold) {
          hold = false;
          entered.resolve();
          await release.promise;
        }
        return memory.get(at);
      },
    };
    const beforeSend = vi.fn(() => checking.promise);
    const h = harness({
      storage,
      beforeSend,
      send: () => new Promise(() => {}),
    });
    try {
      await h.client.ready;
      await h.client.editRestored("sent");
      const sending = h.client.send([file("report.txt", "hello")]);
      await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
      await h.client.discardRestored("sent");
      hold = true;
      checking.resolve();
      expect(await sending).toBe(true);
      await entered.promise;
      if (disposed) h.client.dispose();
      release.resolve();
      await vi.waitFor(async () =>
        expect(JSON.parse((await memory.get(key))!).draft).toBe(""),
      );
      const saved = JSON.parse((await memory.get(key))!);
      expect(
        saved.pending.map((row: { content: string }) => row.content),
      ).toEqual(["Report"]);
      expect(saved.draftAttachmentSources).toEqual([]);
    } finally {
      checking.resolve();
      release.resolve();
      h.client.dispose();
    }
  });
}

it("a send takes only its files out of a draft another tab replaced during the check", async () => {
  const memory = createMemoryStorage();
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  await memory.set(
    key,
    JSON.stringify({
      revision: 1,
      draft: "Report",
      draftRevision: 3,
      draftWriter: "seed",
      pending: [],
      restored: [
        { id: "sent", content: "Report", files: ["report.txt"] },
        { id: "spare", content: "Spare" },
      ],
      draftAttachmentSources: ["sent"],
    }),
  );
  const checking = deferred<void>();
  const beforeSend = vi.fn(() => checking.promise);
  const h = harness({ storage: memory, beforeSend });
  const other = createWaypointClient(config({ storage: memory }));
  try {
    await Promise.all([h.client.ready, other.ready]);
    const sending = h.client.send([file("report.txt", "hello")]);
    await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
    await other.setDraft("Foreign");
    const foreign = JSON.parse((await memory.get(key))!);
    expect(foreign.draftAttachmentSources).toEqual(["sent"]);
    // The write of the discard brings the other tab's draft in.
    await h.client.discardRestored("spare");
    expect(h.client.getSnapshot().draft).toBe("Foreign");
    checking.resolve();
    expect(await sending).toBe(true);
    await flush(20);
    const saved = JSON.parse((await memory.get(key))!);
    expect(saved).toMatchObject({
      draft: "Foreign",
      draftRevision: foreign.draftRevision,
      draftWriter: foreign.draftWriter,
      draftAttachmentSources: [],
    });
    expect(h.client.getSnapshot()).toMatchObject({
      draft: "Foreign",
      draftAttachmentsUnavailable: false,
    });
  } finally {
    checking.resolve();
    h.client.dispose();
    other.dispose();
  }
});

it("releases sent sources after a failed send write, navigation and a foreign draft", async () => {
  const memory = createMemoryStorage();
  const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
  await memory.set(
    key,
    JSON.stringify({
      revision: 1,
      draft: "",
      pending: [],
      restored: [{ id: "sent", content: "Report", files: ["report.txt"] }],
    }),
  );
  let broken = false;
  const storage = {
    ...memory,
    compareAndSet: async (
      at: string,
      expected: string | null,
      value: string,
    ) => {
      if (broken) throw new Error("Synthetic write failure");
      return memory.compareAndSet!(at, expected, value);
    },
  };
  const h = harness({ storage });
  const other = createWaypointClient(config({ storage: memory }));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await Promise.all([h.client.ready, other.ready]);
    await h.client.editRestored("sent");
    broken = true;
    expect(await h.client.send([file("report.txt", "hello")])).toBe(true);
    await flush(20);
    await h.client.switchConversation("other");
    await other.setDraft("Foreign");
    expect(JSON.parse((await memory.get(key))!).draftAttachmentSources).toEqual(
      ["sent"],
    );
    broken = false;
    await h.client.switchConversation("conversation-a");
    const saved = JSON.parse((await memory.get(key))!);
    expect(saved.draft).toBe("Foreign");
    expect(saved.draftAttachmentSources).toEqual([]);
    expect(h.client.getSnapshot().draft).toBe("Foreign");
    expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(false);
  } finally {
    broken = false;
    h.client.dispose();
    other.dispose();
    error.mockRestore();
  }
});

for (const mode of ["failed", "slow", "not started"] as const) {
  for (const disposed of [false, true]) {
    it(`preserves foreign draft identity after ${mode} source disposal with disposed=${disposed}`, async () => {
      const memory = createMemoryStorage();
      const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
      await memory.set(
        key,
        JSON.stringify({
          revision: 1,
          draft: "Report",
          draftRevision: 3,
          draftWriter: "seed",
          pending: [],
          restored: [{ id: "sent", content: "Report", files: ["report.txt"] }],
          draftAttachmentSources: ["sent"],
        }),
      );
      const checking = deferred<void>();
      const entered = deferred<void>();
      const release = deferred<void>();
      let armed = false;
      const storage: StoragePort = {
        ...memory,
        get: async (at) => {
          if (armed && mode === "not started") {
            entered.resolve();
            await release.promise;
          }
          return memory.get(at);
        },
        compareAndSet: async (at, expected, value) => {
          if (armed) {
            if (mode === "failed") throw new Error("Synthetic write failure");
            entered.resolve();
            await release.promise;
          }
          return memory.compareAndSet!(at, expected, value);
        },
      };
      const beforeSend = vi.fn(() => checking.promise);
      const h = harness({
        storage,
        beforeSend,
        send: () => new Promise(() => {}),
      });
      const other = createWaypointClient(config({ storage: memory }));
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await Promise.all([h.client.ready, other.ready]);
        const sending = h.client.send([file("report.txt", "hello")]);
        await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
        armed = true;
        const discarding = h.client.discardRestored("sent");
        if (mode === "failed") await discarding;
        else await entered.promise;
        await other.setDraft("Foreign");
        const foreign = JSON.parse((await memory.get(key))!);
        if (disposed)
          h.client.on((event) => {
            if (event.type === "send")
              queueMicrotask(() => queueMicrotask(() => h.client.dispose()));
          });
        checking.resolve();
        expect(await sending).toBe(true);
        armed = false;
        release.resolve();
        await discarding;
        await vi.waitFor(async () => {
          const saved = JSON.parse((await memory.get(key))!);
          expect(saved.pending).toHaveLength(1);
          expect(saved.draftAttachmentSources).toEqual([]);
          expect(saved.restored).toEqual([]);
          expect(saved.draft).toBe("Foreign");
          expect(saved.draftRevision).toBe(foreign.draftRevision);
          expect(saved.draftWriter).toBe(foreign.draftWriter);
        });
      } finally {
        armed = false;
        checking.resolve();
        release.resolve();
        h.client.dispose();
        other.dispose();
        error.mockRestore();
      }
    });
  }
}

it("keeps queued clears and foreign source disposal unchanged when a subscriber throws", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const run = async (foreign: boolean, throwing: boolean) => {
    const memory = createMemoryStorage();
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    await memory.set(
      key,
      JSON.stringify({
        revision: 1,
        draft: "Report",
        draftRevision: 3,
        draftWriter: "seed",
        pending: [],
        restored: [{ id: "sent", content: "Report", files: ["report.txt"] }],
        draftAttachmentSources: ["sent"],
      }),
    );
    const checking = deferred<void>();
    const entered = deferred<void>();
    const release = deferred<void>();
    let hold = false;
    const storage: StoragePort = {
      ...memory,
      get: async (at) => {
        if (hold) {
          entered.resolve();
          await release.promise;
        }
        return memory.get(at);
      },
    };
    const beforeSend = vi.fn(() => checking.promise);
    const h = harness({
      storage,
      beforeSend,
      send: () => new Promise(() => {}),
    });
    const other = createWaypointClient(config({ storage: memory }));
    let notifications = 0;
    try {
      await Promise.all([h.client.ready, other.ready]);
      const sending = h.client.send([file("report.txt", "hello")]);
      await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
      hold = foreign;
      const discarding = h.client.discardRestored("sent");
      if (foreign) {
        await entered.promise;
        await other.setDraft("Foreign");
      } else await discarding;
      h.client.subscribe(() => {
        const snapshot = h.client.getSnapshot();
        if (snapshot.draft !== "" || !snapshot.pending.length) return;
        notifications++;
        if (throwing) throw new Error("Synthetic subscriber failure");
      });
      checking.resolve();
      const accepted = await sending.then(
        (value) => value,
        () => false,
      );
      hold = false;
      release.resolve();
      const discarded = await discarding.then(
        () => true,
        () => false,
      );
      await flush(30);
      expect(notifications).toBeGreaterThan(0);
      const saved = JSON.parse((await memory.get(key))!) as {
        draft: string;
        draftAttachmentSources: string[];
        pending: { content: string }[];
        restored: { id: string }[];
      };
      const snapshot = h.client.getSnapshot();
      return {
        stored: {
          text: saved.draft,
          sources: saved.draftAttachmentSources,
          queue: saved.pending.map((row) => row.content),
          restored: saved.restored.map((row) => row.id),
        },
        shown: {
          text: snapshot.draft,
          sources: snapshot.draftAttachmentsUnavailable,
          queue: snapshot.pending.map((row) => row.content),
          restored: snapshot.restored.map((row) => row.id),
        },
        accepted,
        discarded,
      };
    } finally {
      hold = false;
      checking.resolve();
      release.resolve();
      h.client.dispose();
      other.dispose();
    }
  };
  try {
    const controls: Awaited<ReturnType<typeof run>>[] = [];
    const outcomes: Awaited<ReturnType<typeof run>>[] = [];
    for (const foreign of [false, true]) {
      const control = await run(foreign, false);
      const throwing = await run(foreign, true);
      const text = foreign ? "Foreign" : "";
      expect(control).toEqual({
        stored: { text, sources: [], queue: ["Report"], restored: [] },
        shown: { text, sources: false, queue: ["Report"], restored: [] },
        accepted: true,
        discarded: true,
      });
      controls.push(control);
      outcomes.push(throwing);
    }
    expect(outcomes).toEqual(controls);
    expect(error).toHaveBeenCalledWith(
      "Waypoint subscribe failed",
      expect.any(Error),
    );
  } finally {
    error.mockRestore();
  }
});

for (const discarder of ["sender", "another tab"] as const) {
  it(`clears a sent draft when ${discarder} discards its source during the check`, async () => {
    const memory = createMemoryStorage();
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    await memory.set(
      key,
      JSON.stringify({
        revision: 1,
        draft: "Report",
        draftRevision: 3,
        draftWriter: "seed",
        pending: [],
        restored: [{ id: "sent", content: "Report", files: ["report.txt"] }],
        draftAttachmentSources: ["sent"],
      }),
    );
    const checking = deferred<void>();
    const beforeSend = vi.fn(() => checking.promise);
    const h = harness({ storage: memory, beforeSend });
    const base = config();
    const otherSend = vi.fn(async () => ({ id: "unexpected" }));
    const other = createWaypointClient({
      ...base,
      storage: memory,
      transport: { ...base.transport, send: otherSend },
    });
    try {
      await Promise.all([h.client.ready, other.ready]);
      const sending = h.client.send([file("report.txt", "hello")]);
      await vi.waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
      await (discarder === "sender" ? h.client : other).discardRestored("sent");
      const afterDiscard = JSON.parse((await memory.get(key))!);
      checking.resolve();
      expect(await sending).toBe(true);
      await vi.waitFor(() => expect(h.sent).toHaveLength(1));
      await Promise.all([h.client.refresh(), other.refresh()]);
      const saved = JSON.parse((await memory.get(key))!);
      expect({
        identity: [
          afterDiscard.draft,
          afterDiscard.draftRevision,
          afterDiscard.draftWriter,
        ],
        sources: afterDiscard.draftAttachmentSources,
        restored: afterDiscard.restored,
        stored: saved.draft,
        sender: h.client.getSnapshot().draft,
        other: other.getSnapshot().draft,
      }).toEqual({
        identity: ["Report", 3, "seed"],
        sources: [],
        restored: [],
        stored: "",
        sender: "",
        other: "",
      });
      expect(h.client.getSnapshot().draftAttachmentsUnavailable).toBe(false);
      expect(other.getSnapshot().draftAttachmentsUnavailable).toBe(false);
      expect(await other.send()).toBe(false);
      expect(otherSend).not.toHaveBeenCalled();
      expect(h.sent).toHaveLength(1);
    } finally {
      checking.resolve();
      h.client.dispose();
      other.dispose();
    }
  });
}
