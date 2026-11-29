// @vitest-environment jsdom
// The reply a send waits for is drawn in the transcript from the send on:
// a waiting placeholder at the end, which the reply takes when it starts,
// and the user's message marked Sent until a read holds its stored copy.
// Hosts answer with client-message-ids and echo the id unless a test says
// otherwise.
import { afterEach, expect, it } from "vitest";
import { StrictMode, useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  WaypointChat,
  type PartProps,
  type Slots,
} from "../../src/react/index";
import { english } from "../../src/react/i18n";
import en from "../../src/messages/en";
import type { Reply } from "../../src/protocol/generated";
import {
  assistant,
  awaitedHost,
  flush,
  user,
  type AwaitedHost,
  type HostOptions,
} from "../support/awaited";

const hosts: AwaitedHost[] = [];
afterEach(() => {
  cleanup();
  hosts.splice(0).forEach((h) => h.client.dispose());
});
function host(options: HostOptions = {}) {
  const h = awaitedHost(options);
  hosts.push(h);
  return h;
}
async function mount(
  h: AwaitedHost,
  extra: { slots?: Slots; parts?: object; strict?: boolean } = {},
) {
  await act(() => h.ready());
  const tree = (
    <WaypointChat
      client={h.client}
      slots={extra.slots}
      parts={extra.parts as never}
    />
  );
  render(extra.strict ? <StrictMode>{tree}</StrictMode> : tree);
  await act(() => flush(20));
  return h;
}
const chat = (options: HostOptions = {}, extra = {}) =>
  mount(host(options), extra);
const step = (run: () => unknown = () => {}) =>
  act(async () => {
    await run();
    await flush(20);
  });
// The feed's own articles, not those a message's blocks draw.
const feed = () =>
  [...document.querySelectorAll<HTMLElement>(".wp-transcript article")].filter(
    (article) => !article.parentElement?.closest("article"),
  );
const rowsOf = () =>
  feed().map((article) =>
    article.hasAttribute("data-reply-placeholder")
      ? "placeholder"
      : article.dataset.messageId
        ? `${article.dataset.role}:${article.dataset.messageId}`
        : `pending:${article
            .querySelector("[data-pending-status]")
            ?.getAttribute("data-pending-status")}`,
  );
const placeholder = () =>
  document.querySelector<HTMLElement>("article[data-reply-placeholder]");
const row = () =>
  document.querySelector<HTMLElement>(
    '[data-part="replyRow"] [role="status"]',
  )!;
const clientId = (h: AwaitedHost, index = 0) =>
  (
    h.log.sends.filter((reply) => reply.kind === "message")[index] as Extract<
      Reply,
      { kind: "message" }
    >
  ).clientMessageId;
const copyOf = (h: AwaitedHost, index = 0) =>
  h.host().messages.find((m) => m.clientMessageId === clientId(h, index))!.id;
const start = (h: AwaitedHost, messageId: string, role = "assistant") =>
  step(() => h.frame({ type: "message.start", messageId, role }));
const refresh = (h: AwaitedHost) => step(() => h.client.refresh());
const press = (element: Element, key: string) =>
  act(() => {
    fireEvent.keyDown(element, { key });
  });
const box = () => document.querySelector<HTMLElement>(".wp-transcript")!;

it("from the send, before it is acknowledged, the feed ends with a busy assistant article for the reply", async () => {
  const h = await chat();
  h.holdSends();
  await step(() => h.send("Question"));
  expect(rowsOf()).toEqual(["pending:sending", "placeholder"]);
  const waiting = placeholder()!;
  expect(waiting.getAttribute("data-role")).toBe("assistant");
  expect(waiting.getAttribute("aria-busy")).toBe("true");
  expect(waiting.getAttribute("aria-label")).toBe(
    english["chat.roleAssistant"],
  );
  expect(waiting.hasAttribute("data-message-id")).toBe(false);
  expect(waiting.querySelector("[data-writing]")?.textContent).toBe(
    english["reply.waiting"],
  );
  await step(() => h.releaseSend());
});

it("the user's message stays, marked Sent, while the send has returned and the read is in flight", async () => {
  const h = await chat();
  h.holdReads();
  await step(() => h.send("Question"));
  expect(rowsOf()).toEqual(["pending:sent", "placeholder"]);
  const sent = feed()[0]!;
  expect(sent.textContent).toContain("Question");
  expect(sent.querySelector("[data-pending-status]")!.textContent).toBe(
    english["chat.pendingSent"],
  );
  expect(sent.querySelector("button")).toBeNull();
  await step(() => h.releaseRead());
  expect(rowsOf()).toEqual([`user:${copyOf(h)}`, "placeholder"]);
});

it("message.start before the acknowledgement: exactly one assistant article from the send to the read, below the Sent message, and none with data-reply-placeholder after the start", async () => {
  const h = await chat({ store: false });
  h.holdSends();
  await step(() => h.send("Question"));
  await start(h, "a1");
  expect(rowsOf()).toEqual(["pending:sending", "assistant:a1"]);
  h.holdReads();
  await step(() => h.releaseSend());
  expect(rowsOf()).toEqual(["pending:sent", "assistant:a1"]);
  h.push(
    user("m-copy", "Question", clientId(h), 1000),
    assistant("a1", "Answer", "completed", 1001),
  );
  await step(() => h.releaseRead());
  await refresh(h);
  expect(rowsOf()).toEqual(["user:m-copy", "assistant:a1"]);
});

it("the same with the chat mounted in the gap after the reply started", async () => {
  const h = host({ store: false });
  await act(() => h.ready());
  h.holdReads();
  await act(() => h.send("Question"));
  h.frame({ type: "message.start", messageId: "a1", role: "assistant" });
  await mount(h);
  expect(rowsOf()).toEqual(["pending:sent", "assistant:a1"]);
  expect(placeholder()).toBeNull();
});

it("after the read stores the send and before message.start, the placeholder is still the last article", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  expect(rowsOf()).toEqual([`user:${copyOf(h)}`, "placeholder"]);
});

it("message.start turns the placeholder into the reply: same element, same place; aria-setsize does not change", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const waiting = placeholder()!;
  const size = waiting.getAttribute("aria-setsize");
  await start(h, "a1");
  const reply = feed().at(-1)!;
  expect(reply).toBe(waiting);
  expect(reply.dataset.messageId).toBe("a1");
  expect(reply.hasAttribute("data-reply-placeholder")).toBe(false);
  expect(reply.getAttribute("aria-setsize")).toBe(size);
});

it("a reply that first appears in a read that also stores its send takes the placeholder's element in one render, focus unchanged", async () => {
  const h = await chat({ store: false });
  await step(() => h.send("Question"));
  const waiting = placeholder()!;
  act(() => waiting.focus());
  h.push(
    user("m-copy", "Question", clientId(h), 1000),
    assistant("a1", "Answer", "completed", 1001),
  );
  await refresh(h);
  expect(rowsOf()).toEqual(["user:m-copy", "assistant:a1"]);
  expect(feed().at(-1)).toBe(waiting);
  expect(document.activeElement).toBe(waiting);
});

it("the read after message.start moves the reply to its stored position as the same element", async () => {
  const h = await chat({ store: false });
  await step(() => h.send("Question"));
  const waiting = placeholder()!;
  await start(h, "a1");
  expect(rowsOf()).toEqual(["pending:sent", "assistant:a1"]);
  h.push(
    user("m-copy", "Question", clientId(h), 1000),
    assistant("a1", "Answer", "completed", 1001),
  );
  await refresh(h);
  expect(rowsOf()).toEqual(["user:m-copy", "assistant:a1"]);
  expect(feed().at(-1)).toBe(waiting);
});

it("a read that fails after the reply started keeps the Sent message and the reply in place; the row shows the reply writing", async () => {
  const h = await chat({ store: false });
  await step(() => h.send("Question"));
  await start(h, "a1");
  h.read.mockImplementationOnce(async () => {
    throw new Error("down");
  });
  await refresh(h);
  expect(rowsOf()).toEqual(["pending:sent", "assistant:a1"]);
  expect(row().getAttribute("data-reply-state")).toBe("writing");
});

it("two sends, the second made before the first reply starts: one placeholder, at the end; at message.start the first reply takes it, below the second send's message; the read moves the reply above the second send as the same element, and a new placeholder is drawn at the end for the second send", async () => {
  const h = await chat({ store: false });
  await step(() => h.send("First"));
  await step(() => h.send("Second"));
  expect(rowsOf()).toEqual(["pending:sent", "pending:sent", "placeholder"]);
  const waiting = placeholder()!;
  await start(h, "a1");
  expect(rowsOf()).toEqual(["pending:sent", "pending:sent", "assistant:a1"]);
  expect(feed().at(-1)).toBe(waiting);
  h.push(
    user("m-1", "First", clientId(h, 0), 1000),
    assistant("a1", "For the first", "completed", 1001),
    user("m-2", "Second", clientId(h, 1), 1002),
  );
  await refresh(h);
  expect(rowsOf()).toEqual([
    "user:m-1",
    "assistant:a1",
    "user:m-2",
    "placeholder",
  ]);
  expect(feed()[1]).toBe(waiting);
  expect(placeholder()).not.toBe(waiting);
});

it("a card answer while a send waits: before the card's reply starts, the waiting send's Sent message is drawn above the placeholder; then one pending item at the end, never a placeholder beside a streaming reply", async () => {
  const h = await chat({
    store: false,
    messages: [
      user("u0", "Earlier", "earlier-0", 0),
      assistant("a0", "Pick one", "completed", 1),
    ],
  });
  await step(() => h.send("Question"));
  await step(() =>
    h.client.reply({
      kind: "action",
      clientReplyId: "card-1",
      blockId: "choice",
      actionId: "accept",
    }),
  );
  expect(rowsOf()).toEqual([
    "user:u0",
    "assistant:a0",
    "pending:sent",
    "placeholder",
  ]);
  await start(h, "a-card");
  expect(rowsOf()).toEqual([
    "user:u0",
    "assistant:a0",
    "pending:sent",
    "assistant:a-card",
  ]);
  expect(placeholder()).toBeNull();
});

it("a card answer's reply that a read holds as writing, in the card's earlier turn, while a send waits: still the one pending item at the end, no placeholder beside it; it moves to its stored position at the read that holds it ended", async () => {
  const h = await chat({
    store: false,
    messages: [
      user("u0", "Earlier", "earlier-0", 0),
      assistant("a0", "Pick one", "completed", 1),
    ],
  });
  await step(() => h.send("Question"));
  await start(h, "a-card");
  const reply = feed().at(-1)!;
  h.push(assistant("a-card", "Accepted", "writing", 2));
  await refresh(h);
  expect(rowsOf()).toEqual([
    "user:u0",
    "assistant:a0",
    "pending:sent",
    "assistant:a-card",
  ]);
  h.set({
    messages: [
      user("u0", "Earlier", "earlier-0", 0),
      assistant("a0", "Pick one", "completed", 1),
      assistant("a-card", "Accepted", "completed", 2),
    ],
  });
  await refresh(h);
  expect(rowsOf()).toEqual([
    "user:u0",
    "assistant:a0",
    "assistant:a-card",
    "pending:sent",
    "placeholder",
  ]);
  expect(feed()[2]).toBe(reply);
});

it("a reply that ends before its read: the placeholder is drawn before the reply starts and the reply takes it; no placeholder below it until the read", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const waiting = placeholder()!;
  h.holdReads();
  await start(h, "a1");
  h.push(assistant("a1", "Done", "completed", 2000));
  await step(() => {
    h.frame({ type: "text.delta", messageId: "a1", text: "Done" });
    h.frame({ type: "message.end", messageId: "a1" });
  });
  expect(rowsOf()).toEqual([`user:${copyOf(h)}`, "assistant:a1"]);
  expect(feed().at(-1)).toBe(waiting);
  await step(() => h.releaseRead());
  expect(rowsOf()).toEqual([`user:${copyOf(h)}`, "assistant:a1"]);
  expect(placeholder()).toBeNull();
});

it("reopening a conversation whose last message is the user's, with no reply announced, shows no placeholder", async () => {
  await chat({ messages: [user("u0", "Hello", "earlier-0", 0)] });
  expect(rowsOf()).toEqual(["user:u0"]);
  expect(placeholder()).toBeNull();
});

it("withdrawing a failed send shows no placeholder", async () => {
  const h = await chat();
  h.script(() => ({ code: "refused", id: "send-refused" }));
  await step(() => h.send("Question"));
  expect(placeholder()).toBeNull();
  await step(() => h.client.withdraw(h.snapshot().pending[0]!.id));
  expect(placeholder()).toBeNull();
});

it("resending after a failed reply: in the gap the row is waiting; the old failure and its actions are gone", async () => {
  const h = host({
    messages: [
      user("u0", "Earlier", "earlier-0", 0),
      assistant("a0", "Broken", "failed", 1),
    ],
  });
  h.set({ replyFailure: { id: "failure-0", forMessageId: "a0" } });
  await mount(h);
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  h.holdReads();
  await step(() => h.send("Again"));
  expect(row().getAttribute("data-reply-state")).toBe("writing");
  expect(rowsOf().at(-1)).toBe("placeholder");
  expect(
    document.querySelector('[data-part="replyRow"] [data-reply-controls]'),
  ).toBeNull();
  await step(() => h.releaseRead());
});

it("a bubble slot is given { pending } with status sending, then sent, then the stored { message }", async () => {
  const seen: string[] = [];
  const h = await chat(
    { store: false },
    {
      slots: {
        bubble: (props: PartProps<"bubble">) => {
          const data = props.data;
          if (data && "pending" in data)
            seen.push(`pending:${data.pending.status}`);
          else if (data && "message" in data && data.message.role === "user")
            seen.push(`message:${data.message.id}`);
          return <>{props.children}</>;
        },
      },
    },
  );
  h.holdSends();
  await step(() => h.send("Question"));
  await step(() => h.releaseSend());
  h.push(user("m-copy", "Question", clientId(h), 1000));
  await refresh(h);
  expect([...new Set(seen)]).toEqual([
    "pending:sending",
    "pending:sent",
    "message:m-copy",
  ]);
});

it("a bubble slot is given { reply } and then { message } in the same instance; its local state survives", async () => {
  const shapes: string[] = [];
  let mounts = 0;
  function Bubble(props: PartProps<"bubble">): ReactNode {
    const [id] = useState(() => ++mounts);
    const data = props.data;
    if (data && "reply" in data) shapes.push(`reply:${id}`);
    else if (data && "message" in data && data.message.role === "assistant")
      shapes.push(`message:${id}`);
    return <>{props.children}</>;
  }
  const h = await chat({}, { parts: { bubble: Bubble } });
  await step(() => h.send("Question"));
  await start(h, "a1");
  const replies = shapes.filter((shape) => shape.startsWith("reply"));
  const messages = shapes.filter((shape) => shape.startsWith("message"));
  expect(replies.length).toBeGreaterThan(0);
  expect(messages.length).toBeGreaterThan(0);
  expect(
    new Set([...replies, ...messages].map((s) => s.split(":")[1])),
  ).toEqual(new Set([replies[0]!.split(":")[1]]));
});

it("the indicator element survives message.start", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const indicator = placeholder()!.querySelector("[data-writing]")!;
  await start(h, "a1");
  const reply = document.querySelector('[data-message-id="a1"]')!;
  expect(reply.querySelector("[data-writing]")).toBe(indicator);
  expect(indicator.textContent).toBe(english["reply.writing"]);
});

it("a host announcement while a send waits shows replyLabel, else reply.expected, in the placeholder; the host-busy words are screen-reader only", async () => {
  for (const label of ["Checking the order", undefined]) {
    const h = await chat();
    await step(() => h.send("Question"));
    h.set({
      replyStatus: "expected",
      replyExpectedId: "episode-1",
      ...(label && { replyLabel: label }),
    });
    await refresh(h);
    expect(placeholder()!.querySelector("[data-writing]")!.textContent).toBe(
      label ?? english["reply.expected"],
    );
    await waitFor(() =>
      expect(document.querySelector("[data-host-busy]")).not.toBeNull(),
    );
    expect(
      document
        .querySelector("[data-host-busy]")!
        .classList.contains("wp-sr-only"),
    ).toBe(true);
    cleanup();
  }
});

it("a host announcement with no waiting send shows nothing in the feed; the host-busy words stay visible in the row", async () => {
  const h = host({ messages: [user("u0", "Hello", "earlier-0", 0)] });
  h.set({
    replyStatus: "expected",
    replyExpectedId: "episode-1",
    replyLabel: "Checking",
  });
  await mount(h);
  expect(rowsOf()).toEqual(["user:u0"]);
  await waitFor(() =>
    expect(document.querySelector("[data-host-busy]")).not.toBeNull(),
  );
  const busy = document.querySelector("[data-host-busy]")!;
  expect(busy.classList.contains("wp-sr-only")).toBe(false);
  expect(busy.querySelector(".wp-sr-only")).toBeNull();
});

it("a writingIndicator slot on an announced reply is given replyLabel", async () => {
  const given: PartProps<"writingIndicator">["data"][] = [];
  const h = await chat(
    {},
    {
      slots: {
        writingIndicator: (props: PartProps<"writingIndicator">) => {
          given.push(props.data);
          return <>{props.children}</>;
        },
      },
    },
  );
  await step(() => h.send("Question"));
  h.set({
    replyStatus: "expected",
    replyExpectedId: "episode-1",
    replyLabel: "Checking",
  });
  await refresh(h);
  expect(given.at(-1)).toEqual({
    phase: "expected",
    overdue: false,
    label: "Checking",
  });
});

it("expected-overdue with a label: the bubble shows the label once, the row shows only the overdue words, and the live text is the full sentence once", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  h.set({
    replyStatus: "expected",
    replyExpectedId: "episode-1",
    replyLabel: "Checking",
    replyOverdueAt: 0,
    replyOverdueFor: "episode-1",
  });
  await refresh(h);
  expect(row().getAttribute("data-reply-state")).toBe("expected-overdue");
  expect(placeholder()!.querySelector("[data-writing]")!.textContent).toBe(
    "Checking",
  );
  await waitFor(() =>
    expect(document.querySelector("[data-host-busy]")).not.toBeNull(),
  );
  const busy = document.querySelector("[data-host-busy]")!;
  expect(busy.classList.contains("wp-sr-only")).toBe(false);
  expect(busy.querySelector(".wp-sr-only")!.textContent).toBe("Checking");
  expect(busy.textContent).toBe(
    `Checking ${english["reply.expected-overdue"]}`,
  );
});

it("overdue: the placeholder stays, given overdue true; the row shows the overdue words and actions", async () => {
  const given: PartProps<"writingIndicator">["data"][] = [];
  const h = await chat(
    { store: false },
    {
      slots: {
        writingIndicator: (props: PartProps<"writingIndicator">) => {
          given.push(props.data);
          return <>{props.children}</>;
        },
      },
    },
  );
  await step(() => h.send("Question"));
  await step(() => h.manual.advance(15000));
  expect(placeholder()).not.toBeNull();
  expect(given.at(-1)).toEqual({ phase: "waiting", overdue: true });
  expect(row().getAttribute("data-reply-state")).toBe("overdue");
  expect(row().querySelector("p")!.classList.contains("wp-sr-only")).toBe(
    false,
  );
  await waitFor(() =>
    expect(
      document.querySelectorAll(
        '[data-part="replyRow"] [data-reply-controls] button',
      ).length,
    ).toBeGreaterThan(0),
  );
});

it("a reply that fails before it starts: the placeholder is drawn before the failure arrives, then the failure removes it; the row says it failed", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  expect(placeholder()).not.toBeNull();
  h.set({
    replyStatus: "failed",
    replyFailure: { id: "failure-1", forMessageId: copyOf(h) },
  });
  await refresh(h);
  expect(placeholder()).toBeNull();
  expect(row().getAttribute("data-reply-state")).toBe("failed");
});

it("an announced placeholder is described by the host-busy words, which carry the host's label", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  h.set({
    replyStatus: "expected",
    replyExpectedId: "episode-1",
    replyLabel: "Checking the order",
  });
  await refresh(h);
  await waitFor(() =>
    expect(document.querySelector("[data-host-busy]")).not.toBeNull(),
  );
  const described = document.getElementById(
    placeholder()!.getAttribute("aria-describedby") ?? "",
  );
  expect(described).toBe(document.querySelector("[data-host-busy]"));
  expect(described!.textContent).toContain("Checking the order");
});

it("the placeholder is described by the row's words, so a user who reaches it later hears its state; the reply that takes it is not", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const waiting = placeholder()!;
  const described = () =>
    document.getElementById(waiting.getAttribute("aria-describedby") ?? "");
  expect(described()?.textContent).toBe(english["reply.waiting"]);
  expect(described()?.closest('[data-part="replyRow"]')).not.toBeNull();
  await start(h, "a1");
  expect(waiting.dataset.messageId).toBe("a1");
  expect(waiting.hasAttribute("aria-describedby")).toBe(false);
});

it("while the placeholder shows, the row says Waiting once, to assistive technology only", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  expect(placeholder()).not.toBeNull();
  const words = row().querySelector("p")!;
  expect(words.textContent).toBe(english["reply.waiting"]);
  expect(words.classList.contains("wp-sr-only")).toBe(true);
  expect(
    placeholder()!.querySelector("[data-writing]")!.getAttribute("aria-hidden"),
  ).toBe("true");
});

it("the first send in an empty conversation makes a feed; the empty state is gone", async () => {
  const h = await chat();
  expect(document.body.textContent).toContain(english["chat.empty"]);
  h.holdSends();
  await step(() => h.send("Question"));
  expect(document.querySelector('[role="feed"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain(english["chat.empty"]);
  await step(() => h.releaseSend());
});

it("under StrictMode, a failed first send and a second send show one placeholder, at the end", async () => {
  const h = await chat({}, { strict: true });
  h.script(() => ({ code: "retryable", id: "send-failed" }));
  await step(() => h.send("First"));
  await step(() => h.send("Second"));
  expect(
    document.querySelectorAll("article[data-reply-placeholder]"),
  ).toHaveLength(1);
  expect(rowsOf().at(-1)).toBe("placeholder");
  expect(rowsOf()).toContain("pending:failed");
});

it("non-echoing host (no client-message-ids): the send behaves as on base: the pending article with data-pending-status sending until the acknowledgement, then no article for it until the read holds the message; no article with data-reply-placeholder at any point; the reply row's status text is \"Waiting for a reply\" (reply.waiting) with replyPresentation waiting; a streamed reply is drawn before a pending row; editMessage, regenerate and a client.reply message during the send are sent at once; a user message.start is drawn at once and asks for no read (the transport's read count is unchanged until its message.end); after the reply fails with no recovery, Retry with a versions port regenerates the last reply; while the send's own wait is overdue (the tail is its user message), Retry keeps waiting and refreshes; awaitedReplies, unreadReplies and replying are absent", async () => {
  const h = await chat({
    capability: false,
    echo: false,
    messages: [
      user("u0", "Earlier", undefined, 0),
      assistant("a0", "Earlier answer", "completed", 1),
    ],
  });
  let placeholders = 0;
  const watch = new MutationObserver(() => {
    if (placeholder()) placeholders++;
  });
  watch.observe(document.body, { subtree: true, childList: true });
  // Loads the action code first.
  await step(() => h.client.editMessage("u0", "Loaded"));
  h.log.edits.length = 0;
  h.holdSends();
  await step(() => h.send("Question"));
  expect(rowsOf()).toEqual(["user:u0", "assistant:a0", "pending:sending"]);
  expect(row().querySelector("p")!.textContent).toBe(english["reply.waiting"]);
  expect(h.snapshot().replyPresentation).toBe("waiting");
  await start(h, "a1");
  expect(rowsOf()).toEqual([
    "user:u0",
    "assistant:a0",
    "assistant:a1",
    "pending:sending",
  ]);
  const sends = h.log.sends.length;
  await step(() => {
    void h.client.editMessage("u0", "Changed");
    void h.client.regenerate("a0");
    void h.client.reply({
      kind: "message",
      clientReplyId: "own-1",
      clientMessageId: "own-1",
      content: "Through reply",
    });
  });
  await waitFor(() => {
    expect(h.log.edits).toHaveLength(1);
    expect(h.log.regenerates).toHaveLength(1);
    expect(h.log.sends).toHaveLength(sends + 1);
  });
  const reads = h.log.reads;
  await start(h, "u-other", "user");
  expect(rowsOf()).toContain("user:u-other");
  expect(h.log.reads).toBe(reads);
  h.holdReads();
  await step(() => h.releaseSend(0));
  expect(rowsOf()).not.toContain("pending:sent");
  expect(rowsOf().filter((r) => r === "pending:sending")).toHaveLength(0);
  await step(() => h.releaseRead());
  expect(placeholders).toBe(0);
  expect(h.snapshot().awaitedReplies).toBeUndefined();
  expect(h.snapshot().unreadReplies).toBeUndefined();
  expect(h.snapshot().replying).toBeUndefined();
  watch.disconnect();

  // A failed reply with no recovery: Retry regenerates the last reply.
  const f = await chat({
    capability: false,
    echo: false,
    messages: [
      user("u0", "Earlier", undefined, 0),
      assistant("a0", "Broken", "failed", 1),
    ],
  });
  f.set({ replyStatus: "failed" });
  await refresh(f);
  await step(() => f.client.retryReply());
  await waitFor(() => expect(f.log.regenerates).toHaveLength(1));

  // The send's own wait overdue: Retry keeps waiting and refreshes.
  const o = await chat({ capability: false, echo: false, store: false });
  await step(() => o.send("Question"));
  o.push(user("m-copy", "Question", undefined, 1000));
  await refresh(o);
  await step(() => o.manual.advance(15000));
  expect(o.snapshot().replyState).toBe("overdue");
  const before = o.log.reads;
  await step(() => o.client.retryReply());
  expect(o.snapshot().replyState).toBe("writing");
  expect(o.log.reads).toBeGreaterThan(before);
  expect(o.log.regenerates).toEqual([]);
});

it("a notice start and another device's user start while the placeholder is drawn and focused leave the placeholder element at the end, focused; the notice and the user message are drawn where the base draws them; the assistant start after them takes the placeholder's element", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const waiting = placeholder()!;
  act(() => waiting.focus());
  await start(h, "n1", "notice");
  await start(h, "u-other", "user");
  const before = [`user:${copyOf(h)}`, "notice:n1", "user:u-other"];
  expect(rowsOf()).toEqual([...before, "placeholder"]);
  expect(feed().at(-1)).toBe(waiting);
  expect(document.activeElement).toBe(waiting);
  await start(h, "a1");
  expect(rowsOf()).toEqual([...before, "assistant:a1"]);
  expect(feed().at(-1)).toBe(waiting);
  expect(document.activeElement).toBe(waiting);
});

it("loading older messages while a reply is awaited leaves the placeholder at the end", async () => {
  const h = await chat({
    paged: true,
    older: [
      user("o1", "Earlier", "older-1", 0),
      assistant("o2", "Earlier reply", "completed", 1),
    ],
  });
  await step(() => h.send("Question"));
  expect(rowsOf()).toEqual([`user:${copyOf(h)}`, "placeholder"]);
  await step(() => h.client.loadOlder());
  expect(rowsOf()).toEqual([
    "user:o1",
    "assistant:o2",
    `user:${copyOf(h)}`,
    "placeholder",
  ]);
});

it("Retry on a send whose reply failed before it started, with a host that stops reporting the failure in the follow-up read: a new placeholder is drawn at the end, the resent reply takes it, and the failure and its actions do not come back", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  h.set({
    replyStatus: "failed",
    replyFailure: {
      id: "failure-1",
      forMessageId: copy,
      recovery: { kind: "resend", messageId: copy },
    },
  });
  await refresh(h);
  expect(placeholder()).toBeNull();
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  h.set({ replyStatus: undefined, replyFailure: undefined });
  await step(() => h.client.retryReply());
  expect(h.log.recovers).toHaveLength(1);
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "placeholder"]);
  const waiting = placeholder()!;
  await start(h, "a1");
  expect(feed().at(-1)).toBe(waiting);
  expect(row().getAttribute("data-reply-state")).toBe("writing");
  h.push(assistant("a1", "Answer", "completed", 2000));
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(feed().at(-1)).toBe(waiting);
  expect(row().getAttribute("data-reply-state")).toBe("none");
  expect(
    document.querySelector('[data-part="replyRow"] [data-reply-controls]'),
  ).toBeNull();
});

it("Page Down from the last message reaches the placeholder; Page Up from it reaches the row before it", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const last = feed().at(-2)!;
  const waiting = placeholder()!;
  act(() => last.focus());
  await press(last, "PageDown");
  expect(document.activeElement).toBe(waiting);
  // Nothing follows it.
  await press(waiting, "PageDown");
  expect(document.activeElement).toBe(waiting);
  await press(waiting, "PageUp");
  await waitFor(() => expect(document.activeElement).toBe(last));
});

it("Page Down from a Sent message reaches the placeholder after it", async () => {
  const h = await chat();
  h.holdReads();
  await step(() => h.send("Question"));
  const [sent, waiting] = feed();
  act(() => sent!.focus());
  await press(sent!, "PageDown");
  expect(document.activeElement).toBe(waiting);
  await press(waiting!, "PageUp");
  expect(document.activeElement).toBe(sent);
  await step(() => h.releaseRead());
});

it("focus on the placeholder survives the acknowledgement and message.start", async () => {
  const h = await chat();
  h.holdSends();
  await step(() => h.send("Question"));
  const waiting = placeholder()!;
  act(() => waiting.focus());
  await step(() => h.releaseSend());
  expect(document.activeElement).toBe(waiting);
  await start(h, "a1");
  expect(feed().at(-1)).toBe(waiting);
  expect(document.activeElement).toBe(waiting);
});

it("focus on a placeholder that goes without a message taking it moves to the transcript box", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  act(() => placeholder()!.focus());
  h.set({
    replyStatus: "failed",
    replyFailure: { id: "failure-1", forMessageId: copyOf(h) },
  });
  await refresh(h);
  expect(placeholder()).toBeNull();
  expect(document.activeElement).toBe(box());
});

it("focus on a message that took the placeholder, then left the feed, moves to the message nearest it", async () => {
  const h = await chat({ messages: [user("u0", "Hello", "earlier-0", 0)] });
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  const waiting = placeholder()!;
  act(() => waiting.focus());
  await start(h, "a1");
  expect(document.activeElement).toBe(waiting);
  // A read issued after the start that drops the reply.
  await refresh(h);
  expect(rowsOf()).not.toContain("assistant:a1");
  expect(document.activeElement).toBe(
    document.querySelector(`[data-message-id="${copy}"]`),
  );
});

it("focus on a Sent message that a streamed copy takes the place of moves to that copy", async () => {
  const h = await chat({ store: false });
  h.holdReads();
  await step(() => h.send("Question"));
  const sent = feed()[0]!;
  act(() => sent.focus());
  await step(() =>
    h.frame({
      type: "message.start",
      messageId: "m-streamed",
      role: "user",
      clientMessageId: clientId(h),
    }),
  );
  expect(rowsOf()).toEqual(["user:m-streamed", "placeholder"]);
  expect(document.activeElement).toBe(
    document.querySelector('[data-message-id="m-streamed"]'),
  );
  await step(() => h.releaseRead());
});

it("focus on a Sent message whose stored copy a read brings moves to that copy", async () => {
  const h = await chat({ store: false });
  await step(() => h.send("Question"));
  const sent = feed()[0]!;
  expect(sent.querySelector("[data-pending-status]")!.textContent).toBe(
    english["chat.pendingSent"],
  );
  act(() => sent.focus());
  h.storeUser(h.log.sends[0] as Extract<Reply, { kind: "message" }>);
  await refresh(h);
  const copy = copyOf(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "placeholder"]);
  expect(document.activeElement).toBe(
    document.querySelector(`[data-message-id="${copy}"]`),
  );
});

it("client-message-ids is offered in every negotiation; an entry exists only when the host answered with it; a renegotiation that drops it during a send clears awaitedReplies and unreadReplies, makes replying absent, sends an edit that was waiting behind the send at once, and moves focus from the placeholder to the box; one that adds it starts entries at the next send; a host that echoes the id in reads but does not negotiate the capability gets no entry", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  act(() => placeholder()!.focus());
  await act(() => h.renegotiate(["reply-stop"]));
  await step();
  expect(placeholder()).toBeNull();
  expect(document.activeElement).toBe(box());
  expect(h.snapshot().awaitedReplies).toBeUndefined();
});

// The drawing halves of the core tests of the same titles.
const refused = { code: "retryable", id: "send-refused" };
const startUser = (
  h: AwaitedHost,
  messageId: string,
  clientMessageId?: string,
) =>
  step(() =>
    h.frame({
      type: "message.start",
      messageId,
      role: "user",
      ...(clientMessageId && { clientMessageId }),
    }),
  );
const failedRow = async (h: AwaitedHost, content = "Question") => {
  h.script(() => refused);
  await step(() => h.send(content));
  const row = h.snapshot().pending.at(-1)!;
  expect(row.failure?.code).toBe("retryable");
  return row.id;
};
const buttons = (element: Element | null | undefined) =>
  [...(element?.querySelectorAll("button") ?? [])].map(
    (button) => button.textContent,
  );
const failedButtons = [
  english["chat.retry"],
  english["chat.withdraw"],
  english["chat.dismiss"],
];
const feedButtons = () => feed().flatMap((article) => buttons(article));
const controls = () =>
  buttons(
    document.querySelector('[data-part="replyRow"] [data-reply-controls]'),
  );
const article = (id: string) =>
  document.querySelector<HTMLElement>(`article[data-message-id="${id}"]`);
const userArticles = () =>
  feed().filter((element) => element.dataset.role === "user");

it("a host that answers with client-message-ids but stores the copy without the id: the entry stays sent, its Sent message is drawn beside the stored copy, no reply is counted for it, and the row goes overdue with Keep waiting and Retry", async () => {
  const h = await chat({ echo: false });
  await step(() => h.send("Question"));
  const copy = h.host().messages[0]!.id;
  expect(rowsOf()).toEqual([`user:${copy}`, "pending:sent", "placeholder"]);
  h.push(assistant("a1", "Answer", "completed"));
  await refresh(h);
  expect(rowsOf()).toEqual([
    `user:${copy}`,
    "assistant:a1",
    "pending:sent",
    "placeholder",
  ]);
  await step(() => h.manual.advance(15000));
  expect(row().getAttribute("data-reply-state")).toBe("overdue");
  await waitFor(() =>
    expect(controls()).toEqual([
      en["chat.reply.keepWaiting"],
      english["chat.retry"],
    ]),
  );
});

it("the start carrying the entry's id before the send's response: the message is drawn keyed message:<messageId>; the Sending article goes; the response changes nothing in the feed", async () => {
  const h = await chat({ store: false });
  h.holdSends();
  await step(() => h.send("Question"));
  expect(rowsOf()).toEqual(["pending:sending", "placeholder"]);
  await startUser(h, "m-copy", h.snapshot().awaitedReplies![0]!.id);
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  const message = article("m-copy");
  h.holdReads();
  await step(() => h.releaseSend());
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  expect(article("m-copy")).toBe(message);
  await step(() => h.releaseRead());
});

it("the start after the send threw a scripted problem whose code is not `in-doubt`, for example `retryable` (a definite refusal, so a Withdraw also commits; the buttons are the ones the base draws for this failed row (Retry, Withdraw and Dismiss; no attachments)): the failed row is replaced by the message, and none of its three buttons is offered for it; a read that drops the message draws the failed row again with all three", async () => {
  const h = await chat({ store: false });
  const id = await failedRow(h);
  expect(rowsOf()).toEqual(["pending:failed"]);
  expect(feedButtons()).toEqual(failedButtons);
  await startUser(h, "m-copy", id);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  for (const label of failedButtons) expect(feedButtons()).not.toContain(label);
  await refresh(h);
  expect(rowsOf()).toEqual(["pending:failed"]);
  expect(feedButtons()).toEqual(failedButtons);
});

it('Withdraw racing the start, after send A threw a scripted problem whose code is not `in-doubt`, for example `retryable` (a definite refusal, so the Withdraw commits): a start before the Withdraw commits replaces the row (the commit still restores it, as at the base); a start after the commit matches nothing and is drawn as at the base beside the restored item; in an in-doubt run (a network error), the Withdraw reports `{ code: "refused", id: "sending" }`, no restored item appears, and the row stays hidden behind the streamed message while the item exists', async () => {
  const h = await chat({ store: false });
  const id = await failedRow(h);
  let withdrawn!: Promise<unknown>;
  await step(() => {
    withdrawn = h.client.withdraw(id);
  });
  await startUser(h, "m-copy", id);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  await step(() => withdrawn);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  cleanup();

  const g = await chat({ store: false });
  const other = await failedRow(g);
  await step(() => g.client.withdraw(other));
  expect(rowsOf()).toEqual([]);
  await startUser(g, "m-copy", other);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  cleanup();

  const d = await chat({ store: false });
  d.holdSends();
  await step(() => d.send("Question"));
  await step(() => d.failSend(new Error("network")));
  const doubt = d.snapshot().pending[0]!;
  expect(doubt.failure?.code).toBe("in-doubt");
  await startUser(d, "m-copy", doubt.id);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  await step(() => d.client.withdraw(doubt.id));
  // The row stays hidden behind the streamed message.
  expect(rowsOf()).toEqual(["user:m-copy"]);
});

it("the capability dropped after the replacement: the message stays; a failed row is drawn again as at the base; the transport's read count equals the base's", async () => {
  const drawn: string[][] = [];
  for (const capability of [true, false]) {
    const h = await chat({ store: false, capability });
    const id = await failedRow(h);
    await startUser(h, "m-copy", id);
    // Replaced first: the streamed copy stands for the failed row.
    if (capability) expect(rowsOf()).not.toContain("pending:failed");
    await act(() => h.renegotiate(["reply-stop"]));
    await step();
    drawn.push(rowsOf());
    expect(feedButtons()).toEqual(failedButtons);
    cleanup();
  }
  expect(drawn[0]).toEqual(drawn[1]);
  expect(drawn[0]).toContain("pending:failed");
});

it("the read that later holds the copy by id: one message, the same element, keyed message:<messageId>; the entry is stored and the row settled by that read; the message never carries the clientMessageId before that read", async () => {
  const h = await chat({ store: false });
  h.holdSends();
  await step(() => h.send("Question"));
  const id = h.snapshot().awaitedReplies![0]!.id;
  await startUser(h, "m-copy", id);
  const message = article("m-copy");
  h.push(user("m-copy", "Question", id, 1000));
  await step(() => h.releaseSend());
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  expect(article("m-copy")).toBe(message);
});

it("a start whose clientMessageId matches no entry or row: send A is refused with a scripted problem whose code is not `in-doubt`, for example `retryable` (its failed row; a definite refusal, so a Withdraw also commits; the buttons are the ones the base draws for this failed row (Retry, Withdraw and Dismiss; no attachments)), send B is accepted and its read lands without its copy (B sent), then a user start carrying a third id: the start is drawn as at the base, and B's Sent message and A's failed row stay drawn with Retry, Withdraw and Dismiss beside it, neither carrying streamedAs", async () => {
  const h = await chat({ store: false });
  await failedRow(h, "A");
  await step(() => h.send("B"));
  await startUser(h, "m-other", "third-id");
  expect(rowsOf()).toEqual([
    "user:m-other",
    "pending:failed",
    "pending:sent",
    "placeholder",
  ]);
  expect(buttons(feed()[1])).toEqual(failedButtons);
  expect(feed()[2]!.textContent).toContain("B");
});

it("sends A then B; B's start arrives and A's is missed: B's message is drawn after A's Sent message, in send order, until a read holds them", async () => {
  const h = await chat({ store: false });
  await step(() => h.send("A"));
  await step(() => h.send("B"));
  const b = h.snapshot().awaitedReplies![1]!.id;
  await startUser(h, "m-b", b);
  expect(rowsOf()).toEqual(["pending:sent", "user:m-b", "placeholder"]);
  expect(feed()[0]!.textContent).toContain("A");
});

it("a sent entry whose start carries its id: awaitedReplies' entry carries streamedAs with the message id; a read that drops the message clears it and draws the Sent message again; in another run, the read that holds the copy by id clears it, stores the entry, and the message is drawn once, in part 1, as the same element; in a third run, a read issued before the start and adopted after it, without the copy, leaves streamedAs set: exactly one user message is drawn and the Sent message is not; on a paged host, a read issued before the start and adopted after it, whose outline holds the message with a later stored message after it and whose latest body page does not hold the message: the read is adopted (the later message is drawn), streamedAs stays, and exactly one user message is drawn for the send", async () => {
  const sent = async (options: HostOptions = {}) => {
    const h = await chat({ store: false, ...options });
    await step(() => h.send("Question"));
    return { h, id: h.snapshot().awaitedReplies![0]!.id };
  };
  const one = await sent();
  await startUser(one.h, "m-copy", one.id);
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  await refresh(one.h);
  expect(rowsOf()).toEqual(["pending:sent", "placeholder"]);
  cleanup();

  const two = await sent();
  await startUser(two.h, "m-copy", two.id);
  const message = article("m-copy");
  two.h.push(user("m-copy", "Question", two.id, 1000));
  await refresh(two.h);
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  expect(article("m-copy")).toBe(message);
  cleanup();

  const three = await sent();
  three.h.holdReads();
  let read!: Promise<unknown>;
  await step(() => {
    read = three.h.client.refresh();
  });
  await startUser(three.h, "m-copy", three.id);
  await step(() => three.h.releaseRead());
  await step(() => read);
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  cleanup();

  const four = await sent({ paged: true });
  four.h.push(
    user("m-copy", "Question", four.id, 1000),
    assistant("a-later", "Later", "completed", 1001),
  );
  four.h.holdReads();
  let paged!: Promise<unknown>;
  await step(() => {
    paged = four.h.client.refresh();
  });
  await startUser(four.h, "m-copy", four.id);
  four.h.omitBodies("m-copy");
  await step(() => four.h.releaseRead());
  await step(() => paged);
  expect(article("a-later")).not.toBeNull();
  expect(userArticles().map((element) => element.dataset.messageId)).toEqual([
    "m-copy",
  ]);
});

it("a send that throws a scripted problem whose code is not `in-doubt`, for example `retryable` (a definite refusal, so a Withdraw also commits; the buttons are the ones the base draws for this failed row (Retry, Withdraw and Dismiss; no attachments)), then its start carrying its id: snapshot.pending's failed row carries streamedAs; a read that drops the message clears it and the failed row is drawn with Retry, Withdraw and Dismiss; in another run, the read that holds the copy clears it and settles the row; in a third run, a read issued before the start and adopted after it, without the copy, leaves streamedAs set: exactly one user message is drawn and the failed row is not; in a fourth run, a paged read issued before the start lands with a receipt for the row's id but without the message's body: the receipt removes the row and the item stays, so no row carries streamedAs and the message is drawn once, in part 1 (the mutation \"exclude from part 1 whenever an item exists\" draws it nowhere)", async () => {
  const failed = async (options: HostOptions = {}) => {
    const h = await chat({ store: false, ...options });
    return { h, id: await failedRow(h) };
  };
  const one = await failed();
  await startUser(one.h, "m-copy", one.id);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  await refresh(one.h);
  expect(rowsOf()).toEqual(["pending:failed"]);
  expect(feedButtons()).toEqual(failedButtons);
  cleanup();

  const two = await failed();
  await startUser(two.h, "m-copy", two.id);
  two.h.push(user("m-copy", "Question", two.id, 1000));
  await refresh(two.h);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  cleanup();

  const three = await failed();
  three.h.holdReads();
  let read!: Promise<unknown>;
  await step(() => {
    read = three.h.client.refresh();
  });
  await startUser(three.h, "m-copy", three.id);
  await step(() => three.h.releaseRead());
  await step(() => read);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  cleanup();

  const four = await failed({ paged: true });
  four.h.answerReceipts();
  four.h.holdReads();
  let paged!: Promise<unknown>;
  await step(() => {
    paged = four.h.client.refresh();
  });
  await startUser(four.h, "m-copy", four.id);
  await step(() => four.h.releaseRead());
  await step(() => paged);
  expect(rowsOf()).toEqual(["user:m-copy"]);
});

it("a replaced failed row, then a custom UI's client.retry, then the host accepts: at the acceptance snapshot, before any read lands, one user message, no Sent message, AwaitedReply.streamedAs set; then the read issued after the acceptance is released holding the copy by id: one user message, the item is gone, streamedAs is absent and the message is drawn once in part 1, as the same element", async () => {
  const h = await chat({ store: false });
  const id = await failedRow(h);
  await startUser(h, "m-copy", id);
  h.holdSends();
  await step(() => h.client.retry(id));
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  const message = article("m-copy");
  h.push(user("m-copy", "Question", id, 1000));
  h.holdReads();
  await step(() => h.releaseSend());
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  await step(() => h.releaseRead());
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  expect(article("m-copy")).toBe(message);
});

it("the same order, but the read after the acceptance lands without the copy: the base drops the message, the item ends, streamedAs is absent, and the entry's Sent message is drawn exactly once", async () => {
  const h = await chat({ store: false });
  const id = await failedRow(h);
  await startUser(h, "m-copy", id);
  h.holdSends();
  await step(() => h.client.retry(id));
  await step(() => h.releaseSend());
  expect(rowsOf()).toEqual(["pending:sent", "placeholder"]);
});

it('the start carrying the entry\'s id while the send is in flight, then the transport throws a scripted problem whose code is not `in-doubt`, for example `retryable` (a definite refusal, so a Withdraw also commits; the buttons are the ones the base draws for this failed row (Retry, Withdraw and Dismiss; no attachments)): one user message, no failed row, none of its buttons, snapshot.pending\'s row carries streamedAs; a read that drops the message draws the failed row with Retry, Withdraw and Dismiss; in another run the throw is a network error (the row\'s failure is `in-doubt`): after the drop the failed row is drawn as at the base, with Retry, Withdraw and Dismiss, and pressing Withdraw leaves the row and reports `{ code: "refused", id: "sending" }` (no test asserts Withdraw absent from a failed row the base draws, only from one that `streamedAs` hides); in another run, the read that holds the copy by id ends the item, settles the row, and the message is drawn once in part 1, as the same element', async () => {
  const thrown = async (problem: unknown) => {
    const h = await chat({ store: false });
    h.holdSends();
    await step(() => h.send("Question"));
    const id = h.snapshot().awaitedReplies![0]!.id;
    await startUser(h, "m-copy", id);
    await step(() => h.failSend(problem));
    expect(rowsOf()).toEqual(["user:m-copy"]);
    for (const label of failedButtons)
      expect(feedButtons()).not.toContain(label);
    return { h, id };
  };
  const one = await thrown(refused);
  await refresh(one.h);
  expect(rowsOf()).toEqual(["pending:failed"]);
  expect(feedButtons()).toEqual(failedButtons);
  cleanup();

  const two = await thrown(new Error("network"));
  await refresh(two.h);
  expect(rowsOf()).toEqual(["pending:failed"]);
  expect(feedButtons()).toEqual(failedButtons);
  const withdraw = [...feed()[0]!.querySelectorAll("button")].find(
    (button) => button.textContent === english["chat.withdraw"],
  )!;
  await step(() => withdraw.click());
  expect(rowsOf()).toEqual(["pending:failed"]);
  expect(two.h.snapshot().problem).toMatchObject({
    code: "refused",
    id: "sending",
  });
  cleanup();

  const three = await thrown(refused);
  const message = article("m-copy");
  three.h.push(user("m-copy", "Question", three.id, 1000));
  await refresh(three.h);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  expect(article("m-copy")).toBe(message);
});

it("a send whose transport throws, then the start carrying its id: the failed row is replaced and offers no Retry; a send whose transport throws, then the deduplicated Retry, then the start carrying the same id: the re-added entry's Sent message is replaced by the message; one user message after every step until the read stores the entry", async () => {
  const h = await chat({ store: false });
  const id = await failedRow(h);
  await startUser(h, "m-copy", id);
  expect(rowsOf()).toEqual(["user:m-copy"]);
  expect(feedButtons()).not.toContain(english["chat.retry"]);
  cleanup();

  const g = await chat({ store: false });
  const again = await failedRow(g);
  await step(() => g.client.retry(again));
  expect(rowsOf()).toEqual(["pending:sent", "placeholder"]);
  await startUser(g, "m-copy", again);
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
  g.push(user("m-copy", "Question", again, 1000));
  await refresh(g);
  expect(rowsOf()).toEqual(["user:m-copy", "placeholder"]);
});

it("under client-message-ids, another device's user start, with no message.end and no read, is drawn at once where the base draws it, and asks for no read; a user start with no clientMessageId while a send is unshown is drawn at once too; without the capability both are drawn as at the base", async () => {
  for (const capability of [true, false]) {
    const h = await chat({ store: false, capability });
    await startUser(h, "m-other", "other-device");
    expect(rowsOf()).toEqual(["user:m-other"]);
    await step(() => h.send("Question"));
    // The send's read holds no m-other: this host never stored it.
    await startUser(h, "m-plain");
    expect(rowsOf()).toEqual(
      capability
        ? ["user:m-plain", "pending:sent", "placeholder"]
        : ["user:m-plain"],
    );
    cleanup();
  }
});

it("another device's user message and its reply stored after the copy: the placeholder is drawn before that read; after that read the entry is ended, no placeholder is drawn, the row is not waiting, and Retry is the base decision", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "placeholder"]);
  h.push(
    user("m-other", "From another device", "other-device", 2000),
    assistant("a-other", "Answer", "completed", 2001),
  );
  await refresh(h);
  expect(rowsOf()).toEqual([
    `user:${copy}`,
    "user:m-other",
    "assistant:a-other",
  ]);
  expect(row().getAttribute("data-reply-state")).toBe("none");
});

it("one read that reports a failure for the copy's turn (replyFailure with forMessageId the copy and a resend recovery) and holds a later user message from another device: the placeholder is drawn before that read; the entry is ended, the row shows no Reply failed, and Retry is the base decision, never a Resend of the older message", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "placeholder"]);
  h.push(user("m-other", "From another device", "other-device", 2000));
  h.set({
    replyFailure: {
      id: "failure-1",
      forMessageId: copy,
      recovery: { kind: "resend", messageId: copy },
    },
  });
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "user:m-other"]);
  expect(row().getAttribute("data-reply-state")).not.toBe("failed");
  expect(
    document.querySelector('[data-part="replyRow"]')!.textContent,
  ).not.toContain(english["reply.failed"]);
});

it("a streamed reply that a read issued after its start does not hold leaves unreadReplies and the feed at that read; then a new send shows the placeholder and the row's waiting state, goes overdue with Keep waiting and Retry", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  await start(h, "a1");
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  await refresh(h);
  expect(rowsOf()).not.toContain("assistant:a1");
  await step(() => h.send("Again"));
  expect(rowsOf().at(-1)).toBe("placeholder");
  expect(row().getAttribute("data-reply-state")).toBe("writing");
  expect(row().querySelector("p")!.textContent).toBe(english["reply.waiting"]);
  await step(() => h.manual.advance(15000));
  expect(row().getAttribute("data-reply-state")).toBe("overdue");
  await waitFor(() =>
    expect(controls()).toEqual([
      en["chat.reply.keepWaiting"],
      english["chat.retry"],
    ]),
  );
});

it("reloading while a reply is written: no entry and no unreadReplies; the read's writing message is drawn where the read places it", async () => {
  await chat({
    messages: [
      user("u1", "Question", "earlier-1", 0),
      assistant("a1", "Partial", "writing", 1),
    ],
  });
  expect(rowsOf()).toEqual(["user:u1", "assistant:a1"]);
  expect(article("a1")!.getAttribute("aria-busy")).toBe("true");
  expect(row().getAttribute("data-reply-state")).toBe("writing");
});

const pressControl = async (label: string) => {
  await waitFor(() => expect(controls()).toContain(label));
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-part="replyRow"] [data-reply-controls] button',
    ),
  ].find((element) => element.textContent === label)!;
  await step(() => button.click());
};

it("a sent entry that waits makes the row waiting, overdue REPLY_STALL_MS after the acceptance, with Keep waiting and Retry", async () => {
  const h = await chat({ store: false });
  await step(() => h.send("Question"));
  expect(rowsOf()).toEqual(["pending:sent", "placeholder"]);
  expect(row().querySelector("p")!.textContent).toBe(english["reply.waiting"]);
  await step(() => h.manual.advance(14999));
  expect(row().getAttribute("data-reply-state")).toBe("writing");
  await step(() => h.manual.advance(1));
  expect(row().getAttribute("data-reply-state")).toBe("overdue");
  await waitFor(() =>
    expect(controls()).toEqual([
      en["chat.reply.keepWaiting"],
      english["chat.retry"],
    ]),
  );
  await pressControl(en["chat.reply.keepWaiting"]!);
  expect(row().getAttribute("data-reply-state")).toBe("writing");
  expect(rowsOf()).toEqual(["pending:sent", "placeholder"]);
  await step(() => h.manual.advance(15000));
  expect(row().getAttribute("data-reply-state")).toBe("overdue");
});

it("a reply that ends before its read: the placeholder is drawn before the reply starts; the row is the base decision, with no waiting words or actions, until the read; that read answers the entry", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "placeholder"]);
  await start(h, "a1");
  await step(() =>
    h.frame({ type: "text.delta", messageId: "a1", text: "Done" }),
  );
  h.holdReads();
  await step(() => h.frame({ type: "message.end", messageId: "a1" }));
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(row().getAttribute("data-reply-state")).not.toBe("overdue");
  expect(row().textContent).not.toContain(english["reply.waiting"]);
  // The base's controls for that state, never the waiting ones.
  expect(controls()).not.toContain(en["chat.reply.keepWaiting"]);
  expect(controls()).not.toContain(english["chat.retry"]);
  h.push(assistant("a1", "Done", "completed", 2000));
  await step(() => h.releaseRead());
  if (h.heldReadCount()) await step(() => h.releaseRead());
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
});

it("a reply after the copy in its turn that ends failed answers the entry; the placeholder is drawn before the reply starts; the row shows that failure from the conversation, with its actions, as at the base", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "placeholder"]);
  h.push(assistant("a1", "Broken", "failed", 2000));
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  await waitFor(() => expect(controls()).toContain(english["chat.retry"]));
});

it("the same, when the first reply fails with a replyFailure anchored to it: the placeholder is drawn before the first reply starts; the row waits for the second; the failure stays on the first reply", async () => {
  const h = await chat();
  await step(() => h.send("First"));
  const first = copyOf(h, 0);
  expect(rowsOf()).toEqual([`user:${first}`, "placeholder"]);
  await step(() => h.send("Second"));
  const second = copyOf(h, 1);
  const messages = h.host().messages;
  const at = messages.findIndex((m) => m.id === first);
  h.set({
    messages: [
      ...messages.slice(0, at + 1),
      assistant("a1", "Broken", "failed", 3000),
      ...messages.slice(at + 1),
    ],
    replyFailure: { id: "failure-1", forMessageId: "a1" },
  });
  await refresh(h);
  expect(rowsOf()).toEqual([
    `user:${first}`,
    "assistant:a1",
    `user:${second}`,
    "placeholder",
  ]);
  expect(row().getAttribute("data-reply-state")).toBe("writing");
  expect(row().querySelector("p")!.textContent).toBe(english["reply.waiting"]);
  expect(article("a1")!.querySelector("[data-reply-failure]")).not.toBeNull();
});

it("an earlier reply's failure is not shown while the newest entry waits", async () => {
  for (const failure of [
    { replyFailure: { id: "failure-0", forMessageId: "a0" } },
    { replyStatus: "failed" as const },
  ]) {
    const h = host({
      messages: [
        user("u0", "Earlier", "earlier-0", 0),
        assistant("a0", "Broken", "failed", 1),
      ],
    });
    h.set(failure);
    await mount(h);
    expect(row().getAttribute("data-reply-state")).toBe("failed");
    if ("replyStatus" in failure) h.set({ replyStatus: undefined });
    const states: (string | null)[] = [];
    const watch = new MutationObserver(() =>
      states.push(row().getAttribute("data-reply-state")),
    );
    watch.observe(row(), { attributes: true });
    await step(() => h.send("Again"));
    watch.disconnect();
    expect(states).not.toContain("failed");
    expect(row().getAttribute("data-reply-state")).toBe("writing");
    expect(rowsOf().at(-1)).toBe("placeholder");
    expect(controls()).toEqual([]);
    cleanup();
  }
});

it("a replyFailure anchored to the copy, or a failed replyStatus in a read whose tail is the copy, fails that entry only, with the placeholder drawn before the failure arrives; another device's user start after it is drawn, leaves lastStartRead unchanged and the entry failed, and the next read that holds that message after the copy makes the entry ended", async () => {
  for (const kind of ["anchored", "bare"]) {
    const h = await chat();
    await step(() => h.send("Question"));
    const copy = copyOf(h);
    expect(rowsOf()).toEqual([`user:${copy}`, "placeholder"]);
    h.set(
      kind === "anchored"
        ? {
            replyStatus: "failed" as const,
            replyFailure: { id: "failure-1", forMessageId: copy },
          }
        : { replyStatus: "failed" },
    );
    await refresh(h);
    expect(rowsOf()).toEqual([`user:${copy}`]);
    expect(row().getAttribute("data-reply-state")).toBe("failed");
    await startUser(h, "m-other", "other-device");
    expect(rowsOf()).toEqual([`user:${copy}`, "user:m-other"]);
    expect(row().getAttribute("data-reply-state")).toBe("failed");
    h.push(user("m-other", "From another device", "other-device", 2000));
    await refresh(h);
    expect(rowsOf()).toEqual([`user:${copy}`, "user:m-other"]);
    expect(placeholder()).toBeNull();
    cleanup();
  }
});

it("the placeholder is drawn before the reply starts; a turn read as complete and then reported failed is failed with its Retry; a later read without the failure makes it ended again", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "placeholder"]);
  h.set({ replyStatus: "complete" });
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`]);
  h.set({ replyStatus: "failed" });
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`]);
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  await waitFor(() => expect(controls()).toContain(english["chat.retry"]));
  h.set({ replyStatus: "complete" });
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`]);
  expect(row().getAttribute("data-reply-state")).toBe("none");
});

const failCopy = async (
  h: AwaitedHost,
  recovery?: { kind: "resend"; messageId: string } | { kind: "none" },
) => {
  const copy = copyOf(h);
  h.set({
    replyStatus: "failed" as const,
    replyFailure: {
      id: "failure-1",
      forMessageId: copy,
      ...(recovery && { recovery }),
    },
  });
  await refresh(h);
  return copy;
};

it("Retry for an overdue entry keeps waiting and refreshes; nothing regenerates or resends an earlier reply", async () => {
  const h = await chat({
    messages: [
      user("u0", "Earlier", "earlier-0", 0),
      assistant("a0", "Earlier answer", "completed", 1),
    ],
  });
  await step(() => h.send("Question"));
  expect(rowsOf().at(-1)).toBe("placeholder");
  await step(() => h.manual.advance(15000));
  expect(row().getAttribute("data-reply-state")).toBe("overdue");
  await pressControl(english["chat.retry"]);
  expect(row().getAttribute("data-reply-state")).toBe("writing");
  expect(rowsOf().at(-1)).toBe("placeholder");
  expect(h.log.regenerates).toEqual([]);
  expect(h.log.recovers).toEqual([]);
});

it("the placeholder is drawn before the failure arrives; Retry for an entry failed with a resend recovery resends the copy only", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  expect(rowsOf().at(-1)).toBe("placeholder");
  const copy = await failCopy(h, {
    kind: "resend",
    messageId: copyOf(h),
  });
  expect(placeholder()).toBeNull();
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  await pressControl(english["chat.resend"]);
  expect(h.log.recovers).toEqual([
    expect.objectContaining({ kind: "resend", messageId: copy }),
  ]);
  expect(h.log.regenerates).toEqual([]);
});

it("the placeholder is drawn before the failure arrives; an entry failed with no recovery or by a bare replyStatus failure offers Retry, which reads the conversation again and sets no state; a read that still reports the failure keeps the row failed", async () => {
  for (const kind of ["anchored", "bare"]) {
    const h = await chat();
    await step(() => h.send("Question"));
    expect(rowsOf().at(-1)).toBe("placeholder");
    if (kind === "anchored") await failCopy(h);
    else {
      h.set({ replyStatus: "failed" });
      await refresh(h);
    }
    expect(placeholder()).toBeNull();
    const reads = h.log.reads;
    await pressControl(english["chat.retry"]);
    expect(h.log.reads).toBe(reads + 1);
    expect(h.log.recovers).toEqual([]);
    expect(row().getAttribute("data-reply-state")).toBe("failed");
    expect(placeholder()).toBeNull();
    cleanup();
  }
});

it("the placeholder is drawn before the failure arrives; an entry failed with recovery kind none offers no Retry", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  expect(rowsOf().at(-1)).toBe("placeholder");
  await failCopy(h, { kind: "none" });
  expect(placeholder()).toBeNull();
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  await step();
  expect(controls()).not.toContain(english["chat.retry"]);
});

it("the placeholder is drawn before the failure arrives; a failure whose regenerate recovery targets an assistant after the copy leaves the entry answered; the row is the base decision with its regenerate Retry", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  expect(rowsOf().at(-1)).toBe("placeholder");
  h.push(assistant("a1", "Broken", "failed", 2000));
  h.set({
    replyFailure: {
      id: "failure-1",
      forMessageId: "a1",
      recovery: { kind: "regenerate", messageId: "a1" },
    },
  });
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  await pressControl(en["chat.message.regenerate"]!);
  expect(h.log.recovers).toEqual([
    expect.objectContaining({ kind: "regenerate", messageId: "a1" }),
  ]);
});

it("a host that recovers by itself after a failure: the placeholder is drawn before the failure arrives; the entry is answered at the read that shows the reply after the copy, not at message.start; the row drops Reply failed", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  expect(rowsOf().at(-1)).toBe("placeholder");
  const copy = await failCopy(h);
  expect(placeholder()).toBeNull();
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  await start(h, "a1");
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(row().getAttribute("data-reply-state")).toBe("writing");
  h.set({ replyFailure: undefined, replyStatus: undefined });
  h.push(assistant("a1", "Recovered", "completed", 2000));
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(row().getAttribute("data-reply-state")).toBe("none");
  expect(
    document.querySelector('[data-part="replyRow"]')!.textContent,
  ).not.toContain(english["reply.failed"]);
});

it("a Resend whose reply starts before its port throws: the placeholder is drawn while the Resend is in flight and the reply takes its element as the pending item; the read that holds it answers the entry; the error is only reported", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = await failCopy(h, {
    kind: "resend",
    messageId: copyOf(h),
  });
  let fail!: (error: unknown) => void;
  h.setRecover(
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  );
  await pressControl(english["chat.resend"]);
  // In flight, the latest read still reports the failure: the row stays
  // failed and its Resend is marked disabled until the outcome.
  expect(rowsOf()).toEqual([`user:${copy}`]);
  expect(row().getAttribute("data-reply-state")).toBe("failed");
  const resend = () =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-part="replyRow"] [data-reply-controls] button',
      ),
    ].find((element) => element.textContent === english["chat.resend"]);
  expect(resend()?.disabled).toBe(false);
  expect(resend()?.getAttribute("aria-disabled")).toBe("true");
  // The reply that starts is drawn as the pending item at the end.
  await start(h, "a1");
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  const reply = feed().at(-1)!;
  await step(() => fail({ code: "retryable", id: "recover-failed" }));
  expect(feed().at(-1)).toBe(reply);
  h.set({ replyFailure: undefined, replyStatus: undefined });
  h.push(assistant("a1", "Resent answer", "completed", 2000));
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(feed().at(-1)).toBe(reply);
});

it("an expected episode that ends with no message leaves nothing in the feed; the next send waits on its own clock", async () => {
  const h = host();
  h.set({ replyStatus: "expected", replyExpectedId: "episode-1" });
  await mount(h);
  expect(row().getAttribute("data-reply-state")).toBe("expected");
  expect(rowsOf()).toEqual([]);
  h.set({ replyStatus: undefined, replyExpectedId: undefined });
  await refresh(h);
  expect(rowsOf()).toEqual([]);
  expect(row().getAttribute("data-reply-state")).toBe("none");
  await step(() => h.send("Question"));
  expect(rowsOf()).toEqual([`user:${copyOf(h)}`, "placeholder"]);
  expect(row().getAttribute("data-reply-state")).toBe("writing");
});

const sendButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) =>
      button.textContent === english["chat.send"] ||
      button.textContent === english["chat.sending"],
  )!;
const thrownAfterStore = async (h: AwaitedHost, content = "Question") => {
  let thrown: Extract<Reply, { kind: "message" }> | undefined;
  h.script((sent) => {
    if (sent.kind === "message") thrown = sent;
    return { code: "retryable", id: "send-failed" };
  });
  await step(() => h.send(content));
  const id = h.snapshot().pending.at(-1)!.id;
  h.storeUser(thrown!);
  return id;
};

it("a send whose transport throws after the host stored it, whose reply starts before Retry, with an echoing host and no user message.start for the copy: throw, then the assistant start (the pending item), then Retry pressed before any read holds the copy, then the host deduplicates and accepts, then the read: the reply is drawn at its stored position; one user message, no Sent message beside the echoed copy, and the entry is answered at that read; in another run the read that holds the copy by id lands before Retry: it removes the failed row with its Retry, as at the base, no entry is re-added, and nothing waits for that send", async () => {
  const one = await chat();
  const first = await thrownAfterStore(one);
  await start(one, "a1");
  expect(rowsOf()).toEqual(["pending:failed", "assistant:a1"]);
  const reply = article("a1");
  one.push(assistant("a1", "Answer", "completed", 2000));
  await step(() => one.client.retry(first));
  const copy = one.host().messages[0]!.id;
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(article("a1")).toBe(reply);
  expect(userArticles()).toHaveLength(1);
  cleanup();

  const two = await chat();
  await thrownAfterStore(two);
  await start(two, "a1");
  await refresh(two);
  expect(rowsOf()).toEqual([`user:${two.host().messages[0]!.id}`]);
  expect(feedButtons()).not.toContain(english["chat.retry"]);
  expect(placeholder()).toBeNull();
});

it("a send whose transport throws after the host stored it, then a second send before the first reply starts, with an echoing host storing the reply after the first copy and no user message.start for either copy: the reply is the pending item at message.start; a Retry of the first pressed while the second is in flight resolves without sending; the read that follows the second send holds the first copy by id and removes the first failed row, as at the base, so no entry is re-added for the first and nothing waits for it; that read draws the reply under the first copy; the second send keeps waiting", async () => {
  const h = await chat();
  const first = await thrownAfterStore(h, "First");
  h.holdSends();
  await step(() => h.send("Second"));
  await start(h, "a1");
  expect(rowsOf()).toEqual([
    "pending:failed",
    "pending:sending",
    "assistant:a1",
  ]);
  const retry = [...feed()[0]!.querySelectorAll("button")].find(
    (button) => button.textContent === english["chat.retry"],
  )!;
  expect(retry.disabled).toBe(true);
  const sends = h.log.sends.length;
  await step(() => h.client.retry(first));
  expect(h.log.sends).toHaveLength(sends);
  h.push(assistant("a1", "For the first", "completed", 2000));
  await step(() => h.releaseSend());
  const [copy, , second] = h.host().messages;
  expect(rowsOf()).toEqual([
    `user:${copy!.id}`,
    "assistant:a1",
    `user:${second!.id}`,
    "placeholder",
  ]);
});

it("a card answer while a send waits: its reply is the pending item at message.start and is drawn where the read places it; the send is answered when the host stored the reply after the send's copy in its turn; when the host stores the card answer as a user message after the copy, the send is ended at that read: no placeholder, no waiting row, and Retry is the base decision; it keeps waiting only while no read holds a reply or a user message after its copy", async () => {
  for (const stores of ["reply", "answer"]) {
    const h = await chat({
      messages: [
        user("u0", "Earlier", "earlier-0", 0),
        assistant("a0", "Pick one", "completed", 1),
      ],
    });
    await step(() => h.send("Question"));
    const copy = copyOf(h);
    await step(() =>
      h.client.reply({
        kind: "action",
        clientReplyId: "card-1",
        blockId: "choice",
        actionId: "accept",
      }),
    );
    expect(rowsOf()).toEqual([
      "user:u0",
      "assistant:a0",
      `user:${copy}`,
      "placeholder",
    ]);
    await start(h, "a-card");
    expect(rowsOf()).toEqual([
      "user:u0",
      "assistant:a0",
      `user:${copy}`,
      "assistant:a-card",
    ]);
    h.push(
      stores === "reply"
        ? assistant("a-card", "Accepted", "completed", 2000)
        : user("u-card", "Accept", undefined, 2000),
      ...(stores === "answer"
        ? [assistant("a-card", "Accepted", "completed", 2001)]
        : []),
    );
    await refresh(h);
    expect(rowsOf()).toEqual([
      "user:u0",
      "assistant:a0",
      `user:${copy}`,
      ...(stores === "answer" ? ["user:u-card"] : []),
      "assistant:a-card",
    ]);
    expect(row().textContent).not.toContain(english["reply.waiting"]);
    cleanup();
  }
});

it("a read answer whose stream ends before its port resolves, and a card answer refused for agreement, leave nothing behind: the next send waits and is answered by its own read", async () => {
  const h = await chat();
  h.holdSends();
  let answer!: Promise<unknown>;
  await step(() => {
    answer = h.client.reply({
      kind: "tool-result",
      clientReplyId: "read-1",
      callId: "call-1",
      result: { ok: true },
    } as never);
  });
  await start(h, "a-read");
  await step(() => h.frame({ type: "message.end", messageId: "a-read" }));
  h.push(assistant("a-read", "Read done", "completed", 2000));
  await step(() => h.releaseSend());
  await step(() => answer);
  h.script(() => ({ code: "agreement-expired", id: "card-2" }));
  await step(() =>
    h.client.reply({
      kind: "action",
      clientReplyId: "card-2",
      blockId: "choice",
      actionId: "accept",
    }),
  );
  expect(placeholder()).toBeNull();
  await step(() => h.send("Next"));
  const copy = copyOf(h);
  expect(rowsOf().slice(-2)).toEqual([`user:${copy}`, "placeholder"]);
  h.push(assistant("a-next", "Answer", "completed", 3000));
  await refresh(h);
  expect(rowsOf().slice(-2)).toEqual([`user:${copy}`, "assistant:a-next"]);
  expect(placeholder()).toBeNull();
});

it("editing a waiting send's own message: the edit's reply is the pending item, and the read that shows it after the copy answers the send", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  const waiting = placeholder()!;
  await step(() => h.client.editMessage(copy, "Question, edited"));
  await start(h, "a-edit");
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a-edit"]);
  expect(feed().at(-1)).toBe(waiting);
  h.push(assistant("a-edit", "Answer", "completed", 2000));
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a-edit"]);
  expect(placeholder()).toBeNull();
});

it("a Resend that throws without reaching the host, then a second send: the second send's reply is the pending item; its read answers the second send; once the second exists the first has no entry (it was stored, so the newer send removed it), and its failure stays on its own message and anchor in replyFailures", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const first = await failCopy(h, {
    kind: "resend",
    messageId: copyOf(h),
  });
  h.setRecover(() => {
    throw { code: "retryable", id: "recover-failed" };
  });
  await pressControl(english["chat.resend"]);
  await step(() => h.send("Second"));
  const second = copyOf(h, 1);
  expect(rowsOf()).toEqual([`user:${first}`, `user:${second}`, "placeholder"]);
  const waiting = placeholder()!;
  await start(h, "a2");
  expect(feed().at(-1)).toBe(waiting);
  h.push(assistant("a2", "Answer", "completed", 3000));
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${first}`, `user:${second}`, "assistant:a2"]);
  expect(article(first)!.querySelector("[data-reply-failure]")).not.toBeNull();
  expect(article("a2")!.querySelector("[data-reply-failure]")).toBeNull();
});

it("a stream that ends before its read: no waiting placeholder below the ended reply and no waiting words in the row until the read", async () => {
  const h = await chat();
  await step(() => h.send("Question"));
  const copy = copyOf(h);
  expect(placeholder()).not.toBeNull();
  h.holdReads();
  await start(h, "a1");
  await step(() => h.frame({ type: "message.end", messageId: "a1" }));
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(placeholder()).toBeNull();
  expect(row().textContent).not.toContain(english["reply.waiting"]);
  h.push(assistant("a1", "Done", "completed", 2000));
  while (h.heldReadCount()) await step(() => h.releaseRead());
  await refresh(h);
  expect(rowsOf()).toEqual([`user:${copy}`, "assistant:a1"]);
  expect(placeholder()).toBeNull();
});

it("a send made while one of them is in flight returns false and keeps the draft; a retry made then resolves without sending and the row stays failed with its Retry; replying is true meanwhile", async () => {
  const h = await chat({ store: false });
  await failedRow(h, "Failed");
  h.holdSends();
  let message!: Promise<unknown>;
  await step(() => {
    message = h.client.reply({
      kind: "message",
      clientReplyId: "own-1",
      clientMessageId: "own-1",
      content: "Through reply",
    });
  });
  await step(() => h.client.setDraft("Blocked"));
  expect(sendButton().disabled).toBe(true);
  const retry = [...feed()[0]!.querySelectorAll("button")].find(
    (button) => button.textContent === english["chat.retry"],
  )!;
  expect(retry.disabled).toBe(true);
  expect(feed()[0]!.querySelector("[data-pending-status]")!.textContent).toBe(
    english["chat.pendingFailed"],
  );
  await step(() => h.releaseSend());
  await step(() => message);
  expect(sendButton().disabled).toBe(false);
  cleanup();

  // A Resend in flight holds a send the same way.
  const g = await chat();
  await step(() => g.send("Question"));
  await failCopy(g, { kind: "resend", messageId: copyOf(g) });
  let accept!: () => void;
  g.setRecover(
    () =>
      new Promise((resolve) => {
        accept = () => resolve({ accepted: true });
      }),
  );
  await pressControl(english["chat.resend"]);
  await step(() => g.client.setDraft("Blocked"));
  expect(sendButton().disabled).toBe(true);
  await step(() => accept());
  expect(sendButton().disabled).toBe(false);
});
it("a client.reply message is drawn above the reply placeholder from the moment it is sent, as a composer send is: sending, then Sent in the same element once the host accepts it; after a refusal a composer send's failed row stands in its place, and a client.reply message, which keeps no outbox row, is no longer drawn", async () => {
  const sentThrough = (h: AwaitedHost, id: string) =>
    h.client.reply({
      kind: "message",
      clientReplyId: id,
      clientMessageId: id,
      content: "Through reply",
    });
  const h = await chat({ store: false });
  h.holdSends();
  let message!: Promise<unknown>;
  await step(() => {
    message = sentThrough(h, "own-1");
  });
  expect(rowsOf()).toEqual(["pending:sending", "placeholder"]);
  const drawn = feed()[0]!;
  expect(drawn.dataset.pendingId).toBe("own-1");
  expect(drawn.querySelector('[data-part="bubble"] p')!.textContent).toBe(
    "Through reply",
  );
  await step(() => h.releaseSend());
  await step(() => message);
  expect(rowsOf()).toEqual(["pending:sent", "placeholder"]);
  expect(feed()[0]).toBe(drawn);
  cleanup();

  const g = await chat({ store: false });
  g.holdSends();
  await step(() => g.send("Question"));
  expect(rowsOf()).toEqual(["pending:sending", "placeholder"]);
  await step(() => g.failSend(refused));
  expect(rowsOf()).toEqual(["pending:failed"]);
  cleanup();

  const r = await chat({ store: false });
  r.holdSends();
  let refusedReply!: Promise<unknown>;
  await step(() => {
    refusedReply = sentThrough(r, "own-2");
  });
  expect(rowsOf()).toEqual(["pending:sending", "placeholder"]);
  await step(() => r.failSend(refused));
  expect(await refusedReply).toBe(false);
  expect(rowsOf()).toEqual([]);
});
it("while a request is in flight the reply row's Retry stays in the Tab order, marked aria-disabled, and pressing it does nothing; it is enabled again once the request settles", async () => {
  const h = await chat({
    messages: [
      user("u0", "Earlier", "earlier-0", 0),
      assistant("a0", "Earlier answer", "completed", 1),
    ],
    store: false,
  });
  await step(() => h.send("Question"));
  await step(() => h.manual.advance(15000));
  await waitFor(() => expect(controls()).toContain(english["chat.retry"]));
  const rowRetry = () =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-part="replyRow"] [data-reply-controls] button',
      ),
    ].find((button) => button.textContent === english["chat.retry"])!;
  h.holdReads();
  let edit!: Promise<unknown>;
  await step(() => {
    edit = h.client.editMessage("u0", "Changed");
  });
  expect(h.snapshot().replying).toBe(true);
  const retry = rowRetry();
  expect(retry.disabled).toBe(false);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  const counts = () =>
    Object.fromEntries(
      Object.entries(h.log).map(([name, value]) => [
        name,
        Array.isArray(value) ? value.length : value,
      ]),
    );
  const before = counts();
  await step(() => retry.click());
  expect(counts()).toEqual(before);
  await step(() => h.releaseRead());
  await step(() => edit);
  expect(h.snapshot().replying).toBe(false);
  expect(counts()).toMatchObject({ sends: before.sends });
  expect(rowRetry().getAttribute("aria-disabled")).toBeNull();
});
