// @vitest-environment jsdom
import { it, expect, afterEach, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
  act,
  within,
} from "@testing-library/react";
import {
  WaypointChat,
  WaypointProvider,
  useComposer,
  useConversation,
  type WaypointChatProps,
} from "../../src/react/index";
import {
  createWaypointClient,
  createMemoryStorage,
  ConversationReadError,
  type TransportEvent,
} from "../../src/core/client";
import { createPortal } from "react-dom";
import { useState } from "react";
import type { ButtonProps } from "../../src/react/ui";
import { createFormSession } from "../../src/core/form-session";
import { config, flush, deferred } from "../support/client";
import samples from "../protocol/samples.json";
import type { ImmediateDraft } from "../../src/protocol/generated";
afterEach(cleanup);
it.each([
  ["", "Suggested"],
  [" \n\t", "Suggested"],
  ["Keep", "Keep Suggested"],
  ["Keep ", "Keep Suggested"],
  ["Keep\n", "Keep\nSuggested"],
  ["Keep\t", "Keep\tSuggested"],
])(
  "inserts a suggestion after %j and places the caret at the end",
  async (draft, expected) => {
    const client = createWaypointClient(config());
    await client.ready;
    await client.setDraft(draft);
    render(<WaypointChat client={client} suggestions={["Suggested"]} />);
    const field = screen.getByRole("textbox", {
      name: "Message",
    }) as HTMLTextAreaElement;
    const button = screen.getByRole("button", { name: "Suggested" });
    button.focus();
    fireEvent.click(button);
    expect(client.getSnapshot().draft).toBe(expected);
    expect(field.value).toBe(expected);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(expected.length);
    expect(field.selectionEnd).toBe(expected.length);
    client.dispose();
  },
);
it("ignores the second click of a suggestion double click but accepts separate presses", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  render(<WaypointChat client={client} suggestions={["Suggested"]} />);
  const button = screen.getByRole("button", { name: "Suggested" });
  fireEvent.click(button, { detail: 1 });
  button.focus();
  fireEvent.click(button, { detail: 2 });
  expect(client.getSnapshot().draft).toBe("Suggested");
  const field = screen.getByRole("textbox", {
    name: "Message",
  }) as HTMLTextAreaElement;
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([9, 9]);
  fireEvent.click(button, { detail: 1 });
  expect(client.getSnapshot().draft).toBe("Suggested Suggested");
  client.dispose();
});
it.each(
  ["stock", "own", "wrapped", "remounted"].flatMap((composer) =>
    ["accepted", "refused", "throws", "disposed"].map((outcome) => ({
      composer,
      outcome,
    })),
  ),
)(
  "keeps submitted input while $composer composer checks a send ending $outcome",
  async ({ composer, outcome }) => {
    const check = deferred<false | undefined>();
    const beforeSend = vi.fn(() => check.promise);
    const storage = createMemoryStorage();
    const inner = createWaypointClient(config({ beforeSend, storage }));
    const client =
      composer === "wrapped"
        ? { ...inner, setDraft: (text: string) => inner.setDraft(text) }
        : inner;
    try {
      await client.ready;
      await client.setDraft("Captured");
      const chat = () => (
        <WaypointChat
          client={client}
          suggestions={["Suggested"]}
          slots={
            composer === "own"
              ? {
                  composer: () => (
                    <button onClick={() => void client.send()}>Own send</button>
                  ),
                }
              : undefined
          }
        />
      );
      const mounted = render(chat());
      fireEvent.click(
        screen.getByRole("button", {
          name: composer === "own" ? "Own send" : "Send",
        }),
      );
      await waitFor(() => expect(beforeSend).toHaveBeenCalledTimes(1));
      if (composer === "remounted") {
        mounted.unmount();
        render(chat());
      }
      const suggestion = screen.getByRole("button", { name: "Suggested" });
      expect(suggestion.getAttribute("aria-disabled")).toBe("true");
      expect(
        document.getElementById(suggestion.getAttribute("aria-describedby")!)
          ?.textContent,
      ).toBe("Sending");
      expect(suggestion.hasAttribute("disabled")).toBe(false);
      suggestion.focus();
      fireEvent.click(suggestion);
      expect(document.activeElement).toBe(suggestion);
      expect(inner.getSnapshot().draft).toBe("Captured");
      await act(async () => {
        if (outcome === "disposed") inner.dispose();
        if (outcome === "throws") check.reject(new Error("check failed"));
        else check.resolve(outcome === "accepted" ? undefined : false);
        await flush();
      });
      expect(inner.getSnapshot().draft).toBe(
        outcome === "accepted" ? "" : "Captured",
      );
      const reopened = createWaypointClient(config({ storage }));
      await reopened.ready;
      expect(reopened.getSnapshot().draft).toBe(
        outcome === "accepted" ? "" : "Captured",
      );
      reopened.dispose();
    } finally {
      check.resolve(false);
      inner.dispose();
    }
  },
);

it.each(["", " \n\t"])(
  "fills %j during an open send without clearing the new input",
  async (empty) => {
    const check = deferred<undefined>();
    const beforeSend = vi.fn(() => check.promise);
    const client = createWaypointClient(config({ beforeSend }));
    try {
      await client.ready;
      await client.setDraft("Captured");
      render(<WaypointChat client={client} suggestions={["Suggested"]} />);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(beforeSend).toHaveBeenCalledTimes(1));
      await act(async () => {
        await client.setDraft(empty);
      });
      const suggestion = screen.getByRole("button", { name: "Suggested" });
      expect(suggestion.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(suggestion);
      expect(client.getSnapshot().draft).toBe("Suggested");
      await act(async () => {
        check.resolve(undefined);
        await flush();
      });
      expect(client.getSnapshot().draft).toBe("Suggested");
    } finally {
      check.resolve(undefined);
      client.dispose();
    }
  },
);

it.each(["accepted", "refused"])(
  "keeps appended text after returning to a form request ending %s",
  async (outcome) => {
    const delivery = deferred<{ id: string }>();
    const base = config({
      formSession: createFormSession({
        fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
        ids: () => "request",
      }),
    });
    const send = vi.fn(() => delivery.promise);
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        send,
        negotiate: async () => ({
          protocol: "1.1",
          capabilities: ["form-fill"],
        }),
        read: async (id) => ({
          protocol: "1.1",
          id,
          title: "Form",
          mode: "form-fill",
          messages: [],
        }),
      },
    });
    try {
      await client.ready;
      await client.setDraft("Captured");
      render(<WaypointChat client={client} suggestions={["Suggested"]} />);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      const button = screen.getByRole("button", { name: "Suggested" });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(button);
      expect(client.getSnapshot().draft).toBe("Captured");
      await act(async () => {
        await client.switchConversation("other");
        await client.switchConversation("conversation-a");
      });
      expect(client.getSnapshot().sending).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Suggested" }));
      expect(client.getSnapshot().draft).toBe("Captured Suggested");
      await act(async () => {
        if (outcome === "accepted") delivery.resolve({ id: "accepted" });
        else delivery.reject({ code: "refused" });
        await flush();
      });
      expect(client.getSnapshot().draft).toBe("Captured Suggested");
    } finally {
      delivery.resolve({ id: "cleanup" });
      client.dispose();
    }
  },
);

it("checks suggestion availability against the current snapshot before React renders", async () => {
  const check = deferred<false>();
  const beforeSend = vi.fn(() => check.promise);
  const client = createWaypointClient(config({ beforeSend }));
  try {
    await client.ready;
    await client.setDraft("Captured");
    render(<WaypointChat client={client} suggestions={["Suggested"]} />);
    const button = screen.getByRole("button", { name: "Suggested" });
    await act(async () => {
      void client.send();
      await flush();
      button.click();
    });
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(client.getSnapshot().draft).toBe("Captured");
  } finally {
    check.resolve(false);
    await act(async () => {
      await flush();
    });
    client.dispose();
  }
});

it.each(["", "Foreign text"])(
  "preserves another tab's %j after a send is refused",
  async (foreign) => {
    const storage = createMemoryStorage();
    const check = deferred<false>();
    const beforeSend = vi.fn(() => check.promise);
    const client = createWaypointClient(config({ storage, beforeSend }));
    const other = createWaypointClient(config({ storage }));
    try {
      await Promise.all([client.ready, other.ready]);
      await client.setDraft("Captured");
      render(<WaypointChat client={client} suggestions={["Suggested"]} />);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(beforeSend).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole("button", { name: "Suggested" }));
      await other.setDraft(foreign);
      await act(async () => {
        check.resolve(false);
        await flush();
        await client.switchConversation("other");
        await client.switchConversation("conversation-a");
      });
      expect(client.getSnapshot().draft).toBe(foreign);
      const reload = createWaypointClient(config({ storage }));
      await reload.ready;
      expect(reload.getSnapshot().draft).toBe(foreign);
      reload.dispose();
    } finally {
      check.resolve(false);
      client.dispose();
      other.dispose();
    }
  },
);

it.each(["", "Replacement"])(
  "keeps an explicit clear during a refused send before %s",
  async (later) => {
    const checking = deferred<false>();
    const beforeSend = vi.fn(() => checking.promise);
    const client = createWaypointClient(config({ beforeSend }));
    try {
      await client.ready;
      await client.setDraft("Captured");
      const sending = client.send();
      await waitFor(() => expect(beforeSend).toHaveBeenCalledTimes(1));
      await client.setDraft("");
      if (later) await client.setDraft(later);
      checking.resolve(false);
      await sending;
      expect(client.getSnapshot().draft).toBe(later);
    } finally {
      checking.resolve(false);
      client.dispose();
    }
  },
);

it("inserts consecutive suggestions using the current draft", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  render(<WaypointChat client={client} suggestions={["One", "Two"]} />);
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "One" }));
    fireEvent.click(screen.getByRole("button", { name: "Two" }));
  });
  expect(client.getSnapshot().draft).toBe("One Two");
  client.dispose();
});
it("sends with Enter, preserves Shift/IME input, scopes shortcuts and supports hooks-only UI", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  render(<WaypointChat client={client} />);
  const field = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(field, { target: { value: "Hello" } });
  fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
  expect(client.getSnapshot().draft).toBe("Hello");
  field.blur();
  fireEvent.keyDown(document.body, { key: "/" });
  expect(document.activeElement).not.toBe(field);
  field.focus();
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(client.getSnapshot().draft).toBe(""));
  cleanup();
  function Custom() {
    const composer = useComposer();
    const conversation = useConversation();
    return (
      <>
        <p>{conversation.conversationId}</p>
        <button
          onClick={() => {
            void composer.setDraft("Custom").then(() => composer.send());
          }}
        >
          Custom send
        </button>
      </>
    );
  }
  render(
    <WaypointProvider client={client}>
      <Custom />
    </WaypointProvider>,
  );
  fireEvent.click(screen.getByText("Custom send"));
  await waitFor(() => expect(client.getSnapshot().draft).toBe(""));
  client.dispose();
});
it.each([
  { send: "Enter", key: "Enter", ctrlKey: false },
  { send: "Ctrl+Enter", key: "Enter", ctrlKey: true },
])(
  "does not send or insert a line break for repeated $send",
  async ({ send, key, ctrlKey }) => {
    const cfg = config();
    cfg.transport.send = vi.fn(cfg.transport.send);
    const client = createWaypointClient(cfg);
    await client.ready;
    await client.setDraft("Keep");
    render(<WaypointChat client={client} shortcuts={{ send }} />);
    const field = screen.getByRole("textbox", { name: "Message" });
    field.focus();
    expect(fireEvent.keyDown(field, { key, ctrlKey, repeat: true })).toBe(
      false,
    );
    expect(client.getSnapshot().draft).toBe("Keep");
    await flush();
    expect(cfg.transport.send).not.toHaveBeenCalled();
    for (const input of [
      { shiftKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      expect(
        fireEvent.keyDown(field, { key, ctrlKey, repeat: true, ...input }),
      ).toBe(true);
      expect(client.getSnapshot().draft).toBe("Keep");
    }
    client.dispose();
  },
);
it("capabilities hide unavailable UI and theme changes preserve draft, plan and focus", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const view = render(<WaypointChat client={client} colorScheme="light" />);
  const field = screen.getByRole("textbox", { name: "Message" });
  field.focus();
  fireEvent.change(field, { target: { value: "Keep" } });
  view.rerender(<WaypointChat client={client} colorScheme="dark" dir="rtl" />);
  expect(screen.getByRole("textbox", { name: "Message" })).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(client.getSnapshot().draft).toBe("Keep");
  expect(view.container.querySelector('[dir="rtl"]')).not.toBeNull();
  client.dispose();
});
it("one announcement per failure and a replacement composer leaves unrelated markup identical", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const view = render(<WaypointChat client={client} />);
  const baseline = view.container.querySelector(
    '[data-part="topBar"]',
  )!.outerHTML;
  view.rerender(
    <WaypointChat
      client={client}
      slots={{ composer: () => <p>Replacement</p> }}
    />,
  );
  expect(view.container.querySelector('[data-part="topBar"]')!.outerHTML).toBe(
    baseline,
  );
  client.report({ code: "refused", id: "p" });
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      "The site refused this request.",
    ),
  );
  client.dispose();
});

it("keeps recovery visible and controls disabled after another problem replaces the notice", async () => {
  const cfg = config();
  let recovered = false;
  cfg.transport.read = async (id) => {
    if (!recovered) throw new Error("Read unavailable");
    return { protocol: "1.0", id, title: "Chat", messages: [] };
  };
  cfg.transport.send = vi.fn().mockRejectedValue(new Error("Send unavailable"));
  let listener!: (event: TransportEvent) => void;
  cfg.transport.subscribe = (_id, fn) => {
    listener = fn;
    return () => {};
  };
  const client = createWaypointClient(cfg);
  await client.ready;
  await client.setDraft("Failed row");
  await client.send();
  // The send resolves once the row is queued; the row settles when its
  // delivery does, and the buttons read that settled state.
  await flush();
  await client.setDraft("Keep draft");
  for (let sequence = 1; sequence <= 128; sequence++)
    listener({
      type: "frame",
      frame: {
        protocol: "1.0",
        type: "plan.draft",
        sequence,
        messageId: "held",
        plan: samples.ImmediateDraft as ImmediateDraft,
      },
    });
  render(<WaypointChat client={client} />);
  const field = screen.getByRole("textbox", {
    name: "Message",
  }) as HTMLTextAreaElement;
  expect(field.disabled).toBe(true);
  expect(
    (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(document.querySelector("[data-announcement]")?.textContent).toContain(
    "does not stop a server turn",
  );
  act(() => client.report({ code: "unavailable", id: "storage-write" }));
  expect(document.querySelector("[data-announcement]")?.textContent).toContain(
    "does not stop a server turn",
  );
  expect(
    screen.getByRole("button", { name: "Reload conversation" }),
  ).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Reload conversation" }));
  await waitFor(() =>
    expect(client.getSnapshot().problem?.id).toBe("conversation-read"),
  );
  expect(field.disabled).toBe(true);
  expect(
    screen.getByRole("button", { name: "Reload conversation" }),
  ).toBeDefined();
  recovered = true;
  fireEvent.click(screen.getByRole("button", { name: "Reload conversation" }));
  await waitFor(() => expect(field.disabled).toBe(false));
  expect(field.value).toBe("Keep draft");
  expect(
    (screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  expect(
    screen.queryByRole("button", { name: "Reload conversation" }),
  ).toBeNull();
  client.dispose();
});

for (const mode of ["ordinary", "form-fill"] as const)
  it(`disables ${mode} controls with a reason while the conversation is missing`, async () => {
    const cfg = config();
    cfg.transport.negotiate = async () => ({
      protocol: "1.1",
      capabilities: ["form-fill"],
    });
    cfg.formSession = createFormSession({
      fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
      ids: () => "request-a",
    });
    const read = async (id: string) => ({
      protocol: "1.1",
      id,
      title: "Form",
      messages: [],
      ...(mode === "form-fill" ? { mode, field: "title" } : {}),
    });
    cfg.transport.read = read;
    cfg.transport.send = vi
      .fn()
      .mockRejectedValue(new Error("Send unavailable"));
    const client = createWaypointClient(cfg);
    await client.ready;
    await client.setDraft("Keep draft");
    await client.send();
    await client.setDraft("Keep draft");
    render(<WaypointChat client={client} />);
    await act(async () => {
      cfg.transport.read = async (id) => {
        throw new ConversationReadError(id, 404);
      };
      await client.refresh();
    });
    const field = screen.getByRole("textbox", {
      name: "Message",
    }) as HTMLTextAreaElement;
    expect(field.disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    if (mode === "ordinary")
      expect(
        (screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    expect(screen.getByText(/This conversation is unavailable/)).toBeDefined();
    cfg.transport.read = read;
    fireEvent.click(
      screen.getByRole("button", { name: "Reload conversation" }),
    );
    await waitFor(() => expect(field.disabled).toBe(false));
    expect(field.value).toBe("Keep draft");
    expect(
      (screen.getByRole("button", { name: "Send" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    client.dispose();
  });

it("shows one alert for a conversation that is gone", async () => {
  const cfg = config();
  const client = createWaypointClient(cfg);
  await client.ready;
  render(<WaypointChat client={client} />);
  await act(async () => {
    cfg.transport.read = async (id) => {
      throw new ConversationReadError(id, 404);
    };
    await client.refresh();
  });
  expect(client.getSnapshot().problem?.id).toBe("conversation-read");
  const alert = screen.getByRole("alert");
  expect(alert.children).toHaveLength(1);
  expect(alert.textContent).toContain("This conversation is unavailable");
  expect(
    within(alert).getByRole("button", { name: "Reload conversation" }),
  ).toBeDefined();
  client.dispose();
});
it("marks a withdrawal as pending until its commit lands, then offers the text to edit or discard", async () => {
  let releaseWrite: (() => void) | undefined;
  let holdWrites = false;
  const values = new Map<string, string>();
  const base = config();
  const client = createWaypointClient({
    ...base,
    storage: {
      get: async (key) => values.get(key) ?? null,
      set: async (key, value) => {
        if (holdWrites)
          await new Promise<void>((resolve) => (releaseWrite = resolve));
        values.set(key, value);
      },
      remove: async (key) => {
        values.delete(key);
      },
    },
    transport: {
      ...base.transport,
      send: async () => {
        throw { code: "retryable", id: "send" };
      },
    },
  });
  await client.ready;
  await client.setDraft("Queued text");
  await client.send();
  // The send resolves once the row is queued; the row settles when its
  // delivery does, and a settled refusal can be withdrawn.
  await flush();
  render(<WaypointChat client={client} />);
  const withdraw = screen.getByRole("button", {
    name: "Withdraw",
  }) as HTMLButtonElement;
  holdWrites = true;
  fireEvent.click(withdraw);
  await waitFor(() => expect(withdraw.disabled).toBe(true));
  expect(client.getSnapshot().draft).toBe("");
  holdWrites = false;
  act(() => releaseWrite!());
  const restored = await screen.findByRole("region", {
    name: "Withdrawn messages",
  });
  expect(client.getSnapshot().draft).toBe("");
  expect(client.getSnapshot().pending).toEqual([]);
  expect(client.getSnapshot().withdrawing).toEqual([]);
  fireEvent.click(within(restored).getByRole("button", { name: "Edit" }));
  await waitFor(() => expect(client.getSnapshot().draft).toBe("Queued text"));
  expect(client.getSnapshot().restored).toHaveLength(1);
  fireEvent.click(within(restored).getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(client.getSnapshot().restored).toEqual([]));
  client.dispose();
});

const shortcutClients = new Set<ReturnType<typeof createWaypointClient>>();
afterEach(() => {
  for (const client of shortcutClients) client.dispose();
  shortcutClients.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
async function shortcutChat(
  shortcuts?: WaypointChatProps["shortcuts"],
  modal = false,
) {
  const cfg = config();
  const send = vi.fn(cfg.transport.send);
  cfg.transport.send = send;
  const client = createWaypointClient(cfg);
  shortcutClients.add(client);
  await client.ready;
  const view = render(
    <WaypointChat
      client={client}
      shortcuts={shortcuts}
      quota={
        <>
          <button type="button">Shortcut target</button>
          {modal ? (
            <div role="dialog" aria-modal="true">
              <button type="button">Modal target</button>
            </div>
          ) : null}
        </>
      }
    />,
  );
  const composer = within(view.container).getByRole("textbox", {
    name: "Message",
  }) as HTMLTextAreaElement;
  const target = within(view.container).getByRole("button", {
    name: "Shortcut target",
  });
  const root = view.container.querySelector<HTMLElement>(".waypoint")!;
  const focus = (element: HTMLElement) => act(() => element.focus());
  focus(target);
  await act(async () => {
    await client.setDraft("Keep this draft");
  });
  return { client, composer, target, root, send, view, focus };
}
const shortcutEvent = (
  target: Element,
  key: string,
  modifiers: KeyboardEventInit = {},
) => fireEvent.keyDown(target, { key, ...modifiers });

it("focusComposerMatchesExactCombination", async () => {
  const h = await shortcutChat({ focusComposer: "Ctrl+Alt+k" });
  expect(shortcutEvent(h.target, "k", { ctrlKey: true, altKey: true })).toBe(
    false,
  );
  expect(document.activeElement).toBe(h.composer);
  expect(h.send).not.toHaveBeenCalled();
});
it("focusComposerRejectsExtraModifiers", async () => {
  for (const modifier of ["ctrlKey", "altKey", "shiftKey", "metaKey"]) {
    const h = await shortcutChat();
    expect(shortcutEvent(h.target, "/", { [modifier]: true })).toBe(true);
    expect(document.activeElement).toBe(h.target);
    cleanup();
  }
});
it("focusComposerRejectsMissingModifiers", async () => {
  const h = await shortcutChat({ focusComposer: "Ctrl+Alt+k" });
  for (const modifiers of [{}, { ctrlKey: true }, { altKey: true }]) {
    expect(shortcutEvent(h.target, "k", modifiers)).toBe(true);
    expect(document.activeElement).toBe(h.target);
  }
});
it("focusComposerResolvesModForPlatform", async () => {
  for (const platform of ["MacIntel", "Linux x86_64"]) {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const h = await shortcutChat({ focusComposer: "Mod+k" });
    const apple = platform === "MacIntel";
    expect(
      shortcutEvent(h.target, "k", { ctrlKey: apple, metaKey: !apple }),
    ).toBe(true);
    expect(shortcutEvent(h.target, "k", { ctrlKey: true, metaKey: true })).toBe(
      true,
    );
    expect(document.activeElement).toBe(h.target);
    expect(
      shortcutEvent(h.target, "k", { ctrlKey: !apple, metaKey: apple }),
    ).toBe(false);
    expect(document.activeElement).toBe(h.composer);
    cleanup();
  }
});
it("focusComposerPreservesEnterOwnership", async () => {
  const h = await shortcutChat();
  expect(shortcutEvent(h.target, "Enter")).toBe(true);
  h.view.rerender(
    <WaypointChat
      client={h.client}
      shortcuts={{ focusComposer: "Enter" }}
      quota={<button>Shortcut target</button>}
    />,
  );
  expect(shortcutEvent(h.target, "Enter")).toBe(false);
  expect(document.activeElement).toBe(h.composer);
  expect(shortcutEvent(h.composer, "Enter")).toBe(false);
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
});
it("focusComposerPreservesShiftEnterInput", async () => {
  const h = await shortcutChat({ focusComposer: "Shift+Enter" });
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "Enter", { shiftKey: true })).toBe(true);
  expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  expect(h.send).not.toHaveBeenCalled();
  h.focus(h.target);
  expect(shortcutEvent(h.target, "Enter", { shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(h.composer);
});
it("focusComposerIgnoresComposition", async () => {
  const h = await shortcutChat();
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(shortcutEvent(h.target, "/", composition)).toBe(true);
    expect(document.activeElement).toBe(h.target);
  }
});
it("focusComposerRequiresOwnedEventAndFocus", async () => {
  const h = await shortcutChat({ global: true });
  const other = await shortcutChat({ global: true });
  other.focus(other.target);
  expect(shortcutEvent(h.target, "/")).toBe(true);
  expect(document.activeElement).toBe(other.target);
  h.focus(h.target);
  expect(shortcutEvent(document.body, "/")).toBe(true);
  expect(document.activeElement).toBe(h.target);
  expect(shortcutEvent(other.target, "/")).toBe(true);
  expect(document.activeElement).toBe(h.target);
});
it("focusComposerLeavesEditableFieldsAlone", async () => {
  const h = await shortcutChat();
  const fields = [h.composer];
  for (const tag of ["input", "textarea", "select", "div", "span"]) {
    const element = document.createElement(tag);
    if (tag === "div") element.setAttribute("contenteditable", "true");
    if (tag === "span") element.setAttribute("role", "listbox");
    element.tabIndex = 0;
    h.root.append(element);
    fields.push(element as HTMLTextAreaElement);
  }
  for (const field of fields) {
    h.focus(field);
    expect(shortcutEvent(field, "/")).toBe(true);
    expect(shortcutEvent(h.target, "/")).toBe(true);
    expect(document.activeElement).toBe(field);
  }
  expect(h.send).not.toHaveBeenCalled();
});
it("focusComposerRespectsModalDrawer", async () => {
  const h = await shortcutChat(undefined, true);
  const modal = within(h.view.container).getByRole("button", {
    name: "Modal target",
  });
  h.focus(modal);
  expect(shortcutEvent(modal, "/")).toBe(true);
  expect(shortcutEvent(h.target, "/")).toBe(true);
  expect(document.activeElement).toBe(modal);
  h.focus(h.target);
  expect(shortcutEvent(h.target, "/")).toBe(true);
  expect(document.activeElement).toBe(h.target);
});
it("focusComposerDisablesInvalidBinding", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const production of [false, true]) {
    vi.stubEnv("NODE_ENV", production ? "production" : "test");
    for (const binding of ["Cmd+k", "Ctrl+"]) {
      warn.mockClear();
      const h = await shortcutChat({ focusComposer: binding });
      expect(shortcutEvent(h.target, "k", { ctrlKey: true })).toBe(true);
      expect(document.activeElement).toBe(h.target);
      if (production) expect(warn).not.toHaveBeenCalled();
      else
        expect(
          warn.mock.calls.some(([text]) =>
            String(text).includes("shortcuts.focusComposer"),
          ),
        ).toBe(true);
      cleanup();
    }
  }
});
it("focusComposerHonorsDisabledBinding", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const h = await shortcutChat({ focusComposer: false });
  expect(shortcutEvent(h.target, "/")).toBe(true);
  expect(document.activeElement).toBe(h.target);
  expect(warn).not.toHaveBeenCalled();
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "Enter")).toBe(false);
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
});
it("sendMatchesExactCombination", async () => {
  const h = await shortcutChat({ send: "Ctrl+Alt+k" });
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "k", { ctrlKey: true, altKey: true })).toBe(
    false,
  );
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
  expect(h.client.getSnapshot().draft).toBe("");
});
it("sendRejectsExtraModifiers", async () => {
  const h = await shortcutChat();
  h.focus(h.composer);
  for (const modifier of ["ctrlKey", "altKey", "shiftKey", "metaKey"]) {
    expect(shortcutEvent(h.composer, "Enter", { [modifier]: true })).toBe(true);
    expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  }
  expect(h.send).not.toHaveBeenCalled();
});
it("sendRejectsMissingModifiers", async () => {
  const h = await shortcutChat({ send: "Ctrl+Alt+k" });
  h.focus(h.composer);
  for (const modifiers of [{}, { ctrlKey: true }, { altKey: true }]) {
    expect(shortcutEvent(h.composer, "k", modifiers)).toBe(true);
    expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  }
  expect(h.send).not.toHaveBeenCalled();
});
it("sendResolvesModForPlatform", async () => {
  for (const platform of ["MacIntel", "Linux x86_64"]) {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const h = await shortcutChat({ send: "Mod+Enter" });
    h.focus(h.composer);
    const apple = platform === "MacIntel";
    expect(
      shortcutEvent(h.composer, "Enter", { ctrlKey: apple, metaKey: !apple }),
    ).toBe(true);
    expect(
      shortcutEvent(h.composer, "Enter", { ctrlKey: true, metaKey: true }),
    ).toBe(true);
    expect(h.send).not.toHaveBeenCalled();
    expect(
      shortcutEvent(h.composer, "Enter", { ctrlKey: !apple, metaKey: apple }),
    ).toBe(false);
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    cleanup();
  }
});
it("sendPreservesDefaultEnterAndCustomBinding", async () => {
  const h = await shortcutChat();
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "Enter")).toBe(false);
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
  h.view.rerender(
    <WaypointChat client={h.client} shortcuts={{ send: "Mod+Enter" }} />,
  );
  await act(async () => {
    await h.client.setDraft("Custom draft");
  });
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "Enter")).toBe(true);
  expect(h.client.getSnapshot().draft).toBe("Custom draft");
  expect(h.send).toHaveBeenCalledTimes(1);
});
it("sendReservesShiftEnterForNewline", async () => {
  const h = await shortcutChat({ send: "Shift+Enter" });
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "Enter", { shiftKey: true })).toBe(true);
  expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  expect(h.send).not.toHaveBeenCalled();
  h.view.rerender(
    <WaypointChat client={h.client} shortcuts={{ send: "Shift+k" }} />,
  );
  expect(shortcutEvent(h.composer, "K", { shiftKey: true })).toBe(false);
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
});
it("sendIgnoresComposition", async () => {
  const h = await shortcutChat();
  h.focus(h.composer);
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(shortcutEvent(h.composer, "Enter", composition)).toBe(true);
    expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  }
  expect(h.send).not.toHaveBeenCalled();
});
it("sendRequiresOwnedComposerEventAndFocus", async () => {
  const h = await shortcutChat({ global: true });
  const other = await shortcutChat();
  other.focus(other.composer);
  expect(shortcutEvent(h.composer, "Enter")).toBe(true);
  expect(shortcutEvent(h.target, "Enter")).toBe(true);
  expect(shortcutEvent(document.body, "Enter")).toBe(true);
  expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  expect(h.send).not.toHaveBeenCalled();
  h.focus(h.target);
  expect(shortcutEvent(other.composer, "Enter")).toBe(true);
  expect(other.send).not.toHaveBeenCalled();
});
it("sendAllowsOnlyItsOwnEditableComposer", async () => {
  const h = await shortcutChat();
  const other = await shortcutChat();
  for (const tag of ["input", "textarea", "select", "div"]) {
    const element = document.createElement(tag);
    element.tabIndex = 0;
    if (tag === "div") element.setAttribute("contenteditable", "true");
    h.root.append(element);
    h.focus(element);
    expect(shortcutEvent(element, "Enter")).toBe(true);
    expect(shortcutEvent(h.composer, "Enter")).toBe(true);
    expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  }
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "Enter")).toBe(false);
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
  expect(other.send).not.toHaveBeenCalled();
  expect(other.client.getSnapshot().draft).toBe("Keep this draft");
});
it("sendRespectsModalDrawer", async () => {
  const h = await shortcutChat(undefined, true);
  const modal = within(h.view.container).getByRole("button", {
    name: "Modal target",
  });
  h.focus(modal);
  expect(shortcutEvent(modal, "Enter")).toBe(true);
  expect(shortcutEvent(h.composer, "Enter")).toBe(true);
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "Enter")).toBe(true);
  expect(h.send).not.toHaveBeenCalled();
  expect(h.client.getSnapshot().draft).toBe("Keep this draft");
});
it("sendDisablesInvalidBinding", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const production of [false, true]) {
    vi.stubEnv("NODE_ENV", production ? "production" : "test");
    for (const binding of ["Cmd+Enter", "Ctrl+"]) {
      warn.mockClear();
      const h = await shortcutChat({ send: binding });
      h.focus(h.composer);
      expect(shortcutEvent(h.composer, "Enter", { ctrlKey: true })).toBe(true);
      expect(h.client.getSnapshot().draft).toBe("Keep this draft");
      expect(h.send).not.toHaveBeenCalled();
      if (production) expect(warn).not.toHaveBeenCalled();
      else
        expect(
          warn.mock.calls.some(([text]) =>
            String(text).includes("shortcuts.send"),
          ),
        ).toBe(true);
      cleanup();
    }
  }
});
it("sendHonorsDisabledBinding", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const h = await shortcutChat({ send: false });
  h.focus(h.composer);
  expect(shortcutEvent(h.composer, "Enter")).toBe(true);
  expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  expect(h.send).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
  h.focus(h.target);
  expect(shortcutEvent(h.target, "/")).toBe(false);
  expect(document.activeElement).toBe(h.composer);
  fireEvent.click(
    within(h.view.container).getByRole("button", { name: "Send" }),
  );
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
});
it("handledShortcutEventsKeepTheirOwner", async () => {
  const h = await shortcutChat();
  h.target.addEventListener("keydown", (event) => event.preventDefault());
  expect(shortcutEvent(h.target, "/")).toBe(false);
  expect(document.activeElement).toBe(h.target);
  h.focus(h.composer);
  h.composer.addEventListener("keydown", (event) => event.preventDefault());
  await act(async () => {
    expect(shortcutEvent(h.composer, "Enter")).toBe(false);
    await flush();
  });
  expect(h.send).not.toHaveBeenCalled();
  expect(h.client.getSnapshot().draft).toBe("Keep this draft");
});
it("shortcutBindingsUpdateWithoutStaleMatches", async () => {
  const h = await shortcutChat({ focusComposer: "Alt+k", send: "Alt+Enter" });
  h.view.rerender(
    <WaypointChat
      client={h.client}
      shortcuts={{ focusComposer: "Ctrl+k", send: "Ctrl+Enter" }}
      quota={<button>Shortcut target</button>}
    />,
  );
  expect(shortcutEvent(h.target, "k", { altKey: true })).toBe(true);
  expect(shortcutEvent(h.target, "k", { ctrlKey: true })).toBe(false);
  expect(shortcutEvent(h.composer, "Enter", { altKey: true })).toBe(true);
  expect(shortcutEvent(h.composer, "Enter", { ctrlKey: true })).toBe(false);
  await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
});

it("portalledShortcutTargetsRequireChatOwnership", async () => {
  const h = await shortcutChat();
  h.view.rerender(
    <WaypointChat
      client={h.client}
      quota={
        <>
          <button>Shortcut target</button>
          {createPortal(<button>Outside portal</button>, document.body)}
        </>
      }
    />,
  );
  h.focus(h.target);
  expect(
    shortcutEvent(screen.getByRole("button", { name: "Outside portal" }), "/"),
  ).toBe(true);
  expect(document.activeElement).toBe(h.target);
  cleanup();
  const view = render(
    <WaypointChat
      client={h.client}
      primitives={{
        textarea: (props) =>
          createPortal(
            <textarea
              ref={props.inputRef}
              aria-label={props.label}
              value={props.value}
              onChange={(event) => props.onChange?.(event.currentTarget.value)}
              onKeyDown={props.onKeyDown}
            />,
            document.body,
          ),
      }}
    />,
  );
  const composer = screen.getByRole("textbox", { name: "Message" });
  h.focus(composer);
  expect(shortcutEvent(composer, "Enter")).toBe(true);
  expect(h.send).not.toHaveBeenCalled();
  expect(h.client.getSnapshot().draft).toBe("Keep this draft");
  view.unmount();
});

it("the client keeps its Reload reservation through a conversation switch", async () => {
  const base = config();
  const client = createWaypointClient({
    ...base,
    transport: {
      ...base.transport,
      read: async (id) => {
        throw new ConversationReadError(id, 404);
      },
    },
  });
  await client.ready;
  const completions: (() => void)[] = [];
  const refresh = vi.spyOn(client, "refresh").mockImplementation(
    () =>
      new Promise<Awaited<ReturnType<typeof client.refresh>>>((resolve) =>
        completions.push(() =>
          resolve({
            kind: "missing",
            conversationId: client.getSnapshot().conversationId,
            status: 404,
          }),
        ),
      ),
  );
  try {
    render(<WaypointChat client={client} />);
    const reload = () =>
      screen.getByRole("button", { name: "Reload conversation" });
    fireEvent.click(reload());
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(() => client.switchConversation("conversation-b"));
    expect(reload().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(reload());
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => completions[0]!());
    fireEvent.click(reload());
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(reload().getAttribute("aria-busy")).toBe("true");
    await act(async () => completions[1]!());
    expect(reload().getAttribute("aria-busy")).not.toBe("true");
  } finally {
    client.dispose();
  }
});

it("a replacement client never inherits typed values from a same-id message form", async () => {
  const make = async (label: string) => {
    const base = config();
    const client = createWaypointClient({
      ...base,
      accountId: label,
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: [
            {
              id: "form-message",
              role: "assistant",
              content: "Fill this",
              createdAt: 1,
              blocks: [
                {
                  id: "same-form",
                  type: "form",
                  fallback: "Form",
                  body: {
                    fields: [{ name: "name", label: "Name", value: label }],
                  },
                },
              ],
            },
          ],
        }),
      },
    });
    await client.ready;
    return client;
  };
  const first = await make("First"),
    second = await make("Second");
  try {
    const view = render(<WaypointChat client={first} />);
    const field = await screen.findByRole(
      "textbox",
      { name: "Name" },
      { timeout: 5000 },
    );
    fireEvent.change(field, { target: { value: "Earlier reader's input" } });
    view.rerender(<WaypointChat client={second} />);
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveProperty(
      "value",
      "Second",
    );
  } finally {
    first.dispose();
    second.dispose();
  }
});

it("a standalone widget keeps its field and typed values on a same-id revisit", async () => {
  const { Widget } = await import("../../src/react/index");
  await import("../../src/react/blocks");
  const base = config();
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
            id: "form-message",
            role: "assistant",
            content: "Fill this",
            createdAt: 1,
            blocks: [
              {
                id: "same-form",
                type: "form",
                fallback: "Form",
                body: {
                  fields: [{ name: "name", label: "Name", value: "Initial" }],
                },
              },
            ],
          },
        ],
      }),
    },
  });
  try {
    await client.ready;
    const block = client.getSnapshot().conversation!.messages[0]!.blocks[0]!;
    render(
      <WaypointProvider client={client}>
        <Widget block={block} onReply={() => {}} disabled={false} />
      </WaypointProvider>,
    );
    const field = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(field, { target: { value: "Earlier input" } });
    (field as HTMLElement).focus();
    await act(() => client.switchConversation("conversation-a"));
    expect(screen.getByRole("textbox", { name: "Name" })).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field).toHaveProperty("value", "Earlier input");
  } finally {
    client.dispose();
  }
});

it("a standalone plan diagram retries rendering for a replacement client", async () => {
  const { PlanDiagram, context } = await import("../../src/react/ui");
  const blocks = await import("../../src/react/blocks");
  const first = createWaypointClient(config());
  const second = createWaypointClient({
    ...config(),
    accountId: "another-account",
  });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const steps = vi.spyOn(blocks, "PlanSteps").mockImplementation(() => {
    if (context().client === first) throw new Error("Unreadable earlier plan");
    return <p>Current plan rendering</p>;
  });
  const record = structuredClone(samples.PlanRecord) as Parameters<
    typeof PlanDiagram
  >[0]["record"];
  const draw = (client: typeof first) => (
    <WaypointProvider client={client}>
      <PlanDiagram record={record} />
    </WaypointProvider>
  );
  try {
    await Promise.all([first.ready, second.ready]);
    const view = render(draw(first));
    expect(await screen.findByRole("alert")).toBeTruthy();
    view.rerender(draw(second));
    expect(await screen.findByText("Current plan rendering")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    steps.mockRestore();
    error.mockRestore();
    first.dispose();
    second.dispose();
  }
});

it("keeps host renderer and primitive state through visits and resets both for another client", async () => {
  const { Widget, defaults, context } = await import("../../src/react/ui");
  const first = createWaypointClient(config());
  const second = createWaypointClient(config());
  await Promise.all([first.ready, second.ready]);
  let snapshot = first.getSnapshot();
  const client = { ...first, getSnapshot: () => snapshot };
  function HostButton(props: ButtonProps) {
    const [count, setCount] = useState(0);
    return (
      <>
        <defaults.button
          {...props}
          onPress={() => {
            setCount(count + 1);
            props.onPress?.();
          }}
        />
        <output>Primitive {count}</output>
      </>
    );
  }
  function HostRenderer() {
    const [count, setCount] = useState(0);
    const Button = context().primitives.button;
    return (
      <>
        <Button onPress={() => setCount(count + 1)}>Host value</Button>
        <output>Renderer {count}</output>
      </>
    );
  }
  const draw = (owner: typeof client) => (
    <WaypointProvider
      client={owner}
      primitives={{ button: HostButton }}
      widgets={[{ type: "host-value", render: HostRenderer }]}
    >
      <Widget
        block={{
          id: "host-field",
          type: "host-value",
          fallback: "Value",
          body: {},
        }}
        onReply={() => {}}
        disabled={false}
      />
    </WaypointProvider>
  );
  const view = render(draw(client));
  try {
    const button = screen.getByRole("button", { name: "Host value" });
    fireEvent.click(button);
    button.focus();
    snapshot = {
      ...snapshot,
      pendingRestoration: {
        ids: [],
        visit: (snapshot.pendingRestoration?.visit ?? 0) + 1,
      },
    };
    view.rerender(draw(client));
    expect(screen.getByRole("button", { name: "Host value" })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(screen.getByText("Renderer 1")).toBeTruthy();
    expect(screen.getByText("Primitive 1")).toBeTruthy();
    await act(() => first.switchConversation("conversation-a"));
    snapshot = first.getSnapshot();
    view.rerender(draw(client));
    expect(screen.getByRole("button", { name: "Host value" })).toBe(button);
    expect(screen.getByText("Renderer 1")).toBeTruthy();
    expect(screen.getByText("Primitive 1")).toBeTruthy();
    view.rerender(draw(second));
    expect(screen.getByRole("button", { name: "Host value" })).not.toBe(button);
    expect(screen.getByText("Renderer 0")).toBeTruthy();
    expect(screen.getByText("Primitive 0")).toBeTruthy();
  } finally {
    first.dispose();
    second.dispose();
  }
});

it("a retained host answer stays usable while its client and renderer stay mounted", async () => {
  const underlying = createWaypointClient(config());
  await underlying.ready;
  let snapshot = underlying.getSnapshot();
  const listeners = new Set<() => void>();
  const send = vi.fn().mockResolvedValue({ accepted: true });
  const block = {
    id: "host-answer",
    type: "host-answer",
    fallback: "Answer",
    body: {},
  };
  snapshot = {
    ...snapshot,
    conversation: {
      ...snapshot.conversation!,
      messages: [
        {
          id: "host-message",
          role: "assistant",
          content: "Question",
          createdAt: 1,
          blocks: [block],
        },
      ],
    },
  };
  const client = {
    ...underlying,
    getSnapshot: () => snapshot,
    replyOutcome: send,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  let answer!: import("../../src/react/ui").WidgetProps["onReply"];
  function Host({ onReply }: import("../../src/react/ui").WidgetProps) {
    answer = onReply;
    return (
      <button onClick={() => onReply({ kind: "action", actionId: "accept" })}>
        Host answer
      </button>
    );
  }
  render(
    <WaypointChat
      client={client}
      widgets={[{ type: "host-answer", render: Host }]}
    />,
  );
  try {
    const element = await screen.findByRole("button", { name: "Host answer" });
    const old = answer;
    act(() => {
      snapshot = {
        ...snapshot,
        pendingRestoration: {
          ids: [],
          visit: (snapshot.pendingRestoration?.visit ?? 0) + 1,
        },
      };
      for (const notify of listeners) notify();
    });
    expect(screen.getByRole("button", { name: "Host answer" })).toBe(element);
    await act(async () => old({ kind: "action", actionId: "accept" }));
    expect(send).toHaveBeenCalledTimes(1);
    fireEvent.click(element);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    underlying.dispose();
  }
});

it.each(["keyup", "window blur", "outside focus", "fresh press"])(
  "suppresses suggestion-origin Enter repeats until %s with a different send shortcut",
  async (release) => {
    const base = config();
    const send = vi.fn(base.transport.send);
    const client = createWaypointClient({
      ...base,
      transport: { ...base.transport, send },
    });
    try {
      await client.ready;
      render(
        <>
          <input aria-label="Outside" />
          <WaypointChat
            client={client}
            suggestions={["Suggested"]}
            shortcuts={{ send: "Mod+Enter" }}
          />
        </>,
      );
      const button = screen.getByRole("button", { name: "Suggested" });
      const field = screen.getByRole("textbox", { name: "Message" });
      button.focus();
      fireEvent.keyDown(button, { key: "Enter" });
      fireEvent.click(button);
      expect(document.activeElement).toBe(field);
      expect(fireEvent.keyDown(field, { key: "Enter", repeat: true })).toBe(
        false,
      );
      expect(
        fireEvent.keyDown(field, {
          key: "Enter",
          repeat: true,
          isComposing: true,
        }),
      ).toBe(true);
      if (release === "keyup") fireEvent.keyUp(document, { key: "Enter" });
      else if (release === "window blur") fireEvent(window, new Event("blur"));
      else if (release === "outside focus") {
        screen.getByRole("textbox", { name: "Outside" }).focus();
        field.focus();
      } else fireEvent.keyDown(field, { key: "Enter", repeat: false });
      expect(fireEvent.keyDown(field, { key: "Enter", repeat: true })).toBe(
        true,
      );
      expect(client.getSnapshot().draft).toBe("Suggested");
      await flush();
      expect(send).not.toHaveBeenCalled();
    } finally {
      client.dispose();
    }
  },
);

it("lets an available second click insert when the first click was refused", async () => {
  const checking = deferred<void>();
  const beforeSend = vi.fn(() => checking.promise);
  const client = createWaypointClient(config({ beforeSend }));
  try {
    await client.ready;
    await client.setDraft("Captured");
    render(<WaypointChat client={client} suggestions={["Suggested"]} />);
    const sending = client.send();
    await waitFor(() => expect(beforeSend).toHaveBeenCalledOnce());
    const button = screen.getByRole("button", { name: "Suggested" });
    button.focus();
    fireEvent.click(button, { detail: 1 });
    expect(client.getSnapshot().draft).toBe("Captured");
    await act(async () => {
      checking.resolve();
      await sending;
    });
    await waitFor(() => expect(client.getSnapshot().sending).toBe(false));
    button.focus();
    fireEvent.click(button, { detail: 2 });
    expect(client.getSnapshot().draft).toBe("Suggested");
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Message" }),
    );
  } finally {
    checking.resolve();
    client.dispose();
  }
});

it.each([false, true])(
  "hands a suggestion focus from body but never an outside control (%s)",
  async (outside) => {
    const client = createWaypointClient(config());
    try {
      await client.ready;
      render(
        <>
          <input aria-label="Outside" />
          <WaypointChat client={client} suggestions={["Suggested"]} />
        </>,
      );
      const external = screen.getByRole("textbox", { name: "Outside" });
      if (outside) external.focus();
      fireEvent.click(screen.getByRole("button", { name: "Suggested" }));
      expect(client.getSnapshot().draft).toBe("Suggested");
      const field = screen.getByRole("textbox", {
        name: "Message",
      }) as HTMLTextAreaElement;
      expect(document.activeElement).toBe(outside ? external : field);
      if (!outside)
        expect([field.selectionStart, field.selectionEnd]).toEqual([9, 9]);
    } finally {
      client.dispose();
    }
  },
);
