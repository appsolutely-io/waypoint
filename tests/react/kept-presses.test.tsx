// @vitest-environment jsdom
// A press or card answer a host kept belongs to the client it was made for.
// Unmounting the chat, or remounting it under a new key, with the same
// client changes nothing: what was kept still acts. Only replacing the
// client retires it.
import { it, expect, afterEach, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  useBlockReply,
  usePlanView,
  type BlockAnswer,
} from "../../src/hooks/index";
import {
  ConversationReadError,
  createWaypointClient,
} from "../../src/core/client";
import type { WaypointClient } from "../../src/core/client";
import type { Message, PlanRecord } from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { WaypointChat } from "../../src/react/index";
import {
  defaults,
  useRefresh,
  WaypointProvider,
  type ButtonProps,
} from "../../src/react/ui";
import { config, createManualClock, deferred, flush } from "../support/client";
afterEach(cleanup);
// The chat's parts load on demand: the first test waits for them.
vi.setConfig({ testTimeout: 30_000 });

const card = { id: "card" };
const answer: BlockAnswer = { kind: "action", actionId: "accept" };

function stub() {
  const sent: unknown[] = [];
  const snapshot = { conversationId: "c1" };
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    replyOutcome: (input: unknown) => {
      sent.push(input);
      return Promise.resolve({ accepted: true });
    },
  } as unknown as WaypointClient;
  return { client, sent };
}

type Reply = ReturnType<typeof useBlockReply>["reply"];

it("a card answer through a reply kept from before an unmount is sent", async () => {
  const { client, sent } = stub();
  let reply!: Reply;
  function Host() {
    reply = useBlockReply(client).reply;
    return null;
  }
  render(<Host />).unmount();
  await act(() => reply(card, answer, "m1"));
  expect(sent).toHaveLength(1);
});

it("after a remount under a new key, the earlier and the later reply both send", async () => {
  const { client, sent } = stub();
  let reply!: Reply;
  function Host() {
    reply = useBlockReply(client).reply;
    return null;
  }
  const view = render(<Host key="a" />);
  const earlier = reply;
  view.rerender(<Host key="b" />);
  await act(() => earlier(card, answer, "m1"));
  await act(() => reply({ id: "other" }, answer, "m1"));
  expect(sent).toHaveLength(2);
});

it("a reply kept from before its client was replaced sends nothing", async () => {
  const first = stub();
  const second = stub();
  let reply!: Reply;
  function Host({ client }: { client: WaypointClient }) {
    reply = useBlockReply(client).reply;
    return null;
  }
  const view = render(<Host client={first.client} />);
  const earlier = reply;
  view.rerender(<Host client={second.client} />);
  await act(() => earlier(card, answer, "m1"));
  expect(first.sent).toHaveLength(0);
  expect(second.sent).toHaveLength(0);
});

// A host button that keeps the press it was last given, by its name.
const kept = new Map<string, () => void>();
function KeepingButton(props: ButtonProps) {
  const name =
    typeof props.children === "string" ? props.children : props.label;
  if (name && props.onPress) kept.set(name, props.onPress);
  return <defaults.button {...props} />;
}
const keep = (name: string) => {
  const press = kept.get(name);
  if (!press) throw new Error(`no ${name} press`);
  return press;
};

const messages: Message[] = [
  { id: "u1", role: "user", content: "Hello", blocks: [], createdAt: 1 },
  {
    id: "a1",
    role: "assistant",
    content: "Hi, how can I help?",
    blocks: [],
    createdAt: 2,
  },
];
async function chatClient(
  shown: Message[],
  versions?: { regenerate: () => Promise<void> },
) {
  const base = config();
  const client = createWaypointClient({
    ...base,
    ...(versions && {
      versions: { ...versions, edit: async () => {}, select: async () => {} },
    }),
    accountId: `account-${Math.random()}`,
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: structuredClone(shown),
      }),
    },
  });
  await client.ready;
  return client;
}
const chat = (client: WaypointClient, key = "chat") => (
  <WaypointChat
    key={key}
    client={client}
    primitives={{ button: KeepingButton }}
  />
);

function clipboard() {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}
async function copyShown() {
  await screen.findByText("Hi, how can I help?", {}, { timeout: 5000 });
  // The message actions can mount a render after the message text.
  return waitFor(() => keep("Copy"), { timeout: 5000 });
}

it("a Copy press kept from before an unmount still copies", async () => {
  const writeText = clipboard();
  const client = await chatClient(messages);
  try {
    const view = render(chat(client));
    const copy = await copyShown();
    view.unmount();
    act(() => copy());
    expect(writeText).toHaveBeenCalledTimes(1);
  } finally {
    client.dispose();
  }
});

it("after a remount under a new key, the earlier and the later Copy both copy", async () => {
  const writeText = clipboard();
  const client = await chatClient(messages);
  try {
    const view = render(chat(client, "a"));
    const earlier = await copyShown();
    view.rerender(chat(client, "b"));
    const later = await copyShown();
    expect(later).not.toBe(earlier);
    act(() => earlier());
    act(() => later());
    expect(writeText).toHaveBeenCalledTimes(2);
  } finally {
    client.dispose();
  }
});

it("a Copy press kept from before its client was replaced copies nothing", async () => {
  const writeText = clipboard();
  const first = await chatClient(messages);
  const second = await chatClient(messages);
  try {
    const view = render(chat(first));
    const copy = await copyShown();
    view.rerender(chat(second));
    await screen.findByText("Hi, how can I help?", {}, { timeout: 5000 });
    act(() => copy());
    expect(writeText).not.toHaveBeenCalled();
  } finally {
    first.dispose();
    second.dispose();
  }
});

const failed: Message[] = [
  { id: "u", role: "user", content: "Hi", blocks: [], createdAt: 0 },
  {
    id: "a",
    role: "assistant",
    content: "I started reading the orders, and then ",
    blocks: [],
    createdAt: 1,
    status: "failed",
  },
];
async function retryShown() {
  await screen.findByRole("button", { name: "Retry" }, { timeout: 5000 });
  return keep("Retry");
}

it("a Retry press kept from before an unmount still asks again", async () => {
  const regenerate = vi.fn(async () => {});
  const client = await chatClient(failed, { regenerate });
  try {
    const view = render(chat(client));
    const retry = await retryShown();
    view.unmount();
    act(() => retry());
    await waitFor(() => expect(regenerate).toHaveBeenCalledTimes(1));
  } finally {
    client.dispose();
  }
});

it("after a remount under a new key, the earlier Retry still asks again", async () => {
  const regenerate = vi.fn(async () => {});
  const client = await chatClient(failed, { regenerate });
  try {
    const view = render(chat(client, "a"));
    const earlier = await retryShown();
    view.rerender(chat(client, "b"));
    expect(await retryShown()).not.toBe(earlier);
    act(() => earlier());
    await waitFor(() => expect(regenerate).toHaveBeenCalledTimes(1));
  } finally {
    client.dispose();
  }
});

it("a Retry press kept from before its client was replaced asks nothing", async () => {
  const regenerate = vi.fn(async () => {});
  const later = vi.fn(async () => {});
  const first = await chatClient(failed, { regenerate });
  const second = await chatClient(failed, { regenerate: later });
  try {
    const view = render(chat(first));
    const retry = await retryShown();
    view.rerender(chat(second));
    await retryShown();
    act(() => retry());
    await new Promise((settle) => setTimeout(settle, 20));
    expect(regenerate).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
  } finally {
    first.dispose();
    second.dispose();
  }
});

// Showing client A, then B, then the same A again: B replaced A, so what
// was started or kept under A before B stays retired after A returns.
it("a refresh still running from A before B replaced it is not started again after A returns", async () => {
  const first = await chatClient(messages);
  const second = await chatClient(messages);
  let runs = 0;
  const run = () => {
    runs++;
    return new Promise<void>(() => {});
  };
  let press!: () => void;
  function Refresh() {
    press = useRefresh(run).press;
    return null;
  }
  const shown = (client: WaypointClient) => (
    <WaypointProvider client={client}>
      <Refresh />
    </WaypointProvider>
  );
  try {
    const view = render(shown(first));
    act(() => press());
    const earlier = press;
    view.rerender(shown(second));
    view.rerender(shown(first));
    act(() => press());
    act(() => earlier());
    expect(runs).toBe(1);
  } finally {
    first.dispose();
    second.dispose();
  }
});

it("a card reply kept from A before B replaced it sends nothing after A returns", async () => {
  const first = stub();
  const second = stub();
  let reply!: Reply;
  function Host({ client }: { client: WaypointClient }) {
    reply = useBlockReply(client).reply;
    return null;
  }
  const view = render(<Host client={first.client} />);
  const earlier = reply;
  view.rerender(<Host client={second.client} />);
  view.rerender(<Host client={first.client} />);
  await act(() => earlier(card, answer, "m1"));
  expect(first.sent).toHaveLength(0);
  await act(() => reply(card, answer, "m1"));
  expect(first.sent).toHaveLength(1);
});

it("a Copy press kept from A before B replaced it copies nothing after A returns", async () => {
  const writeText = clipboard();
  const first = await chatClient(messages);
  const second = await chatClient(messages);
  try {
    const view = render(chat(first));
    const copy = await copyShown();
    view.rerender(chat(second));
    await copyShown();
    view.rerender(chat(first));
    await copyShown();
    act(() => copy());
    expect(writeText).not.toHaveBeenCalled();
  } finally {
    first.dispose();
    second.dispose();
  }
});

it("a Retry press kept from A before B replaced it asks nothing after A returns", async () => {
  const regenerate = vi.fn(async () => {});
  const first = await chatClient(failed, { regenerate });
  const second = await chatClient(failed, { regenerate: async () => {} });
  try {
    const view = render(chat(first));
    const retry = await retryShown();
    view.rerender(chat(second));
    await retryShown();
    view.rerender(chat(first));
    await retryShown();
    act(() => retry());
    await new Promise((settle) => setTimeout(settle, 20));
    expect(regenerate).not.toHaveBeenCalled();
  } finally {
    first.dispose();
    second.dispose();
  }
});

it("a plan press kept from A before B replaced it does nothing after A returns", async () => {
  const first = await chatClient(messages);
  const second = await chatClient(messages);
  const confirmed: WaypointClient[] = [];
  for (const client of [first, second]) {
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    record.confirmation!.expiresAt = "2999-01-01T00:00:00Z";
    client.setPlan(record);
    client.confirmPlan = async () => {
      confirmed.push(client);
    };
  }
  try {
    const { result, rerender } = renderHook(
      ({ client }) => usePlanView(client),
      { initialProps: { client: first } },
    );
    await waitFor(() => expect(result.current.view).not.toBeNull());
    const earlier = result.current.press;
    rerender({ client: second });
    rerender({ client: first });
    act(() => earlier("confirm"));
    expect(confirmed).toEqual([]);
    act(() => result.current.press("confirm"));
    expect(confirmed).toEqual([first]);
  } finally {
    first.dispose();
    second.dispose();
  }
});

// What each kept press would do for a client that is no longer shown. A
// card press calls the current render's own answer, so without its check
// the answer given to A's card is sent to B.
const withCard: Message[] = [
  messages[0]!,
  {
    ...messages[1]!,
    blocks: [
      {
        id: "card",
        type: "buttons",
        fallback: "Go",
        body: { actions: [{ id: "go", label: "Go" }] },
      },
    ],
  },
];
/** Clients A and B with the same card and plan, and the calls each got. */
async function recorded() {
  const calls: string[] = [];
  const named = async (name: string) => {
    const client = await chatClient(withCard, { regenerate: async () => {} });
    const record = structuredClone(samples.PlanRecord) as PlanRecord;
    record.state = "awaiting-confirmation";
    record.confirmation!.expiresAt = "2999-01-01T00:00:00Z";
    record.confirmation!.items = [{ label: "Title", before: "x", after: "y" }];
    client.setPlan(record);
    client.keepChangesReview = () =>
      ({
        review: "end-retention",
        remaining: 1,
        acknowledgment: {},
      }) as unknown as ReturnType<WaypointClient["keepChangesReview"]>;
    const note = (call: string) => async () => {
      calls.push(`${name}.${call}`);
      return { accepted: true } as never;
    };
    client.regenerate = note("regenerate");
    client.confirmPlan = note("confirmPlan");
    client.keepChanges = note("keepChanges");
    client.replyOutcome = note("replyOutcome");
    return client;
  };
  return { first: await named("A"), second: await named("B"), calls };
}
const confirmLabel = (samples.PlanRecord as PlanRecord).confirmation!
  .actionLabel!;
it.each([
  ["a card answer", "Go", "replyOutcome"],
  ["a Regenerate press", "Regenerate", "regenerate"],
  ["a plan's confirm press", confirmLabel, "confirmPlan"],
])(
  "%s kept from A reaches neither client after B replaced A",
  async (_, name, call) => {
    const { first, second, calls } = await recorded();
    try {
      kept.clear();
      const view = render(chat(first));
      await waitFor(() => keep(name), { timeout: 5000 });
      const earlier = keep(name);
      kept.clear();
      view.rerender(chat(second));
      await waitFor(() => keep(name), { timeout: 5000 });
      await act(async () => earlier());
      expect(calls).toEqual([]);
      await act(async () => keep(name)());
      expect(calls).toEqual([`B.${call}`]);
    } finally {
      first.dispose();
      second.dispose();
    }
  },
);

it("a Keep sheet's proceed kept from A keeps nothing after B replaced A", async () => {
  const { first, second, calls } = await recorded();
  try {
    const { result, rerender } = renderHook(
      ({ client }) => usePlanView(client),
      { initialProps: { client: first } },
    );
    act(() => result.current.press("keep"));
    const proceed = result.current.sheet!.onProceed;
    rerender({ client: second });
    act(() => proceed());
    expect(calls).toEqual([]);
    act(() => result.current.press("keep"));
    act(() => result.current.sheet!.onProceed());
    expect(calls).toEqual(["B.keepChanges"]);
  } finally {
    first.dispose();
    second.dispose();
  }
});

it.each(["loaded", "unavailable"])(
  "clears stream Retry busy state when a throwing subscription is followed by a %s read",
  async (kind) => {
    const time = createManualClock();
    const read = deferred<void>();
    const base = config();
    const fault = new Error("subscription unavailable");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let subscriptions = 0;
    const client = createWaypointClient({
      ...base,
      platform: { ...base.platform, clock: time.clock },
      transport: {
        ...base.transport,
        negotiate: async () => ({
          protocol: "1.0",
          capabilities: [],
          agreementId: "agreement",
        }),
        subscribe(_id, listener) {
          if (++subscriptions === 2) throw fault;
          listener({ type: "status", status: "reconnecting" });
          return () => {};
        },
        async read(id) {
          const at = time.clock.now();
          if (at >= 8000) await read.promise;
          if (at > 0 && (at < 8000 || kind === "unavailable"))
            throw new ConversationReadError(id, 503);
          return { id, protocol: "1.0", title: `at-${at}`, messages: [] };
        },
      },
    });
    try {
      await client.ready;
      await time.advance(8000);
      expect(client.getSnapshot().streamUnavailable).toBe(true);
      const run = vi.fn(() => client.refresh());
      const { result } = renderHook(() => useRefresh(run), {
        wrapper: ({ children }) => (
          <WaypointProvider client={client}>{children}</WaypointProvider>
        ),
      });
      let thrown = false;
      act(() => {
        try {
          result.current.press();
        } catch (error) {
          expect(error).toBe(fault);
          thrown = true;
        }
      });
      expect(
        thrown,
        "Retry returns its read instead of throwing during press",
      ).toBe(false);
      expect(result.current.busy).toBe(true);
      await act(async () => {
        read.resolve();
        await flush();
      });
      expect(result.current.busy).toBe(false);
      await expect(run.mock.results[0]?.value).resolves.toMatchObject({ kind });
    } finally {
      read.resolve();
      client.dispose();
      log.mockRestore();
    }
  },
);

it("a refresh belongs to its client: B is not busy with A's, and A's kept press is retired", async () => {
  const first = await chatClient(messages);
  const second = await chatClient(messages);
  const runs: WaypointClient[] = [];
  let refresh!: ReturnType<typeof useRefresh>;
  function Refresh({ client }: { client: WaypointClient }) {
    refresh = useRefresh(() => {
      runs.push(client);
      return new Promise<void>(() => {});
    });
    return null;
  }
  const shown = (client: WaypointClient) => (
    <WaypointProvider client={client}>
      <Refresh client={client} />
    </WaypointProvider>
  );
  try {
    const view = render(shown(first));
    const earlier = refresh.press;
    view.rerender(shown(second));
    act(() => earlier());
    expect(runs).toEqual([]);
    view.rerender(shown(first));
    act(() => refresh.press());
    expect(refresh.busy).toBe(true);
    view.rerender(shown(second));
    expect(refresh.busy).toBe(false);
    act(() => refresh.press());
    expect(runs).toEqual([first, second]);
  } finally {
    first.dispose();
    second.dispose();
  }
});
