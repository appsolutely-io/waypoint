// @vitest-environment jsdom
// Form fill acts on the suggestion, request, child conversation and visit
// the user is looking at, says each acceptance, and keeps focus in the form.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  FormFillFields,
  FormFillPopup,
  type FormFillPopupProps,
} from "../../src/react/form-fill";
import { WaypointProvider } from "../../src/react/ui";
import { createFormatter } from "../../src/react/i18n";
import "../../src/react/form-extras";
import { createFormSession } from "../../src/core/form-session";
import {
  createWaypointClient,
  type TransportPort,
  type WaypointClient,
} from "../../src/core/client";
import type {
  FormField,
  FormSession,
  FormSnapshot,
} from "../../src/core/form-fill";
import type { Conversation } from "../../src/protocol/generated";
import { config } from "../support/client";
afterEach(cleanup);

const valid = { status: "valid" as const, messages: [] };
const subject = {
  key: "draft",
  resource: "items",
  label: "Item",
  route: "/items/new",
  state: "pending" as const,
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const low = (name: string, value: unknown = ""): FormField => ({
  name,
  label: name[0]!.toUpperCase() + name.slice(1),
  tier: "low",
  value,
});

// A client whose conversations are form-bound; `reads` overrides what a
// read of an id returns, `send` answers each reply (default: accepted).
async function host(
  options: {
    reads?: Record<string, Partial<Conversation>>;
    send?: TransportPort["send"];
    fields?: FormField[];
    // The client's own form session (a switch then cancels its request).
    ownSession?: boolean;
    // Holds a read of an id until the promise settles.
    hold?: (id: string) => Promise<void> | undefined;
  } = {},
) {
  const cfg = config();
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  const reads = options.reads ?? {};
  // A child `child-<field>` names its parent and field, as a real one does.
  cfg.transport.read = async (id) => {
    await options.hold?.(id);
    return {
      protocol: "1.1",
      id,
      title: "Form",
      messages: [],
      mode: "form-fill",
      subject,
      ...(id.startsWith("child-")
        ? { parentConversationId: "conversation-a", field: id.slice(6) }
        : {}),
      ...reads[id],
    };
  };
  const sent: string[] = [];
  cfg.transport.send =
    options.send ??
    (async (reply) => {
      if (reply.kind === "form-fill") sent.push(reply.request.requestId);
      return { id: reply.clientReplyId };
    });
  let serial = 0;
  const session = createFormSession({
    fields: options.fields ?? [low("title")],
    ids: () => `fill-${++serial}`,
  });
  if (options.ownSession) cfg.formSession = session;
  const client = createWaypointClient(cfg);
  await client.ready;
  await vi.waitFor(() =>
    expect(client.getSnapshot().conversation?.id).toBe("conversation-a"),
  );
  // The input is what the tests read back: the creation identity.
  const create = vi.fn(
    async (input: { clientCreationId?: string; field?: string }) => ({
      protocol: "1.1",
      id: `child-${input.field ?? "title"}`,
      title: "Title",
      messages: [],
      mode: "form-fill" as const,
      subject,
      parentConversationId: "conversation-a",
      field: input.field ?? "title",
    }),
  );
  return { client, session, sent, reads, create, cfg };
}
const wrap = (client: WaypointClient, children: ReactNode) => (
  <WaypointProvider client={client}>{children}</WaypointProvider>
);
const generate = () =>
  screen.getByRole("button", { name: "Generate draft" }) as HTMLButtonElement;
const toolsReady = () =>
  waitFor(() => expect(generate().getAttribute("aria-disabled")).toBeNull());
const popupStatus = () =>
  document.querySelector(".wp-form-status")?.textContent ?? "";
const fieldsStatus = () =>
  [...document.querySelectorAll("[role=status].wp-sr-only")].map(
    (element) => element.textContent,
  );

// An edited field with a suggestion from a fill.
function suggest(
  session: FormSession,
  values: Record<string, { value: unknown; validation: unknown }>,
) {
  act(() => {
    for (const name of Object.keys(values)) session.edit(name, "mine");
    const { requestId } = session.begin({ text: "" });
    session.receive({ requestId, values });
  });
}

describe("a suggestion's validation is readable before a choice", () => {
  it("a suggestion marked invalid without messages says it is invalid", async () => {
    const h = await host();
    render(
      wrap(
        h.client,
        <FormFillFields session={h.session} onRegenerate={() => {}} />,
      ),
    );
    suggest(h.session, {
      title: { value: "x", validation: { status: "invalid", messages: [] } },
    });
    await waitFor(() =>
      expect(document.querySelector("[data-suggestion]")).not.toBeNull(),
    );
    const box = document.querySelector<HTMLElement>("[data-suggestion]")!;
    expect(within(box).getByText("Invalid")).toBeDefined();
  });
  it("a suggestion's guidance is readable before a choice", async () => {
    const h = await host();
    render(
      wrap(
        h.client,
        <FormFillFields session={h.session} onRegenerate={() => {}} />,
      ),
    );
    suggest(h.session, {
      title: {
        value: "x",
        validation: { status: "valid", messages: [], guidance: "Use a date" },
      },
    });
    await waitFor(() =>
      expect(
        document.querySelector("[data-suggestion]")?.textContent,
      ).toContain("Use a date"),
    );
  });
  it("the stock buttons name the suggestion they show", async () => {
    const h = await host();
    const replace = vi.spyOn(h.session, "replace");
    const cancel = vi.spyOn(h.session, "cancelReplacement");
    render(
      wrap(
        h.client,
        <FormFillFields session={h.session} onRegenerate={() => {}} />,
      ),
    );
    suggest(h.session, { title: { value: "x", validation: valid } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep mine" }));
    expect(cancel).toHaveBeenCalledWith("title", "fill-1");
    suggest(h.session, { title: { value: "y", validation: valid } });
    const { revision } = h.session.getSnapshot().fields.title!;
    fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    expect(replace).toHaveBeenCalledWith("title", revision, "fill-2");
  });
});

describe("every Replace is said", () => {
  it("a Replace that leaves no field needing attention says so", async () => {
    const h = await host();
    render(
      wrap(
        h.client,
        <FormFillFields session={h.session} onRegenerate={() => {}} />,
      ),
    );
    suggest(h.session, { title: { value: "x", validation: valid } });
    fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    await waitFor(() =>
      expect(fieldsStatus()).toContain("Replaced. No fields need attention"),
    );
  });
  it("two Replaces with the same count are both said", async () => {
    const h = await host({ fields: [low("a"), low("b")] });
    render(
      wrap(
        h.client,
        <FormFillFields session={h.session} onRegenerate={() => {}} />,
      ),
    );
    suggest(h.session, {
      a: {
        value: "x",
        validation: { status: "invalid", messages: ["Too long"] },
      },
      b: { value: "y", validation: valid },
    });
    // The fields' status is drawn with the suggestion, once the tools load.
    await screen.findAllByRole("button", { name: "Replace" });
    const region = await waitFor(() => {
      const found = [
        ...document.querySelectorAll("[role=status].wp-sr-only"),
      ].at(-1);
      expect(found).toBeDefined();
      return found!;
    });
    const said = "Replaced. 1 field needs attention";
    const [first] = screen.getAllByRole("button", { name: "Replace" });
    fireEvent.click(first!);
    await waitFor(() => expect(region.textContent).toBe(said));
    const before = region.firstChild;
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await waitFor(() =>
      expect(screen.queryAllByRole("button", { name: "Replace" })).toEqual([]),
    );
    expect(region.textContent).toBe(said);
    // Same words, new node: a screen reader says them again.
    expect(region.firstChild).not.toBe(before);
  });
  it("the Chinese catalogue says the result and 0", () => {
    const t = createFormatter("zh-Hans");
    expect(t("form.attention", { count: 0 })).toBe("已替换。没有字段需要处理");
    expect(t("form.attention", { count: 2 })).toBe("已替换。2 个字段需要处理");
  });
});

describe("the attached count follows the rows actually added", () => {
  const paste = (...names: string[]) =>
    fireEvent.paste(screen.getByRole("textbox", { name: "Message" }), {
      clipboardData: {
        files: names.map(
          (name) => new File([name], name, { type: "image/png" }),
        ),
      },
    });
  it("two uploads returning one reference add one row and say one", async () => {
    const h = await host();
    render(
      wrap(
        h.client,
        <FormFillPopup
          session={h.session}
          open
          onClose={() => {}}
          attachments={{ upload: async () => "r1", remove: async () => {} }}
        />,
      ),
    );
    await toolsReady();
    paste("a.png", "b.png");
    await waitFor(() => expect(popupStatus()).toContain("attached"));
    expect(popupStatus()).toContain("1 image attached");
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(1);
  });
  it("an upload whose reference is listed adds nothing and says no count", async () => {
    const h = await host();
    render(
      wrap(
        h.client,
        <FormFillPopup
          session={h.session}
          open
          onClose={() => {}}
          attachments={{ upload: async () => "r1", remove: async () => {} }}
        />,
      ),
    );
    await toolsReady();
    paste("a.png");
    await waitFor(() => expect(popupStatus()).toContain("1 image attached"));
    paste("b.png");
    await waitFor(() => expect(popupStatus()).not.toContain("Uploading"));
    expect(popupStatus()).not.toContain("attached");
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(1);
  });
});

it("the popup sends nothing for an empty field name", async () => {
  const h = await host();
  render(
    wrap(
      h.client,
      <FormFillPopup session={h.session} open onClose={() => {}} field="" />,
    ),
  );
  await toolsReady();
  fireEvent.click(generate());
  // The press ends in an alert or a send; only the alert is right.
  await waitFor(() =>
    expect(h.sent.length + screen.queryAllByRole("alert").length).toBe(1),
  );
  expect(h.sent).toEqual([]);
  expect(h.session.getSnapshot().pending).toBe(false);
});

describe("the selected child is checked for its real parent and field", () => {
  const childPopup = async (read: Partial<Conversation>) => {
    const h = await host({
      reads: { "child-title": read },
    });
    render(
      wrap(
        h.client,
        <FormFillPopup
          session={h.session}
          open
          onClose={() => {}}
          field="title"
          source={{ create: h.create, list: async () => [] }}
        />,
      ),
    );
    await toolsReady();
    return h;
  };
  const stops = async (h: Awaited<ReturnType<typeof host>>, alert = false) => {
    fireEvent.click(generate());
    await waitFor(() =>
      expect(h.client.getSnapshot().conversation?.id).toBe("child-title"),
    );
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    if (alert) expect(screen.getByRole("alert")).toBeDefined();
    else expect(screen.queryByRole("alert")).toBeNull();
    expect(h.sent).toEqual([]);
    // Stopped before `begin`: no request waits and no Retry is offered.
    expect(h.session.getSnapshot().pending).toBe(false);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  };
  it("a selected child with another parent stops", async () => {
    const h = await childPopup({ parentConversationId: "other" });
    await stops(h);
    expect(h.create).toHaveBeenCalledTimes(1);
    // The entry is gone: the next press asks for a child again.
    await act(() => h.client.switchConversation("conversation-a"));
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(generate());
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(2));
    expect(h.create.mock.calls[1]![0].clientCreationId).not.toBe(
      h.create.mock.calls[0]![0].clientCreationId,
    );
  });
  it("a selected child for another field stops", async () => {
    await stops(await childPopup({ field: "other" }));
  });
  it("a selected child with another mode stops", async () => {
    await stops(await childPopup({ mode: undefined }));
  });
  it("a selected child with another subject stops", async () => {
    await stops(await childPopup({ subject: { ...subject, key: "other" } }));
  });
  it("already on a wrong child stops", async () => {
    const h = await host({
      reads: { "child-title": { field: "other" } },
    });
    const held = deferred<Awaited<ReturnType<typeof h.create>>>();
    const create = vi.fn(() => held.promise);
    render(
      wrap(
        h.client,
        <FormFillPopup
          session={h.session}
          open
          onClose={() => {}}
          field="title"
          source={{ create, list: async () => [] }}
        />,
      ),
    );
    await toolsReady();
    fireEvent.click(generate());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    // The user opens the child before its creation answers.
    await act(() => h.client.switchConversation("child-title"));
    await act(async () => held.resolve(await h.create({ field: "title" })));
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    expect(h.sent).toEqual([]);
    fireEvent.click(generate());
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([]);
  });
});

// Visits and request identity: an operation belongs to the conversation
// visit and client it started in, and to its own request.
type Step = "ok" | "fail" | "hold";
// A transport send: each call takes the next step (default "ok").
function sender(steps: Step[]) {
  const sent: string[] = [];
  const held: { resolve(): void; reject(): void }[] = [];
  const send: TransportPort["send"] = (reply) => {
    if (reply.kind === "form-fill") sent.push(reply.request.requestId);
    const step = steps.shift() ?? "ok";
    if (step === "ok") return Promise.resolve({ id: reply.clientReplyId });
    if (step === "fail") return Promise.reject(new Error("Response lost"));
    const answer = deferred<{ id: string }>();
    held.push({
      resolve: () => answer.resolve({ id: reply.clientReplyId }),
      reject: () => answer.reject(new Error("Response lost")),
    });
    return answer.promise;
  };
  return { send, sent, held };
}
// The client as the popup sees it, with a `ready` the test can hold.
function heldReady(client: WaypointClient) {
  let gate: Promise<void> | undefined;
  const bound = new Map<PropertyKey, unknown>();
  const proxy = new Proxy(client, {
    get(target, key) {
      if (key === "ready") return gate ?? target.ready;
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (!bound.has(key)) bound.set(key, value.bind(target));
      return bound.get(key);
    },
  });
  return {
    client: proxy,
    hold() {
      const next = deferred<void>();
      gate = next.promise;
      return next;
    },
  };
}
// The client as the popup sees it, with each reply answered by the test,
// as a client that reports an acceptance after the user left would.
function heldReply(client: WaypointClient) {
  const replies: ReturnType<typeof deferred<boolean>>[] = [];
  const inputs: Parameters<WaypointClient["reply"]>[0][] = [];
  const bound = new Map<PropertyKey, unknown>();
  const proxy = new Proxy(client, {
    get(target, key) {
      if (key === "reply")
        return (input: Parameters<WaypointClient["reply"]>[0]) => {
          inputs.push(input);
          const answer = deferred<boolean>();
          replies.push(answer);
          return answer.promise;
        };
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (!bound.has(key)) bound.set(key, value.bind(target));
      return bound.get(key);
    },
  });
  return { client: proxy, replies, inputs };
}
// The client as the popup sees it, without the optional
// `pendingRestoration` (no visit count), as a custom client may publish.
function withoutVisits(client: WaypointClient) {
  const plain = new WeakMap<
    object,
    ReturnType<WaypointClient["getSnapshot"]>
  >();
  const getSnapshot = () => {
    const at = client.getSnapshot();
    let seen = plain.get(at);
    if (!seen) {
      seen = { ...at };
      delete (seen as { pendingRestoration?: unknown }).pendingRestoration;
      plain.set(at, seen);
    }
    return seen;
  };
  const bound = new Map<PropertyKey, unknown>();
  return new Proxy(client, {
    get(target, key) {
      if (key === "getSnapshot") return getSnapshot;
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (!bound.has(key)) bound.set(key, value.bind(target));
      return bound.get(key);
    },
  });
}
// A session written before `request` existed.
function withoutRequest(session: FormSession) {
  const plain = new WeakMap<object, FormSnapshot>();
  const getSnapshot = () => {
    const at = session.getSnapshot();
    let seen = plain.get(at);
    if (!seen) {
      seen = { ...at };
      delete (seen as { request?: string }).request;
      plain.set(at, seen);
    }
    return seen;
  };
  return {
    ...session,
    getSnapshot,
    failRequest: vi.fn((id: string) => session.failRequest(id)),
  };
}
async function secondClient() {
  const cfg = config();
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  cfg.transport.read = async (id) => ({
    protocol: "1.1",
    id,
    title: "Form",
    messages: [],
    mode: "form-fill",
    subject,
  });
  const client = createWaypointClient(cfg);
  await client.ready;
  await vi.waitFor(() =>
    expect(client.getSnapshot().conversation?.id).toBe("conversation-a"),
  );
  return client;
}
async function openPopup(
  h: Awaited<ReturnType<typeof host>>,
  props: Partial<FormFillPopupProps> = {},
  client: WaypointClient = h.client,
) {
  const ui = (
    on: WaypointClient = client,
    with_: Partial<FormFillPopupProps> = props,
  ) =>
    wrap(
      on,
      <FormFillPopup session={h.session} open onClose={() => {}} {...with_} />,
    );
  const view = render(ui());
  await toolsReady();
  return { view, ui };
}
const alerts = () => screen.queryAllByRole("alert").length;
const retryButton = () => screen.queryByRole("button", { name: "Retry" });
const leaveAndReturn = async (client: WaypointClient) => {
  await act(() => client.switchConversation("conversation-b"));
  await act(() => client.switchConversation("conversation-a"));
};
const selectAgain = async (client: WaypointClient) => {
  await act(() => client.switchConversation("conversation-a"));
};
async function failedSend() {
  fireEvent.click(generate());
  await waitFor(() => expect(retryButton()).not.toBeNull());
  expect(alerts()).toBe(1);
}
// After a voided send its own request has ended: no Retry, Generate usable.
function ended(session: FormSession) {
  expect(session.getSnapshot().pending).toBe(false);
  expect(retryButton()).toBeNull();
  expect(generate().disabled).toBe(false);
}

// Each ends with a visit change over the popup's own request.
const scenarios = {
  async failedThenLeft() {
    const s = sender(["fail"]);
    const h = await host({ send: s.send });
    const failRequest = vi.spyOn(h.session, "failRequest");
    await openPopup(h);
    await failedSend();
    await leaveAndReturn(h.client);
    return { h, s, session: h.session as FormSession, failRequest };
  },
  async sendingThenLeft() {
    const s = sender(["hold"]);
    const h = await host({ send: s.send });
    const failRequest = vi.spyOn(h.session, "failRequest");
    await openPopup(h);
    fireEvent.click(generate());
    await waitFor(() => expect(s.held).toHaveLength(1));
    await leaveAndReturn(h.client);
    await act(async () => s.held[0]!.reject());
    return { h, s, session: h.session as FormSession, failRequest };
  },
  async withoutRequestThenLeft() {
    const s = sender(["fail"]);
    const h = await host({ send: s.send });
    const custom = withoutRequest(h.session);
    await openPopup(h, { session: custom });
    // Only the failure: whether Retry shows is what the fallback decides.
    fireEvent.click(generate());
    await waitFor(() => expect(alerts()).toBe(1));
    await leaveAndReturn(h.client);
    return {
      h,
      s,
      session: custom as FormSession,
      failRequest: custom.failRequest,
    };
  },
  async retryThenLeft() {
    const s = sender(["fail", "hold"]);
    const h = await host({ send: s.send });
    const failRequest = vi.spyOn(h.session, "failRequest");
    await openPopup(h);
    await failedSend();
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(s.held).toHaveLength(1));
    await leaveAndReturn(h.client);
    await act(async () => s.held[0]!.reject());
    return { h, s, session: h.session as FormSession, failRequest };
  },
};

describe("an operation belongs to the visit it started in", () => {
  it("a child created after leaving and returning is not used", async () => {
    const h = await host();
    const held = deferred<void>();
    const create = vi.fn(async (input: { field?: string }) => {
      await held.promise;
      return h.create(input);
    });
    const switches = vi.spyOn(h.client, "switchConversation");
    await openPopup(h, {
      field: "title",
      source: { create, list: async () => [] },
    });
    fireEvent.click(generate());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await leaveAndReturn(h.client);
    await act(async () => held.resolve());
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    expect(switches.mock.calls.map(([id]) => id)).not.toContain("child-title");
    expect(h.sent).toEqual([]);
    fireEvent.click(generate());
    await waitFor(() => expect(h.sent).toEqual(["fill-1"]));
  });
  it("a child created after any leave is not used and says nothing", async () => {
    const h = await host();
    const held = deferred<void>();
    const create = vi.fn(async (input: { field?: string }) => {
      await held.promise;
      return h.create(input);
    });
    const switches = vi.spyOn(h.client, "switchConversation");
    await openPopup(h, {
      field: "title",
      source: { create, list: async () => [] },
    });
    fireEvent.click(generate());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await act(() => h.client.switchConversation("conversation-b"));
    await act(async () => held.resolve());
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    expect(switches.mock.calls.map(([id]) => id)).not.toContain("child-title");
    expect(h.sent).toEqual([]);
    expect(alerts()).toBe(0);
  });
  it("no Generating for a new request before it is accepted", async () => {
    const s = sender(["ok", "hold"]);
    const h = await host({ send: s.send });
    await openPopup(h);
    fireEvent.click(generate());
    await waitFor(() => expect(popupStatus()).toContain("Generating draft"));
    act(() => {
      h.session.receive({
        requestId: "fill-1",
        values: { title: { value: "A", validation: valid } },
      });
    });
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(generate());
    await waitFor(() => expect(s.held).toHaveLength(1));
    await act(async () => {});
    expect(popupStatus()).not.toContain("Generating draft");
    await act(async () => s.held[0]!.resolve());
    await waitFor(() => expect(popupStatus()).toContain("Generating draft"));
  });
  it("a Retry for a replaced request is gone", async () => {
    const s = sender(["fail"]);
    const h = await host({ send: s.send });
    await openPopup(h);
    await failedSend();
    act(() => {
      h.session.begin({ text: "From the host" });
    });
    expect(retryButton()).toBeNull();
    expect(s.sent).toEqual(["fill-1"]);
  });
  for (const [name, visit] of [
    ["leaving and returning", leaveAndReturn],
    ["selecting it again", selectAgain],
  ] as const)
    it(`a Retry after ${name} sends nothing and frees Generate`, async () => {
      const s = sender(["fail"]);
      const h = await host({ send: s.send });
      await openPopup(h);
      await failedSend();
      await visit(h.client);
      await waitFor(() => expect(retryButton()).toBeNull());
      expect(h.session.getSnapshot().pending).toBe(false);
      expect(alerts()).toBe(name === "selecting it again" ? 1 : 0);
      expect(generate().disabled).toBe(false);
      fireEvent.click(generate());
      await waitFor(() => expect(s.sent).toEqual(["fill-1", "fill-2"]));
    });
  it("a cancelled request has no Retry", async () => {
    const s = sender(["fail"]);
    const h = await host({ send: s.send });
    await openPopup(h);
    await failedSend();
    act(() => h.session.cancel());
    expect(retryButton()).toBeNull();
  });
  it("a reply in flight across a visit change ends its own request", async () => {
    await scenarios.sendingThenLeft();
    await waitFor(() => expect(alerts()).toBe(0));
    expect(retryButton()).toBeNull();
    expect(popupStatus()).not.toContain("Generating draft");
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    expect(generate().disabled).toBe(false);
  });
  it("without request, the own voided request still ends", async () => {
    const { h } = await scenarios.withoutRequestThenLeft();
    await waitFor(() => expect(h.session.getSnapshot().pending).toBe(false));
    expect(h.session.getSnapshot().pending).toBe(false);
    expect(retryButton()).toBeNull();
    expect(alerts()).toBe(0);
    expect(generate().disabled).toBe(false);
  });
  it("the own child switch after a completed send is not a leave", async () => {
    const gate = deferred<void>();
    const s = sender(["ok", "ok"]);
    const h = await host({
      send: s.send,
      fields: [low("title"), low("body")],
      hold: (id) => (id === "child-body" ? gate.promise : undefined),
    });
    const failRequest = vi.spyOn(h.session, "failRequest");
    const source = { create: h.create, list: async () => [] };
    // The earlier send is for the whole form, so only the later one
    // switches into a child of its own.
    const { view, ui } = await openPopup(h, { source });
    fireEvent.click(generate());
    await waitFor(() => expect(popupStatus()).toContain("Generating draft"));
    view.rerender(ui(h.client, { field: "body", source }));
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(generate());
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    await act(async () => gate.resolve());
    await waitFor(() => expect(s.sent).toEqual(["fill-1", "fill-2"]));
    expect(alerts()).toBe(0);
    expect(failRequest).not.toHaveBeenCalled();
  });
  it("the own child switch with no earlier send is not a leave", async () => {
    const gate = deferred<void>();
    const s = sender([]);
    const h = await host({
      send: s.send,
      hold: (id) => (id === "child-title" ? gate.promise : undefined),
    });
    const failRequest = vi.spyOn(h.session, "failRequest");
    await openPopup(h, {
      field: "title",
      source: { create: h.create, list: async () => [] },
    });
    fireEvent.click(generate());
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    await act(async () => gate.resolve());
    await waitFor(() => expect(s.sent).toEqual(["fill-1"]));
    expect(alerts()).toBe(0);
    expect(failRequest).not.toHaveBeenCalled();
  });
  it("a Retry's reply in flight across a visit change ends its own request", async () => {
    const { h } = await scenarios.retryThenLeft();
    await waitFor(() => expect(h.session.getSnapshot().pending).toBe(false));
    expect(h.session.getSnapshot().pending).toBe(false);
    expect(alerts()).toBe(0);
    expect(retryButton()).toBeNull();
    expect(generate().disabled).toBe(false);
  });
  // An acceptance that arrives after the visit changed is for a
  // conversation the user left: it is not said and its request ends.
  for (const [name, retried] of [
    ["a send", false],
    ["a Retry", true],
  ] as const)
    it(`${name} accepted after a visit change ends its own request`, async () => {
      const h = await host();
      const r = heldReply(h.client);
      await openPopup(h, {}, r.client);
      fireEvent.click(generate());
      await waitFor(() => expect(r.replies).toHaveLength(1));
      if (retried) {
        await act(async () => r.replies[0]!.resolve(false));
        await waitFor(() => expect(retryButton()).not.toBeNull());
        fireEvent.click(retryButton()!);
        await waitFor(() => expect(r.replies).toHaveLength(2));
      }
      await leaveAndReturn(h.client);
      await act(async () => r.replies.at(-1)!.resolve(true));
      await waitFor(() => expect(h.session.getSnapshot().pending).toBe(false));
      expect(h.session.getSnapshot().pending).toBe(false);
      expect(popupStatus()).not.toContain("Generating draft");
      expect(alerts()).toBe(0);
      expect(retryButton()).toBeNull();
      expect(generate().disabled).toBe(false);
    });
  it("leaving after a completed send says nothing", async () => {
    const h = await host();
    const failRequest = vi.spyOn(h.session, "failRequest");
    await openPopup(h);
    fireEvent.click(generate());
    await waitFor(() => expect(popupStatus()).toContain("Generating draft"));
    await act(() => h.client.switchConversation("conversation-b"));
    expect(alerts()).toBe(0);
    expect(failRequest).not.toHaveBeenCalled();
  });
  for (const [name, target] of [
    ["the parent", "conversation-a"],
    ["the child itself", "child-title"],
  ] as const)
    it(`a selection of ${name} during the own child switch voids it`, async () => {
      const gate = deferred<void>();
      const s = sender([]);
      const h = await host({
        send: s.send,
        hold: (id) => (id === "child-title" ? gate.promise : undefined),
      });
      const switches = vi.spyOn(h.client, "switchConversation");
      await openPopup(h, {
        field: "title",
        source: { create: h.create, list: async () => [] },
      });
      fireEvent.click(generate());
      await waitFor(() => expect(switches).toHaveBeenCalledWith("child-title"));
      const user = h.client.switchConversation(target);
      await act(async () => gate.resolve());
      await act(() => user);
      await waitFor(() =>
        expect(generate().getAttribute("aria-disabled")).toBeNull(),
      );
      expect(s.sent).toEqual([]);
      expect(alerts()).toBe(0);
      expect(h.session.getSnapshot().pending).toBe(false);
    });
  it("no new alert after a host cancel and a leave", async () => {
    const s = sender(["fail"]);
    const h = await host({ send: s.send });
    const failRequest = vi.spyOn(h.session, "failRequest");
    await openPopup(h);
    await failedSend();
    act(() => h.session.cancel());
    await act(() => h.client.switchConversation("conversation-b"));
    expect(alerts()).toBe(0);
    expect(failRequest).not.toHaveBeenCalled();
  });
  it("a Retry never switches conversation", async () => {
    const s = sender(["fail", "ok"]);
    const h = await host({ send: s.send });
    const switches = vi.spyOn(h.client, "switchConversation");
    await openPopup(h, {
      field: "title",
      source: { create: h.create, list: async () => [] },
    });
    await failedSend();
    const before = switches.mock.calls.length;
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(s.sent).toEqual(["fill-1", "fill-1"]));
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(switches).toHaveBeenCalledTimes(before);
  });
  it("Generate is never stuck after a voided own request", async () => {
    for (const run of Object.values(scenarios)) {
      const { session } = await run();
      await waitFor(() => expect(alerts()).toBe(0));
      ended(session);
      cleanup();
    }
  });
  it("a Retry voided while it waits for ready does not send", async () => {
    const s = sender(["fail", "ok"]);
    const h = await host({ send: s.send });
    const r = heldReady(h.client);
    await openPopup(h, {}, r.client);
    await failedSend();
    const ready = r.hold();
    fireEvent.click(retryButton()!);
    await leaveAndReturn(h.client);
    await act(async () => ready.resolve());
    await waitFor(() => expect(h.session.getSnapshot().pending).toBe(false));
    expect(s.sent).toEqual(["fill-1"]);
    expect(alerts()).toBe(0);
    expect(generate().disabled).toBe(false);
  });
  it("with the client's own form session, a leave clears old send feedback", async () => {
    const s = sender(["hold"]);
    const h = await host({ send: s.send, ownSession: true });
    await openPopup(h);
    fireEvent.click(generate());
    await waitFor(() => expect(s.held).toHaveLength(1));
    await act(() => h.client.switchConversation("conversation-b"));
    await act(async () => s.held[0]!.resolve());
    await waitFor(() => expect(alerts()).toBe(0));
    expect(retryButton()).toBeNull();
    expect(h.session.getSnapshot().pending).toBe(false);
    expect(generate().disabled).toBe(false);
  });
});

describe("a Retry's own mark never sticks", () => {
  it("a Retry refused while an upload is claimed is offered again", async () => {
    const s = sender(["fail", "ok"]);
    const h = await host({ send: s.send });
    const uploaded = deferred<string>();
    await openPopup(h, {
      attachments: { upload: () => uploaded.promise, remove: async () => {} },
    });
    await failedSend();
    act(() => {
      fireEvent.paste(screen.getByRole("textbox", { name: "Message" }), {
        clipboardData: {
          files: [new File(["a"], "a.png", { type: "image/png" })],
        },
      });
      fireEvent.click(retryButton()!);
    });
    await act(async () => uploaded.resolve("r1"));
    await waitFor(() => expect(popupStatus()).toContain("1 image attached"));
    expect(s.sent).toEqual(["fill-1"]);
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(s.sent).toEqual(["fill-1", "fill-1"]));
  });
  it("a Retry whose ready rejects is offered again", async () => {
    const s = sender(["fail", "ok"]);
    const h = await host({ send: s.send });
    const r = heldReady(h.client);
    await openPopup(h, {}, r.client);
    await failedSend();
    const ready = r.hold();
    fireEvent.click(retryButton()!);
    await act(async () => ready.reject(new Error("Not ready")));
    await waitFor(() => expect(retryButton()).not.toBeNull());
    expect(alerts()).toBe(1);
    r.hold().resolve();
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(s.sent).toEqual(["fill-1", "fill-1"]));
  });
  it("an older Retry's reply leaves a newer Retry's mark alone", async () => {
    const s = sender(["fail", "hold", "fail", "ok"]);
    const h = await host({ send: s.send });
    const r = heldReady(h.client);
    const next = createFormSession({
      fields: [low("title")],
      ids: () => "next-1",
    });
    const { view, ui } = await openPopup(h, {}, r.client);
    await failedSend();
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(s.held).toHaveLength(1));
    view.rerender(ui(r.client, { session: next }));
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    await failedSend();
    const ready = r.hold();
    fireEvent.click(retryButton()!);
    await act(async () => s.held[0]!.resolve());
    view.rerender(ui(r.client, { session: next }));
    expect(retryButton()).toBeNull();
    expect(alerts()).toBe(0);
    await act(async () => ready.resolve());
    await waitFor(() =>
      expect(s.sent).toEqual(["fill-1", "fill-1", "next-1", "next-1"]),
    );
  });
  it("an older Retry's reply after a scope change throws nothing", async () => {
    const thrown: unknown[] = [];
    const note = (reason: unknown) => thrown.push(reason);
    process.on("unhandledRejection", note);
    try {
      const s = sender(["fail", "hold"]);
      const h = await host({
        send: s.send,
        fields: [low("title"), low("body")],
      });
      const { view, ui } = await openPopup(h);
      await failedSend();
      fireEvent.click(retryButton()!);
      await waitFor(() => expect(s.held).toHaveLength(1));
      view.rerender(ui(h.client, { field: "body" }));
      await act(async () => s.held[0]!.resolve());
      // The Retry ends within these turns; a throw from it is reported
      // as an unhandled rejection before the second one.
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(thrown).toEqual([]);
      expect(alerts()).toBe(0);
    } finally {
      process.off("unhandledRejection", note);
    }
  });
  it("a stale-scope operation leaves the new scope untouched", async () => {
    const s = sender(["hold", "hold", "ok"]);
    const h = await host({ send: s.send, fields: [low("title"), low("body")] });
    const source = { create: h.create, list: async () => [] };
    const { view, ui } = await openPopup(h, { field: "title", source });
    fireEvent.click(generate());
    await waitFor(() => expect(s.held).toHaveLength(1));
    view.rerender(ui(h.client, { field: "body", source }));
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(generate());
    await waitFor(() => expect(s.held).toHaveLength(2));
    await act(async () => s.held[0]!.resolve());
    expect(alerts()).toBe(0);
    expect(generate().disabled).toBe(false);
    expect(generate().getAttribute("aria-disabled")).toBe("true");
    await act(async () => s.held[1]!.reject());
    await waitFor(() => expect(retryButton()).not.toBeNull());
    expect(alerts()).toBe(1);
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(s.sent).toEqual(["fill-1", "fill-2", "fill-2"]));
  });
});

describe("a swapped client ends the popup's failed send", () => {
  it("a send in flight at the swap that then fails", async () => {
    const s = sender(["hold"]);
    const h = await host({ send: s.send });
    const other = await secondClient();
    const failRequest = vi.spyOn(h.session, "failRequest");
    const { view, ui } = await openPopup(h);
    fireEvent.click(generate());
    await waitFor(() => expect(s.held).toHaveLength(1));
    view.rerender(ui(other));
    await act(async () => s.held[0]!.reject());
    await waitFor(() => expect(failRequest).toHaveBeenCalledWith("fill-1"));
    expect(retryButton()).toBeNull();
    expect(alerts()).toBe(1);
    expect(generate().disabled).toBe(false);
  });
  it("a failed send idle at the swap", async () => {
    const s = sender(["fail"]);
    const h = await host({ send: s.send });
    const other = await secondClient();
    const failRequest = vi.spyOn(h.session, "failRequest");
    const { view, ui } = await openPopup(h);
    await failedSend();
    view.rerender(ui(other));
    await waitFor(() => expect(failRequest).toHaveBeenCalledWith("fill-1"));
    expect(retryButton()).toBeNull();
    expect(alerts()).toBe(1);
    expect(generate().disabled).toBe(false);
  });
});

describe("one session, two popups, sessions without request", () => {
  it("a second popup on the same session neither begins nor speaks for the first", async () => {
    const h = await host();
    render(
      wrap(
        h.client,
        <>
          <FormFillPopup session={h.session} open onClose={() => {}} />
          <FormFillPopup session={h.session} open onClose={() => {}} />
        </>,
      ),
    );
    const buttons = () =>
      screen.getAllByRole("button", { name: "Generate draft" });
    await waitFor(() =>
      expect(buttons()[1]!.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(buttons()[0]!);
    const statuses = () =>
      [...document.querySelectorAll(".wp-form-status")].map(
        (element) => element.textContent,
      );
    await waitFor(() => expect(statuses()[0]).toContain("Generating draft"));
    expect(statuses()[1]).not.toContain("Generating draft");
    expect((buttons()[1] as HTMLButtonElement).disabled).toBe(false);
    expect(buttons()[1]!.getAttribute("aria-disabled")).toBe("true");
    expect(retryButton()).toBeNull();
  });
  it("a session disposed during child creation sends nothing", async () => {
    const h = await host();
    const held = deferred<void>();
    const create = vi.fn(async (input: { field?: string }) => {
      await held.promise;
      return h.create(input);
    });
    await openPopup(h, {
      field: "title",
      source: { create, list: async () => [] },
    });
    fireEvent.click(generate());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    act(() => h.session.dispose());
    await act(async () => held.resolve());
    // The operation ends either by sending or by saying it failed.
    await waitFor(() => expect(h.sent.length + alerts()).toBe(1));
    expect(h.sent).toEqual([]);
  });
  it("a custom session without request keeps Retry and Generating", async () => {
    const s = sender(["fail", "ok"]);
    const h = await host({ send: s.send });
    await openPopup(h, { session: withoutRequest(h.session) });
    await failedSend();
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(s.sent).toEqual(["fill-1", "fill-1"]));
    await waitFor(() => expect(popupStatus()).toContain("Generating draft"));
  });
});

describe("focus on a failed send's Retry", () => {
  it("a failed send's Retry hands focus to the Message field when it goes", async () => {
    const s = sender(["fail", "ok"]);
    const h = await host({ send: s.send });
    await openPopup(h);
    await failedSend();
    const retry = retryButton()!;
    act(() => retry.focus());
    fireEvent.click(retry);
    await waitFor(() => expect(retryButton()).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Message" }),
      ),
    );
    h.client.dispose();
  });
});

describe("focus stays in the form when a field's control goes", () => {
  // A fill the user did not edit over: the value is applied as it comes.
  // A whole-form request takes one value per field, so the fields not named
  // keep their value.
  const fill = (session: FormSession, values: Record<string, unknown>) =>
    act(() => {
      const { requestId } = session.begin({ text: "" });
      const all = {
        ...Object.fromEntries(
          Object.entries(session.getSnapshot().fields).map(([name, draft]) => [
            name,
            draft.value,
          ]),
        ),
        ...values,
      };
      expect(
        session.receive({
          requestId,
          values: Object.fromEntries(
            Object.entries(all).map(([name, value]) => [
              name,
              { value, validation: valid },
            ]),
          ),
        }),
      ).toBe(true);
    });
  const wrappers = () =>
    [...document.querySelectorAll(".wp-field-parent")] as HTMLElement[];
  const shown = (wrapper: HTMLElement) =>
    !wrapper.querySelector<HTMLElement>(".wp-field-adornment")!.hidden;
  async function fields(
    list: FormField[],
    renderField?: Parameters<typeof FormFillFields>[0]["renderField"],
  ) {
    const h = await host({ fields: list });
    render(
      wrap(
        h.client,
        <FormFillFields
          session={h.session}
          onRegenerate={() => {}}
          renderField={renderField}
        />,
      ),
    );
    return h;
  }

  it("a field whose control disappears hands focus to another field's input", async () => {
    const h = await fields([low("title"), low("body")]);
    // The other field's regenerate button is shown, so it could be chosen.
    fireEvent.pointerEnter(wrappers()[1]!);
    expect(shown(wrappers()[1]!)).toBe(true);
    act(() => screen.getByRole("textbox", { name: "Title" }).focus());
    fill(h.session, { title: { a: 1 } });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Body" }),
      ),
    );
    h.client.dispose();
  });

  it("a field whose control kind changes focuses the new control", async () => {
    const h = await fields([low("flag", false)]);
    act(() => screen.getByRole("checkbox", { name: "Flag" }).focus());
    fill(h.session, { flag: "yes" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Flag" }),
      ),
    );
    h.client.dispose();
  });

  it("a field whose only control is a button keeps focus in that field", async () => {
    const h = await fields([low("title", "one"), low("body")], (field) =>
      field.name === "title" ? (
        <button key={String(field.value)} type="button">
          {String(field.value)}
        </button>
      ) : (
        <span>{String(field.value)}</span>
      ),
    );
    act(() => screen.getByRole("button", { name: "one" }).focus());
    fill(h.session, { title: "two" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "two" }),
      ),
    );
    h.client.dispose();
  });

  it("a form with no control left focuses the field's wrapper", async () => {
    const h = await fields([low("a", "press"), low("b", { x: 1 })], (field) =>
      typeof field.value === "string" ? (
        <button type="button">{field.value}</button>
      ) : (
        <span>{JSON.stringify(field.value)}</span>
      ),
    );
    act(() => screen.getByRole("button", { name: "press" }).focus());
    fill(h.session, { a: { y: 2 } });
    const [a] = wrappers();
    await waitFor(() => expect(document.activeElement).toBe(a));
    expect(shown(a!)).toBe(true);
    expect(a!.getAttribute("tabindex")).toBe("-1");
    // While it holds focus, the wrapper is a group named as its field.
    expect(a!.getAttribute("role")).toBe("group");
    expect(a!.getAttribute("aria-label")).toBe("A");
    // Leaving the wrapper takes its temporary tab stop, role and name away.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(a!.hasAttribute("tabindex")).toBe(false);
    expect(a!.hasAttribute("role")).toBe(false);
    expect(a!.hasAttribute("aria-label")).toBe(false);
    h.client.dispose();
  });

  // A form whose first field loses its only control while it holds focus,
  // leaving no control anywhere in the form.
  async function noControlLeft(first: FormField = low("a", "press")) {
    const h = await fields([first, low("b", { x: 1 })], (field) =>
      typeof field.value === "string" ? (
        <button type="button">{field.value}</button>
      ) : (
        <span>{JSON.stringify(field.value)}</span>
      ),
    );
    act(() => screen.getByRole("button", { name: "press" }).focus());
    return h;
  }
  const marked = (wrapper: HTMLElement) =>
    ["tabindex", "role", "aria-label"].filter((key) =>
      wrapper.hasAttribute(key),
    );

  it("the wrapper keeps its role and name while focus stays on it", async () => {
    const h = await noControlLeft();
    fill(h.session, { a: { y: 2 } });
    const [a] = wrappers();
    await waitFor(() => expect(document.activeElement).toBe(a));
    // The window losing focus fires focusout, but focus is still the wrapper.
    act(() => {
      a!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(document.activeElement).toBe(a);
    expect(marked(a!)).toEqual(["tabindex", "role", "aria-label"]);
    // Focus really leaving takes all three away.
    act(() => a!.blur());
    expect(marked(a!)).toEqual([]);
    h.client.dispose();
  });

  it("a wrapper inside a shadow root keeps its role and name while focused", async () => {
    const outer = document.body.appendChild(document.createElement("div"));
    const shadow = outer.attachShadow({ mode: "open" });
    const container = shadow.appendChild(document.createElement("div"));
    const h = await host({ fields: [low("a", "press"), low("b", { x: 1 })] });
    render(
      wrap(
        h.client,
        <FormFillFields
          session={h.session}
          onRegenerate={() => {}}
          renderField={(field) =>
            typeof field.value === "string" ? (
              <button type="button">{field.value}</button>
            ) : (
              <span>{JSON.stringify(field.value)}</span>
            )
          }
        />,
      ),
      { container },
    );
    act(() => shadow.querySelector("button")!.focus());
    fill(h.session, { a: { y: 2 } });
    const a = shadow.querySelector<HTMLElement>(".wp-field-parent")!;
    await waitFor(() => expect(shadow.activeElement).toBe(a));
    // Seen from the document, focus is on the shadow host.
    expect(document.activeElement).toBe(outer);
    act(() => {
      a.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(shadow.activeElement).toBe(a);
    expect(marked(a)).toEqual(["tabindex", "role", "aria-label"]);
    act(() => a.blur());
    expect(marked(a)).toEqual([]);
    h.client.dispose();
    outer.remove();
  });

  it("a field with an empty label names its wrapper by the field name", async () => {
    const h = await noControlLeft({ ...low("a", "press"), label: "" });
    fill(h.session, { a: { y: 2 } });
    const [a] = wrappers();
    await waitFor(() => expect(document.activeElement).toBe(a));
    expect(a!.getAttribute("aria-label")).toBe("a");
    h.client.dispose();
  });

  it("a wrapper focus did not land on is left unmarked", async () => {
    const h = await noControlLeft();
    const missed = wrappers().map((wrapper) =>
      vi.spyOn(wrapper, "focus").mockImplementation(() => {}),
    );
    fill(h.session, { a: { y: 2 } });
    await waitFor(() => expect(missed[0]).toHaveBeenCalled());
    for (const wrapper of wrappers()) expect(marked(wrapper)).toEqual([]);
    h.client.dispose();
  });

  it("a disabled control is skipped", async () => {
    const h = await fields(
      [low("title"), low("body"), low("extra")],
      (field) =>
        typeof field.value !== "string" ? (
          <span>{JSON.stringify(field.value)}</span>
        ) : (
          <input
            aria-label={field.label}
            disabled={field.name === "body"}
            value={field.value}
            onChange={(event) => field.onChange(event.target.value)}
          />
        ),
    );
    act(() => screen.getByRole("textbox", { name: "Title" }).focus());
    fill(h.session, { title: { a: 1 } });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Extra" }),
      ),
    );
    h.client.dispose();
  });

  it("a text-only form keeps focus after a suggestion closes", async () => {
    const h = await fields([low("title")], (field) => (
      <span>{JSON.stringify(field.value)}</span>
    ));
    suggest(h.session, { title: { value: "Theirs", validation: valid } });
    const keep = await screen.findByRole("button", { name: "Keep mine" });
    act(() => keep.focus());
    fireEvent.click(keep);
    const [title] = wrappers();
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(shown(title!)).toBe(true);
    h.client.dispose();
  });

  it("focus never ends on the page body while the form has a field", async () => {
    const h = await fields([low("title")]);
    act(() => screen.getByRole("textbox", { name: "Title" }).focus());
    fill(h.session, { title: { a: 1 } });
    const [title] = wrappers();
    await waitFor(() => expect(document.activeElement).toBe(title));
    h.client.dispose();
  });
});

describe("focus goes where the user can type first", () => {
  it("another field's input is chosen over a button before it", async () => {
    const h = await host({ fields: [low("title"), low("body")] });
    render(
      wrap(
        h.client,
        <FormFillFields
          session={h.session}
          onRegenerate={() => {}}
          renderField={(field) =>
            typeof field.value !== "string" ? (
              <span>{JSON.stringify(field.value)}</span>
            ) : (
              <>
                <button type="button">{`${field.label} help`}</button>
                <input
                  aria-label={field.label}
                  value={field.value}
                  onChange={(event) => field.onChange(event.target.value)}
                />
              </>
            )
          }
        />,
      ),
    );
    act(() => screen.getByRole("textbox", { name: "Title" }).focus());
    act(() => {
      const { requestId } = h.session.begin({ text: "" });
      expect(
        h.session.receive({
          requestId,
          values: {
            title: { value: { a: 1 }, validation: valid },
            body: { value: "", validation: valid },
          },
        }),
      ).toBe(true);
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Body" }),
      ),
    );
    h.client.dispose();
  });
});

describe("a client without visit counts", () => {
  it("a single-field Generate sends after the popup's own child switch", async () => {
    const h = await host();
    await openPopup(
      h,
      { field: "title", source: { create: h.create, list: async () => [] } },
      withoutVisits(h.client),
    );
    fireEvent.click(generate());
    await waitFor(() => expect(h.sent).toEqual(["fill-1"]));
    expect(alerts()).toBe(0);
    h.client.dispose();
  });
});

describe("a rejected reply and the sending status", () => {
  // A client may reject `reply` rather than resolve false, for example when
  // its transport throws past its own handling.
  async function heldPopup(props: Partial<FormFillPopupProps> = {}) {
    const h = await host();
    const r = heldReply(h.client);
    const failRequest = vi.spyOn(h.session, "failRequest");
    const popup = await openPopup(h, props, r.client);
    return { h, r, failRequest, ...popup };
  }
  async function press(r: ReturnType<typeof heldReply>, count: number) {
    fireEvent.click(count === 1 ? generate() : retryButton()!);
    await waitFor(() => expect(r.replies).toHaveLength(count));
  }
  it("a first send whose reply rejects offers Retry", async () => {
    const { h, r } = await heldPopup();
    await press(r, 1);
    await act(async () => r.replies[0]!.reject(new Error("Reply lost")));
    await waitFor(() => expect(alerts()).toBe(1));
    expect(retryButton()).not.toBeNull();
    expect(h.session.getSnapshot().pending).toBe(true);
    expect(generate().disabled).toBe(false);
    expect(generate().getAttribute("aria-disabled")).toBe("true");
    await press(r, 2);
    expect(r.inputs[1]!.clientReplyId).toBe(r.inputs[0]!.clientReplyId);
    await act(async () => r.replies[1]!.resolve(true));
    await waitFor(() => expect(retryButton()).toBeNull());
    expect(alerts()).toBe(0);
  });
  it("a Retry whose reply rejects is offered again", async () => {
    const { r } = await heldPopup();
    await press(r, 1);
    await act(async () => r.replies[0]!.resolve(false));
    await waitFor(() => expect(retryButton()).not.toBeNull());
    await press(r, 2);
    await act(async () => r.replies[1]!.reject(new Error("Reply lost")));
    await waitFor(() => expect(alerts()).toBe(1));
    expect(retryButton()).not.toBeNull();
  });
  it("a reply that rejects after the visit changed ends its request", async () => {
    const { h, r } = await heldPopup();
    await press(r, 1);
    await leaveAndReturn(h.client);
    await act(async () => r.replies[0]!.reject(new Error("Reply lost")));
    await waitFor(() => expect(alerts()).toBe(0));
    ended(h.session);
  });
  it("a reply that rejects after the field changed touches nothing", async () => {
    const { r, failRequest, view, ui } = await heldPopup();
    await press(r, 1);
    view.rerender(ui(r.client, { field: "title" }));
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    await act(async () => r.replies[0]!.reject(new Error("Reply lost")));
    expect(alerts()).toBe(0);
    expect(retryButton()).toBeNull();
    expect(failRequest).not.toHaveBeenCalled();
  });
  it("a reply that rejects after the client was swapped ends its request", async () => {
    const { h, r, failRequest, view, ui } = await heldPopup();
    const other = await secondClient();
    await press(r, 1);
    view.rerender(ui(other));
    await act(async () => r.replies[0]!.reject(new Error("Reply lost")));
    await waitFor(() => expect(failRequest).toHaveBeenCalledWith("fill-1"));
    expect(alerts()).toBe(1);
    ended(h.session);
  });
  it("the popup says Sending until the host accepts", async () => {
    const { r } = await heldPopup();
    await press(r, 1);
    expect(popupStatus()).toBe("Sending");
    await act(async () => r.replies[0]!.resolve(true));
    await waitFor(() => expect(popupStatus()).toBe("Generating draft…"));
  });
  it("a Retry says Sending", async () => {
    const { r } = await heldPopup();
    await press(r, 1);
    await act(async () => r.replies[0]!.resolve(false));
    await waitFor(() => expect(retryButton()).not.toBeNull());
    await press(r, 2);
    expect(popupStatus()).toBe("Sending");
  });
  for (const [name, fail] of [
    [
      "not accepted",
      (d: ReturnType<typeof deferred<boolean>>) => d.resolve(false),
    ],
    [
      "rejected",
      (d: ReturnType<typeof deferred<boolean>>) =>
        d.reject(new Error("Reply lost")),
    ],
  ] as const)
    it(`a failed send leaves no Sending status (${name})`, async () => {
      const { r } = await heldPopup();
      await press(r, 1);
      await act(async () => fail(r.replies[0]!));
      await waitFor(() => expect(alerts()).toBe(1));
      expect(popupStatus()).toBe("");
    });
  it("a voided send leaves no Sending status", async () => {
    const { h, r } = await heldPopup();
    await press(r, 1);
    await leaveAndReturn(h.client);
    await act(async () => r.replies[0]!.resolve(true));
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    expect(popupStatus()).toBe("");
  });
  it("a field change during a send drops the Sending status", async () => {
    const { r, view, ui } = await heldPopup();
    await press(r, 1);
    view.rerender(ui(r.client, { field: "title" }));
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    expect(popupStatus()).toBe("");
    expect(r.replies).toHaveLength(1);
  });
  it("a send's end does not clear a later status", async () => {
    const { r } = await heldPopup({
      attachments: { upload: async () => "r1", remove: async () => {} },
    });
    await press(r, 1);
    fireEvent.paste(screen.getByRole("textbox", { name: "Message" }), {
      clipboardData: {
        files: [new File(["a"], "a.png", { type: "image/png" })],
      },
    });
    await waitFor(() => expect(popupStatus()).toContain("1 image attached"));
    await act(async () => r.replies[0]!.resolve(false));
    await waitFor(() => expect(alerts()).toBe(1));
    expect(popupStatus()).toContain("1 image attached");
  });
  it("no Sending before the reply goes out, when the send is voided first", async () => {
    const h = await host();
    const r = heldReply(h.client);
    const held = deferred<void>();
    const create = vi.fn(async (input: { field?: string }) => {
      await held.promise;
      return h.create(input);
    });
    await openPopup(
      h,
      { field: "title", source: { create, list: async () => [] } },
      r.client,
    );
    fireEvent.click(generate());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(popupStatus()).not.toBe("Sending");
    await leaveAndReturn(h.client);
    await act(async () => held.resolve());
    await waitFor(() =>
      expect(generate().getAttribute("aria-disabled")).toBeNull(),
    );
    expect(r.replies).toHaveLength(0);
    expect(alerts()).toBe(0);
    expect(popupStatus()).toBe("");
  });
  it("Sending goes when the visit changes while the reply never settles", async () => {
    const { h, r } = await heldPopup();
    await press(r, 1);
    expect(popupStatus()).toBe("Sending");
    await leaveAndReturn(h.client);
    await waitFor(() => expect(popupStatus()).toBe(""));
    expect(r.replies).toHaveLength(1);
  });
  it("Sending goes when the client is swapped while the reply never settles", async () => {
    const { r, view, ui } = await heldPopup();
    const other = await secondClient();
    await press(r, 1);
    expect(popupStatus()).toBe("Sending");
    view.rerender(ui(other));
    await waitFor(() => expect(popupStatus()).toBe(""));
    expect(r.replies).toHaveLength(1);
  });
  it("a client swapped while the child is created stops the send without Sending", async () => {
    const held = deferred<void>();
    const h = await host();
    const r = heldReply(h.client);
    const create = vi.fn(async (input: { field?: string }) => {
      await held.promise;
      return h.create(input);
    });
    const { view, ui } = await openPopup(
      h,
      { field: "title", source: { create, list: async () => [] } },
      r.client,
    );
    const other = await secondClient();
    fireEvent.click(generate());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    view.rerender(ui(other));
    await act(async () => held.resolve());
    // Either the old operation sent its reply or it stopped.
    await waitFor(() =>
      expect(
        r.replies.length > 0 || !generate().hasAttribute("aria-disabled"),
      ).toBe(true),
    );
    expect(popupStatus()).toBe("");
    expect(r.replies).toHaveLength(0);
    expect(alerts()).toBe(0);
  });
  it("a reply accepted after the client was swapped is not said and ends its request", async () => {
    const { h, r, failRequest, view, ui } = await heldPopup();
    const other = await secondClient();
    await press(r, 1);
    view.rerender(ui(other));
    await act(async () => r.replies[0]!.resolve(true));
    await waitFor(() => expect(failRequest).toHaveBeenCalledWith("fill-1"));
    expect(popupStatus()).not.toContain("Generating draft");
    expect(alerts()).toBe(1);
    ended(h.session);
  });
  it("a rejected reply on a field's child is retried without a new child", async () => {
    const h = await host();
    const r = heldReply(h.client);
    await openPopup(
      h,
      { field: "title", source: { create: h.create, list: async () => [] } },
      r.client,
    );
    await press(r, 1);
    expect(h.create).toHaveBeenCalledTimes(1);
    await act(async () => r.replies[0]!.reject(new Error("Reply lost")));
    await waitFor(() => expect(retryButton()).not.toBeNull());
    expect(alerts()).toBe(1);
    await press(r, 2);
    expect(r.inputs[1]!.clientReplyId).toBe(r.inputs[0]!.clientReplyId);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.client.getSnapshot().conversationId).toBe("child-title");
    await act(async () => r.replies[1]!.resolve(true));
    await waitFor(() => expect(retryButton()).toBeNull());
  });
  it("the sending status uses the catalogue", async () => {
    const h = await host();
    const r = heldReply(h.client);
    render(
      <WaypointProvider client={r.client} format={createFormatter("zh-Hans")}>
        <FormFillPopup session={h.session} open onClose={() => {}} />
      </WaypointProvider>,
    );
    const button = () =>
      screen.getByRole("button", { name: "生成草稿" }) as HTMLButtonElement;
    await waitFor(() =>
      expect(button().getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(button());
    await waitFor(() => expect(r.replies).toHaveLength(1));
    expect(popupStatus()).toBe("正在发送");
  });
});
