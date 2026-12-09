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
import { FormFillFields, FormFillPopup } from "../../src/react/form-fill";
import { WaypointProvider } from "../../src/react/ui";
import { createFormatter } from "../../src/react/i18n";
import "../../src/react/form-extras";
import { createFormSession } from "../../src/core/form-session";
import {
  createWaypointClient,
  type TransportPort,
  type WaypointClient,
} from "../../src/core/client";
import type { FormField, FormSession } from "../../src/core/form-fill";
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
  } = {},
) {
  const cfg = config();
  cfg.transport.negotiate = async () => ({
    protocol: "1.1",
    capabilities: ["form-fill"],
  });
  const reads: Record<string, Partial<Conversation>> = {
    child: { parentConversationId: "conversation-a", field: "title" },
    ...options.reads,
  };
  cfg.transport.read = async (id) => ({
    protocol: "1.1",
    id,
    title: "Form",
    messages: [],
    mode: "form-fill",
    subject,
    ...reads[id],
  });
  const sent: string[] = [];
  cfg.transport.send =
    options.send ??
    (async (reply) => {
      if (reply.kind === "form-fill") sent.push(reply.request.requestId);
      return { id: reply.clientReplyId };
    });
  const client = createWaypointClient(cfg);
  await client.ready;
  await vi.waitFor(() =>
    expect(client.getSnapshot().conversation?.id).toBe("conversation-a"),
  );
  let serial = 0;
  const session = createFormSession({
    fields: options.fields ?? [low("title")],
    ids: () => `fill-${++serial}`,
  });
  // The input is what the tests read back: the creation identity.
  const create = vi.fn(async (_input: { clientCreationId?: string }) => ({
    protocol: "1.1",
    id: "child",
    title: "Title",
    messages: [],
    mode: "form-fill" as const,
    subject,
    parentConversationId: "conversation-a",
    field: "title",
  }));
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
    // The fields' status follows the fields' own regions.
    const region = await waitFor(() => {
      const found = [
        ...document.querySelectorAll("[role=status].wp-sr-only"),
      ].at(-1);
      expect(found).toBeDefined();
      return found!;
    });
    let changes = 0;
    new MutationObserver(() => changes++).observe(region, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const [first] = screen.getAllByRole("button", { name: "Replace" });
    fireEvent.click(first!);
    await waitFor(() => expect(changes).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(changes).toBe(2));
    expect(region.textContent).toBe("Replaced. 1 field needs attention");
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
  await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
  expect(h.sent).toEqual([]);
  expect(h.session.getSnapshot().pending).toBe(false);
});

describe("the selected child is checked for its real parent and field", () => {
  const childPopup = async (read: Partial<Conversation>) => {
    const h = await host({
      reads: {
        child: {
          parentConversationId: "conversation-a",
          field: "title",
          ...read,
        },
      },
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
  const stops = async (h: Awaited<ReturnType<typeof host>>) => {
    fireEvent.click(generate());
    await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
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
    await waitFor(() => expect(generate().disabled).toBe(false));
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
      reads: {
        child: { parentConversationId: "conversation-a", field: "other" },
      },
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
    await act(() => h.client.switchConversation("child"));
    await act(async () => held.resolve(await h.create({})));
    await waitFor(() => expect(generate().disabled).toBe(false));
    expect(h.sent).toEqual([]);
    fireEvent.click(generate());
    await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
    expect(create).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([]);
  });
});
