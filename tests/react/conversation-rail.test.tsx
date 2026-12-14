// @vitest-environment jsdom
import { it, expect, afterEach, vi } from "vitest";
import {
  act,
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
  within,
} from "@testing-library/react";
import { WaypointChat, WaypointProvider } from "../../src/react/ui";
import { ConversationRail } from "../../src/react/conversation-rail";
import type {
  ConversationSource,
  ConversationSummary,
} from "../../src/core/form-fill";
import { createWaypointClient } from "../../src/core/client";
import { config } from "../support/client";
afterEach(cleanup);
it("groups topics, folds subthreads, marks forms and filters without fetching reference links", async () => {
  const c = createWaypointClient(config());
  await c.ready;
  const subject = {
    key: "draft-a",
    resource: "items",
    label: "<Item>",
    route: "/en/items/new",
    state: "pending" as const,
  };
  render(
    <WaypointChat
      client={c}
      conversations={[
        { id: "root", title: "Form chat", mode: "form-fill", subject },
        {
          id: "child",
          title: "Regenerated title",
          mode: "form-fill",
          subject,
          parentConversationId: "root",
        },
        {
          id: "other",
          title: "Other",
          subject: {
            ...subject,
            key: "draft-b",
            label: "Other topic",
            route: "//example.test",
          },
        },
      ]}
    />,
  );
  expect(screen.getByText("Form chat")).toBeDefined();
  expect(screen.getAllByText("Form").length).toBeGreaterThan(0);
  const child = screen.getByText("Regenerated title");
  expect(child.closest("details")?.open).toBe(false);
  fireEvent.click(screen.getByText("Sub-threads"));
  expect(child.closest("details")?.open).toBe(true);
  expect(
    screen
      .getAllByRole("link", { name: "Back to form or record" })[0]!
      .getAttribute("href"),
  ).toBe("/en/items/new");
  fireEvent.change(screen.getByRole("combobox", { name: "Filter by topic" }), {
    target: { value: "draft-a" },
  });
  expect(screen.queryByText("Other")).toBeNull();
  expect(screen.getAllByText("<Item>").length).toBeDefined();
  c.dispose();
});
it("folds nested descendants and retains cyclic or orphaned conversations", async () => {
  const c = createWaypointClient(config());
  await c.ready;
  render(
    <WaypointChat
      client={c}
      conversations={[
        { id: "root", title: "Root" },
        { id: "child", title: "Child", parentConversationId: "root" },
        {
          id: "grandchild",
          title: "Grandchild",
          parentConversationId: "child",
        },
        { id: "a", title: "Cycle A", parentConversationId: "b" },
        { id: "b", title: "Cycle B", parentConversationId: "a" },
        { id: "orphan", title: "Orphan", parentConversationId: "missing" },
      ]}
    />,
  );
  expect(
    screen
      .getByText("Grandchild")
      .closest("details")
      ?.parentElement?.closest("details"),
  ).toBeTruthy();
  expect(screen.getByText("Cycle A")).toBeDefined();
  expect(screen.getByText("Cycle B")).toBeDefined();
  expect(screen.getByText("Orphan")).toBeDefined();
  c.dispose();
});
it("a conversation list that could not be loaded says so, with a Retry that lists again", async () => {
  const { ConversationRail } =
    await import("../../src/react/conversation-rail");
  const { WaypointProvider } = await import("../../src/react/ui");
  const c = createWaypointClient(config());
  await c.ready;
  let fail = true;
  render(
    <WaypointProvider client={c}>
      <ConversationRail
        conversations={[]}
        source={{
          list: async () => {
            if (fail) throw new Error("offline");
            return [{ id: "a", title: "Listed" }];
          },
          create: async () => {
            throw new Error("Not created here");
          },
        }}
      />
    </WaypointProvider>,
  );
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(
    "Your conversations could not be loaded. Retry",
  );
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Listed")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  c.dispose();
});

const topicRows: ConversationSummary[] = [
  {
    id: "one-a",
    title: "One first",
    mode: "form-fill",
    subject: {
      key: "one",
      label: "First topic",
      resource: "items",
      route: "/items",
      state: "bound",
    },
  },
  {
    id: "one-b",
    title: "One second",
    subject: {
      key: "one",
      label: "First topic",
      resource: "items",
      route: "/items",
      state: "bound",
    },
  },
  {
    id: "two-a",
    title: "Two first",
    subject: {
      key: "two",
      label: "Second topic",
      resource: "items",
      route: "/items",
      state: "bound",
    },
  },
  {
    id: "two-b",
    title: "Two second",
    subject: {
      key: "two",
      label: "Second topic",
      resource: "items",
      route: "/items",
      state: "bound",
    },
  },
];
const createListedConversation: ConversationSource["create"] = async () => {
  throw new Error("Not created here");
};
function heldList() {
  let resolve!: (rows: ConversationSummary[]) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<ConversationSummary[]>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const listView = (
  client: ReturnType<typeof createWaypointClient>,
  source: ConversationSource,
) => (
  <WaypointProvider client={client}>
    <ConversationRail conversations={[]} source={source} />
  </WaypointProvider>
);
const topicFilter = () =>
  screen.getByRole("combobox", { name: "Filter by topic" });

it("puts each conversation in its topic section and keeps topic choices on an ordinary render", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const list = vi.fn(async (key?: string) =>
    topicRows.filter((row) => !key || row.subject?.key === key),
  );
  const source = { list, create: createListedConversation };
  try {
    const view = render(listView(client, source));
    await screen.findByText("One first");
    for (const [heading, titles] of [
      ["First topic", ["One first", "One second"]],
      ["Second topic", ["Two first", "Two second"]],
    ] as const) {
      const group = within(
        screen.getByRole("heading", { name: heading }).closest("section")!,
      );
      expect(
        group.getAllByRole("button").map((button) => button.textContent),
      ).toEqual([...titles]);
    }
    fireEvent.change(topicFilter(), { target: { value: "one" } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith("one"));
    await waitFor(() => expect(screen.queryByText("Two first")).toBeNull());
    const filter = topicFilter();
    view.rerender(listView(client, source));
    expect(topicFilter()).toBe(filter);
    expect(topicFilter()).toHaveProperty("value", "one");
    expect(
      within(topicFilter())
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["All topics", "First topic", "Second topic"]);
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    client.dispose();
  }
});

it("removes the unlinked marker when a selected form conversation is listed as bound", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const bound = topicRows[0]!;
  const list = vi
    .fn()
    .mockResolvedValueOnce([
      { ...bound, subject: { ...bound.subject!, state: "unlinked" } },
    ])
    .mockResolvedValue([bound]);
  try {
    render(listView(client, { list, create: createListedConversation }));
    await screen.findByText("Saved, not linked");
    fireEvent.click(screen.getByRole("button", { name: "One first" }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText("Saved, not linked")).toBeNull(),
    );
    expect(screen.getByText("Form")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "One first" })
        .getAttribute("aria-current"),
    ).toBe("page");
  } finally {
    client.dispose();
  }
});

for (const replacement of ["source", "client"] as const)
  it.each(["loading", "empty", "failure"] as const)(
    `starts with no earlier filter, rows or topics when ${replacement} changes and the new list is %s`,
    async (outcome) => {
      const first = createWaypointClient(config());
      const second = createWaypointClient({
        ...config(),
        accountId: "another-account",
      });
      await first.ready;
      await second.ready;
      const held = heldList();
      const list = vi.fn(async (key?: string): Promise<ConversationSummary[]> =>
        topicRows.filter((row) => !key || row.subject?.key === key),
      );
      const source = { list, create: createListedConversation };
      const nextList =
        replacement === "client" ? list : vi.fn<ConversationSource["list"]>();
      try {
        const view = render(listView(first, source));
        await screen.findByText("One first");
        fireEvent.change(topicFilter(), { target: { value: "one" } });
        await waitFor(() => expect(list).toHaveBeenLastCalledWith("one"));
        await act(async () => {});
        nextList.mockImplementation(() => held.promise);
        view.rerender(
          listView(
            replacement === "client" ? second : first,
            replacement === "client"
              ? source
              : { list: nextList, create: createListedConversation },
          ),
        );
        expect(screen.queryByText("One first")).toBeNull();
        expect(screen.queryByRole("combobox")).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
        await waitFor(() =>
          expect(nextList).toHaveBeenLastCalledWith(undefined),
        );
        if (outcome === "empty") await act(async () => held.resolve([]));
        if (outcome === "failure") {
          await act(async () => held.reject(new Error("cannot list")));
          expect(await screen.findByRole("alert")).toHaveProperty(
            "textContent",
            "Your conversations could not be loaded. Retry",
          );
        }
        expect(screen.queryByText("One first")).toBeNull();
        expect(screen.queryByRole("combobox")).toBeNull();
      } finally {
        first.dispose();
        second.dispose();
      }
    },
  );

it("clears a previous source failure and retries only the new source", async () => {
  const client = createWaypointClient(config());
  await client.ready;
  const old = {
    list: vi.fn(async () => {
      throw new Error("old failure");
    }),
    create: createListedConversation,
  };
  const held = heldList();
  const next = {
    list: vi.fn(() => held.promise),
    create: createListedConversation,
  };
  try {
    const view = render(listView(client, old));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(old.list).toHaveBeenCalledTimes(2));
    view.rerender(listView(client, next));
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => held.reject(new Error("new failure")));
    await screen.findByRole("alert");
    next.list.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(next.list).toHaveBeenCalledTimes(2);
    expect(old.list).toHaveBeenCalledTimes(2);
  } finally {
    client.dispose();
  }
});

for (const change of [
  "filter",
  "source",
  "client",
  "conversation",
  "unmount",
] as const)
  it.each(["success", "failure"] as const)(
    `ignores a late list %s after a ${change} change`,
    async (outcome) => {
      const first = createWaypointClient(config());
      const second = createWaypointClient({
        ...config(),
        accountId: "another-account",
      });
      await first.ready;
      await second.ready;
      const old = heldList();
      const current = [{ ...topicRows[0]!, title: "Current row" }];
      const list = vi
        .fn<ConversationSource["list"]>()
        .mockResolvedValueOnce(topicRows)
        .mockImplementationOnce(() => old.promise)
        .mockResolvedValue(current);
      const source = { list, create: createListedConversation };
      try {
        const view = render(listView(first, source));
        await screen.findByText("One first");
        fireEvent.change(topicFilter(), { target: { value: "one" } });
        await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
        if (change === "filter")
          fireEvent.change(topicFilter(), { target: { value: "" } });
        else if (change === "source")
          view.rerender(
            listView(first, { ...source, list: async () => current }),
          );
        else if (change === "client") view.rerender(listView(second, source));
        else if (change === "unmount") {
          view.unmount();
          render(listView(first, source));
        } else await act(() => first.switchConversation("conversation-b"));
        await screen.findByText("Current row");
        await act(async () =>
          outcome === "success"
            ? old.resolve([{ ...topicRows[0]!, title: "Late row" }])
            : old.reject(new Error("old list failed")),
        );
        expect(screen.getByText("Current row")).toBeTruthy();
        expect(screen.queryByText("Late row")).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
      } finally {
        first.dispose();
        second.dispose();
      }
    },
  );

for (const change of ["reselection", "atomic"] as const)
  it.each(["success", "failure"] as const)(
    `keeps a current list's late %s through ${change}`,
    async (outcome) => {
      const underlying = createWaypointClient(config());
      await underlying.ready;
      let snapshot = underlying.getSnapshot();
      const client = {
        ...underlying,
        getSnapshot: () =>
          change === "atomic" ? snapshot : underlying.getSnapshot(),
      };
      const held = heldList();
      const list = vi.fn(() => held.promise);
      const source = { list, create: createListedConversation };
      const view = render(listView(client, source));
      try {
        await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
        if (change === "reselection")
          await act(() => client.switchConversation("conversation-a"));
        else {
          snapshot = {
            ...snapshot,
            pendingRestoration: {
              ...snapshot.pendingRestoration,
              ids: snapshot.pendingRestoration?.ids ?? [],
              visit: (snapshot.pendingRestoration?.visit ?? 0) + 1,
            },
          };
          view.rerender(listView(client, source));
        }
        await act(async () =>
          outcome === "success"
            ? held.resolve([{ ...topicRows[0]!, title: "Still current" }])
            : held.reject(new Error("Current list failed")),
        );
        expect(list).toHaveBeenCalledTimes(1);
        if (outcome === "success")
          expect(await screen.findByText("Still current")).toBeTruthy();
        else
          expect(
            await screen.findByRole("button", { name: "Retry" }),
          ).toBeTruthy();
      } finally {
        underlying.dispose();
      }
    },
  );
