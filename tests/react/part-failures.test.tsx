// @vitest-environment jsdom
// A part of the chat whose code did not load says so once, where it
// belongs, with a Retry that asks for that code again; the rest of the chat
// stays usable.
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Block, Message } from "../../src/protocol/generated";
import {
  freshPage,
  holdCode,
  host,
  reply,
  type Code,
  type LazyPart,
} from "../support/broken-parts";
import {
  installResizeObserver,
  notifyResize,
} from "../support/transcript-geometry";
import { presentationRecord } from "../support/plan-presentation";

const FORMAT = "Some messages can't be formatted right now.";
const PART = "This part of the chat could not be loaded.";
const PICKER = "The file picker could not be loaded.";
const CONTROLS = "Stop and the other reply controls could not be loaded.";
const RELOAD = "If it keeps failing, reload the page.";
const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const undo of cleanups.splice(0)) undo();
  vi.restoreAllMocks();
});
const settle = (ms = 20) =>
  act(() => new Promise((done) => setTimeout(done, ms)));
const choice = (id: string, extra: Partial<Block> = {}): Block =>
  ({
    type: "choice",
    id,
    fallback: `Pick for ${id}`,
    body: { mode: "single", options: ["One"] },
    ...extra,
  }) as Block;
const attachments = { upload: async () => ({ id: "file" }) };
const alerts = (root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLElement>('[role="alert"]')].filter(
    (alert) => alert.textContent,
  );
const notice = (root: ParentNode = document) =>
  root.querySelector<HTMLElement>("[data-render-failure]");
const retryIn = (root: HTMLElement) => {
  expect(
    root.matches('[role="alert"]') || alerts(root).length > 0,
    "a failed-load notice must exist before looking up Retry",
  ).toBe(true);
  return within(root).getByRole("button", { name: "Retry" });
};
// Enter on the focused button, as a reader presses it.
const press = (button: HTMLElement) => {
  button.focus();
  fireEvent.click(button);
};
// A Retry shows that it is loading before it reports a failure.
const saysReload = (status: HTMLElement) =>
  waitFor(() => expect(status.textContent).toBe(RELOAD), { timeout: 3000 });
const composer = () => screen.getByRole("textbox", { name: "Message" });
async function open(
  broken: LazyPart[],
  messages: Message[],
  options: {
    capabilities?: string[];
    extra?: Parameters<typeof host>[2];
    props?: object;
    before?(code: Record<LazyPart, Code>): void;
  } = {},
) {
  const page = await freshPage(broken);
  options.before?.(page.code);
  const shown: Record<string, Message[]> = { "conversation-a": messages };
  const client = page.createWaypointClient(
    host(shown, options.capabilities, options.extra),
  );
  cleanups.push(() => client.dispose());
  await client.ready;
  const tree = (shownClient = client) => (
    <>
      <button>Elsewhere</button>
      <page.WaypointChat client={shownClient} {...options.props} />
    </>
  );
  const view = render(tree());
  await settle();
  // Every broken part that was asked for, and is not held back, has failed.
  await waitFor(() => {
    for (const { asked, broken, failed, hold } of Object.values(page.code))
      if (asked && broken && !hold) expect(failed).toBe(asked);
  });
  await settle();
  return {
    ...page,
    client,
    show: (next: typeof client) => view.rerender(tree(next)),
    shown,
    set: async (next: Message[]) => {
      shown["conversation-a"] = next;
      await act(() => client.refresh());
      await settle();
    },
  };
}
const mend = (code: Code) => {
  code.broken = false;
};

it.each(["before original()", "inside original()"] as const)(
  "a pending Markdown import %s cannot replace the next page's failed mock",
  async (where) => {
    const earlier = await freshPage([]);
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    let entered = false;
    if (where === "before original()") earlier.code.markdown.hold = held;
    else
      vi.doMock("../../src/react/gfm", async (original) => {
        entered = true;
        await held;
        return original();
      });
    const pending = import("../../src/react/markdown");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await waitFor(() => {
        if (where === "before original()")
          expect(earlier.code.markdown.asked).toBe(1);
        else expect(entered).toBe(true);
      });
      timer = setTimeout(release, 100);
      const page = await freshPage(["markdown"]);
      await pending;
      const client = page.createWaypointClient(
        host({ "conversation-a": [reply("a", "First")] }),
      );
      cleanups.push(() => client.dispose());
      await client.ready;
      render(<page.WaypointChat client={client} />);
      await waitFor(() =>
        expect(
          notice(),
          "the next page must show its own failed Markdown load",
        ).not.toBeNull(),
      );
      expect(notice()?.textContent).toContain(FORMAT);
      expect(page.code.markdown.failed).toBe(1);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      release();
      await pending;
      if (where === "inside original()") vi.doUnmock("../../src/react/gfm");
    }
  },
);

it("message actions: one notice for many messages, and Retry brings Copy back", async () => {
  const h = await open(
    ["actions"],
    [
      reply("a", "First"),
      reply("b", "Second"),
      reply("c", "", { status: "writing" }),
    ],
  );
  expect(alerts()).toHaveLength(1);
  expect(notice()!.textContent).toContain(PART);
  await waitFor(() => expect(document.body.textContent).toContain("First"));
  // A reply that has not written anything keeps its bubble.
  expect(document.querySelector("[data-body-unavailable]")).toBeNull();
  fireEvent.change(composer(), { target: { value: "Still usable" } });
  expect(h.client.getSnapshot().draft).toBe("Still usable");
  expect(h.code.actions.asked).toBe(1);
  mend(h.code.actions);
  press(retryIn(notice()!));
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(2),
  );
  expect(notice()).toBeNull();
  expect(h.code.actions.asked).toBe(2);
});

it("attachments: the composer says it, keeps the draft and sends; Retry brings the picker", async () => {
  const h = await open(["attachments"], [], { extra: { attachments } });
  const box = document.querySelector<HTMLElement>('[data-part="composer"]')!;
  expect(alerts()).toHaveLength(1);
  expect(alerts(box)[0]!.textContent).toContain(PICKER);
  fireEvent.change(composer(), { target: { value: "Without a file" } });
  mend(h.code.attachments);
  press(retryIn(box));
  const picker = await waitFor(() => {
    const found = document.activeElement as HTMLElement;
    expect(found.tagName).toBe("BUTTON");
    expect(found.textContent).toMatch(/file/i);
    return found;
  });
  expect(box.contains(picker)).toBe(true);
  expect(alerts()).toHaveLength(0);
  expect(h.client.getSnapshot().draft).toBe("Without a file");
});

it("attachments: a message without files is sent while the picker is missing", async () => {
  const h = await open(["attachments"], [], { extra: { attachments } });
  fireEvent.change(composer(), { target: { value: "Without a file" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(h.client.getSnapshot().draft).toBe(""));
  expect(h.client.getSnapshot().problem).toBeFalsy();
});

it("cards: the fallback stays, one notice for several, and Retry brings them", async () => {
  const h = await open(
    ["cards"],
    [reply("a", "Pick", { blocks: [choice("x"), choice("y")] })],
    { capabilities: ["widgets"] },
  );
  expect(document.body.textContent).toContain("Pick for x");
  expect(document.body.textContent).toContain("Pick for y");
  expect(alerts()).toHaveLength(1);
  expect(notice()!.textContent).toContain(PART);
  mend(h.code.cards);
  press(retryIn(notice()!));
  await waitFor(() => expect(screen.getAllByRole("radio")).toHaveLength(2));
  expect(notice()).toBeNull();
  expect(h.code.cards.asked).toBe(2);
});

it("an answered line that could not load is enough for the notice", async () => {
  await open(
    ["cards"],
    [
      reply("a", "Done", {
        blocks: [
          {
            type: "buttons",
            id: "x",
            fallback: "Buttons",
            answered: true,
            body: { actions: [{ id: "go", label: "Go" }] },
          } as Block,
        ],
      }),
    ],
    { capabilities: ["widgets"] },
  );
  expect(notice()!.textContent).toContain(PART);
});

it("cards and plan steps share their code: either Retry brings both", async () => {
  for (const from of ["notice", "steps"] as const) {
    const h = await open(
      ["cards"],
      [reply("a", "Pick", { blocks: [choice("x")] })],
      { capabilities: ["plans", "widgets"] },
    );
    act(() => h.client.setPlan(presentationRecord()));
    await settle();
    const steps = () =>
      alerts().find((alert) => alert.textContent!.includes("plan's steps"))!;
    expect(notice()!.textContent).toContain(PART);
    expect(steps()).toBeTruthy();
    mend(h.code.cards);
    press(retryIn(from === "notice" ? notice()! : steps()));
    await waitFor(() => expect(screen.getAllByRole("radio")).toHaveLength(1));
    await waitFor(() =>
      expect(document.querySelector('[data-part="stepRow"]')).not.toBeNull(),
    );
    expect(notice()).toBeNull();
    expect(h.code.cards.asked).toBe(2);
    cleanup();
  }
});

it("a card outside a chat says it in its place and takes focus when it loads", async () => {
  const page = await freshPage(["cards"]);
  const client = page.createWaypointClient(host({}));
  cleanups.push(() => client.dispose());
  await client.ready;
  render(
    <page.WaypointProvider client={client}>
      <div data-testid="card">
        <page.Widget block={choice("x")} disabled={false} onReply={() => {}} />
      </div>
    </page.WaypointProvider>,
  );
  await settle();
  const card = screen.getByTestId("card");
  expect(card.textContent).toContain("Pick for x");
  expect(alerts(card)).toHaveLength(1);
  expect(alerts(card)[0]!.textContent).toContain(PART);
  mend(page.code.cards);
  press(retryIn(card));
  await waitFor(() => expect(within(card).getByRole("radio")).toBeTruthy());
  expect(alerts()).toHaveLength(0);
  expect(document.activeElement).not.toBe(document.body);
  expect(card.contains(document.activeElement)).toBe(true);
});

const row = () =>
  document.querySelector<HTMLElement>('[data-part="replyRow"]')!;
const writing = () => [reply("a", "So far", { status: "writing" })];
const stoppable = { capabilities: ["reply-stop"] };
const stop = () => screen.queryByRole("button", { name: "Stop" });

for (const [locale, pickerWords, controlWords, retryWords] of [
  ["en", PICKER, CONTROLS, "Retry"],
  ["zh-Hans", "无法加载文件选择器。", "无法加载“停止”等回复控件。", "重试"],
] as const)
  it(`${locale}: adjacent failures name their parts and each Retry restores only its own part`, async () => {
    const h = await open(["attachments", "controls"], writing(), {
      ...stoppable,
      extra: { attachments },
      props: { locale },
    });
    const picker = document.querySelector<HTMLElement>(
      '[data-part="composer"]',
    )!;
    expect(alerts()).toHaveLength(2);
    expect(alerts(picker)[0]!.textContent).toBe(`${pickerWords} ${retryWords}`);
    expect(alerts(row())[0]!.textContent).toBe(`${controlWords} ${retryWords}`);
    mend(h.code.attachments);
    mend(h.code.controls);
    press(within(picker).getByRole("button", { name: retryWords }));
    await waitFor(() =>
      expect(picker.querySelector('input[type="file"]')).not.toBeNull(),
    );
    expect(alerts(row())[0]!.textContent).toContain(controlWords);
    expect(h.code.controls.asked).toBe(1);
    expect(h.code.attachments.asked).toBe(2);
    expect(row().querySelector("[data-reply-recovery]")).toBeNull();
    press(within(row()).getByRole("button", { name: retryWords }));
    await waitFor(() =>
      expect(
        row().querySelector("[data-reply-recovery] button"),
      ).not.toBeNull(),
    );
    expect(alerts()).toHaveLength(0);
    expect(h.code.controls.asked).toBe(2);
    expect(h.code.attachments.asked).toBe(2);
  });

it("a host formatter missing the new keys keeps its usual missing-key behaviour", async () => {
  const { createFormatter } = await import("../../src/messages");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const format = createFormatter("en", {
    "chat.partUnavailable": PART,
    "chat.retry": "Retry",
  });
  await open(["attachments", "controls"], writing(), {
    ...stoppable,
    extra: { attachments },
    props: { format },
  });
  expect(alerts().map((alert) => alert.textContent)).toEqual([
    "chat.replyControlsUnavailable Retry",
    "chat.filePickerUnavailable Retry",
  ]);
  expect(warn.mock.calls.map(([message]) => message)).toContain(
    'waypoint: the en catalogue has no "chat.filePickerUnavailable"',
  );
});

it("reply controls: Retry brings Stop and focuses the group around it, not Stop", async () => {
  const h = await open(["controls"], writing(), stoppable);
  const stopped = vi.spyOn(h.client, "stopReply");
  expect(alerts(row())).toHaveLength(1);
  expect(alerts(row())[0]!.textContent).toContain(CONTROLS);
  mend(h.code.controls);
  press(retryIn(row()));
  await waitFor(() => expect(stop()).not.toBeNull());
  expect(document.activeElement).toBe(stop()!.closest('[role="group"]'));
  // Enter pressed once more lands on the group and does not stop the reply.
  fireEvent.click(document.activeElement!);
  expect(stopped).not.toHaveBeenCalled();
});

it("reply controls: with nothing to press among them, focus goes to the composer", async () => {
  const h = await open(["controls"], writing());
  mend(h.code.controls);
  press(retryIn(row()));
  await waitFor(() =>
    expect(document.querySelector("[data-reply-recovery]")).not.toBeNull(),
  );
  expect(
    document.querySelector("[data-reply-recovery]")!.querySelector("button"),
  ).toBeNull();
  expect(document.activeElement).toBe(composer());
});

it("reply controls: nothing is said once the reply ended, and focus goes to the composer", async () => {
  const h = await open(["controls"], writing(), stoppable);
  retryIn(row()).focus();
  await h.set([reply("a", "All of it")]);
  expect(alerts(row())).toHaveLength(0);
  expect(document.activeElement).toBe(composer());
  // The next reply says it again, and does not take the focus.
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
  elsewhere.focus();
  await h.set([
    reply("a", "All of it"),
    reply("b", "More", { status: "writing" }),
  ]);
  expect(alerts(row())).toHaveLength(1);
  mend(h.code.controls);
  fireEvent.click(retryIn(row()));
  await waitFor(() => expect(stop()).not.toBeNull());
  expect(document.activeElement).toBe(elsewhere);
});

it("reply controls: without a composer to go to, no later reply takes the focus", async () => {
  const h = await open(["controls"], writing(), {
    ...stoppable,
    props: { slots: { composer: () => <p>The host's own</p> } },
  });
  retryIn(row()).focus();
  await h.set([reply("a", "All of it")]);
  expect(document.activeElement).toBe(document.body);
  mend(h.code.controls);
  await h.set([reply("b", "More", { status: "writing" })]);
  fireEvent.click(retryIn(row()));
  await waitFor(() => expect(stop()).not.toBeNull());
  expect(document.activeElement).toBe(document.body);
});

it("reply controls: a load that ends with the reply leaves focus in the composer", async () => {
  const h = await open(["controls"], writing(), stoppable);
  mend(h.code.controls);
  const release = holdCode(h.code.controls);
  press(retryIn(row()));
  h.shown["conversation-a"] = [reply("a", "All of it")];
  await act(async () => {
    release();
    await h.client.refresh();
  });
  await settle();
  expect(stop()).toBeNull();
  expect(document.activeElement).toBe(composer());
});

it("actions drawn after the plan report to the same notice", async () => {
  const restore = installResizeObserver();
  cleanups.push(restore);
  let release!: () => void;
  const h = await open(
    ["actions"],
    [
      reply("a", "A plan", {
        blocks: [
          {
            type: "plan",
            id: "b",
            fallback: "The plan",
            body: { planId: presentationRecord().id },
          } as Block,
        ],
      }),
    ],
    {
      capabilities: ["plans"],
      before: (code) => {
        release = holdCode(code.actions);
      },
    },
  );
  act(() => h.client.setPlan(presentationRecord()));
  const root = document.querySelector<HTMLElement>(".waypoint")!;
  Object.defineProperty(root, "getBoundingClientRect", {
    configurable: true,
    value: () => DOMRect.fromRect({ width: 300, height: 600 }),
  });
  act(() => notifyResize());
  // The code fails once the actions are there, so only they can report it.
  await act(async () => release());
  await settle();
  const actions = document.querySelector('[data-part="messageActions"]')!;
  expect(actions.closest("article")).toBeNull();
  expect(alerts()).toHaveLength(1);
  expect(notice()!.textContent).toContain(PART);
  mend(h.code.actions);
  press(retryIn(notice()!));
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: "Copy" })).toHaveLength(1),
  );
  expect(notice()).toBeNull();
});

it("two chats: a notice is about the parts its own chat shows", async () => {
  const page = await freshPage(["actions", "cards"]);
  const chats = [
    [reply("a", "No card")],
    [reply("b", "Card", { role: "user", blocks: [choice("x")] })],
  ].map((messages, index) => {
    const client = page.createWaypointClient(
      host({ [`c${index}`]: messages }, ["widgets"], {
        conversationId: `c${index}`,
      }),
    );
    cleanups.push(() => client.dispose());
    return client;
  });
  await Promise.all(chats.map((client) => client.ready));
  const hosts = { parts: { messageActions: () => null } };
  render(
    <>
      <div data-testid="actions">
        <page.WaypointChat client={chats[0]!} />
      </div>
      <div data-testid="cards">
        <page.WaypointChat client={chats[1]!} {...hosts} />
      </div>
    </>,
  );
  await settle();
  const [first, second] = ["actions", "cards"].map((id) =>
    screen.getByTestId(id),
  ) as [HTMLElement, HTMLElement];
  expect(alerts(first)).toHaveLength(1);
  expect(alerts(second)).toHaveLength(1);
  mend(page.code.actions);
  mend(page.code.cards);
  press(retryIn(notice(first)!));
  await waitFor(() => expect(notice(first)).toBeNull());
  expect(page.code.actions.asked).toBe(2);
  expect(page.code.cards.asked).toBe(1);
  expect(notice(second)).not.toBeNull();
});

it("the notice outlives its message, and leaves with the conversation or the client", async () => {
  const h = await open(["actions"], [reply("a", "First")]);
  h.shown["conversation-b"] = [];
  await h.set([]);
  expect(notice()).not.toBeNull();
  await act(() => h.client.switchConversation("conversation-b"));
  await settle();
  expect(notice()).toBeNull();
  h.shown["conversation-a"] = [reply("a", "First")];
  await act(() => h.client.switchConversation("conversation-a"));
  await settle();
  expect(notice()).not.toBeNull();
  const next = h.createWaypointClient(host({}));
  cleanups.push(() => next.dispose());
  await next.ready;
  h.show(next);
  await settle();
  expect(notice()).toBeNull();
});

it("the formatting notice outlives the last message whose Markdown failed", async () => {
  const h = await open(["markdown"], [reply("a", "First")]);
  expect(notice()?.textContent).toContain(FORMAT);
  await h.set([]);
  expect(document.querySelector("[data-message-id]")).toBeNull();
  expect(notice()?.textContent).toContain(FORMAT);
  expect(notice()?.textContent).not.toContain(PART);
});

it("a host's own message actions ask for nothing and show no notice", async () => {
  const h = await open(["actions"], [reply("a", "First")], {
    props: { parts: { messageActions: () => <button>Mine</button> } },
  });
  expect(screen.getByRole("button", { name: "Mine" })).toBeTruthy();
  expect(h.code.actions.asked).toBe(0);
  expect(notice()).toBeNull();
});

for (const [name, broken, messages, options, place] of [
  ["attachments", "attachments", [], { extra: { attachments } }, "composer"],
  ["reply controls", "controls", writing(), stoppable, "replyRow"],
  ["Markdown", "markdown", [reply("a", "First")], {}, "transcript"],
  ["message actions", "actions", [reply("a", "First")], {}, "transcript"],
  [
    "cards",
    "cards",
    [reply("a", "Pick", { blocks: [choice("x")] })],
    { capabilities: ["widgets"] },
    "transcript",
  ],
] as const) {
  const fail = async () => {
    const h = await open([broken], [...messages], {
      ...options,
      capabilities: [
        ...("capabilities" in options ? options.capabilities : []),
      ],
    });
    const root = document.querySelector<HTMLElement>(`[data-part="${place}"]`)!;
    return { h, root };
  };
  const start = async () => {
    const { h, root } = await fail();
    const button = retryIn(root);
    mend(h.code[broken]);
    const release = holdCode(h.code[broken]);
    press(button);
    return { h, root, button, release };
  };
  it(`${name}: Retry stays focused and busy, and pressed twice asks once`, async () => {
    const { h, root, button, release } = await start();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(within(root).getByText("Loading").getAttribute("role")).toBe(
      "status",
    );
    press(button);
    await act(async () => release());
    await waitFor(() => expect(alerts(root)).toHaveLength(0));
    expect(h.code[broken].asked).toBe(2);
  });
  it(`${name}: every Retry that fails says to reload the page, and the alert keeps its words`, async () => {
    const { h, root } = await fail();
    const button = retryIn(root);
    const alert = button.closest('[role="alert"]')!;
    const words = alert.textContent;
    // The first failure does not say it.
    expect(root.textContent).not.toContain(RELOAD);
    for (const asked of [2, 3, 4]) {
      press(button);
      const status = within(root).getByText("Loading");
      expect(status.getAttribute("role")).toBe("status");
      await saysReload(status);
      expect(retryIn(root)).toBe(button);
      expect(alert.textContent).toBe(words);
      expect(document.activeElement).toBe(button);
      expect(h.code[broken].asked).toBe(asked);
    }
    mend(h.code[broken]);
    press(button);
    await waitFor(() => expect(alerts(root)).toHaveLength(0));
    expect(root.textContent).not.toContain(RELOAD);
  }, 20_000);
  it(`${name}: focus moved elsewhere during a Retry is left alone`, async () => {
    const { root, release } = await start();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    await act(async () => release());
    await waitFor(() => expect(alerts(root)).toHaveLength(0));
    expect(document.activeElement).toBe(elsewhere);
  });
}

const transcript = () => screen.getByRole("region", { name: "Messages" });
it.each(["markdown", "actions", "cards"] as const)(
  "the notice for %s hands its focus to the transcript",
  async (part) => {
    const h = await open(
      [part],
      [reply("a", "Pick", { blocks: [choice("x")] })],
      { capabilities: ["widgets"] },
    );
    mend(h.code[part]);
    const release = holdCode(h.code[part]);
    const button = retryIn(notice()!);
    press(button);
    await settle();
    expect(retryIn(notice()!)).toBe(button);
    expect(document.activeElement).toBe(button);
    await act(async () => release());
    await waitFor(() => expect(notice()).toBeNull());
    expect(document.activeElement).toBe(transcript());
  },
);

it("several parts fail together: one notice, and Retry asks once for each", async () => {
  const h = await open(
    ["markdown", "actions"],
    [reply("a", "First"), reply("b", "Second")],
  );
  expect(alerts()).toHaveLength(1);
  expect(notice()!.textContent).toContain(FORMAT);
  mend(h.code.markdown);
  const release = holdCode(h.code.actions);
  press(retryIn(notice()!));
  // Formatted again, the messages still miss their actions, which fail again.
  await waitFor(() =>
    expect(document.querySelector("[data-markdown-fallback]")).toBeNull(),
  );
  expect(retryIn(notice()!).getAttribute("aria-busy")).toBe("true");
  await act(async () => release());
  await waitFor(
    () => expect(retryIn(notice()!).getAttribute("aria-busy")).toBeNull(),
    { timeout: 5000 },
  );
  expect(notice()!.textContent).toContain(PART);
  expect(h.code.markdown.asked).toBe(2);
  expect(h.code.actions.asked).toBe(2);
  expect(h.code.cards.asked).toBe(0);
  expect(h.code.controls.asked).toBe(0);
});

it("messages that did not render and actions that did not load share the notice", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const h = await open(["actions"], [reply("a", "First")], {
    before: (code) => {
      code.markdown.throws = true;
    },
  });
  await waitFor(() => expect(notice()!.textContent).toContain(FORMAT));
  expect(alerts()).toHaveLength(1);
  h.code.markdown.throws = false;
  mend(h.code.actions);
  press(retryIn(notice()!));
  await waitFor(() => expect(notice()).toBeNull());
  expect(screen.getByText("First").closest("[data-markdown-fallback]")).toBe(
    null,
  );
  expect(h.code.markdown.asked).toBe(1);
  expect(h.code.actions.asked).toBe(2);
});

it("Retry with nothing but a blank message keeps the notice, the focus and the loading line", async () => {
  const h = await open(["markdown"], [reply("a", "  \n ")]);
  mend(h.code.markdown);
  const release = holdCode(h.code.markdown);
  const button = retryIn(notice()!);
  press(button);
  await settle();
  expect(document.activeElement).toBe(button);
  const message = document.querySelector("article")!;
  expect(message.textContent).toContain("Loading message");
  expect(message.hasAttribute("data-body-unavailable")).toBe(false);
  await act(async () => release());
  await waitFor(() => expect(notice()).toBeNull());
});

it("a message that asks by itself after a failure does not look like a Retry", async () => {
  const h = await open(["markdown"], [reply("a", "First")]);
  const release = holdCode(h.code.markdown);
  await h.set([reply("a", "First"), reply("b", "Second")]);
  expect(h.code.markdown.asked).toBe(2);
  const button = retryIn(notice()!);
  expect(button.getAttribute("aria-busy")).toBeNull();
  expect(screen.queryByText("Loading")).toBeNull();
  // A press meanwhile waits for the same request.
  press(button);
  expect(button.getAttribute("aria-busy")).toBe("true");
  await act(async () => release());
  await waitFor(() => expect(button.getAttribute("aria-busy")).toBeNull(), {
    timeout: 5000,
  });
  expect(h.code.markdown.asked).toBe(2);
  expect(notice()).not.toBeNull();
});

it("only a Retry brings the reload sentence, and a request of the chat's own leaves it", async () => {
  const h = await open(["markdown"], [reply("a", "First")]);
  const next = async (id: string) => {
    const { asked } = h.code.markdown;
    await h.set([...h.shown["conversation-a"]!, reply(id, id)]);
    await waitFor(() => expect(h.code.markdown.failed).toBe(asked + 1));
    await settle();
  };
  await next("b");
  expect(notice()!.textContent).not.toContain(RELOAD);
  press(retryIn(notice()!));
  const status = within(notice()!).getByText("Loading");
  await saysReload(status);
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((seen) => void changes.push(...seen));
  observer.observe(notice()!, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  await next("c");
  observer.disconnect();
  expect(changes).toHaveLength(0);
  expect(status.isConnected).toBe(true);
  expect(status.textContent).toBe(RELOAD);
});

it("messages that still do not render do not say to reload the page", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const h = await open([], [reply("a", "First")], {
    before: (code) => {
      code.markdown.throws = true;
    },
  });
  await waitFor(() => expect(notice()!.textContent).toContain(FORMAT));
  press(retryIn(notice()!));
  await settle(600);
  expect(notice()!.textContent).toContain(FORMAT);
  expect(notice()!.textContent).not.toContain(RELOAD);
  expect(h.code.markdown.asked).toBe(1);
});

for (const [name, at] of [
  ["its text", (text: string) => ({ content: text })],
  [
    "a block in it",
    (text: string) => ({
      content: "",
      blocks: [
        { type: "markdown", id: "b", fallback: "", body: { text } } as Block,
      ],
    }),
  ],
] as const)
  it(`a reply written while Markdown is missing asks again once it ends (${name})`, async () => {
    const part = (text: string, status: Message["status"]) => [
      reply("a", "", { status, ...at(text) }),
    ];
    const h = await open(["markdown"], part("One", "writing"));
    const before = h.code.markdown.asked;
    await h.set(part("One two", "writing"));
    await h.set(part("One two three", "writing"));
    expect(h.code.markdown.asked).toBe(before);
    expect(document.body.textContent).toContain("One two three");
    mend(h.code.markdown);
    await h.set(part("One two three", "completed"));
    expect(h.code.markdown.asked).toBe(before + 1);
    await waitFor(() => expect(notice()).toBeNull());
  });
