// @vitest-environment jsdom
// What a chat holds for its client and must not show, count or act on for
// the client that replaces it. Each test replaces A while something of A's
// is still shown or under way, and looks at the chat under the new client.
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { WaypointChat } from "../../src/react/index";
import { defaults, type ButtonProps } from "../../src/react/ui";
import {
  ConversationReadError,
  createWaypointClient,
  type ClientConfig,
  type WaypointClient,
} from "../../src/core/client";
import type {
  ConversationPage,
  Message,
  PlanRecord,
} from "../../src/protocol/generated";
import samples from "../protocol/samples.json";
import { createCardHost } from "../support/card-host";
import { assistant, awaitedHost, flush, user } from "../support/awaited";
import { config } from "../support/client";

// One message text fails to render; every other one is drawn as usual.
const UNDRAWABLE = "cannot be drawn";
vi.mock("../../src/react/markdown", async (original) => {
  const real = await original<typeof import("../../src/react/markdown")>();
  const Markdown = real.default;
  return {
    ...real,
    default: (props: Parameters<typeof Markdown>[0]) => {
      if (props.text === UNDRAWABLE) throw new Error(UNDRAWABLE);
      return <Markdown {...props} />;
    },
  };
});
// The chat's parts load on demand: the first test waits for them.
vi.setConfig({ testTimeout: 30_000 });

const opened: WaypointClient[] = [];
const kept = new Map<string, () => void>();
beforeEach(() => kept.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const client of opened.splice(0)) client.dispose();
});

async function make(
  transport: Partial<ClientConfig["transport"]> = {},
  extra: Partial<ClientConfig> = {},
): Promise<WaypointClient> {
  const base = config();
  const client = createWaypointClient({
    ...base,
    accountId: `account-${Math.random()}`,
    attachments: { upload: async () => ({ id: "file" }) },
    ...extra,
    transport: {
      ...base.transport,
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [user("u1", "Hello"), assistant("a1", "Hi")],
      }),
      ...transport,
    },
  });
  opened.push(client);
  await client.ready;
  return client;
}
// Host buttons that keep the press they were last given, by their name.
function KeepingButton(props: ButtonProps) {
  const name =
    typeof props.children === "string" ? props.children : props.label;
  if (name && props.onPress) kept.set(name, props.onPress);
  return <defaults.button {...props} />;
}
const chat = (client: WaypointClient) => (
  <WaypointChat client={client} primitives={{ button: KeepingButton }} />
);
/** Lets chunks, reads and effects finish. */
const settle = () =>
  act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
const step = async (run: () => unknown) => {
  await act(async () => {
    await run();
  });
  await settle();
};
const button = (name: string) => {
  const found = [...document.querySelectorAll<HTMLElement>("button")].find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent)?.trim() ===
      name,
  );
  return found;
};
const shown = (name: string) =>
  vi.waitFor(
    () => {
      const found = button(name);
      if (!found) throw new Error(`no ${name} button`);
      return found;
    },
    { timeout: 20_000 },
  );
const press = async (name: string) => {
  const found = await shown(name);
  await step(() => fireEvent.click(found));
};
/** Shows A, and gives what replaces it. */
async function show(first: WaypointClient) {
  const view = render(chat(first));
  await settle();
  return (next: WaypointClient) => step(() => view.rerender(chat(next)));
}
function held<T>() {
  let end!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (end = resolve));
  return { promise, end };
}
const reloadLabel = "Reload conversation";
async function missingChat() {
  const missing = (id: string) =>
    Promise.reject(new ConversationReadError(id, 404));
  const read = vi.fn(missing);
  const client = await make({ read });
  return {
    client,
    read,
    hold() {
      const pending = held<void>();
      read.mockImplementationOnce(async (id) => {
        await pending.promise;
        return missing(id);
      });
      return pending.end;
    },
  };
}

function withoutVisit(client: WaypointClient): WaypointClient {
  const snapshot = () => ({
    ...client.getSnapshot(),
    pendingRestoration: undefined,
  });
  let visible = snapshot();
  client.subscribe(() => (visible = snapshot()));
  return { ...client, getSnapshot: () => visible };
}

it.each([
  ["conversation-b", "with visit"],
  ["conversation-a", "with visit"],
  ["conversation-b", "without visit"],
] as const)(
  "Reload belongs to the visit when switching to %s (%s)",
  async (destination, mode) => {
    const { client, read, hold } = await missingChat();
    await show(mode === "without visit" ? withoutVisit(client) : client);
    const priorPress = kept.get(reloadLabel)!;
    const endOld = hold();
    try {
      await press(reloadLabel);
      expect(button(reloadLabel)?.getAttribute("aria-busy")).toBe("true");
      await step(() => client.switchConversation(destination));
      expect(client.getSnapshot().conversationId).toBe(destination);
      const reload = await shown(reloadLabel);
      expect(reload.getAttribute("aria-busy")).toBeNull();
      expect(reload.getAttribute("aria-disabled")).toBeNull();
      read.mockClear();
      const endNew = hold();
      try {
        await press(reloadLabel);
        await press(reloadLabel);
        await step(priorPress);
        expect(read).toHaveBeenCalledOnce();
        if (mode === "without visit") {
          await step(() => client.switchConversation("conversation-a"));
          expect(button(reloadLabel)?.getAttribute("aria-busy")).toBe("true");
          read.mockClear();
          await press(reloadLabel);
          expect(read).not.toHaveBeenCalled();
        }
        await step(() => endOld());
        if (mode === "without visit") {
          expect(button(reloadLabel)?.getAttribute("aria-busy")).toBeNull();
          await step(() => client.switchConversation(destination));
        }
        expect(button(reloadLabel)?.getAttribute("aria-busy")).toBe("true");
      } finally {
        await step(() => endNew());
      }
      expect(button(reloadLabel)?.getAttribute("aria-busy")).toBeNull();
    } finally {
      await step(() => endOld());
    }
  },
);

it("ending Reload in B keeps A busy without a visit number", async () => {
  const { client, read, hold } = await missingChat();
  await show(withoutVisit(client));
  const endA = hold();
  try {
    await press(reloadLabel);
    await step(() => client.switchConversation("conversation-b"));
    const endB = hold();
    try {
      await press(reloadLabel);
      expect(button(reloadLabel)?.getAttribute("aria-busy")).toBe("true");
    } finally {
      await step(() => endB());
    }
    expect(button(reloadLabel)?.getAttribute("aria-busy")).toBeNull();
    await step(() => client.switchConversation("conversation-a"));
    read.mockClear();
    await press(reloadLabel);
    expect(read).not.toHaveBeenCalled();
    expect(button(reloadLabel)?.getAttribute("aria-busy")).toBe("true");
  } finally {
    await step(() => endA());
  }
  expect(button(reloadLabel)?.getAttribute("aria-busy")).toBeNull();
});

it("returning to the same client's visit keeps its Reload reserved", async () => {
  const { client, read, hold } = await missingChat();
  const other = await make();
  const replace = await show(client);
  const end = hold();
  try {
    read.mockClear();
    await press(reloadLabel);
    await replace(other);
    expect(button(reloadLabel)).toBeUndefined();
    await replace(client);
    expect(button(reloadLabel)?.getAttribute("aria-busy")).toBe("true");
    await press(reloadLabel);
    expect(read).toHaveBeenCalledOnce();
  } finally {
    await step(() => end());
  }
  expect(button(reloadLabel)?.getAttribute("aria-busy")).toBeNull();
});

const alerts = () =>
  [...document.querySelectorAll('[role="alert"]')]
    .map((element) => element.textContent)
    .join(" ");

const confirmLabel = (samples.PlanRecord as PlanRecord).confirmation!
  .actionLabel!;
function plan(client: WaypointClient, token: string) {
  const record = structuredClone(samples.PlanRecord) as PlanRecord;
  record.state = "awaiting-confirmation";
  record.confirmation!.expiresAt = "2999-01-01T00:00:00Z";
  record.confirmation!.token = token;
  record.confirmation!.items = [{ label: "Title", before: "x", after: "y" }];
  client.setPlan(record);
}

it("a confirmation under way for A leaves B's confirm button free", async () => {
  const [A, B] = [await make(), await make()];
  const confirmed: string[] = [];
  for (const [name, client] of [
    ["A", A],
    ["B", B],
  ] as const) {
    plan(client, "token");
    client.confirmPlan = () => {
      confirmed.push(name);
      return new Promise(() => {});
    };
  }
  const replace = await show(A);
  await press(confirmLabel);
  await replace(B);
  await press(confirmLabel);
  expect(confirmed).toEqual(["A", "B"]);
});

it("a plan that changed under A's press is not said to have changed for B", async () => {
  const [A, B] = [await make(), await make()];
  plan(A, "first");
  plan(B, "other");
  const replace = await show(A);
  await shown(confirmLabel);
  const confirm = kept.get(confirmLabel)!;
  // The press and the new record meet before the chat renders again.
  await step(() => {
    plan(A, "second");
    confirm();
  });
  const words = () => document.querySelector("[data-plan]")!.textContent;
  expect(words()).toContain("This plan changed.");
  await replace(B);
  await shown(confirmLabel);
  expect(words()).not.toContain("This plan changed.");
});

const flowDocument = {
  format: "1.0",
  id: "flow-a",
  title: "Rename",
  kind: "prompt",
  parameters: [
    { name: "title", type: "string", required: false, label: "Title" },
  ],
  tags: [],
  body: "x",
};
const withFlow = () =>
  make({}, {
    tabs: ["presets"],
    flowSource: {
      list: () => [{ id: "flow-a", title: "Rename" }],
      setFavourite: () => {},
      run: async () => ({ conversationId: "conversation-a" }),
      load: async () => flowDocument,
    },
  } as unknown as Partial<ClientConfig>);

it("a run that failed for A offers no Retry once B replaced A, nor after A returns", async () => {
  const [A, B] = [await withFlow(), await withFlow()];
  A.runFlow = () => Promise.reject(new Error("failed"));
  const replace = await show(A);
  await press("Rename");
  await press("Run");
  const offered = [!!button("Retry")];
  for (const next of [B, A]) {
    await replace(next);
    offered.push(!!button("Retry"));
  }
  expect(offered).toEqual([true, false, false]);
});

it("a run refused after B replaced A opens no drawer when A is shown again", async () => {
  const [A, B] = [await withFlow(), await withFlow()];
  let refuse!: (error: unknown) => void;
  A.runFlow = () => new Promise((_, reject) => (refuse = reject));
  const replace = await show(A);
  await press("Rename");
  await press("Run");
  await replace(B);
  await replace(A);
  await step(() => refuse({ id: "flow-changed" }));
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
});

const refused = { id: "card-answer", code: "refused" };
async function cardClients(
  first: Parameters<typeof createCardHost>[0],
  second: Parameters<typeof createCardHost>[0],
) {
  const A = createCardHost(first).client({ accountId: "one" });
  const B = createCardHost(second).client({ accountId: "two" });
  opened.push(A, B);
  await Promise.all([A.ready, B.ready]);
  return [A, B] as const;
}

it("B says its card answer was refused while A's same answer is still checked", async () => {
  const read = held<void>();
  const [A, B] = await cardClients(
    {
      refuse: () => ({ error: refused }),
      hold: (number) => (number > 1 ? read.promise : undefined),
    },
    { refuse: () => ({ error: refused }) },
  );
  const replace = await show(A);
  await press("Accept");
  await replace(B);
  await press("Accept");
  expect(alerts()).toContain("The site refused this request.");
});

it("A's late refusal does not change what B says about an answered card", async () => {
  const read = held<void>();
  const [A, B] = await cardClients(
    {
      refuse: () => ({ error: refused, answered: true }),
      hold: (number) => (number > 1 ? read.promise : undefined),
    },
    { refuse: () => ({ error: refused, answered: true }) },
  );
  const replace = await show(A);
  await press("Accept");
  await replace(B);
  await press("Decline");
  expect(alerts()).toContain("This question was already answered.");
  await step(() => read.end());
  // Any later render reads it again.
  await step(() => B.setDraft("next"));
  expect(alerts()).toContain("This question was already answered.");
});

// Behind a host's modal the transcript takes no focus when the pressed card
// goes, so focus stays on the body and A's press could still hand it on.
it("A's late card answer asks for no focus under B", async () => {
  const read = held<void>();
  const [A, B] = await cardClients(
    { hold: (number) => (number > 1 ? read.promise : undefined) },
    {},
  );
  const tree = (client: WaypointClient, inert: boolean) => (
    <div inert={inert}>{chat(client)}</div>
  );
  const view = render(tree(A, false));
  await settle();
  const accept = await shown("Accept");
  accept.focus();
  await step(() => fireEvent.click(accept));
  await step(() => view.rerender(tree(B, true)));
  expect(accept.isConnected).toBe(false);
  expect(document.activeElement).toBe(document.body);
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await step(() => read.end());
  expect(focus).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(document.body);
});

/** Every file read waits for its own end(), in the order they started. */
function holdReads() {
  const ends: (() => void)[] = [];
  class Held {
    onload: (() => void) | null = null;
    result = new ArrayBuffer(0);
    readAsArrayBuffer() {
      ends.push(() => this.onload?.());
    }
  }
  vi.stubGlobal("FileReader", Held);
  return ends;
}
const pick = (name: string) =>
  step(() =>
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["x"], name, { type: "text/plain" })] },
    }),
  );
const composerSays = () =>
  [...document.querySelectorAll(".wp-composer-status")]
    .map((element) => element.textContent)
    .join(" ");

it("a file still being read for A does not hold back B's Send", async () => {
  holdReads();
  const [A, B] = [await make(), await make()];
  const send = vi.fn(async () => true);
  B.send = send;
  const replace = await show(A);
  await pick("a.txt");
  expect(composerSays()).toContain("Reading a.txt");
  await replace(B);
  await step(() => B.setDraft("Hello"));
  await press("Send");
  expect(send).toHaveBeenCalledTimes(1);
});

/** A conversation that takes a form once `form` is set and it is read. */
async function turning(form = false) {
  const state = { form };
  const client = await make({
    negotiate: async () => ({
      protocol: "1.1",
      capabilities: ["form-fill"],
    }),
    read: async (id) => ({
      protocol: "1.1",
      id,
      title: "Chat",
      messages: [],
      ...(state.form && {
        mode: "form-fill" as const,
        subject: {
          key: "item",
          resource: "items",
          label: "Item",
          route: "/items",
          state: "pending" as const,
        },
      }),
    }),
  });
  return {
    client,
    becomeForm: () =>
      step(() => {
        state.form = true;
        return client.refresh();
      }),
  };
}
const REMOVED = "files were removed";

it("the end of A's file read leaves B's own read known to B", async () => {
  const ends = holdReads();
  const A = await turning();
  const B = await turning();
  const replace = await show(A.client);
  await pick("a.txt");
  await replace(B.client);
  await pick("b.txt");
  await step(() => ends[0]!());
  await B.becomeForm();
  expect(composerSays()).toContain(REMOVED);
});

it("the end of A's send does not clear what B's picker says", async () => {
  const [A, B] = [await make(), await make()];
  const sending = held<boolean>();
  A.send = () => sending.promise;
  await A.setDraft("Hello");
  const replace = await show(A);
  await press("Send");
  await replace(B);
  await pick("b.txt");
  expect(composerSays()).toContain("Added b.txt.");
  await step(() => sending.end(true));
  expect(composerSays()).toContain("Added b.txt.");
});

it("files A's form dropped are not said to be removed under B", async () => {
  const A = await turning();
  const B = await turning(true);
  const replace = await show(A.client);
  await pick("a.txt");
  await A.becomeForm();
  expect(composerSays()).toContain(REMOVED);
  await replace(B.client);
  expect(composerSays()).not.toContain(REMOVED);
});

const history: Message[] = [
  user("early", "First"),
  assistant("middle", "Second"),
  assistant("late", "Third"),
];
it("a page read for A's Page Up moves no focus under B", async () => {
  const older = held<void>();
  const A = await make({
    readPage: async (id, input): Promise<ConversationPage> => {
      if (input.cursor) await older.promise;
      return {
        conversation: {
          protocol: "1.0",
          id,
          title: "Chat",
          messages: input.cursor ? history.slice(0, 2) : history.slice(2),
        },
        snapshotId: "snapshot",
        outline: history.map((message) => ({
          id: message.id,
          role: message.role,
          text: message.content,
          revision: "1",
        })),
        olderCursor: input.cursor ? null : "older",
        heldClientMessageIds: [],
      };
    },
  });
  const B = await make({
    read: async (id) => ({
      protocol: "1.0",
      id,
      title: "Chat",
      messages: structuredClone(history),
    }),
  });
  const replace = await show(A);
  const row = (id: string) =>
    document.querySelector<HTMLElement>(`article[data-message-id="${id}"]`)!;
  act(() => row("late").focus());
  await step(() => fireEvent.keyDown(row("late"), { key: "PageUp" }));
  await replace(B);
  act(() => row("late").focus());
  await step(() => older.end());
  expect(document.activeElement).toBe(row("late"));
});

it("a reply that took A's placeholder is another row under B", async () => {
  const A = awaitedHost();
  const B = awaitedHost({ messages: [assistant("a1", "Hi")] });
  opened.push(A.client, B.client);
  await Promise.all([A.ready(), B.ready()]);
  const replace = await show(A.client);
  await step(() => A.send("Question"));
  const placeholder = document.querySelector("[data-reply-placeholder]");
  expect(placeholder).not.toBeNull();
  await step(async () => {
    A.frame({ type: "message.start", messageId: "a1", role: "assistant" });
    await flush(20);
  });
  const row = () => document.querySelector('article[data-message-id="a1"]');
  expect(row()).toBe(placeholder);
  await replace(B.client);
  expect(row()).not.toBeNull();
  expect(row()).not.toBe(placeholder);
});

it("A's message that could not be drawn raises no alert in B's first frame", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const saying = (content: string) =>
    make({
      read: async (id) => ({
        protocol: "1.0",
        id,
        title: "Chat",
        messages: [assistant("a1", content)],
      }),
    });
  const [A, B] = [await saying(UNDRAWABLE), await saying("Fine")];
  const failures = () =>
    document.querySelectorAll("[data-render-failure]").length;
  const first = new Map<WaypointClient, number>();
  function Frame({ client }: { client: WaypointClient }) {
    useLayoutEffect(() => {
      first.set(client, failures());
    }, [client]);
    return null;
  }
  const tree = (client: WaypointClient) => (
    <>
      {chat(client)}
      <Frame client={client} />
    </>
  );
  const view = render(tree(A));
  await settle();
  expect(failures()).toBe(1);
  await step(() => view.rerender(tree(B)));
  expect(first.get(B)).toBe(0);
});

it("behind a host's modal, B's reply row does not keep A's words", async () => {
  const A = awaitedHost();
  const B = awaitedHost();
  opened.push(A.client, B.client);
  await Promise.all([A.ready(), B.ready()]);
  const tree = (client: WaypointClient, inert = false) => (
    <div inert={inert}>{chat(client)}</div>
  );
  const view = render(tree(A.client, false));
  await settle();
  await step(() => A.send("Question"));
  const row = () =>
    document.querySelector('[data-part="replyRow"] [role="status"]')
      ?.textContent ?? "";
  expect(row()).not.toBe("");
  await step(() => view.rerender(tree(A.client, true)));
  await step(() => view.rerender(tree(B.client, true)));
  expect(row()).toBe("");
});
