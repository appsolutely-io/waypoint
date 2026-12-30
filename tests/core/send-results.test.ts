import { afterEach, expect, it, vi } from "vitest";
import {
  createMemoryStorage,
  createWaypointClient,
  type ClientConfig,
  type StoragePort,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import type { Problem, ToolCall } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import {
  config,
  createManualClock,
  deferred,
  flush,
  type Deferred,
} from "../support/client";

const base = config();
const home = base.conversationId;
const key = JSON.stringify(["waypoint", base.accountId, home]);
const away = "conversation-b";
const text = "  A question\nwith spaces  ";
const file = {
  name: "notes.txt",
  mediaType: "text/plain",
  data: new Uint8Array([65]),
};
const refusal = { code: "refused" };
const clients: WaypointClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function drain() {
  await flush();
  await vi.dynamicImportSettled();
  await flush();
}

function session(storage?: StoragePort, extra: Partial<ClientConfig> = {}) {
  const posts: {
    id: string;
    content: string;
    answer: Deferred<{ id: string }>;
  }[] = [];
  const open = async (port = storage) => {
    const client = createWaypointClient({
      ...base,
      storage: port,
      platform: { ...base.platform, clock: createManualClock().clock },
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: ["client-message-ids"],
        }),
        send: async (reply) => {
          if (reply.kind !== "message") throw new Error("Unexpected reply");
          const answer = deferred<{ id: string }>();
          posts.push({
            id: reply.clientMessageId,
            content: reply.content,
            answer,
          });
          return answer.promise;
        },
      },
      ...extra,
    });
    clients.push(client);
    await client.ready;
    return client;
  };
  const start = async () => {
    const client = await open();
    await client.setDraft(text);
    expect(await client.send()).toBe(true);
    await drain();
    expect(posts).toHaveLength(1);
    return { client, ...posts[0]! };
  };
  return { open, start, posts };
}

async function stored(port: StoragePort) {
  const raw = await port.get(key);
  return JSON.parse(raw!) as {
    draft: string;
    pending: {
      id: string;
      open: string[];
      failure: Problem | null;
      attachments?: { id?: string }[];
    }[];
  };
}

async function edit(
  client: WaypointClient,
  id: string,
  code: Problem["code"],
  content = text,
) {
  expect(
    client.getSnapshot().pending.find((row) => row.id === id)?.failure,
  ).toMatchObject({ code, id });
  await client.withdraw(id);
  const { restored, pending } = client.getSnapshot();
  expect(pending.some((row) => row.id === id)).toBe(false);
  expect(restored).toMatchObject([{ content }]);
  await client.editRestored(restored[0]!.id);
  expect(client.getSnapshot().draft).toBe(content);
}

async function locked(client: WaypointClient, id: string) {
  await client.withdraw(id);
  expect(client.getSnapshot().problem).toEqual({
    code: "refused",
    id: "sending",
  });
  expect(client.getSnapshot().restored).toEqual([]);
  expect(client.getSnapshot().pending.map((row) => row.id)).toContain(id);
}

for (const code of [
  "refused",
  "agreement-expired",
  "attachments-lost",
  "rate-limited",
] as const) {
  it(`stores ${code} before returning, even after another visit`, async () => {
    const storage = createMemoryStorage();
    const { start, posts } = session(storage);
    const { client, id, answer } = await start();
    await client.switchConversation(away);
    await client.switchConversation(home);
    await client.switchConversation(away);
    const detail = { retryAfter: 7, host: { code: "busy" } };
    answer.reject({ code, id: "host", ...detail });
    await drain();
    expect(client.getSnapshot()).toMatchObject({
      conversationId: away,
      pending: [],
      problem: null,
    });
    const expected = code === "attachments-lost" ? "refused" : code;
    expect((await stored(storage)).pending).toMatchObject([
      { id, open: [], failure: { code: expected, id, ...detail } },
    ]);
    await client.switchConversation(home);
    await edit(client, id, expected);
    expect(posts).toHaveLength(1);
  });
}

for (const visit of ["return", "reopen"])
  for (const clear of [false, true]) {
    it(`${visit} before refusal reads the result only for an existing claim (clear=${clear})`, async () => {
      const storage = createMemoryStorage();
      const { client, id, answer } = await session(storage).start();
      if (visit === "return") await client.switchConversation(away);
      await client.switchConversation(home);
      if (clear) await storage.remove(key);
      answer.reject(refusal);
      await drain();
      if (clear) {
        expect(client.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
        await locked(client, id);
      } else await edit(client, id, "refused");
    });
  }

for (const when of ["before", "after"]) {
  it(`a fresh client opening ${when} the reply sees the refusal on its next read`, async () => {
    const { start, open, posts } = session(createMemoryStorage());
    const { client, id, answer } = await start();
    await client.switchConversation(away);
    const other = when === "before" ? await open() : undefined;
    if (other)
      expect(other.getSnapshot().pending[0]?.failure?.code).toBe("in-doubt");
    answer.reject(refusal);
    await drain();
    if (other) await other.switchConversation(home);
    await edit(other ?? (await open()), id, "refused");
    expect(posts).toHaveLength(1);
  });
}

for (const [kind, problem] of [
  ["lost reply", new Error("lost")],
  ["unknown code", { code: "unrecognized" }],
  ["explicit uncertainty", { code: "in-doubt" }],
  ["transport cancellation", new DOMException("cancelled", "AbortError")],
  ["disposal", refusal],
] as const) {
  it(`keeps the original claim open after ${kind}`, async () => {
    const storage = createMemoryStorage();
    const { start, open, posts } = session(storage);
    const { client, id, answer } = await start();
    await client.switchConversation(away);
    if (kind === "disposal") client.dispose();
    await drain();
    const before = (await stored(storage)).pending[0]!;
    expect(before.open).toHaveLength(1);
    answer.reject(problem);
    await drain();
    expect((await stored(storage)).pending[0]).toEqual(before);
    const fresh = await open();
    expect(fresh.getSnapshot().pending[0]?.failure).toEqual({
      code: "in-doubt",
      id,
    });
    await locked(fresh, id);
    expect(posts).toHaveLength(1);
  });
}

for (const outcome of ["accepted", "dismissed"]) {
  it(`keeps the ${outcome} message out of the outbox`, async () => {
    const { start, open, posts } = session(createMemoryStorage());
    const { client, id, answer } = await start();
    await client.switchConversation(away);
    if (outcome === "dismissed") {
      await (await open()).dismiss(id);
      answer.reject(refusal);
    } else answer.resolve({ id });
    await drain();
    expect((await open()).getSnapshot()).toMatchObject({
      pending: [],
      restored: [],
      draft: "",
    });
    expect(posts).toHaveLength(1);
  });
}

for (const outcome of ["refusal", "acceptance"])
  for (const place of [home, away])
    for (const queued of [false, true]) {
      it(`keeps the new ${queued ? "message" : "draft"} without storage after a dismissed send's ${outcome} in ${place}`, async () => {
        const { start, posts } = session();
        const { client, id, answer } = await start();
        await client.switchConversation(away);
        await client.switchConversation(home);
        await client.dismiss(id);
        await client.switchConversation(away);
        await client.switchConversation(home);
        const content = "new input";
        await client.setDraft(content);
        if (queued) {
          expect(await client.send()).toBe(true);
          await drain();
          expect(posts).toHaveLength(2);
        }
        if (place === away) await client.switchConversation(away);
        if (outcome === "refusal") answer.reject(refusal);
        else answer.resolve({ id });
        await drain();
        if (place === away) await client.switchConversation(home);
        expect(client.getSnapshot()).toMatchObject({
          draft: queued ? "" : content,
          pending: queued
            ? [
                {
                  id: posts[1]!.id,
                  content,
                  failure: place === away ? { code: "in-doubt" } : null,
                },
              ]
            : [],
        });
      });
    }

for (const peer of [false, true])
  for (const order of ["old first", "retry first", "lost retry"]) {
    it(`settles only the matching attempt with a same-id retry (${order}, peer=${peer})`, async () => {
      const storage = createMemoryStorage();
      const { start, open, posts } = session(storage);
      const { client, id, answer } = await start();
      await client.switchConversation(away);
      const next = peer ? await open() : client;
      if (!peer) await next.switchConversation(home);
      await next.retry(id);
      await drain();
      expect(posts.map((post) => post.id)).toEqual([id, id]);
      const retry = posts[1]!.answer;
      const attempts = (await stored(storage)).pending[0]!.open;
      expect(attempts).toHaveLength(2);
      const retryFirst = order === "retry first";
      const denyRetry = () => retry.reject({ code: "sign-in" });
      if (retryFirst) denyRetry();
      else answer.reject(refusal);
      await drain();
      expect((await stored(storage)).pending[0]!.open).toEqual([
        attempts[retryFirst ? 0 : 1],
      ]);
      await locked(next, id);
      if (!retryFirst) {
        expect(next.getSnapshot().awaitedReplies).toMatchObject([
          { id, status: "sending" },
        ]);
        expect(next.getSnapshot().sending).toBe(true);
      }
      if (retryFirst) answer.reject(refusal);
      else if (order === "lost retry") retry.reject(new Error("lost"));
      else denyRetry();
      await drain();
      if (peer) await next.switchConversation(home);
      if (order === "lost retry") {
        expect((await stored(storage)).pending[0]!.open).toEqual([attempts[1]]);
        await locked(next, id);
      } else await edit(next, id, retryFirst ? "refused" : "sign-in");
      expect(posts).toHaveLength(2);
    });
  }

it("keeps a lost retry and a separate refusal distinct across visits without storage", async () => {
  const { start, posts } = session();
  const { client, id, answer } = await start();
  await client.switchConversation(away);
  await client.switchConversation(home);
  await client.setDraft("another");
  expect(await client.send()).toBe(true);
  await drain();
  await client.switchConversation(away);
  await client.switchConversation(home);
  await client.retry(id);
  await drain();
  const other = posts[1]!;
  expect(posts.map((post) => post.id)).toEqual([id, other.id, id]);
  answer.reject(refusal);
  await drain();
  other.answer.reject({ code: "sign-in" });
  await drain();
  posts[2]!.answer.reject(new Error("lost"));
  await drain();
  await client.switchConversation(away);
  expect(client.getSnapshot().pending).toEqual([]);
  await client.switchConversation(home);
  await locked(client, id);
  await edit(client, other.id, "sign-in", other.content);
  expect(posts).toHaveLength(3);
});

it("restores a late refusal and displaced input together before the opening read returns", async () => {
  const storage = createMemoryStorage();
  const { start, open, posts } = session(storage);
  const { client, id, answer } = await start();
  const failed = new Error("unsaved draft");
  vi.spyOn(storage, "compareAndSet")
    .mockRejectedValueOnce(failed)
    .mockRejectedValueOnce(failed);
  const mine = "  Unsent\ninput  ";
  await client.setDraft(mine);
  await client.switchConversation(away);
  await client.setDraft("other conversation");
  const peer = await open();
  await peer.setDraft("peer draft");

  const { get } = storage;
  const entered = deferred<void>();
  const release = deferred<void>();
  storage.get = async (at) => {
    const saved = await get(at);
    if (at === key) {
      storage.get = get;
      entered.resolve();
      await release.promise;
    }
    return saved;
  };
  const recovered = {
    draft: "peer draft",
    restored: [{ content: mine }],
    pending: [{ id, failure: { code: "refused", id } }],
  };
  const returning = client.switchConversation(home);
  try {
    await entered.promise;
    answer.reject(refusal);
    await drain();
    expect(client.getSnapshot()).toMatchObject({
      ...recovered,
      conversationId: home,
      pendingRestoration: { ids: [id] },
    });
  } finally {
    release.resolve();
    await returning;
  }
  await client.switchConversation(away);
  expect(client.getSnapshot()).toMatchObject({
    draft: "other conversation",
    restored: [],
    pending: [],
  });
  await client.switchConversation(home);
  expect(client.getSnapshot()).toMatchObject(recovered);
  await client.setDraft("next draft");
  expect((await open()).getSnapshot()).toMatchObject({
    ...recovered,
    draft: "next draft",
  });
  expect(posts).toHaveLength(1);
});

it("rebuilds the refusal on a draft committed by a peer during compareAndSet", async () => {
  const storage = createMemoryStorage();
  const { start, open } = session(storage);
  const { client, id, answer } = await start();
  await client.switchConversation(away);
  const peer = await open({ ...storage });
  const cas = storage.compareAndSet!;
  vi.spyOn(storage, "compareAndSet").mockImplementationOnce(async (...args) => {
    await peer.setDraft("peer draft");
    return cas(...args);
  });
  answer.reject(refusal);
  await drain();
  expect(await stored(storage)).toMatchObject({
    draft: "peer draft",
    pending: [{ id, open: [] }],
  });
  await client.switchConversation(home);
  expect(client.getSnapshot().draft).toBe("peer draft");
  await client.setDraft("");
  await edit(client, id, "refused");
});

it("skips a result when a peer clears the claim during compareAndSet", async () => {
  const storage = createMemoryStorage();
  const { client, answer } = await session(storage).start();
  await client.switchConversation(away);
  const cas = storage.compareAndSet!;
  const writes = vi
    .spyOn(storage, "compareAndSet")
    .mockImplementationOnce(async (...args) => {
      await storage.remove(key);
      return cas(...args);
    });
  answer.reject(refusal);
  await drain();
  expect(writes).toHaveBeenCalledOnce();
  expect(await storage.get(key)).toBeNull();
});

function holdRead(storage: StoragePort) {
  const entered = deferred<void>();
  const release = deferred<void>();
  const get = storage.get;
  vi.spyOn(storage, "get").mockImplementationOnce(async (at) => {
    entered.resolve();
    await release.promise;
    return get(at);
  });
  return { entered, release };
}

it("keeps the new Retry sending when the previous visit's claim fails", async () => {
  const storage = createMemoryStorage();
  const { open, posts } = session(storage);
  const client = await open();
  await client.setDraft(text);
  const { entered, release } = holdRead(storage);
  const reopening = client.switchConversation(home);
  await entered.promise;
  expect(await client.send()).toBe(true);
  const { id } = client.getSnapshot().pending[0]!;
  const write = deferred<boolean>();
  const saves = vi
    .spyOn(storage, "compareAndSet")
    .mockReturnValueOnce(write.promise);
  release.resolve();
  await drain();
  expect(saves).toHaveBeenCalledOnce();
  await client.retry(id);
  await drain();
  expect(posts).toHaveLength(0);
  write.reject(new Error("claim write failed"));
  await reopening;
  await drain();
  expect(posts.map((post) => post.id)).toEqual([id]);
  expect(client.getSnapshot().awaitedReplies).toMatchObject([
    { id, status: "sending" },
  ]);
});

it("skips Retry when a peer has already reported the files lost", async () => {
  const storage = createMemoryStorage();
  const upload = vi
    .fn()
    .mockRejectedValueOnce(refusal)
    .mockResolvedValue({ id: "stored-file" });
  const { open, posts } = session(storage, { attachments: { upload } });
  const client = await open();
  await client.setDraft(text);
  expect(await client.send([file])).toBe(true);
  await drain();
  const { id } = client.getSnapshot().pending[0]!;
  const peer = await open();
  await peer.retry(id);
  await drain();
  expect((await stored(storage)).pending).toMatchObject([
    { id, failure: { code: "attachments-lost" }, open: [] },
  ]);
  expect(client.getSnapshot().pending).toMatchObject([
    { id, failure: { code: "refused" } },
  ]);
  await client.retry(id);
  await drain();
  expect(posts).toHaveLength(0);
  expect((await stored(storage)).pending).toMatchObject([{ id, open: [] }]);
});

it("closes an unsent claim when publishing it throws after the visit ends", async () => {
  const storage = createMemoryStorage();
  const { clock } = createManualClock();
  const { open, posts } = session(storage, {
    platform: { ...base.platform, clock },
  });
  const client = await open();
  await client.setDraft(text);
  const { entered, release } = holdRead(storage);
  const reopening = client.switchConversation(home);
  await entered.promise;
  expect(await client.send()).toBe(true);
  const { id } = client.getSnapshot().pending[0]!;
  const failPublication = vi.fn((): never => {
    throw new Error("clock failed");
  });
  const cas = storage.compareAndSet!;
  vi.spyOn(storage, "compareAndSet").mockImplementationOnce(async (...args) => {
    const committed = await cas(...args);
    if (committed)
      vi.spyOn(clock, "now").mockImplementationOnce(failPublication);
    return committed;
  });
  release.resolve();
  await reopening;
  await drain();
  expect(failPublication).toHaveBeenCalledOnce();
  expect(posts).toHaveLength(0);
  expect((await stored(storage)).pending).toMatchObject([
    { id, open: [], failure: { code: "unavailable", id } },
  ]);
  await edit(await open(), id, "unavailable");
});

for (const rewrite of [false, true])
  for (const action of ["edit", "retry"]) {
    it(`finishes a claim committed after departure without posting (${action}, rewrite=${rewrite})`, async () => {
      const storage = createMemoryStorage();
      const { open, posts } = session(storage, {
        beforeSend: (reply) =>
          rewrite && reply.kind === "message"
            ? { ...reply, content: text.trim() }
            : reply,
      });
      const client = await open();
      await client.setDraft(text);
      const { entered, release } = holdRead(storage);
      const leaving = client.switchConversation(away);
      await entered.promise;
      expect(await client.send()).toBe(true);
      const { id } = client.getSnapshot().pending[0]!;
      release.resolve();
      await leaving;
      await drain();
      expect(posts).toHaveLength(0);
      const fresh = await open();
      const content = rewrite ? text.trim() : text;
      expect(fresh.getSnapshot().pending).toMatchObject([
        { id, content, failure: { code: "unavailable" } },
      ]);
      if (action === "edit") await edit(fresh, id, "unavailable", content);
      else {
        await fresh.retry(id);
        await drain();
        expect(posts).toMatchObject([{ id, content }]);
        posts[0]!.answer.resolve({ id });
        await drain();
        expect((await open()).getSnapshot().pending).toEqual([]);
        expect(posts).toHaveLength(1);
      }
    });
  }

for (const fail of [false, true]) {
  it(`keeps a refusal chosen during a live visit on the ordinary save path (failure=${fail})`, async () => {
    const storage = createMemoryStorage();
    const { start, open, posts } = session(storage);
    const { client, id, answer } = await start();
    const { entered, release } = holdRead(storage);
    const leaving = client.switchConversation(away);
    await entered.promise;
    answer.reject(refusal);
    await drain();
    expect(client.getSnapshot().problem).toEqual({ ...refusal, id });
    const writes = vi.spyOn(storage, "compareAndSet");
    if (fail) writes.mockRejectedValueOnce(new Error("write failed"));
    release.resolve();
    await leaving;
    await drain();
    const other = await open();
    if (fail) await locked(other, id);
    else await edit(other, id, "refused");
    expect(posts).toHaveLength(1);
  });
}

for (const outcome of ["lost", "refused", "getter"]) {
  it(`handles a ${outcome} result after the held frame limit ends the visible visit`, async () => {
    let push!: (event: TransportEvent) => void;
    const endVisit = () => {
      for (let sequence = 1; sequence <= 128; sequence++) {
        push({
          type: "frame",
          frame: {
            protocol: "1.0",
            sequence,
            type: "tool.call",
            call: samples.ToolCall as ToolCall,
          },
        });
      }
    };
    const answer = deferred<{ id: string }>();
    const send = vi.fn(() => answer.promise);
    const { open } = session(createMemoryStorage(), {
      transport: {
        ...base.transport,
        get send() {
          if (outcome === "getter") {
            endVisit();
            throw new Error("cannot read send");
          }
          return send;
        },
        read: async () => {
          throw new Error("read failed");
        },
        subscribe: (_, listen) => {
          push = listen;
          return () => {};
        },
      },
    });
    const client = await open();
    await client.setDraft(text);
    expect(await client.send()).toBe(true);
    await drain();
    const { id } = client.getSnapshot().pending[0]!;
    if (outcome !== "getter") {
      expect(send).toHaveBeenCalledOnce();
      endVisit();
      answer.reject(outcome === "lost" ? new Error("lost") : refusal);
      await drain();
    }
    expect(client.getSnapshot()).toMatchObject({
      conversationId: home,
      conversationUnavailable: true,
      sending: false,
    });
    if (outcome === "refused") await edit(client, id, "refused");
    else await locked(client, id);
    expect(send).toHaveBeenCalledTimes(outcome === "getter" ? 0 : 1);
  });
}

async function uploading(storage?: StoragePort) {
  const answer = deferred<{ id: string }>();
  const upload = vi.fn(() => answer.promise);
  const { open, posts } = session(storage, { attachments: { upload } });
  const client = await open();
  await client.setDraft(text);
  expect(await client.send([file])).toBe(true);
  await drain();
  expect(upload).toHaveBeenCalledOnce();
  const { id } = client.getSnapshot().pending[0]!;
  await client.switchConversation(away);
  return { client, answer, posts, id };
}

for (const backed of [false, true]) {
  for (const outcome of ["uploaded", "refused"]) {
    it(`keeps the ${outcome} upload result without posting (storage=${backed})`, async () => {
      const storage = createMemoryStorage();
      const { client, id, answer, posts } = await uploading(
        backed ? storage : undefined,
      );
      const reads = vi.spyOn(storage, "get");
      const writes = vi.spyOn(storage, "compareAndSet");
      const success = outcome === "uploaded";
      if (success) answer.resolve({ id: "stored-file" });
      else answer.reject(refusal);
      await drain();
      expect(posts).toHaveLength(0);
      expect(client.getSnapshot()).toMatchObject({
        problem: null,
        pending: [],
      });
      if (backed) {
        expect(writes).toHaveBeenCalledOnce();
        expect(reads).toHaveBeenCalledTimes(2);
        const row = (await stored(storage)).pending[0]!;
        expect(row.attachments?.[0]?.id).toBe(
          success ? "stored-file" : undefined,
        );
        expect(row.open).toEqual([]);
      }
      await client.switchConversation(home);
      await edit(client, id, success ? "unavailable" : "refused");
      expect(posts).toHaveLength(0);
    });
  }

  for (const mode of ["missing port", "missing chunk", "live chunk failure"]) {
    it(`handles ${mode} after the claim (storage=${backed})`, async () => {
      const { open, posts } = session(
        backed ? createMemoryStorage() : undefined,
      );
      const client = await open();
      await client.setDraft(text);
      const entered = deferred<void>();
      const load = deferred<void>();
      // Staging has loaded the module already. Hold only the delivery import.
      client.on((event) => {
        if (event.type === "send")
          vi.doMock(
            "../../src/core/attachment-upload",
            async (importOriginal) => {
              entered.resolve();
              await load.promise;
              return importOriginal();
            },
          );
      });
      try {
        expect(await client.send([file])).toBe(true);
        await entered.promise;
        const { id } = client.getSnapshot().pending[0]!;
        const live = mode === "live chunk failure";
        if (!live) await client.switchConversation(away);
        if (mode === "missing port") load.resolve();
        else load.reject(new Error("chunk failed"));
        await drain();
        if (!live) await client.switchConversation(home);
        if (live) {
          expect(client.getSnapshot().pending[0]?.failure?.code).toBe(
            "in-doubt",
          );
          await locked(client, id);
        } else
          await edit(
            client,
            id,
            mode === "missing port" ? "refused" : "unavailable",
          );
        expect(posts).toHaveLength(0);
      } finally {
        vi.doUnmock("../../src/core/attachment-upload");
      }
    });
  }
}

for (const method of ["compareAndSet", "set"] as const) {
  for (const result of ["uploaded", "refused"]) {
    it(`rechecks the attempt when the upload result was not saved (${method}, ${result})`, async () => {
      const storage = createMemoryStorage();
      if (method === "set") storage.compareAndSet = undefined;
      const { client, id, answer, posts } = await uploading(storage);
      const writes = vi
        .spyOn(storage, method)
        .mockRejectedValueOnce(new Error("write failed"));
      if (result === "uploaded") answer.resolve({ id: "unsaved" });
      else answer.reject(refusal);
      await drain();
      expect(writes).toHaveBeenCalledTimes(2);
      const row = (await stored(storage)).pending[0]!;
      expect(row.open).toEqual([]);
      expect(row.attachments?.[0]?.id).toBeUndefined();
      expect(client.getSnapshot().problem).toBeNull();
      await client.switchConversation(home);
      await edit(client, id, result === "uploaded" ? "unavailable" : "refused");
      expect(posts).toHaveLength(0);
    });
  }

  it(`reports a refusal that ${method} never stores because other writers keep winning`, async () => {
    vi.stubGlobal("navigator", {});
    const storage = createMemoryStorage();
    if (method === "set") storage.compareAndSet = undefined;
    const { open, start } = session(storage);
    const { client, id, answer } = await start();
    await client.switchConversation(away);
    const writes = vi.spyOn(storage, method);
    if (method === "set") writes.mockResolvedValue(undefined);
    else writes.mockResolvedValue(false);
    const diagnostic = vi.spyOn(console, "error").mockReturnValue(undefined);
    answer.reject(refusal);
    await drain();
    expect(diagnostic.mock.calls).toEqual([
      [
        `Waypoint storage.${method} failed`,
        new Error("Storage revision conflict"),
      ],
    ]);
    expect(client.getSnapshot().problem).toBeNull();
    writes.mockRestore();
    await locked(await open(), id);
  });

  for (const place of ["away", "return", "reopen", "retained"])
    for (const source of ["message", "upload"]) {
      it(`reports each failed ${method} for ${source} delivery only to its current owner (${place})`, async () => {
        const storage = createMemoryStorage();
        if (method === "set") storage.compareAndSet = undefined;
        const upload = deferred<{ id: string }>();
        const { open, posts } = session(storage, {
          attachments: { upload: () => upload.promise },
        });
        const client = await open();
        await client.setDraft(text);
        const attached = source === "upload";
        expect(await client.send(attached ? [file] : undefined)).toBe(true);
        await drain();
        const { id } = client.getSnapshot().pending[0]!;
        const writes = vi.spyOn(storage, method);
        if (place === "retained") {
          const failedSave = new Error("unsaved draft");
          writes
            .mockRejectedValueOnce(failedSave)
            .mockRejectedValueOnce(failedSave);
          await client.setDraft("new draft");
        }
        if (place !== "reopen") await client.switchConversation(away);
        if (place !== "away") await client.switchConversation(home);
        const before = (await stored(storage)).pending[0]!;
        expect(before.open).toHaveLength(1);
        const diagnostic = vi.spyOn(console, "error");
        const failure = new Error("cannot save send result");
        writes.mockRejectedValueOnce(failure);
        if (attached) writes.mockRejectedValueOnce(failure);
        (attached ? upload : posts[0]!.answer).reject(refusal);
        await drain();
        expect(
          diagnostic.mock.calls.filter(([, error]) => error === failure),
        ).toEqual(
          Array.from({ length: attached ? 2 : 1 }, () => [
            `Waypoint storage.${method} failed`,
            failure,
          ]),
        );
        expect(client.getSnapshot().problem).toEqual(
          place === "retained" || place === "reopen"
            ? { code: "unavailable", id: "storage-write" }
            : null,
        );
        expect((await stored(storage)).pending[0]).toEqual(before);
        await locked(await open(), id);
        expect(posts).toHaveLength(attached ? 0 : 1);
      });
    }
}

for (const stage of ["get", "compareAndSet", "set", "upload recheck"]) {
  it(`queues opening and leaving the original conversation behind a held ${stage}`, async () => {
    const storage = createMemoryStorage();
    if (stage === "set") storage.compareAndSet = undefined;
    const { start, posts } = session(storage);
    const attached = stage === "upload recheck";
    const { client, id, answer } = attached
      ? await uploading(storage)
      : await start();
    if (!attached) await client.switchConversation(away);
    const release = deferred<void>();
    const wait = vi.fn(() => release.promise);
    const { get, set, compareAndSet } = storage;
    if (stage === "set")
      vi.spyOn(storage, "set").mockImplementationOnce(async (...args) => {
        await wait();
        return set(...args);
      });
    else if (stage === "compareAndSet")
      vi.spyOn(storage, "compareAndSet").mockImplementationOnce(
        async (...args) => {
          await wait();
          return compareAndSet!(...args);
        },
      );
    else {
      const reads = vi.spyOn(storage, "get");
      if (attached) reads.mockImplementationOnce(get);
      reads.mockImplementationOnce(async (at) => {
        await wait();
        return get(at);
      });
    }
    answer.reject(refusal);
    await drain();
    try {
      expect(wait).toHaveBeenCalledOnce();
      expect((await client.switchConversation("third")).kind).toBe("loaded");
      const opened = vi.fn();
      const opening = client.switchConversation(home).then(opened);
      await drain();
      expect(client.getSnapshot().conversationId).toBe(home);
      expect(opened).not.toHaveBeenCalled();
      const left = vi.fn();
      const leaving = client.switchConversation(away).then(left);
      await drain();
      expect(left).not.toHaveBeenCalled();
      release.resolve();
      await Promise.all([opening, leaving]);
      await client.switchConversation(home);
      await edit(client, id, "refused");
      expect(posts).toHaveLength(attached ? 0 : 1);
    } finally {
      release.resolve();
    }
  });
}

it("queues another tab's save, send and departure behind a result with the same Web Lock", async () => {
  const storage = { ...createMemoryStorage(), compareAndSet: undefined };
  const { start, open, posts } = session(storage);
  const peer = await open({ ...storage });
  const { client, answer } = await start();
  await client.switchConversation(away);
  const gate = holdRead(storage);
  answer.reject(refusal);
  await drain();
  const saved = vi.fn();
  const saving = peer.setDraft("peer draft").then(saved);
  await drain();
  const sending = peer.send();
  await drain();
  const left = vi.fn();
  const leaving = peer.switchConversation(away).then(left);
  await drain();
  try {
    expect(saved).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
    expect(left).not.toHaveBeenCalled();
  } finally {
    gate.release.resolve();
  }
  await Promise.all([saving, sending, leaving]);
  expect(saved).toHaveBeenCalledOnce();
  expect(left).toHaveBeenCalledOnce();
  expect(posts.map((post) => post.content)).toEqual([text, "peer draft"]);
});

it("a second save queued for the original conversation also delays saves, sends and switches elsewhere", async () => {
  const storage = createMemoryStorage();
  const { start, posts } = session(storage);
  const { client, answer } = await start();
  await client.switchConversation(away);
  await client.switchConversation(home);
  await client.setDraft("another");
  expect(await client.send()).toBe(true);
  await drain();
  await client.switchConversation(away);
  const gate = holdRead(storage);
  answer.reject(refusal);
  await drain();
  expect.soft(storage.get).toHaveBeenCalledWith(key);
  posts[1]!.answer.resolve({ id: posts[1]!.id });
  await drain();
  const saved = vi.fn();
  const saving = client.setDraft("elsewhere").then(saved);
  await drain();
  const sending = client.send();
  await drain();
  const left = vi.fn();
  const leaving = client.switchConversation("third").then(left);
  await drain();
  try {
    expect(saved).not.toHaveBeenCalled();
    expect(posts).toHaveLength(2);
    expect(left).not.toHaveBeenCalled();
  } finally {
    gate.release.resolve();
  }
  await Promise.all([saving, sending, leaving]);
  expect(posts.map((post) => post.content)).toEqual([
    text,
    "another",
    "elsewhere",
  ]);
  expect(client.getSnapshot().conversationId).toBe("third");
});
