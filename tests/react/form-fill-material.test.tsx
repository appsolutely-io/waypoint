// @vitest-environment jsdom
import {
  StrictMode,
  type ChangeEvent,
  type DragEvent,
  type HTMLAttributes,
  type InputHTMLAttributes,
} from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  FormFillPopup,
  type FormFillPopupProps,
  type PrivateAttachmentPort,
} from "../../src/react/form-fill";
import { WaypointProvider, type PrimitiveComponents } from "../../src/react/ui";
import {
  createWaypointClient,
  ConversationReadError,
  type TransportEvent,
  type WaypointClient,
} from "../../src/core/client";
import { createFormSession } from "../../src/core/form-session";
import type { FormMaterial } from "../../src/core/form-fill";
import type { Conversation } from "../../src/protocol/generated";
import { config } from "../support/client";
import "../../src/react/form-extras";

afterEach(cleanup);
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const subject = {
  key: "item-a",
  resource: "items",
  label: "Item",
  route: "/items/new",
  state: "pending" as const,
};
const session = () =>
  createFormSession({
    fields: [{ name: "title", label: "Title", tier: "low", value: "" }],
    ids: (() => {
      let n = 0;
      return () => `fill-${++n}`;
    })(),
  });
const message = () =>
  screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
const links = () =>
  screen.getByRole("textbox", {
    name: "Reference links",
  }) as HTMLTextAreaElement;
const generate = () => screen.getByRole("button", { name: "Generate draft" });
const type = (value = "private") => {
  fireEvent.change(message(), { target: { value } });
  fireEvent.change(links(), { target: { value: `${value}-link` } });
};
const paste = () =>
  fireEvent.paste(message(), {
    clipboardData: {
      files: [new File(["image"], "a.png", { type: "image/png" })],
    },
  });
const remove = () => screen.queryByRole("button", { name: "Remove a.png" });
async function host(
  options: {
    initial?: Promise<void>;
    strict?: boolean;
    primitives?: Partial<PrimitiveComponents>;
    wrapClient?(client: WaypointClient): WaypointClient;
  } = {},
) {
  const cfg = config();
  const reads: Record<string, Partial<Conversation>> = {};
  const holds = new Map<string, Promise<void>>();
  const errors = new Map<string, Error>();
  const requests: FormMaterial[] = [];
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  cfg.transport.read = async (id) => {
    await options.initial;
    await holds.get(id);
    if (errors.has(id)) throw errors.get(id);
    return {
      protocol: "1.1",
      id,
      title: "Form",
      messages: [],
      mode: "form-fill",
      subject,
      ...(id === "child-title"
        ? { parentConversationId: "conversation-a", field: "title" }
        : {}),
      ...reads[id],
    };
  };
  cfg.transport.send = vi.fn(async (reply) => {
    if (reply.kind === "form-fill") requests.push(reply.request);
    return { id: reply.clientReplyId };
  });
  let emit: (event: TransportEvent) => void = () => {};
  cfg.transport.subscribe = (_id, listener) => {
    emit = listener;
    return () => {};
  };
  const client = createWaypointClient(cfg);
  if (!options.initial) await client.ready;
  const form = session();
  const shownClient = options.wrapClient?.(client) ?? client;
  let props: FormFillPopupProps = {
    session: form,
    open: true,
    onClose: () => {},
  };
  const ui = () => {
    const popup = (
      <WaypointProvider client={shownClient} primitives={options.primitives}>
        <FormFillPopup {...props} />
      </WaypointProvider>
    );
    return options.strict ? <StrictMode>{popup}</StrictMode> : popup;
  };
  const view = render(ui());
  const show = async (next: Partial<FormFillPopupProps> = {}) => {
    props = { ...props, ...next };
    view.rerender(ui());
    if (props.open)
      await waitFor(() =>
        expect(document.querySelector(".wp-form-status")).not.toBeNull(),
      );
  };
  await show();
  const select = (id: string) => act(() => client.switchConversation(id));
  const loading = async (id: string) => {
    const gate = deferred<void>();
    holds.set(id, gate.promise);
    let done!: ReturnType<typeof client.switchConversation>;
    await act(async () => {
      done = client.switchConversation(id);
      await Promise.resolve();
    });
    await waitFor(() => expect(client.getSnapshot().conversation).toBeNull());
    return {
      gate,
      done,
      async finish() {
        holds.delete(id);
        await act(async () => {
          gate.resolve();
          await done;
        });
      },
    };
  };
  afterEach(() => client.dispose());
  return {
    cfg,
    emit: (event: TransportEvent) => emit(event),
    client,
    form,
    reads,
    holds,
    errors,
    requests,
    show,
    select,
    loading,
    view,
  };
}
const port = (): PrivateAttachmentPort => ({
  upload: vi.fn(async () => "ref-a"),
  remove: vi.fn(async () => {}),
});
const attach = async (
  h: Awaited<ReturnType<typeof host>>,
  adapter = port(),
) => {
  await h.show({ attachments: adapter });
  paste();
  await waitFor(() => expect(remove()).not.toBeNull());
  return adapter;
};

it("session-change-clears-all-material", async () => {
  const h = await host();
  const adapter = await attach(h);
  type();
  await h.show({ session: session() });
  expect(message().value).toBe("");
  expect(links().value).toBe("");
  expect(remove()).toBeNull();
  expect(adapter.remove).toHaveBeenCalledWith("ref-a");
  fireEvent.click(generate());
  await waitFor(() => expect(h.requests).toHaveLength(1));
  expect(h.requests[0]).toMatchObject({
    text: "",
    references: [],
    attachments: [],
  });
});
it("host-switch-clears-before-read", async () => {
  const h = await host();
  await attach(h);
  type();
  act(() => h.form.begin({ text: "host" }));
  const loading = await h.loading("conversation-b");
  expect(message().value).toBe("");
  expect(links().value).toBe("");
  expect(remove()).toBeNull();
  expect(h.form.getSnapshot().pending).toBe(false);
  await loading.finish();
});
it("same-subject-other-id-does-not-restore", async () => {
  const h = await host();
  type();
  await h.select("conversation-b");
  expect(message().value).toBe("");
  await h.select("conversation-a");
  expect(message().value).toBe("");
});
it("closed-popup-still-observes-boundaries", async () => {
  const h = await host();
  const adapter = await attach(h);
  type();
  await h.show({ open: false });
  await h.select("conversation-b");
  await h.show({ open: true });
  expect(message().value).toBe("");
  expect(remove()).toBeNull();
  expect(adapter.remove).toHaveBeenCalledWith("ref-a");
});
it("in-place-subject-change-invalidates-material", async () => {
  const h = await host();
  type();
  h.reads["conversation-a"] = { subject: { ...subject, key: "item-b" } };
  const hostRequest = h.form.begin({ text: "host" });
  await act(() => h.client.refresh());
  expect(message().value).toBe("");
  expect(h.form.getSnapshot().request).toBe(hostRequest.requestId);
});
it("no-subject-is-a-distinct-value", async () => {
  const h = await host();
  type();
  h.reads["conversation-a"] = { subject: undefined };
  await act(() => h.client.refresh());
  expect(message().value).toBe("");
  type("unbound-form");
  h.reads["conversation-a"] = { subject };
  await act(() => h.client.refresh());
  expect(message().value).toBe("");
});
it("provisional-text-never-enters-request", async () => {
  const h = await host();
  const adapter = port();
  await h.show({ attachments: adapter });
  const loading = await h.loading("conversation-b");
  type();
  for (const draft of ["first", "second"]) {
    await act(() => h.client.setDraft(draft));
    expect(message().value).toBe("private");
    expect(links().value).toBe("private-link");
    fireEvent.click(generate());
    paste();
    expect(h.requests).toHaveLength(0);
    expect(adapter.upload).not.toHaveBeenCalled();
  }
  await loading.finish();
  expect(message().value).toBe("");
  expect(links().value).toBe("");
  fireEvent.click(generate());
  await waitFor(() => expect(h.requests).toHaveLength(1));
  expect(h.requests[0]).toMatchObject({ text: "", references: [] });
});
it("cancel-after-unconfirmed-same-id-read", async () => {
  const h = await host();
  type();
  act(() => h.form.begin({ text: "host" }));
  h.errors.set("conversation-a", new Error("unavailable"));
  await h.select("conversation-a");
  expect(h.form.getSnapshot().pending).toBe(true);
  expect(message().value).toBe("private");
  const loading = await h.loading("conversation-b");
  expect(h.form.getSnapshot().pending).toBe(false);
  await loading.finish();
});
it("cancel-between-unbound-targets", async () => {
  const h = await host();
  h.errors.set(
    "conversation-a",
    new ConversationReadError("conversation-a", 404),
  );
  await h.select("conversation-a");
  act(() => h.form.begin({ text: "host" }));
  const b = await h.loading("conversation-b");
  expect(h.form.getSnapshot().pending).toBe(false);
  act(() => h.form.begin({ text: "host-again" }));
  const c = await h.loading("conversation-c");
  expect(h.form.getSnapshot().pending).toBe(false);
  await c.finish();
  await b.finish();
});
it("upload-cannot-survive-material-aba", async () => {
  const h = await host();
  const gate = deferred<string>();
  const adapter = {
    upload: vi.fn(() => gate.promise),
    remove: vi.fn(async () => {}),
  };
  await h.show({ attachments: adapter });
  paste();
  await h.select("conversation-b");
  await h.select("conversation-a");
  await act(async () => gate.resolve("old-ref"));
  expect(remove()).toBeNull();
  expect(adapter.remove).toHaveBeenCalledWith("old-ref");
});
it("upload-completes-during-reselection", async () => {
  const h = await host();
  const gate = deferred<string>();
  const adapter = { upload: () => gate.promise, remove: vi.fn(async () => {}) };
  await h.show({ attachments: adapter });
  paste();
  const loading = await h.loading("conversation-a");
  await act(async () => gate.resolve("ref-a"));
  expect(remove()).not.toBeNull();
  await loading.finish();
  fireEvent.click(generate());
  await waitFor(() => expect(h.requests).toHaveLength(1));
  expect(h.requests[0]?.attachments).toEqual(["ref-a"]);
});
it.each([true, false])("remove-uses-uploading-adapter", async (available) => {
  const h = await host();
  const original = await attach(h);
  const next = port();
  await h.show({ attachments: available ? next : undefined });
  expect(remove()).not.toBeNull();
  if (!available) act(() => remove()!.focus());
  fireEvent.click(remove()!);
  await waitFor(() => expect(remove()).toBeNull());
  if (!available)
    await waitFor(() => expect(document.activeElement).toBe(message()));
  expect(original.remove).toHaveBeenCalledWith("ref-a");
  expect(next.remove).not.toHaveBeenCalled();
});
it.each([false, true])(
  "remove-updates-only-current-bundle",
  async (revoked) => {
    const h = await host();
    const live = new Set<string>();
    let n = 0;
    const adapter = {
      upload: vi.fn(async () => {
        const id = `ref-${++n}`;
        live.add(id);
        return id;
      }),
      remove: vi.fn(async (id: string) => {
        if (revoked) live.delete(id);
        throw new Error("lost acknowledgement");
      }),
    };
    await attach(h, adapter);
    fireEvent.click(remove()!);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        "could not be removed",
      ),
    );
    fireEvent.click(generate());
    await waitFor(() => expect(h.requests).toHaveLength(1));
    expect(h.requests[0]?.attachments).toEqual([]);
    expect(remove()).toBeNull();
    expect(live.has("ref-1")).toBe(!revoked);
    requestEnds(h);
    paste();
    await waitFor(() => expect(remove()).not.toBeNull());
    fireEvent.click(generate());
    await waitFor(() => expect(h.requests).toHaveLength(2));
    expect(h.requests[1]?.attachments).toEqual(["ref-2"]);
  },
);
for (const [name, next] of [
  ["remove-after-close-never-restores-row", { open: false }],
  ["remove-after-field-change-never-restores-row", { field: "title" }],
] as const)
  it.each(["success", "reject-before-delete", "reject-after-delete"])(
    name,
    async (outcome) => {
      const h = await host();
      const gate = deferred<void>();
      const uploadGate = deferred<string>();
      const live = new Set<string>();
      let uploads = 0;
      const adapter = {
        upload: vi.fn(async () => {
          const id = `ref-${++uploads}`;
          live.add(id);
          return uploads === 1 ? id : uploadGate.promise;
        }),
        remove: vi.fn(async (id: string) => {
          await gate.promise;
          if (outcome !== "reject-before-delete") live.delete(id);
          if (outcome !== "success") throw new Error("lost acknowledgement");
        }),
      };
      await h.show({ source: childSource(h) });
      await attach(h, adapter);
      fireEvent.click(remove()!);
      expect(remove()).toBeNull();
      await h.show(next);
      if ("open" in next) await h.show({ open: true });
      fireEvent.click(generate());
      await waitFor(() => expect(h.requests).toHaveLength(1));
      expect(h.requests[0]?.attachments).toEqual([]);
      requestEnds(h);
      paste();
      await waitFor(() => expect(adapter.upload).toHaveBeenCalledTimes(2));
      const status = screen.getByRole("status").textContent;
      await act(async () => gate.resolve());
      expect(remove()).toBeNull();
      expect(screen.getByRole("status").textContent).toBe(status);
      paste();
      expect(adapter.upload).toHaveBeenCalledTimes(2);
      await act(async () => uploadGate.resolve("ref-2"));
      fireEvent.click(generate());
      await waitFor(() => expect(h.requests).toHaveLength(2));
      expect(h.requests[1]?.attachments).toEqual(["ref-2"]);
      expect(live.has("ref-2")).toBe(true);
      expect(live.has("ref-1")).toBe(outcome === "reject-before-delete");
    },
  );
it("reselection-confirms-different-subject", async () => {
  const h = await host();
  await attach(h);
  type();
  h.reads["conversation-a"] = { subject: { ...subject, key: "item-b" } };
  await h.select("conversation-a");
  expect(message().value).toBe("");
  expect(remove()).toBeNull();
});
it("session-change-beats-held-subject", async () => {
  const h = await host();
  type();
  const loading = await h.loading("conversation-a");
  await h.show({ session: session() });
  expect(message().value).toBe("");
  await loading.finish();
  expect(message().value).toBe("");
});

const childSource = (_h: Awaited<ReturnType<typeof host>>) => ({
  list: async () => [],
  create: vi.fn(async () => ({
    protocol: "1.1",
    id: "child-title",
    title: "Title",
    messages: [],
    mode: "form-fill" as const,
    subject,
    parentConversationId: "conversation-a",
    field: "title",
  })),
});
const failedSend = async (h: Awaited<ReturnType<typeof host>>) => {
  h.cfg.transport.send = vi.fn(async () => {
    throw new Error("not accepted");
  });
  fireEvent.click(generate());
  await screen.findByRole("button", { name: "Retry" });
};
const requestEnds = (h: Awaited<ReturnType<typeof host>>) =>
  act(() => h.form.cancel());

it("typing-belongs-to-current-material", async () => {
  const h = await host();
  type();
  await h.show({ field: "title" });
  expect(message().value).toBe("private");
  expect(links().value).toBe("private-link");
  await h.show({ session: session() });
  expect(message().value).toBe("");
});
it("typing-during-confirmation", async () => {
  const h = await host();
  type();
  const load = await h.loading("conversation-a");
  type("held");
  await load.finish();
  expect(message().value).toBe("held");
  expect(links().value).toBe("held-link");
  const other = await h.loading("conversation-a");
  type("other");
  h.reads["conversation-a"] = { subject: { ...subject, key: "changed" } };
  await other.finish();
  expect(message().value).toBe("");
});
it("stale-text-handler-cannot-restore-material", async () => {
  const captured: ((value: string) => void)[] = [];
  const h = await host({
    primitives: {
      textarea: (props) => {
        if (props.label === "Message" && props.onChange)
          captured.push(props.onChange);
        return (
          <textarea
            aria-label={props.label}
            value={props.value}
            onChange={(event) => props.onChange?.(event.target.value)}
          />
        );
      },
    },
  });
  type();
  const old = captured.at(-1)!;
  await h.show({ session: session() });
  type("new");
  act(() => old("old"));
  expect(message().value).toBe("new");
});
it("stale-remove-handler-cannot-claim-new-material", async () => {
  const captured: (() => void)[] = [];
  const h = await host({
    primitives: {
      button: ({ onPress, ...props }) => {
        if (props.children === "Remove a.png" && onPress)
          captured.push(onPress);
        return <button {...props} onClick={onPress} />;
      },
    },
  });
  const adapter = await attach(h);
  const old = captured.at(-1)!;
  expect(old).toBeTypeOf("function");
  await h.select("conversation-b");
  await waitFor(() => expect(adapter.remove).toHaveBeenCalledTimes(1));
  vi.mocked(adapter.remove).mockRejectedValue(new Error("old removal"));
  act(() => old());
  expect(adapter.remove).toHaveBeenCalledTimes(1);
  const gate = deferred<string>();
  vi.mocked(adapter.upload).mockImplementation(() => gate.promise);
  paste();
  expect(adapter.upload).toHaveBeenCalledTimes(2);
  await act(async () => gate.resolve("new"));
  expect(remove()).not.toBeNull();
  expect(screen.getByRole("status").textContent).not.toContain(
    "could not be removed",
  );
});
it("upload-admitted-for-current-bundle", async () => {
  const h = await host();
  const adapter = await attach(h);
  expect(adapter.upload).toHaveBeenCalledTimes(1);
  await h.show({ session: session() });
  expect(remove()).toBeNull();
});
it("upload-refused-before-confirmation", async () => {
  const h = await host();
  const adapter = port();
  await h.show({ attachments: adapter });
  for (const id of ["conversation-a", "conversation-b"]) {
    const load = await h.loading(id);
    paste();
    expect(adapter.upload).not.toHaveBeenCalled();
    await load.finish();
  }
});
it("missing-adapter-keeps-drop-private", async () => {
  const h = await host();
  paste();
  expect(screen.getByRole("status").textContent).toContain("can't be attached");
  expect(
    fireEvent.drop(message(), {
      dataTransfer: {
        files: [new File(["image"], "x.png", { type: "image/png" })],
      },
    }),
  ).toBe(false);
  expect(remove()).toBeNull();
  h.client.dispose();
});
it.each(["session", "subject"] as const)(
  "stale-picker-cannot-start-upload (%s)",
  async (boundary) => {
    type Handlers = Pick<InputHTMLAttributes<HTMLInputElement>, "onChange"> &
      Pick<HTMLAttributes<HTMLDivElement>, "onDrop">;
    // React delegates DOM events; retain the installed callbacks before props change.
    const handlers = (element: Element): Handlers | undefined => {
      const key = Object.keys(element).find((name) =>
        name.startsWith("__reactProps$"),
      );
      return key ? (Reflect.get(element, key) as Handlers) : undefined;
    };
    const old = deferred<string>();
    const held = deferred<string>();
    try {
      const h = await host();
      const original = port();
      vi.mocked(original.upload)
        .mockImplementationOnce(() => old.promise)
        .mockResolvedValue("unexpected-old-ref");
      await h.show({ attachments: original });
      const input = document.querySelector('input[type="file"]');
      expect(input).not.toBeNull();
      const oldPicker = handlers(input!)?.onChange;
      if (!oldPicker) throw new Error("Missing installed picker handler");
      const oldDrop = (() => {
        for (
          let element: Element | null = message();
          element;
          element = element.parentElement
        ) {
          const callback = handlers(element)?.onDrop;
          if (callback) return callback;
        }
        throw new Error("Missing installed drop handler");
      })();
      expect(oldPicker).toBeTypeOf("function");
      expect(oldDrop).toBeTypeOf("function");
      paste();
      await waitFor(() => expect(original.upload).toHaveBeenCalledTimes(1));
      const current = port();
      vi.mocked(current.upload)
        .mockImplementationOnce(() => held.promise)
        .mockResolvedValue("forwarded-ref");
      if (boundary === "session") {
        await h.show({ session: session(), attachments: current });
      } else {
        h.reads["conversation-a"] = { subject: { ...subject, key: "item-b" } };
        await act(() => h.client.refresh());
        await h.show({ attachments: current });
      }
      type("current");
      paste();
      await waitFor(() => expect(current.upload).toHaveBeenCalledTimes(1));
      const uploading = screen.getByRole("status").textContent;
      expect(uploading).toContain("Uploading");
      const pickerEvent = () =>
        ({
          target: {
            files: [new File(["old"], "old.png", { type: "image/png" })],
            value: "",
          },
        }) as unknown as ChangeEvent<HTMLInputElement>;
      const dropped = {
        dataTransfer: {
          files: [new File(["drop"], "dropped.png", { type: "image/png" })],
        },
        preventDefault: vi.fn(),
      } as unknown as DragEvent<HTMLDivElement>;
      await act(async () => oldPicker(pickerEvent()));
      expect(original.upload).toHaveBeenCalledTimes(1);
      expect(current.upload).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("status").textContent).toBe(uploading);
      expect(remove()).toBeNull();
      await act(async () => oldDrop(dropped));
      expect(original.upload).toHaveBeenCalledTimes(1);
      expect(current.upload).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("status").textContent).toContain(
        "Wait for the current upload",
      );
      const busy = screen.getByRole("status").textContent;
      await act(async () => oldPicker(pickerEvent()));
      expect(screen.getByRole("status").textContent).toBe(busy);
      await act(async () => old.resolve("stale-ref"));
      await waitFor(() =>
        expect(original.remove).toHaveBeenCalledWith("stale-ref"),
      );
      expect(current.remove).not.toHaveBeenCalled();
      expect(current.upload).toHaveBeenCalledTimes(1);
      expect(remove()).toBeNull();
      expect(screen.getByRole("status").textContent).toBe(busy);
      paste();
      fireEvent.click(generate());
      expect(current.upload).toHaveBeenCalledTimes(1);
      expect(h.requests).toHaveLength(0);
      expect(message().value).toBe("current");
      expect(links().value).toBe("current-link");
      await act(async () => held.resolve("current-ref"));
      await waitFor(() => expect(remove()).not.toBeNull());
      const attached = screen.getByRole("status").textContent;
      expect(attached).toContain("1 image attached");
      await act(async () => oldPicker(pickerEvent()));
      expect(original.upload).toHaveBeenCalledTimes(1);
      expect(current.upload).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("status").textContent).toBe(attached);
      expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(
        1,
      );
      // Drop dispatches through the current upload binding, including when its old handler is retained.
      await act(async () => oldDrop(dropped));
      await waitFor(() => expect(current.upload).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Remove dropped.png" }),
        ).toBeDefined(),
      );
      expect(original.upload).toHaveBeenCalledTimes(1);
      expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(
        2,
      );
      expect(screen.getByRole("status").textContent).toBe(attached);
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      await act(async () => {
        old.resolve("stale-ref");
        held.resolve("current-ref");
      });
    }
  },
);
it("generate-uses-current-material-only", async () => {
  const h = await host();
  await attach(h);
  type("old");
  await h.select("conversation-b");
  type("new");
  fireEvent.click(generate());
  await waitFor(() => expect(h.requests).toHaveLength(1));
  expect(h.requests[0]).toMatchObject({
    text: "new",
    references: ["new-link"],
    attachments: [],
  });
});
it("generate-requires-loaded-form-subject", async () => {
  const h = await host();
  h.reads["conversation-a"] = { subject: undefined };
  await act(() => h.client.refresh());
  type();
  fireEvent.click(generate());
  await screen.findByRole("alert");
  expect(h.requests).toHaveLength(0);
  expect(h.form.getSnapshot().pending).toBe(false);
});
it("cached-child-does-not-authorize-loading-send", async () => {
  const h = await host();
  const source = childSource(h);
  await h.show({ field: "title", source });
  fireEvent.click(generate());
  await waitFor(() => expect(h.requests).toHaveLength(1));
  requestEnds(h);
  await h.select("conversation-a");
  type();
  const load = await h.loading("child-title");
  fireEvent.click(generate());
  expect(h.requests).toHaveLength(1);
  expect(h.form.getSnapshot().pending).toBe(false);
  expect(message().value).toBe("");
  await load.finish();
});
it("generation-cannot-cross-visit", async () => {
  const h = await host();
  const gate =
    deferred<Awaited<ReturnType<ReturnType<typeof childSource>["create"]>>>();
  const source = childSource(h);
  source.create.mockImplementation(() => gate.promise);
  await h.show({ field: "title", source });
  fireEvent.click(generate());
  await waitFor(() => expect(source.create).toHaveBeenCalledTimes(1));
  await h.select("conversation-b");
  await h.select("conversation-a");
  await act(async () =>
    gate.resolve({
      protocol: "1.1",
      id: "child-title",
      title: "Title",
      messages: [],
      mode: "form-fill",
      subject,
      parentConversationId: "conversation-a",
      field: "title",
    }),
  );
  expect(h.client.getSnapshot().conversationId).toBe("conversation-a");
  expect(h.requests).toHaveLength(0);
});
it("child-reselection-cannot-authorize-old-generation", async () => {
  const h = await host();
  type();
  const loaded = deferred<void>();
  const finish = deferred<void>();
  const select = h.client.switchConversation.bind(h.client);
  let held = false;
  vi.spyOn(h.client, "switchConversation").mockImplementation(async (id) => {
    const result = await select(id);
    if (id === "child-title" && !held) {
      held = true;
      loaded.resolve();
      await finish.promise;
    }
    return result;
  });
  await h.show({ field: "title", source: childSource(h) });
  fireEvent.click(generate());
  await act(async () => loaded.promise);
  await h.select("child-title");
  await act(async () => finish.resolve());
  expect(message().value).toBe("private");
  expect(h.requests).toHaveLength(0);
  expect(h.form.getSnapshot().pending).toBe(false);
});
it("generation-cannot-cross-material-revision", async () => {
  const h = await host();
  const gate = deferred<{ id: string }>();
  h.cfg.transport.send = vi.fn(() => gate.promise);
  type();
  fireEvent.click(generate());
  await waitFor(() => expect(h.form.getSnapshot().pending).toBe(true));
  h.reads["conversation-a"] = { subject: { ...subject, key: "changed" } };
  await act(() => h.client.refresh());
  expect(h.form.getSnapshot().pending).toBe(false);
  await act(async () => gate.resolve({ id: "fill-1" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});
it("retry-keeps-original-request", async () => {
  const h = await host();
  type();
  await failedSend(h);
  const sent = h.cfg.transport.send;
  type("changed");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
  const calls = vi.mocked(sent).mock.calls;
  expect(calls[1]?.[0]).toEqual(calls[0]?.[0]);
  expect(h.form.getSnapshot().pending).toBe(true);
});
it("retained-material-does-not-retain-retry", async () => {
  const h = await host();
  type();
  await failedSend(h);
  await h.select("conversation-a");
  expect(message().value).toBe("private");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(h.form.getSnapshot().pending).toBe(false);
  expect(screen.getByRole("alert")).toBeDefined();
});
it("retry-refused-before-confirmation", async () => {
  const h = await host();
  await failedSend(h);
  const retry = screen.getByRole("button", { name: "Retry" });
  const sent = h.cfg.transport.send;
  const load = await h.loading("conversation-a");
  fireEvent.click(retry);
  expect(sent).toHaveBeenCalledTimes(1);
  await load.finish();
});
it("retry-cannot-own-host-request", async () => {
  const h = await host();
  await failedSend(h);
  const old = screen.getByRole("button", { name: "Retry" });
  let replacement!: string;
  act(() => {
    replacement = h.form.begin({ text: "host" }).requestId;
  });
  fireEvent.click(old);
  expect(h.cfg.transport.send).toHaveBeenCalledTimes(1);
  expect(h.form.getSnapshot().request).toBe(replacement);
});
it("upload-completes-for-current-bundle", async () => {
  const h = await host();
  const adapter = await attach(h);
  paste();
  await waitFor(() => expect(adapter.upload).toHaveBeenCalledTimes(2));
  expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(1);
  fireEvent.click(generate());
  await waitFor(() => expect(h.requests).toHaveLength(1));
  expect(h.requests[0]?.attachments).toEqual(["ref-a"]);
});
it("stale-upload-cleanup-isolates-removal-failures", async () => {
  const h = await host();
  const held = deferred<string>();
  const adapter = port();
  vi.mocked(adapter.upload)
    .mockImplementationOnce(() => held.promise)
    .mockResolvedValue("late-b");
  vi.mocked(adapter.remove).mockImplementationOnce(() => {
    throw new Error("cleanup failed");
  });
  await h.show({ attachments: adapter });
  fireEvent.paste(message(), {
    clipboardData: {
      files: [
        new File(["first"], "first.png", { type: "image/png" }),
        new File(["second"], "second.png", { type: "image/png" }),
      ],
    },
  });
  await waitFor(() => expect(adapter.upload).toHaveBeenCalledTimes(1));
  await h.show({ open: false });
  await act(async () => held.resolve("late-a"));
  await waitFor(() => expect(adapter.remove).toHaveBeenCalledTimes(2));
  expect(adapter.remove).toHaveBeenNthCalledWith(1, "late-a");
  expect(adapter.remove).toHaveBeenNthCalledWith(2, "late-b");
  await h.show({ open: true });
  expect(remove()).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
it("scope-ended-upload-cannot-touch-new-work", async () => {
  const h = await host();
  const old = deferred<string>();
  const next = deferred<string>();
  const adapter = {
    upload: vi
      .fn()
      .mockImplementationOnce(() => old.promise)
      .mockImplementationOnce(() => next.promise),
    remove: vi.fn(async () => {}),
  };
  await h.show({ attachments: adapter });
  paste();
  await h.show({ open: false });
  await h.show({ open: true });
  paste();
  await act(async () => old.resolve("old"));
  expect(remove()).toBeNull();
  expect(adapter.remove).toHaveBeenCalledWith("old");
  await act(async () => next.resolve("new"));
  expect(remove()).not.toBeNull();
});
it("same-id-unavailability-is-not-navigation", async () => {
  const h = await host();
  type();
  const load = await h.loading("conversation-a");
  act(() => h.form.begin({ text: "host" }));
  await act(async () => {
    for (let sequence = 1; sequence <= 128; sequence++)
      h.emit({
        type: "frame",
        frame: {
          protocol: "1.1",
          sequence,
          type: "tool.call",
          call: {
            id: `call-${sequence}`,
            operation: "items.list",
            method: "GET",
            path: "/items",
            query: {},
          },
        },
      });
  });
  expect(h.client.getSnapshot().conversationUnavailable).toBe(true);
  expect(message().value).toBe("");
  expect(h.form.getSnapshot().pending).toBe(true);
  await load.finish();
});
it("own-child-keeps-material", async () => {
  const h = await host();
  await attach(h);
  type();
  const gate = deferred<void>();
  h.holds.set("child-title", gate.promise);
  const source = childSource(h);
  await h.show({ field: "title", source });
  fireEvent.click(generate());
  await waitFor(() =>
    expect(h.client.getSnapshot().conversationId).toBe("child-title"),
  );
  expect(message().value).toBe("private");
  await act(async () => gate.resolve());
  await waitFor(() => expect(h.requests).toHaveLength(1));
  expect(h.requests[0]).toMatchObject({
    text: "private",
    attachments: ["ref-a"],
  });
});
it("own-child-fast-path-keeps-visit", async () => {
  const h = await host();
  const source = childSource(h);
  await h.show({ field: "title", source });
  fireEvent.click(generate());
  await waitFor(() => expect(h.requests).toHaveLength(1));
  requestEnds(h);
  act(() => h.emit({ type: "status", status: "open" }));
  expect(h.client.getSnapshot().status).toBe("open");
  const visit = h.client.getSnapshot().pendingRestoration?.visit;
  type();
  fireEvent.click(generate());
  await waitFor(() => expect(h.requests).toHaveLength(2));
  expect(h.client.getSnapshot().pendingRestoration?.visit).toBe(visit);
});
it.each([{ parentConversationId: "wrong" }, { mode: undefined }])(
  "wrong-child-cannot-keep-material",
  async (wrong) => {
    const h = await host();
    const adapter = await attach(h);
    type();
    h.reads["child-title"] = wrong;
    await h.show({ field: "title", source: childSource(h) });
    fireEvent.click(generate());
    await waitFor(() => expect(message().value).toBe(""));
    expect(links().value).toBe("");
    expect(remove()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(adapter.remove).toHaveBeenCalledWith("ref-a"));
    expect(h.requests).toHaveLength(0);
    expect(h.form.getSnapshot().pending).toBe(false);
    type("provisional");
    expect(message().value).toBe("provisional");
    expect(links().value).toBe("provisional-link");
    await act(() => h.client.setDraft("another publication"));
    expect(message().value).toBe("provisional");
    expect(links().value).toBe("provisional-link");
    paste();
    fireEvent.click(generate());
    expect(adapter.upload).toHaveBeenCalledTimes(1);
    expect(h.requests).toHaveLength(0);
    h.reads["child-title"] = {};
    await act(() => h.client.refresh());
    expect(message().value).toBe("");
    expect(links().value).toBe("");
  },
);
it.each([{ parentConversationId: "wrong" }, { mode: undefined }])(
  "streamed-message-cannot-confirm-rejected-child",
  async (wrong) => {
    const h = await host();
    const adapter = await attach(h);
    type();
    h.reads["child-title"] = wrong;
    await h.show({ field: "title", source: childSource(h) });
    fireEvent.click(generate());
    await waitFor(() => expect(message().value).toBe(""));
    type("provisional");
    const previous = h.client.getSnapshot().conversation;
    const read = vi.spyOn(h.cfg.transport, "read");
    await act(async () =>
      h.emit({
        type: "frame",
        frame: {
          protocol: "1.1",
          sequence: 1,
          type: "message.start",
          messageId: "streamed-not-read",
          role: "assistant",
        },
      }),
    );
    expect(read).not.toHaveBeenCalled();
    expect(h.client.getSnapshot().conversation).not.toBe(previous);
    expect(message().value).toBe("provisional");
    expect(links().value).toBe("provisional-link");
    paste();
    fireEvent.click(generate());
    expect(adapter.upload).toHaveBeenCalledTimes(1);
    expect(h.requests).toHaveLength(0);
    h.reads["child-title"] = {};
    await act(() => h.client.refresh());
    expect(message().value).toBe("");
    expect(links().value).toBe("");
    type("recovered");
    fireEvent.click(generate());
    await waitFor(() => expect(h.requests).toHaveLength(1));
    expect(h.requests[0]?.text).toBe("recovered");
  },
);
it("unregistered-client-stays-unbound-after-rejection", async () => {
  const h = await host({ wrapClient: (client) => ({ ...client }) });
  const adapter = await attach(h);
  type();
  h.reads["child-title"] = { mode: undefined };
  await h.show({ field: "title", source: childSource(h) });
  fireEvent.click(generate());
  await waitFor(() => expect(message().value).toBe(""));
  type("provisional");
  h.reads["child-title"] = {};
  await act(() => h.client.refresh());
  expect(message().value).toBe("provisional");
  expect(links().value).toBe("provisional-link");
  await act(async () =>
    h.emit({
      type: "frame",
      frame: {
        protocol: "1.1",
        sequence: 1,
        type: "message.start",
        messageId: "unregistered-stream",
        role: "assistant",
      },
    }),
  );
  expect(message().value).toBe("provisional");
  expect(links().value).toBe("provisional-link");
  paste();
  fireEvent.click(generate());
  expect(adapter.upload).toHaveBeenCalledTimes(1);
  expect(h.requests).toHaveLength(0);
});
it("failed-own-child-breaks-continuity", async () => {
  const h = await host();
  type();
  h.errors.set("child-title", new Error("read failed"));
  await h.show({ field: "title", source: childSource(h) });
  fireEvent.click(generate());
  await waitFor(() => expect(message().value).toBe(""));
  expect(h.requests).toHaveLength(0);
});
it("same-child-reselection-invalidates-operation", async () => {
  const h = await host();
  await attach(h);
  type();
  const first = deferred<void>();
  const second = deferred<void>();
  h.holds.set("child-title", first.promise);
  await h.show({ field: "title", source: childSource(h) });
  fireEvent.click(generate());
  await waitFor(() =>
    expect(h.client.getSnapshot().conversationId).toBe("child-title"),
  );
  h.holds.set("child-title", second.promise);
  let selected!: ReturnType<typeof h.client.switchConversation>;
  await act(async () => {
    selected = h.client.switchConversation("child-title");
    await Promise.resolve();
  });
  await act(async () => first.resolve());
  type("held");
  fireEvent.click(generate());
  expect(message().value).toBe("held");
  expect(links().value).toBe("held-link");
  expect(remove()).not.toBeNull();
  expect(h.requests).toHaveLength(0);
  await act(async () => {
    second.resolve();
    await selected;
  });
  expect(message().value).toBe("held");
  expect(h.requests).toHaveLength(0);
});
it("third-target-retires-child-continuity", async () => {
  const h = await host();
  type();
  const gate = deferred<void>();
  h.holds.set("child-title", gate.promise);
  await h.show({ field: "title", source: childSource(h) });
  fireEvent.click(generate());
  await waitFor(() =>
    expect(h.client.getSnapshot().conversationId).toBe("child-title"),
  );
  await h.select("conversation-x");
  expect(message().value).toBe("");
  await act(async () => gate.resolve());
  type("new");
  await h.select("child-title");
  expect(message().value).toBe("");
  expect(h.requests).toHaveLength(0);
});
it("old-child-cannot-adopt-new-scope", async () => {
  const h = await host();
  type();
  const gate = deferred<void>();
  h.holds.set("child-title", gate.promise);
  await h.show({ field: "title", source: childSource(h) });
  fireEvent.click(generate());
  await waitFor(() =>
    expect(h.client.getSnapshot().conversationId).toBe("child-title"),
  );
  const next = session();
  await h.show({ session: next });
  type("new");
  await act(async () => gate.resolve());
  expect(h.requests).toHaveLength(0);
  expect(next.getSnapshot().pending).toBe(false);
  expect(message().value).toBe("");
});
it("reselection-separates-material-and-operation", async () => {
  const h = await host();
  type();
  await failedSend(h);
  const load = await h.loading("conversation-a");
  expect(message().value).toBe("private");
  await load.finish();
  expect(h.form.getSnapshot().pending).toBe(false);
  expect(message().value).toBe("private");
});
it("failed-reselection-holds-only-material", async () => {
  const h = await host();
  type();
  await failedSend(h);
  h.errors.set("conversation-a", new Error("unavailable"));
  await h.select("conversation-a");
  expect(message().value).toBe("private");
  expect(h.form.getSnapshot().pending).toBe(false);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  fireEvent.click(generate());
  expect(h.cfg.transport.send).toHaveBeenCalledTimes(1);
});
it("missing-reselection-keeps-unrelated-request", async () => {
  const h = await host();
  type();
  act(() => h.form.begin({ text: "host" }));
  h.errors.set(
    "conversation-a",
    new ConversationReadError("conversation-a", 404),
  );
  await h.select("conversation-a");
  expect(message().value).toBe("");
  expect(h.form.getSnapshot().pending).toBe(true);
  fireEvent.click(generate());
  expect(h.requests).toHaveLength(0);
});
it("same-id-host-replacement-survives", async () => {
  const h = await host();
  await failedSend(h);
  let request!: string;
  act(() => {
    request = h.form.begin({ text: "host" }).requestId;
  });
  await h.select("conversation-a");
  expect(h.form.getSnapshot().request).toBe(request);
});
it("session-change-never-cancels-new-session", async () => {
  const h = await host();
  const old = deferred<{ id: string }>();
  h.cfg.transport.send = () => old.promise;
  fireEvent.click(generate());
  await waitFor(() => expect(h.form.getSnapshot().pending).toBe(true));
  const next = session();
  const request = next.begin({ text: "host" });
  const cancel = vi.spyOn(next, "cancel");
  await h.show({ session: next });
  expect(generate().getAttribute("aria-disabled")).toBe("true");
  await act(async () => old.resolve({ id: "fill-1" }));
  expect(h.form.getSnapshot().pending).toBe(false);
  expect(next.getSnapshot().request).toBe(request.requestId);
  expect(cancel).not.toHaveBeenCalled();
});
it("observation-setup-is-not-material-change", async () => {
  const h = await host({ strict: true });
  const adapter = await attach(h);
  type();
  await h.show();
  expect(message().value).toBe("private");
  expect(remove()).not.toBeNull();
  expect(adapter.remove).not.toHaveBeenCalled();
});
it("close-keeps-material-but-ends-work", async () => {
  const h = await host();
  await attach(h);
  type();
  fireEvent.click(generate());
  await waitFor(() => expect(h.form.getSnapshot().pending).toBe(true));
  await h.show({ open: false });
  await h.show({ open: true });
  expect(h.form.getSnapshot().pending).toBe(false);
  expect(message().value).toBe("private");
  expect(remove()).not.toBeNull();
});
it("reopen-keeps-only-current-material", async () => {
  const h = await host();
  type();
  await failedSend(h);
  await h.show({ open: false });
  await h.show({ open: true });
  expect(message().value).toBe("private");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect((generate() as HTMLButtonElement).disabled).toBe(false);
});
it("field-change-keeps-bundle-not-operation", async () => {
  const h = await host();
  await attach(h);
  type();
  act(() => h.form.begin({ text: "pending" }));
  await h.show({ field: "title" });
  expect(h.form.getSnapshot().pending).toBe(false);
  expect(message().value).toBe("private");
  expect(remove()).not.toBeNull();
});
it("field-change-isolates-late-finalizers", async () => {
  const h = await host();
  const gate = deferred<string>();
  const adapter = { upload: () => gate.promise, remove: vi.fn(async () => {}) };
  await h.show({ attachments: adapter });
  paste();
  await h.show({ field: "title" });
  await act(async () => gate.resolve("old"));
  expect(remove()).toBeNull();
  expect(adapter.remove).toHaveBeenCalledWith("old");
});
it("unmount-ends-popup-work", async () => {
  const h = await host();
  const gate = deferred<{ id: string }>();
  h.cfg.transport.send = () => gate.promise;
  fireEvent.click(generate());
  await waitFor(() => expect(h.form.getSnapshot().pending).toBe(true));
  h.view.unmount();
  await act(async () => gate.resolve({ id: "fill-1" }));
  expect(h.form.getSnapshot().pending).toBe(false);
});
it("unmount-upload-cleanup-has-original-adapter", async () => {
  const h = await host();
  const gate = deferred<string>();
  const adapter = {
    upload: vi
      .fn()
      .mockResolvedValueOnce("listed")
      .mockImplementationOnce(() => gate.promise),
    remove: vi.fn(async () => {}),
  };
  await attach(h, adapter);
  paste();
  expect(adapter.upload).toHaveBeenCalledTimes(2);
  h.reads["conversation-b"] = { subject: { ...subject, key: "other" } };
  h.view.unmount();
  await h.select("conversation-b");
  await act(async () => gate.resolve("old"));
  expect(adapter.remove.mock.calls).toEqual([["old"]]);
});
it("adapter-identity-is-not-material-identity", async () => {
  const h = await host();
  const adapter = await attach(h);
  type();
  await h.show({ attachments: { ...adapter } });
  expect(message().value).toBe("private");
  expect(remove()).not.toBeNull();
  expect(adapter.remove).not.toHaveBeenCalled();
});
it.each(["discard", "late-upload"])(
  "late-remove-cannot-overwrite-new-bundle",
  async (mode) => {
    const h = await host();
    const live = new Set<string>();
    let n = 0;
    const gate = deferred<void>();
    const uploadGate = deferred<string>();
    const adapter = {
      upload: vi.fn(async () => {
        const id = `ref-${++n}`;
        live.add(id);
        return mode === "late-upload" && n === 1 ? uploadGate.promise : id;
      }),
      remove: vi.fn(async (id: string) => {
        await gate.promise;
        live.delete(id);
      }),
    };
    await h.show({ attachments: adapter });
    paste();
    await waitFor(() => expect(adapter.upload).toHaveBeenCalledTimes(1));
    if (mode === "discard")
      await waitFor(() => expect(remove()).not.toBeNull());
    await h.select("conversation-b");
    paste();
    await waitFor(() => expect(remove()).not.toBeNull());
    if (mode === "late-upload")
      await act(async () => uploadGate.resolve("ref-1"));
    await waitFor(() => expect(adapter.remove).toHaveBeenCalledWith("ref-1"));
    await act(async () => gate.resolve());
    fireEvent.click(generate());
    await waitFor(() => expect(h.requests).toHaveLength(1));
    expect(h.requests[0]?.attachments).toHaveLength(1);
    for (const ref of h.requests[0]?.attachments ?? [])
      expect(live.has(ref)).toBe(true);
    expect(h.requests[0]?.attachments).toEqual(["ref-2"]);
    expect(live.has("ref-1")).toBe(false);
  },
);

it("dispose-is-not-a-new-material-key", async () => {
  const h = await host();
  type();
  act(() => h.form.dispose());
  expect(message().value).toBe("private");
  fireEvent.click(generate());
  await screen.findByRole("alert");
  expect(h.requests).toHaveLength(0);
  await h.show({ session: session() });
  expect(message().value).toBe("");
});
it("ordinary-read-keeps-current-bundle", async () => {
  const h = await host();
  const adapter = await attach(h);
  type();
  await act(() => h.client.refresh());
  expect(message().value).toBe("private");
  expect(remove()).not.toBeNull();
  expect(adapter.remove).not.toHaveBeenCalled();
});
it("first-load-cannot-adopt-provisional-text", async () => {
  const gate = deferred<void>();
  const h = await host({ initial: gate.promise });
  type();
  await act(async () => gate.resolve());
  await waitFor(() =>
    expect(h.client.getSnapshot().conversation).not.toBeNull(),
  );
  expect(message().value).toBe("");
  expect(links().value).toBe("");
});

it("a replacement client clears equal-subject popup material without cancelling a host request", async () => {
  const h = await host();
  const adapter = await attach(h);
  type("Earlier material");
  let request!: ReturnType<typeof h.form.begin>;
  act(() => {
    request = h.form.begin({ text: "Host-owned request" });
  });
  const cancel = vi.spyOn(h.form, "cancel");
  const replacement = createWaypointClient({
    ...h.cfg,
    accountId: "another-account",
  });
  await replacement.ready;
  try {
    h.view.rerender(
      <WaypointProvider client={replacement}>
        <FormFillPopup
          session={h.form}
          open
          onClose={() => {}}
          attachments={adapter}
        />
      </WaypointProvider>,
    );
    expect(message().value).toBe("");
    expect(links().value).toBe("");
    expect(remove()).toBeNull();
    expect(h.form.getSnapshot().request).toBe(request.requestId);
    expect(cancel).not.toHaveBeenCalled();
    await waitFor(() => expect(adapter.remove).toHaveBeenCalledWith("ref-a"));
  } finally {
    replacement.dispose();
  }
});
