// @vitest-environment jsdom
// A problem is said in plain words; its code and reference sit behind a
// disclosure, outside the alert, for whoever needs them.
import { it, expect, afterEach, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { WaypointChat } from "../../src/react/index";
import {
  createMemoryStorage,
  createWaypointClient,
  type StoragePort,
} from "../../src/core/client";
import { config, createManualClock, deferred, flush } from "../support/client";
afterEach(cleanup);

for (const [locale, summary, code, reference] of [
  [undefined, "Details", "Error code: refused", "Reference: send-42"],
  ["zh-CN", "详情", "错误代码：refused", "参考编号：send-42"],
] as const)
  it(`a problem's code and reference are behind a disclosure (${locale ?? "en"})`, async () => {
    const client = createWaypointClient(config());
    await client.ready;
    render(<WaypointChat client={client} locale={locale} />);
    client.report({ code: "refused", id: "send-42" });
    const toggle = await screen.findByText(summary);
    expect(toggle.tagName).toBe("SUMMARY");
    const disclosure = toggle.closest("details")!;
    expect(disclosure.open).toBe(false);
    expect(disclosure.textContent).toContain(code);
    expect(disclosure.textContent).toContain(reference);
    // Said once: the alert keeps the plain words only.
    const alert = document.querySelector('main [role="alert"]')!;
    expect(alert.contains(disclosure)).toBe(false);
    expect(alert.textContent).not.toContain("send-42");
    client.dispose();
  });

it("undefined problem text keeps an ordinary problem's stock sentence", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const problemText = vi.fn(() => undefined);
  render(<WaypointChat client={client} problemText={problemText} />);
  try {
    act(() => client.report({ code: "retryable", id: "ordinary" }));
    const alert = document.querySelector('main [role="alert"]')!;
    await waitFor(() =>
      expect(alert.textContent).toBe(
        "Something went wrong for a moment. Try again.",
      ),
    );
    expect(problemText).toHaveBeenCalledWith(
      { code: "retryable", id: "ordinary" },
      { answeredElsewhere: false },
    );
    expect(alert.querySelector("button")).toBeNull();
  } finally {
    client.dispose();
  }
});

it("undefined problem text keeps a failed pending row's stock words", async () => {
  const base = config({ storage: createMemoryStorage(true) });
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "refused" };
      },
    },
  });
  await client.ready;
  const problemText = vi.fn(() => undefined);
  render(<WaypointChat client={client} problemText={problemText} />);
  try {
    await act(async () => {
      await client.setDraft("Not sent");
      await client.send();
    });
    await waitFor(() =>
      expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused"),
    );
    const row = document.querySelector('article[data-role="pending"]')!;
    expect(row.textContent).toContain("The site refused this request.");
    expect(problemText).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "refused",
        id: client.getSnapshot().pending[0]!.id,
      }),
      { answeredElsewhere: false },
    );
    expect(document.querySelector("[data-announcement]")!.textContent).toBe("");
    expect(
      [...row.querySelectorAll("button")].map((button) => button.textContent),
    ).not.toContain("Refresh");
  } finally {
    client.dispose();
  }
});

it("no disclosure without a problem", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  render(<WaypointChat client={client} />);
  await waitFor(() => expect(document.querySelector("main")).not.toBeNull());
  expect(document.querySelector("[data-problem-details]")).toBeNull();
  client.dispose();
});

// A message that could not be sent has its problem with it, not below the
// composer: the problem is about that message.
for (const [locale, text, summary] of [
  [undefined, "Something went wrong for a moment. Try again.", "Details"],
  ["zh-CN", "刚才出了点问题，请重试。", "详情"],
] as const)
  it(`a message not sent has its problem and Details under it (${locale ?? "en"})`, async () => {
    const base = config();
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        send: async () => {
          throw { code: "retryable" };
        },
      },
    });
    await client.ready;
    render(<WaypointChat client={client} locale={locale} />);
    await client.setDraft("Hello");
    await client.send();
    const pending = await waitFor(() => {
      const element = document.querySelector('article[data-role="pending"]');
      expect(element).not.toBeNull();
      return element!;
    });
    const id = client.getSnapshot().pending[0]!.id;
    await waitFor(() =>
      expect(pending.querySelector('[role="alert"]')?.textContent).toBe(text),
    );
    const details = pending.querySelector("[data-problem-details]")!;
    expect(details.querySelector("summary")?.textContent).toBe(summary);
    expect(details.textContent).toContain(id);
    // Said once, there: the conversation's alert and its Details have none
    // of it, and the message's own Retry is the only one.
    expect(document.querySelectorAll("[data-problem-details]")).toHaveLength(1);
    const conversation = document.querySelector("[data-announcement]")!;
    expect(conversation.textContent).toBe("");
    expect(
      screen.getAllByRole("button", { name: locale ? "重试" : "Retry" }),
    ).toHaveLength(1);
    client.dispose();
  });

it("a problem not about a message stays with the conversation", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  render(<WaypointChat client={client} />);
  client.report({ code: "retryable", id: "conversation-read" });
  const conversation = await waitFor(() => {
    const element = document.querySelector("[data-announcement]")!;
    expect(element.textContent).not.toBe("");
    return element;
  });
  expect(conversation.closest("article")).toBeNull();
  expect(
    document.querySelector("[data-problem-details]")?.closest("article"),
  ).toBeNull();
  client.dispose();
});

it("a message not sent because the chat was replaced keeps the problem's Refresh", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "replaced" };
      },
    },
  });
  await client.ready;
  render(<WaypointChat client={client} />);
  await client.setDraft("Hello");
  await client.send();
  // The replacement settles after the send resolves; the alert reads it.
  await flush();
  const alert = await waitFor(() => {
    const element = document.querySelector(
      'article[data-role="pending"] [role="alert"]',
    );
    expect(element?.querySelector("button")).not.toBeNull();
    return element!;
  });
  expect(alert.querySelectorAll("button")).toHaveLength(1);
  expect(alert.querySelector("button")!.dataset.action).toBe("status");
  // The message's own Retry is the only Retry.
  expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  client.dispose();
});

// The Refresh a problem asks for is named with the problem's own words,
// which load with the chat, not with a plan's confirmation.
for (const [locale, name] of [
  [undefined, "Refresh"],
  ["zh-CN", "刷新"],
] as const)
  it(`a problem's Refresh is named without a plan (${locale ?? "en"})`, async () => {
    const client = createWaypointClient(config());
    await client.ready;
    render(<WaypointChat client={client} locale={locale} />);
    client.report({ code: "replaced", id: "conversation-read" });
    await waitFor(() =>
      expect(
        document.querySelector('[data-announcement] [data-action="status"]')
          ?.textContent,
      ).toBe(name),
    );
    client.dispose();
  });

const hostText = (problem: {
  code: string;
  host?: { code: string; qualifier?: string } | null;
}) => ({
  text: problem.host
    ? `${problem.host.code}:${problem.host.qualifier ?? "unknown"}`
    : problem.code,
});

for (const reverse of [false, true])
  it(`two refusals resolving out of order keep their own request details (reverse=${reverse})`, async () => {
    const base = config({ storage: createMemoryStorage(true) });
    const refusals: ((problem: unknown) => void)[] = [];
    const clientTransport = {
      ...base.transport,
      send: async () =>
        new Promise<never>((_resolve, reject) => {
          refusals.push(reject);
        }),
    };
    const client = createWaypointClient({
      ...base,
      transport: clientTransport,
    });
    await client.ready;
    render(<WaypointChat client={client} problemText={hostText} />);
    await client.setDraft("First");
    const first = client.send();
    await waitFor(() => expect(refusals).toHaveLength(1));
    const other = createWaypointClient({ ...base, transport: clientTransport });
    await other.ready;
    await other.setDraft("Second");
    const second = other.send();
    await waitFor(() => expect(refusals).toHaveLength(2));
    const order = reverse ? [0, 1] : [1, 0];
    const names = ["first", "second"];
    await act(async () => {
      refusals[order[0]!]!({
        code: "refused",
        id: "same-host-id",
        host: { code: names[order[0]!]!, qualifier: "temporary" },
      });
      await [first, second][order[0]!];
      await client.setDraft("");
    });
    const earlier = document.querySelector(
      'article[data-role="pending"] [role="alert"]',
    );
    expect(earlier?.textContent).toBe(`${names[order[0]!]}:temporary`);
    await act(async () => {
      refusals[order[1]!]!({
        code: "refused",
        id: "same-host-id",
        host: { code: names[order[1]!]!, qualifier: "temporary" },
      });
      await [first, second][order[1]!];
      await client.setDraft("");
    });
    expect(screen.getByText("first:temporary")).toBeTruthy();
    expect(screen.getByText("second:temporary")).toBeTruthy();
    expect(earlier?.isConnected).toBe(true);
    expect(document.querySelector("[data-announcement]")?.textContent).toBe("");
    other.dispose();
    client.dispose();
  });

it("a live send refused before any intermediate render announces once", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "refused", host: { code: "availability" } };
      },
    },
  });
  await client.ready;
  render(<WaypointChat client={client} problemText={hostText} />);
  await act(async () => {
    await client.setDraft("Live");
    await client.send();
  });
  const row = document.querySelector('article[data-role="pending"]')!;
  expect(row.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(row.querySelector('[role="alert"]')?.textContent).toBe(
    "availability:unknown",
  );
  client.dispose();
});

it("restoring an outbox with several failed rows announces nothing", async () => {
  const { createMemoryStorage } = await import("../../src/core/client");
  const storage = createMemoryStorage(true);
  const base = config({ storage });
  let requests = 0;
  const transport = {
    ...base.transport,
    send: async () => {
      if (++requests === 3) throw new Error("Lost acknowledgement");
      throw { code: "refused", host: { code: "availability" } };
    },
  };
  const original = createWaypointClient({ ...base, transport });
  await original.ready;
  for (const content of ["First", "Second", "Third"]) {
    await original.setDraft(content);
    await original.send();
    // A send resolves once its row is queued and the delivery keeps the
    // sending state; the next send waits for the delivery to settle.
    await vi.waitFor(() => expect(original.getSnapshot().sending).toBe(false));
  }
  // The refusals settled with the sending state; the storage holds them.
  await flush();
  original.dispose();
  const client = createWaypointClient({ ...base, transport });
  const observed: Element[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof Element) {
          const alerts = [node, ...node.querySelectorAll('[role="alert"]')];
          for (const alert of alerts)
            if (
              alert.matches('[role="alert"]') &&
              alert.closest('article[data-role="pending"]')
            )
              observed.push(alert);
        }
  });
  observer.observe(document.body, { subtree: true, childList: true });
  render(<WaypointChat client={client} problemText={hostText} />);
  await act(async () => {
    await client.ready;
  });
  await waitFor(() =>
    expect(
      document.querySelectorAll('article[data-role="pending"]'),
    ).toHaveLength(3),
  );
  expect(screen.getAllByText("availability:unknown")).toHaveLength(2);
  expect(screen.getByText("in-doubt")).toBeTruthy();
  expect(
    document.querySelectorAll('article[data-role="pending"] [role="alert"]'),
  ).toHaveLength(0);
  expect(observed).toHaveLength(0);
  observer.disconnect();
  const row = client.getSnapshot().pending[0]!;
  await act(async () => client.report({ code: "retryable", id: row.id }));
  expect(
    document.querySelectorAll('article[data-role="pending"] [role="alert"]'),
  ).toHaveLength(1);
  client.dispose();
});

it("a refusal after a later send succeeded stays on its own request", async () => {
  const base = config({ storage: createMemoryStorage(true) });
  let reject!: (error: unknown) => void;
  const firstTransport = {
    ...base.transport,
    send: () =>
      new Promise<never>((_yes, no) => {
        reject = no;
      }),
  };
  const client = createWaypointClient({ ...base, transport: firstTransport });
  await client.ready;
  render(<WaypointChat client={client} problemText={hostText} />);
  await client.setDraft("First");
  const sending = client.send();
  await waitFor(() => expect(reject).toBeTypeOf("function"));
  const other = createWaypointClient(base);
  await other.ready;
  await other.setDraft("Second");
  await other.send();
  // The acknowledged row leaves with its delivery; the outbox settles
  // after the send resolves.
  await flush();
  const acknowledged = other.getSnapshot().pending;
  expect(acknowledged.map((row) => row.content)).not.toContain("Second");
  await act(async () => {
    reject({
      code: "refused",
      id: "reused-host-id",
      host: { code: "availability", qualifier: "temporary" },
    });
    await sending;
  });
  expect(
    screen.getByText("availability:temporary").closest("article")?.textContent,
  ).toContain("First");
  expect(client.getSnapshot().pending.map((row) => row.content)).toEqual([
    "First",
  ]);
  expect(document.querySelector("[data-announcement]")?.textContent).toBe("");
  const alert = document.querySelector(
    'article[data-role="pending"] [role="alert"]',
  )!;
  const id = client.getSnapshot().pending[0]!.id;
  await act(async () =>
    client.report({ code: "unavailable", id: "unrelated-host-problem" }),
  );
  expect(alert.isConnected).toBe(true);
  expect(alert.textContent).toBe("availability:temporary");
  await act(async () =>
    client.report({ code: "retryable", id, host: { code: "settings" } }),
  );
  expect(
    screen.getByText("settings:unknown").closest("article")?.textContent,
  ).toContain("First");
  await act(async () =>
    client.report({ code: "retryable", id: "other-host-problem" }),
  );
  expect(
    screen.getByText("availability:temporary").closest("article"),
  ).toBeTruthy();
  expect(client.getSnapshot().pending[0]!.failure).toHaveProperty(
    "host.code",
    "availability",
  );
  other.dispose();
  client.dispose();
});

it("failedSendControls receives an independent host detail copy", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      send: async () => {
        throw {
          code: "refused",
          host: { code: "availability", qualifier: "temporary" },
        };
      },
    },
  });
  await client.ready;
  render(
    <WaypointChat
      client={client}
      parts={{
        failedSendControls: ({ data }) => {
          const failure = data?.pending.failure;
          if (failure?.host) failure.host.qualifier = "changed-by-part";
          return <span>Host controls</span>;
        },
      }}
    />,
  );
  await act(async () => {
    await client.setDraft("Refused");
    await client.send();
  });
  expect(screen.getByText("Host controls")).toBeTruthy();
  expect(client.getSnapshot().pending[0]!.failure).toHaveProperty(
    "host.qualifier",
    "temporary",
  );
  client.dispose();
});

for (const transition of ["reselection", "atomic"] as const)
  it(`a restored pending failure stays quiet through ${transition} without a new alert`, async () => {
    const base = config();
    const underlying = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        send: async () => {
          throw { code: "retryable" };
        },
      },
    });
    await underlying.ready;
    let snapshot: ReturnType<typeof underlying.getSnapshot> | undefined;
    const listeners = new Set<() => void>();
    const client = {
      ...underlying,
      getSnapshot: () => snapshot ?? underlying.getSnapshot(),
      subscribe: (notify: () => void) => {
        listeners.add(notify);
        const stop = underlying.subscribe(notify);
        return () => {
          listeners.delete(notify);
          stop();
        };
      },
    };
    render(<WaypointChat client={client} />);
    try {
      await act(async () => {
        await underlying.setDraft("Pending message");
        await underlying.send();
      });
      const alert = await waitFor(() => {
        const element = document.querySelector(
          'article[data-role="pending"] [role="alert"]',
        );
        expect(element).not.toBeNull();
        return element!;
      });
      if (transition === "reselection")
        await act(() => underlying.switchConversation("conversation-a"));
      else
        act(() => {
          const current = underlying.getSnapshot();
          snapshot = {
            ...current,
            pendingRestoration: {
              ids: current.pending.map((item) => item.id),
              visit: (current.pendingRestoration?.visit ?? 0) + 1,
            },
          };
          for (const notify of listeners) notify();
        });
      const pending = document.querySelector('article[data-role="pending"]')!;
      expect(pending).not.toBeNull();
      expect(pending.querySelector('[role="alert"]')).toBeNull();
      if (transition === "atomic") {
        expect(alert.isConnected).toBe(false);
        expect(pending.contains(alert)).toBe(false);
      }
    } finally {
      underlying.dispose();
    }
  });

it("restores a late refusal silently before a stale opening read returns", async () => {
  const storage = createMemoryStorage();
  const base = config({ storage });
  const reply = deferred<{ id: string }>();
  const send = vi.fn(() => reply.promise);
  const client = createWaypointClient({
    ...base,
    platform: { ...base.platform, clock: createManualClock().clock },
    transport: { ...base.transport, send },
  });
  const release = deferred<void>();
  let returning: ReturnType<typeof client.switchConversation> | undefined;
  try {
    await client.ready;
    await client.setDraft("Sent before leaving");
    expect(await client.send()).toBe(true);
    await vi.dynamicImportSettled();
    await flush();
    expect(send).toHaveBeenCalledOnce();
    const { id } = client.getSnapshot().pending[0]!;
    await client.switchConversation("conversation-b");
    render(<WaypointChat client={client} />);
    const key = JSON.stringify([
      "waypoint",
      base.accountId,
      base.conversationId,
    ]);
    const entered = deferred<void>();
    const get = storage.get;
    storage.get = async (at) => {
      const saved = await get(at);
      if (at === key) {
        storage.get = get;
        entered.resolve();
        await release.promise;
      }
      return saved;
    };
    await act(async () => {
      returning = client.switchConversation(base.conversationId);
      await entered.promise;
      reply.reject({ code: "refused" });
      await flush();
    });
    const row = screen.getByText("Sent before leaving").closest("article")!;
    expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused");
    expect(row.querySelector('[role="alert"]')).toBeNull();
    await act(async () => {
      release.resolve();
      await returning;
    });
    expect(client.getSnapshot().pendingRestoration?.ids).toEqual([id]);
    expect(client.getSnapshot().pending[0]?.failure?.code).toBe("refused");
  } finally {
    release.resolve();
    await returning;
    client.dispose();
  }
});

it("keeps restored failures silent through a same-id visit and announces a new refusal", async () => {
  const storage = createMemoryStorage(true);
  const base = config({ storage });
  const transport = {
    ...base.transport,
    send: async () => {
      throw { code: "refused" };
    },
  };
  const original = createWaypointClient({ ...base, transport });
  await original.ready;
  await original.setDraft("Stored refusal");
  await original.send();
  await waitFor(() => expect(original.getSnapshot().sending).toBe(false));
  const storedId = original.getSnapshot().pending[0]!.id;
  original.dispose();
  await flush();
  const client = createWaypointClient({ ...base, transport });
  try {
    await client.ready;
    render(<WaypointChat client={client} />);
    await waitFor(() =>
      expect(
        document.querySelectorAll('article[data-role="pending"]'),
      ).toHaveLength(1),
    );
    expect(client.getSnapshot().pendingRestoration).toEqual({
      visit: 0,
      ids: [storedId],
    });
    expect(
      document.querySelectorAll('article[data-role="pending"] [role="alert"]'),
    ).toHaveLength(0);
    const composer = screen.getByRole("textbox", { name: "Message" });
    await act(async () => {
      await client.switchConversation("conversation-a");
    });
    expect(screen.getByRole("textbox", { name: "Message" })).toBe(composer);
    expect(client.getSnapshot().pendingRestoration).toEqual({
      visit: 1,
      ids: [storedId],
    });
    expect(
      document.querySelectorAll('article[data-role="pending"] [role="alert"]'),
    ).toHaveLength(0);
    await act(async () => {
      await client.setDraft("Live refusal");
      await client.send();
      await flush();
    });
    await waitFor(() => expect(client.getSnapshot().pending).toHaveLength(2));
    const fresh = client
      .getSnapshot()
      .pending.find((row) => row.id !== storedId)!;
    expect(fresh.failure?.code).toBe("refused");
    expect(client.getSnapshot().pendingRestoration).toEqual({
      visit: 1,
      ids: [storedId],
    });
    const old = document.querySelector(
      `article[data-pending-id="${storedId}"]`,
    );
    expect(old).not.toBeNull();
    expect(old?.querySelector('[role="alert"]')).toBeNull();
    expect(
      document.querySelectorAll('article[data-role="pending"] [role="alert"]'),
    ).toHaveLength(1);
  } finally {
    client.dispose();
  }
});

it("does not classify a live refusal as restored when slow hydration catches up", async () => {
  const saved = createMemoryStorage(true);
  const manual = createManualClock(1000);
  const base = config({
    storage: saved,
    platform: { ...config().platform, clock: manual.clock },
  });
  const transport = {
    ...base.transport,
    send: async () => {
      throw { code: "refused" };
    },
  };
  const original = createWaypointClient({ ...base, transport });
  await original.ready;
  await original.setDraft("Stored refusal");
  await original.send();
  await waitFor(() => expect(original.getSnapshot().sending).toBe(false));
  const storedId = original.getSnapshot().pending[0]!.id;
  original.dispose();
  await flush();
  let first = true;
  const held = deferred<string | null>();
  let release!: () => void;
  const storage = {
    ...saved,
    get: (key: string) => {
      if (!first) return saved.get(key);
      first = false;
      release = () => {
        void Promise.resolve(saved.get(key)).then(held.resolve);
      };
      return held.promise;
    },
  };
  const client = createWaypointClient({ ...base, storage, transport });
  render(<WaypointChat client={client} />);
  try {
    await act(async () => {
      await manual.advance(1000);
      await client.ready;
    });
    await act(async () => {
      await client.setDraft("Live refusal");
      await client.send();
      await flush();
    });
    await waitFor(() => expect(client.getSnapshot().pending).toHaveLength(2));
    const fresh = client
      .getSnapshot()
      .pending.find((row) => row.id !== storedId)!;
    expect(fresh.failure?.code).toBe("refused");
    await act(async () => {
      release();
      await flush();
    });
    expect(client.getSnapshot().pendingRestoration).toEqual({
      visit: 0,
      ids: [storedId],
    });
    const row = document.querySelector(
      `article[data-pending-id="${fresh.id}"]`,
    );
    expect(row).not.toBeNull();
    expect(row?.querySelector('[role="alert"]')).not.toBeNull();
  } finally {
    release?.();
    client.dispose();
  }
});

it.each(["setDraft", "editRestored", "discardRestored"] as const)(
  "reports a failed %s write without claiming persistence succeeded",
  async (action) => {
    const saved = createMemoryStorage(true);
    let failWrites = false;
    let storageKey = "";
    const storage: StoragePort = {
      get: (key) => {
        storageKey = key;
        return saved.get(key);
      },
      set: (key, value) => {
        if (failWrites) throw new Error("Storage refused the write");
        return saved.set(key, value);
      },
      remove: (key) => saved.remove(key),
      compareAndSet: (key, expected, value) => {
        if (failWrites) throw new Error("Storage refused the write");
        return saved.compareAndSet!(key, expected, value);
      },
    };
    const base = config({ storage });
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        send: async () => {
          throw { code: "refused" };
        },
      },
    });
    try {
      await client.ready;
      await client.setDraft("Recoverable text");
      await client.send();
      await waitFor(() => expect(client.getSnapshot().sending).toBe(false));
      await client.withdraw(client.getSnapshot().pending[0]!.id);
      const restored = client.getSnapshot().restored[0]!;
      expect(restored.content).toBe("Recoverable text");
      const committed = await saved.get(storageKey);
      render(<WaypointChat client={client} />);
      failWrites = true;
      let result: unknown;
      await act(async () => {
        if (action === "setDraft") result = await client.setDraft("New draft");
        else if (action === "editRestored")
          result = await client.editRestored(restored.id);
        else result = await client.discardRestored(restored.id);
      });
      expect(result).toBeUndefined();
      expect(client.getSnapshot().problem).toEqual({
        code: "unavailable",
        id: "storage-write",
      });
      expect(await saved.get(storageKey)).toBe(committed);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("The site is unavailable right now.");
      expect(
        document.querySelector("[data-problem-details]")?.textContent,
      ).toContain("Reference: storage-write");
      expect(alert.textContent).not.toContain("storage-write");
      expect(
        screen.queryByText(/^(Saved|Changes saved|Successfully saved)$/),
      ).toBeNull();
    } finally {
      failWrites = false;
      client.dispose();
    }
  },
);

it.each([false, true])(
  "does not add restored alerts or a conversation before hydration on acceptance with cached outbox %s",
  async (cached) => {
    const saved = createMemoryStorage(true);
    let failWrites = false;
    const storage: StoragePort = {
      ...saved,
      compareAndSet: async (key, expected, value) => {
        if (failWrites) throw new Error("Storage temporarily unavailable");
        return saved.compareAndSet!(key, expected, value);
      },
    };
    const acceptance = deferred<void>();
    let accepted = false;
    const edit = vi.fn(() => acceptance.promise);
    const base = config({
      storage,
      versions: { edit, select: async () => {}, regenerate: async () => {} },
    });
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "u",
              role: "user",
              content: accepted ? "Accepted question" : "Original question",
              blocks: [],
              createdAt: 0,
            },
            {
              id: "a",
              role: "assistant",
              content: "Answer",
              blocks: [],
              createdAt: 1,
              status: "completed",
            },
          ],
        }),
        send: async () => {
          throw { code: "refused", id: "send-refused" };
        },
      },
    });
    await client.ready;
    await client.setDraft("Previously failed message");
    await client.send();
    await vi.waitFor(() => expect(client.getSnapshot().sending).toBe(false));
    const row = client.getSnapshot().pending[0]!;
    expect(row.failure?.code).toBe("refused");
    await client.setDraft("Saved instructions");
    if (cached) {
      failWrites = true;
      await client.setDraft("Newer unsaved instructions");
    }
    const editing = client.editMessage("u", "Accepted question");
    await vi.waitFor(() => expect(edit).toHaveBeenCalledOnce());
    await client.switchConversation("conversation-b");
    failWrites = false;
    render(<WaypointChat client={client} />);
    const key = JSON.stringify(["waypoint", "account-a", "conversation-a"]);
    const gate = deferred<void>();
    let reading = false;
    storage.get = async (at) => {
      if (at === key && !reading) {
        reading = true;
        await gate.promise;
      }
      return saved.get(at);
    };
    const announced: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          for (const alert of [
            node,
            ...node.querySelectorAll('[role="alert"]'),
          ]) {
            if (
              alert.matches('[role="alert"]') &&
              alert.closest('article[data-role="pending"]')
            )
              announced.push(alert.textContent ?? "");
          }
        }
    });
    observer.observe(document.body, { subtree: true, childList: true });
    let returning: ReturnType<typeof client.switchConversation> | undefined;
    try {
      await act(async () => {
        returning = client.switchConversation("conversation-a");
        await flush();
      });
      expect(reading).toBe(true);
      expect(client.getSnapshot().conversation).toBeNull();
      if (!cached) expect(announced).toHaveLength(0);
      const initialAlerts = announced.length;
      await act(async () => {
        accepted = true;
        acceptance.resolve();
        await editing;
        await flush(30);
      });
      expect(announced).toHaveLength(initialAlerts);
      expect(client.getSnapshot().conversation).toBeNull();
      await act(async () => {
        gate.resolve();
        await returning;
        await flush();
      });
      expect(client.getSnapshot().pendingRestoration?.ids).toContain(row.id);
      expect(
        document.querySelectorAll('article[data-role="pending"]'),
      ).toHaveLength(1);
      expect(
        document.querySelectorAll('article[data-role="pending"] [role="alert"]')
          .length,
      ).toBeLessThanOrEqual(initialAlerts);
      expect(announced).toHaveLength(initialAlerts);
      expect(
        (
          screen.getByRole("textbox", {
            name: "Message",
          }) as HTMLTextAreaElement
        ).value,
      ).toBe(cached ? "Newer unsaved instructions" : "Saved instructions");
      expect(await screen.findByText("Accepted question")).toBeTruthy();
    } finally {
      gate.resolve();
      acceptance.resolve();
      await Promise.allSettled([editing, returning]);
      observer.disconnect();
      client.dispose();
    }
  },
);
