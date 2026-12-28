// @vitest-environment jsdom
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
import { StrictMode, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { FlowDrawer, FlowPanel } from "../../src/react/flows-panel";
import { WaypointProvider, WaypointChat } from "../../src/react/ui";
import {
  createWaypointClient,
  type FlowSource,
  type FlowSummary,
  type WaypointClient,
} from "../../src/core/client";
import type { Flow } from "../../src/protocol/generated";
import { config } from "../support/client";
import { antdPrimitives } from "../../src/skin-antd/index";
import userEvent from "@testing-library/user-event";
afterEach(cleanup);

const conversation = (id: string) => ({
  protocol: "1.0",
  id,
  title: "Chat",
  messages: [],
});
const flowDocument = (parameters: Flow["parameters"]): Flow => ({
  format: "1.0",
  id: "flow-a",
  title: "Rename",
  kind: "prompt",
  parameters,
  tags: [],
  body: "Rename",
});
const parameters: Flow["parameters"] = [
  { name: "title", type: "string", required: true, label: "Title" },
  {
    name: "count",
    type: "number",
    required: false,
    label: "Count",
    default: 2,
  },
];
async function chat(
  source: Partial<FlowSource> = {},
  flows: FlowSummary[] = [{ id: "flow-a", title: "Rename" }],
) {
  const base = config();
  let list = flows;
  const run = vi.fn(async (..._args: unknown[]) => ({
    conversationId: "conversation-a",
  }));
  // Each row's own document.
  const load = vi.fn(async (id: string) => ({
    ...flowDocument(parameters),
    id,
  }));
  const flowSource: FlowSource = {
    list: () => list,
    setFavourite: () => {},
    run,
    load,
    ...source,
  };
  const client = createWaypointClient({
    ...base,
    tabs: ["presets"],
    transport: { ...base.transport, read: async (id) => conversation(id) },
    flowSource,
  });
  await client.ready;
  const view = render(<WaypointChat client={client} />);
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await screen
    .findByRole("button", { name: flows[0]?.title ?? "x" })
    .catch(() => undefined);
  return {
    client,
    view,
    run,
    load,
    setList: (next: FlowSummary[]) => (list = next),
  };
}
// The flow tabs' own alert.
const flowAlert = () =>
  within(screen.getByRole("navigation", { name: "Saved requests" })).findByRole(
    "alert",
  );
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

it.each([
  ["neutral", {}, 2],
  ["neutral", {}, undefined],
  ["antd", { primitives: antdPrimitives }, 2],
  ["antd", { primitives: antdPrimitives }, undefined],
] as const)(
  "blocks bad optional numbers but accepts a real clear (%s, default %s)",
  async (_name, skin, fallback) => {
    const client = createWaypointClient(config());
    await client.ready;
    const run = vi.fn();
    render(
      <WaypointProvider client={client} {...skin}>
        <FlowDrawer
          flow={{ id: "flow-a", title: "Number" }}
          prepare={async () =>
            flowDocument([
              {
                name: "count",
                label: "Count",
                type: "number",
                required: false,
                ...(fallback !== undefined && { default: fallback }),
              },
            ])
          }
          onRun={run}
          onCancel={() => {}}
        />
      </WaypointProvider>,
    );
    try {
      const input = (await screen.findByRole("spinbutton", {
        name: "Count",
      })) as HTMLInputElement;
      const bad = vi
        .spyOn(input.validity, "badInput", "get")
        .mockReturnValue(true);
      fireEvent.input(input, { target: { value: "" } });
      expect(input.getAttribute("aria-invalid")).toBe("true");
      const reason = document.getElementById(
        input.getAttribute("aria-describedby")!,
      )!;
      expect(reason.getAttribute("role")).toBe("status");
      expect(reason.classList.contains("wp-invalid")).toBe(true);
      expect(within(reason).getByText("Invalid").tagName).toBe("STRONG");
      expect(within(reason).getByText("Enter a number.")).toBeTruthy();
      const button = screen.getByRole("button", { name: "Run" });
      expect(
        document.getElementById(button.getAttribute("aria-describedby")!)
          ?.textContent,
      ).toBe("Count: Enter a number.");
      expect(button.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(button);
      fireEvent.submit(input.closest("form")!);
      expect(run).not.toHaveBeenCalled();
      bad.mockReturnValue(false);
      fireEvent.input(input, { target: { value: "" } });
      expect(input.getAttribute("aria-invalid")).not.toBe("true");
      fireEvent.submit(input.closest("form")!);
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0]![0]).toEqual({ count: undefined });
      bad.mockRestore();
    } finally {
      client.dispose();
    }
  },
);
describe.each([
  ["neutral", {}],
  ["antd", { primitives: antdPrimitives }],
] as const)("a saved request under StrictMode (%s)", (_, skin) => {
  it("enters its drawer on Enter and Escape returns to its row", async () => {
    const client = createWaypointClient({
      ...config(),
      tabs: ["presets"],
      flowSource: {
        list: () => [{ id: "flow-a", title: "Rename" }],
        setFavourite: () => {},
        run: () => ({ conversationId: "conversation-a" }),
        load: () => flowDocument(parameters),
      },
    });
    try {
      await client.ready;
      render(
        <StrictMode>
          <WaypointChat client={client} {...skin} />
        </StrictMode>,
      );
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      const row = await screen.findByRole("button", {
        name: "Rename",
      });
      row.focus();
      const user = userEvent.setup();
      await user.keyboard("{Enter}");
      const dialog = await screen.findByRole("dialog", { name: "Rename" });
      const input = await within(dialog).findByRole("textbox", {
        name: "Title (required)",
      });
      input.focus();
      fireEvent.change(input, { target: { value: "Kept title" } });
      fireEvent.compositionStart(input);
      for (const event of [
        { key: "Escape", keyCode: 27, isComposing: true },
        { key: "Escape", keyCode: 229 },
      ]) {
        fireEvent.keyDown(input, event);
        expect(screen.getByRole("dialog", { name: "Rename" })).toBe(dialog);
        expect(input).toHaveProperty("value", "Kept title");
        expect(document.activeElement).toBe(input);
      }
      fireEvent.compositionEnd(input);
      const consumed = new KeyboardEvent("keydown", {
        key: "Escape",
        keyCode: 27,
        bubbles: true,
        cancelable: true,
      });
      consumed.preventDefault();
      fireEvent(input, consumed);
      expect(screen.getByRole("dialog", { name: "Rename" })).toBe(dialog);
      await waitFor(() =>
        expect(dialog.contains(document.activeElement)).toBe(true),
      );
      fireEvent.keyDown(document.activeElement!, {
        key: "Escape",
        keyCode: 27,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(document.activeElement).toBe(row);
    } finally {
      client.dispose();
    }
  });
});

describe("the flow parameter drawer", () => {
  it("opens on the press with a loading state, then asks for typed values and runs once", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const load = vi.fn(async () => {
      await held;
      return flowDocument(parameters);
    });
    const h = await chat({ load });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog", { name: "Rename" });
    expect(within(dialog).getByText("Loading request…")).toBeDefined();
    await act(async () => release());
    const title = await within(dialog).findByRole("textbox", {
      name: "Title (required)",
    });
    const run = within(dialog).getByRole("button", { name: "Run" });
    expect(run.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(run);
    expect(h.run).not.toHaveBeenCalled();
    expect(
      (
        within(dialog).getByRole("spinbutton", {
          name: "Count",
        }) as HTMLInputElement
      ).value,
    ).toBe("2");
    fireEvent.change(title, { target: { value: "New" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    await settle();
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(h.run.mock.calls[0]![1]).toEqual({ title: "New", count: 2 });
    expect((h.run.mock.calls[0]![2] as Flow).id).toBe("flow-a");
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    h.client.dispose();
  });

  it("a failed load says so in the drawer, with a Retry that loads again", async () => {
    const load = vi
      .fn<() => Promise<Flow>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(flowDocument(parameters));
    const h = await chat({ load });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog", { name: "Rename" });
    const alert = await within(dialog).findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await within(dialog).findByRole("textbox", { name: "Title (required)" });
    expect(load).toHaveBeenCalledTimes(2);
    h.client.dispose();
  });

  it("a document with nothing to ask runs at once", async () => {
    const h = await chat({ load: async () => flowDocument([]) });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await settle();
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    h.client.dispose();
  });

  it("a source without load runs at once, with no drawer", async () => {
    const h = await chat({ load: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await settle();
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });

  it("a load that lands after Cancel shows, keeps and runs nothing", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const h = await chat({
      load: async () => {
        await held;
        return flowDocument([]);
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Close",
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => release());
    await settle();
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it("an earlier row's late load never fills a later row's drawer", async () => {
    let releaseA!: () => void;
    const heldA = new Promise<void>((resolve) => (releaseA = resolve));
    const h = await chat(
      {
        load: async (id: string) => {
          if (id === "flow-a") await heldA;
          return {
            ...flowDocument([
              {
                name: id === "flow-a" ? "fromA" : "fromB",
                type: "string",
                required: false,
                label: id === "flow-a" ? "From A" : "From B",
              },
            ]),
            id,
          };
        },
      },
      [
        { id: "flow-a", title: "Rename" },
        { id: "flow-b", title: "Archive" },
      ],
    );
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Close",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    const dialog = screen.getByRole("dialog", { name: "Archive" });
    await within(dialog).findByRole("textbox", { name: "From B" });
    await act(async () => releaseA());
    await settle();
    expect(
      within(dialog).queryByRole("textbox", { name: "From A" }),
    ).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    await settle();
    expect((h.run.mock.calls[0]![2] as Flow).id).toBe("flow-b");
    h.client.dispose();
  });

  it("a list reload while the drawer is open keeps its document for Run", async () => {
    const h = await chat();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog");
    const title = await within(dialog).findByRole("textbox", {
      name: "Title (required)",
    });
    fireEvent.change(title, { target: { value: "New" } });
    await act(async () => {
      await h.client.loadFlows();
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    await settle();
    expect(h.load).toHaveBeenCalledTimes(1);
    expect((h.run.mock.calls[0]![2] as Flow).id).toBe("flow-a");
    h.client.dispose();
  });
});

describe("focus around the drawer", () => {
  it("Run returns focus to the row; a failed run leaves it there", async () => {
    const h = await chat({
      run: vi.fn(async () => {
        throw new Error("refused");
      }),
    });
    const row = screen.getByRole("button", { name: "Rename" });
    row.focus();
    fireEvent.click(row);
    const dialog = screen.getByRole("dialog");
    const title = await within(dialog).findByRole("textbox", {
      name: "Title (required)",
    });
    fireEvent.change(title, { target: { value: "New" } });
    const run = within(dialog).getByRole("button", { name: "Run" });
    run.focus();
    fireEvent.click(run);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Rename" }),
    );
    expect(await flowAlert()).toBeDefined();
    h.client.dispose();
  });

  it("Retry after a failed run sends the same values and document", async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<{ conversationId: string }>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue({ conversationId: "conversation-a" });
    const h = await chat({ run: run as never });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(
      await within(dialog).findByRole("textbox", { name: "Title (required)" }),
      { target: { value: "New" } },
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    const alert = await flowAlert();
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]![1]).toEqual(run.mock.calls[0]![1]);
    expect(run.mock.calls[1]![2]).toEqual(run.mock.calls[0]![2]);
    expect(h.load).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });
});

describe("saved request rows and tabs", () => {
  it("the favourite toggle shows the source's state, names its flow, and never flips on its own", async () => {
    let favourite = false;
    const setFavourite = vi.fn(async () => {});
    const h = await chat({
      setFavourite,
      list: () => [{ id: "flow-a", title: "Rename", favourite }],
    });
    const toggle = screen.getByRole("button", { name: "Favourite: Rename" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await settle();
    // The source said nothing new: still not pressed, one write.
    expect(setFavourite).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    favourite = true;
    await act(async () => {
      await h.client.loadFlows();
    });
    expect(
      screen
        .getByRole("button", { name: "Favourite: Rename" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    h.client.dispose();
  });

  it("a failed favourite write says so, and its Retry writes again", async () => {
    const setFavourite = vi
      .fn<(id: string, value: boolean) => Promise<void>>()
      .mockRejectedValueOnce(new Error("no"))
      .mockResolvedValue();
    const h = await chat({ setFavourite });
    fireEvent.click(screen.getByRole("button", { name: "Favourite: Rename" }));
    const alert = await flowAlert();
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await settle();
    expect(setFavourite.mock.calls).toEqual([
      ["flow-a", true],
      ["flow-a", true],
    ]);
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it.each([false, true])(
    "a favourite Retry returns focus to its own flow or the panel if absent: %s",
    async (removed) => {
      let attempts = 0;
      let shown = [
        { id: "flow-a", title: "Rename" },
        { id: "flow-b", title: "Archive" },
      ];
      const h = await chat(
        {
          list: () => shown,
          setFavourite: async () => {
            if (++attempts === 1) throw new Error("offline");
            if (removed) shown = [shown[0]!];
          },
        },
        shown,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Favourite: Archive" }),
      );
      const alert = await flowAlert();
      const retry = within(alert).getByRole("button", { name: "Retry" });
      retry.focus();
      fireEvent.click(retry);
      await waitFor(() =>
        expect(document.activeElement).toBe(
          removed
            ? screen.getByRole("tabpanel")
            : screen.getByRole("button", { name: "Archive" }),
        ),
      );
      h.client.dispose();
    },
  );

  it("tabs control one panel, and an empty or failed list says so", async () => {
    const h = await chat({}, []);
    const tab = screen.getByRole("tab", { name: "Presets" });
    const panel = screen.getByRole("tabpanel");
    expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
    await waitFor(() =>
      expect(panel.textContent).toBe("No saved requests here yet."),
    );
    expect(panel.getAttribute("tabindex")).toBe("0");
    h.client.dispose();
  });

  it("a list that fails to load has a Retry", async () => {
    let fail = true;
    const h = await chat({
      list: () => {
        if (fail) throw new Error("offline");
        return [{ id: "flow-a", title: "Rename" }];
      },
    });
    const alert = await within(screen.getByRole("tabpanel")).findByRole(
      "alert",
    );
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Rename" })).toBeDefined();
    h.client.dispose();
  });
});

describe("focus after a removed row", () => {
  it("unfavouriting by keyboard in a list that drops the row hands focus to the panel", async () => {
    let shown = [{ id: "flow-a", title: "Rename", favourite: true }];
    const h = await chat({
      list: () => shown,
      setFavourite: async () => {
        shown = [];
      },
    });
    const toggle = screen.getByRole("button", { name: "Favourite: Rename" });
    toggle.focus();
    fireEvent.click(toggle);
    await settle();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("tabpanel")),
    );
    h.client.dispose();
  });
});

describe("focus after a removed row in a longer list", () => {
  const rows = (...ids: string[]) =>
    ids.map((id) => ({ id: `flow-${id}`, title: id, favourite: true }));
  it("unfavouriting a middle row hands focus to the row now at its index, the last row to the one before", async () => {
    let shown = rows("a", "b", "c");
    const h = await chat(
      {
        list: () => shown,
        setFavourite: async (id: string) => {
          shown = shown.filter((flow) => flow.id !== id);
        },
      },
      shown,
    );
    const middle = screen.getByRole("button", { name: "Favourite: b" });
    middle.focus();
    fireEvent.keyDown(middle, { key: "Enter" });
    fireEvent.click(middle);
    await settle();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "c" }),
      ),
    );
    const last = screen.getByRole("button", { name: "Favourite: c" });
    last.focus();
    fireEvent.click(last);
    await settle();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "a" }),
      ),
    );
    h.client.dispose();
  });

  it("a row removed by a list reload while its drawer was open: Cancel, Escape and Close move focus to the panel", async () => {
    for (const close of ["Cancel", "Close", "Escape"]) {
      let shown = rows("a", "b");
      const h = await chat({ list: () => shown }, shown);
      const row = screen.getByRole("button", { name: "b" });
      row.focus();
      fireEvent.click(row);
      const dialog = screen.getByRole("dialog");
      const cancel = await within(dialog).findByRole("button", {
        name: close === "Escape" ? "Cancel" : close,
      });
      shown = rows("a");
      await act(async () => {
        await h.client.loadFlows();
      });
      expect(screen.queryByRole("button", { name: "b" })).toBeNull();
      cancel.focus();
      if (close === "Escape") fireEvent.keyDown(dialog, { key: "Escape" });
      else fireEvent.click(cancel);
      await settle();
      expect(document.activeElement, close).toBe(screen.getByRole("tabpanel"));
      h.client.dispose();
      cleanup();
    }
  });
});

describe("Retries that keep focus while they load", () => {
  it("the list's Retry stays, busy, while the list loads, then hands focus to the first row", async () => {
    let fail = true;
    let release!: () => void;
    const h = await chat({
      list: async () => {
        if (fail) throw new Error("offline");
        await new Promise<void>((resolve) => (release = resolve));
        return [
          { id: "flow-a", title: "Rename" },
          { id: "flow-b", title: "Archive" },
        ];
      },
    });
    const alert = await within(screen.getByRole("tabpanel")).findByRole(
      "alert",
    );
    fail = false;
    const retry = within(alert).getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await settle();
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    // The busy status is its own live region, beside the alert, not in it.
    const status = within(alert.parentElement!).getByRole("status");
    expect(status.textContent).toBe("Loading");
    expect(alert.contains(status)).toBe(false);
    expect(alert.querySelector('[role="status"], [aria-live]')).toBeNull();
    await act(async () => release());
    await settle();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Rename" }),
    );
    h.client.dispose();
  });

  it("the drawer's Retry keeps focus while the document loads again", async () => {
    let release!: () => void;
    const load = vi
      .fn<() => Promise<Flow>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return flowDocument(parameters);
      });
    const h = await chat({ load });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog");
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await settle();
    // Never the page while it loads.
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    await act(async () => release());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole("textbox", { name: "Title (required)" }),
      ),
    );
    h.client.dispose();
  });

  it("a preparation that resolves with nothing is a failure in the drawer, never a run with no values", async () => {
    const h = await chat();
    vi.spyOn(h.client, "prepareFlow").mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByRole("button", { name: "Retry" }),
    ).toBeDefined();
    await settle();
    expect(h.run).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeDefined();
    h.client.dispose();
  });
});

describe("focus and states around the flow drawer and panel", () => {
  const two: FlowSummary[] = [
    { id: "flow-a", title: "Rename" },
    { id: "flow-b", title: "Archive" },
  ];
  it("closing the drawer returns focus to the row that opened it", async () => {
    const h = await chat({}, two);
    for (const close of ["Cancel", "Close", "Escape"]) {
      const row = screen.getByRole("button", { name: "Archive" });
      row.focus();
      fireEvent.click(row);
      const dialog = screen.getByRole("dialog");
      const cancel = await within(dialog).findByRole("button", {
        name: close === "Escape" ? "Cancel" : close,
      });
      cancel.focus();
      if (close === "Escape") fireEvent.keyDown(dialog, { key: "Escape" });
      else fireEvent.click(cancel);
      await settle();
      expect(document.activeElement, close).toBe(
        screen.getByRole("button", { name: "Archive" }),
      );
    }
    h.client.dispose();
  });

  it("a successful run moves focus to the composer", async () => {
    const h = await chat();
    const row = screen.getByRole("button", { name: "Rename" });
    row.focus();
    fireEvent.click(row);
    const dialog = screen.getByRole("dialog");
    fireEvent.change(
      await within(dialog).findByRole("textbox", { name: "Title (required)" }),
      { target: { value: "New" } },
    );
    const run = within(dialog).getByRole("button", { name: "Run" });
    run.focus();
    fireEvent.click(run);
    await settle();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Message" }),
      ),
    );
    h.client.dispose();
  });

  it("a load that lands after a conversation switch closes the drawer and runs nothing", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const h = await chat({
      load: async () => {
        await held;
        return flowDocument([]);
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByRole("dialog")).toBeDefined();
    await act(async () => {
      await h.client.switchConversation("conversation-b");
    });
    await act(async () => release());
    await settle();
    expect(h.run).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    h.client.dispose();
  });

  it("a switch while the drawer asks for values closes it and runs nothing", async () => {
    const h = await chat();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await within(screen.getByRole("dialog")).findByRole("textbox", {
      name: "Title (required)",
    });
    await act(async () => {
      await h.client.switchConversation("conversation-b");
    });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.run).not.toHaveBeenCalled();
    // Closed, not hidden: the row opens it again.
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByRole("dialog")).toBeDefined();
    h.client.dispose();
  });

  it("a preparation the client refuses closes the drawer, with no Retry", async () => {
    const h = await chat();
    vi.spyOn(h.client, "prepareFlow").mockRejectedValue({
      code: "refused",
      id: "flow-prepare",
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByRole("dialog")).toBeDefined();
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(h.run).not.toHaveBeenCalled();
    h.client.dispose();
  });

  it("the list's Retry hands focus to the first row while a favourite failure is also shown", async () => {
    const base = config();
    const client = createWaypointClient({
      ...base,
      tabs: ["presets"],
      flowSource: {
        list: () => [],
        setFavourite: async () => {
          throw new Error("offline");
        },
        run: async () => ({ conversationId: "conversation-a" }),
      },
    });
    await client.ready;
    const rows = [{ id: "flow-a", title: "Rename" }];
    const panel = (flows: typeof rows, list: "failed" | "done") => (
      <WaypointProvider client={client}>
        <FlowPanel
          id="panel"
          labelledBy="tab"
          flows={flows}
          all={flows}
          list={list}
          onRetryList={() => {}}
          onRunFlow={() => {}}
        />
      </WaypointProvider>
    );
    const view = render(panel(rows, "done"));
    fireEvent.click(screen.getByRole("button", { name: "Favourite: Rename" }));
    await screen.findByRole("alert");
    // The list reloads and fails: its own alert and Retry, below the
    // favourite's.
    view.rerender(panel([], "failed"));
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    const listRetry = within(alerts[1]!).getByRole("button", {
      name: "Retry",
    });
    listRetry.focus();
    view.rerender(panel(rows, "done"));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Rename" }),
      ),
    );
    client.dispose();
  });

  it("a click on the drawer's text moves no focus when its content changes", async () => {
    const cfg = config();
    const client = createWaypointClient(cfg);
    await client.ready;
    let release!: () => void;
    render(
      <WaypointProvider client={client}>
        <FlowDrawer
          flow={{ id: "flow-a", title: "Rename" }}
          prepare={async () => {
            await new Promise<void>((resolve) => (release = resolve));
            return flowDocument(parameters);
          }}
          onRun={() => {}}
          onCancel={() => {}}
        />
      </WaypointProvider>,
    );
    const dialog = await screen.findByRole("dialog");
    const body = dialog.querySelector<HTMLElement>('div[tabindex="-1"]')!;
    // A pointer click on the loading text focuses the body itself.
    fireEvent.pointerDown(body);
    body.focus();
    fireEvent.click(body);
    expect(document.activeElement).toBe(body);
    await act(async () => release());
    await within(dialog).findByRole("textbox", { name: "Title (required)" });
    expect(document.activeElement).toBe(body);
    client.dispose();
  });

  it("a drawer Retry with no remaining field hands focus to its content", async () => {
    const cfg = config();
    const client = createWaypointClient(cfg);
    await client.ready;
    let attempt = 0;
    render(
      <WaypointProvider client={client}>
        <FlowDrawer
          flow={{ id: "flow-a", title: "Rename" }}
          prepare={async () => {
            if (++attempt === 1) throw new Error("offline");
            return flowDocument([]);
          }}
          onRun={() => {}}
          onCancel={() => {}}
        />
      </WaypointProvider>,
    );
    const dialog = await screen.findByRole("dialog");
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(dialog.querySelector('div[tabindex="-1"]')).toBe(
        document.activeElement,
      ),
    );
    client.dispose();
  });

  it("Retry in the drawer hands focus to the form it loads", async () => {
    const load = vi
      .fn<() => Promise<Flow>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(flowDocument(parameters));
    const h = await chat({ load });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog");
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    const title = await within(dialog).findByRole("textbox", {
      name: "Title (required)",
    });
    await waitFor(() => expect(document.activeElement).toBe(title));
    h.client.dispose();
  });

  it("Retry of a failed run hands focus to its row when the alert goes", async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<{ conversationId: string }>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(undefined as never);
    const h = await chat({ run: run as never, load: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const alert = await flowAlert();
    const retry = within(alert).getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await settle();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Rename" }),
    );
    h.client.dispose();
  });
});

describe("the saved requests' panel chunk", () => {
  it("a panel whose code failed to load says so in its panel, and a Retry loads it", async () => {
    vi.resetModules();
    const state = { fail: true };
    vi.doMock("../../src/react/flows-panel", async (original) => {
      if (state.fail) throw new Error("chunk unavailable");
      return await original();
    });
    try {
      const { WaypointChat: Chat } = await import("../../src/react/ui");
      const { createWaypointClient: create } =
        await import("../../src/core/client");
      const base = config();
      const client = create({
        ...base,
        tabs: ["presets"],
        transport: { ...base.transport, read: async (id) => conversation(id) },
        flowSource: {
          list: () => [{ id: "flow-a", title: "Rename" }],
          setFavourite: () => {},
          run: async () => ({ conversationId: "conversation-a" }),
        },
      });
      await client.ready;
      render(<Chat client={client} />);
      const tab = screen.getByRole("tab", { name: "Presets" });
      const panel = await screen.findByRole("tabpanel");
      expect(tab.getAttribute("aria-controls")).toBe(panel.id);
      const alert = await within(panel).findByRole("alert");
      state.fail = false;
      const retry = within(alert).getByRole("button", { name: "Retry" });
      retry.focus();
      fireEvent.click(retry);
      expect(
        await screen.findByRole("button", { name: "Rename" }),
      ).toBeDefined();
      // The Retry is gone: focus goes to the panel it loaded.
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole("tabpanel")),
      );
      client.dispose();
    } finally {
      vi.doUnmock("../../src/react/flows-panel");
      vi.resetModules();
    }
  });
});

const CHANGED =
  "This request changed since you last ran it. Review it, then run it again.";
const REFRESHING = "Refreshing saved requests…";
type RunResult = { conversationId: string } | undefined;
const runIdOf = (call: unknown[] | undefined) =>
  (call?.[3] as { runId?: string } | undefined)?.runId;
// A list whose every call waits until the test settles it.
function heldLists() {
  const calls: {
    resolve(rows: FlowSummary[]): void;
    reject(error: unknown): void;
  }[] = [];
  const list = vi.fn(
    () =>
      new Promise<FlowSummary[]>((resolve, reject) =>
        calls.push({ resolve, reject }),
      ),
  );
  return { calls, list };
}
// A client whose lists already loaded once before the chat renders; the
// chat's own load is then the next `list` call.
async function loadedChat(
  held: ReturnType<typeof heldLists>,
  rows: FlowSummary[],
  source: Partial<FlowSource> = {},
) {
  const base = config();
  const client = createWaypointClient({
    ...base,
    tabs: ["presets"],
    transport: { ...base.transport, read: async (id) => conversation(id) },
    flowSource: {
      list: held.list,
      setFavourite: async () => {},
      run: async () => ({ conversationId: "conversation-a" }),
      ...source,
    },
  });
  await client.ready;
  const first = client.loadFlows();
  await waitFor(() => expect(held.calls).toHaveLength(1));
  held.calls[0]!.resolve(rows);
  await first;
  const view = render(<WaypointChat client={client} />);
  await waitFor(() => expect(held.calls).toHaveLength(2));
  return { client, view };
}
// Fills the drawer's title and presses Run.
async function runFromDrawer(title: string) {
  const dialog = screen.getByRole("dialog");
  fireEvent.change(
    await within(dialog).findByRole("textbox", { name: "Title (required)" }),
    { target: { value: title } },
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
}
// Reloads the lists, which forgets the prepared document no drawer shows.
const reloadLists = (client: { loadFlows(): Promise<void> }) =>
  act(async () => {
    await client.loadFlows();
  });

describe("Retry after the request changed", () => {
  const withNote = flowDocument([
    ...parameters,
    { name: "note", type: "string", required: true, label: "Note" },
  ]);
  async function failedOnce(changed: Flow) {
    let current = flowDocument(parameters);
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(undefined);
    const h = await chat({
      run: run as never,
      load: vi.fn(async () => structuredClone(current)),
    });
    const row = screen.getByRole("button", { name: "Rename" });
    row.focus();
    fireEvent.click(row);
    await runFromDrawer("New");
    const alert = await flowAlert();
    await reloadLists(h.client);
    current = changed;
    const retry = within(alert).getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    return { ...h, run };
  }

  it("Retry asks again with the kept values, and Run sends the new document under a new run id", async () => {
    const h = await failedOnce(withNote);
    const dialog = await screen.findByRole("dialog", {}, { timeout: 2000 });
    const notice = await within(dialog).findByText(CHANGED);
    // The notice describes the drawer, so it is read as focus enters.
    expect(notice.id).not.toBe("");
    expect(dialog.getAttribute("aria-describedby")).toBe(notice.id);
    const title = await within(dialog).findByRole("textbox", {
      name: "Title (required)",
    });
    expect((title as HTMLInputElement).value).toBe("New");
    await settle();
    expect(h.run).toHaveBeenCalledTimes(1);
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Note (required)" }),
      { target: { value: "N" } },
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    await settle();
    expect(h.run).toHaveBeenCalledTimes(2);
    expect(h.run.mock.calls[1]![1]).toEqual({
      title: "New",
      count: 2,
      note: "N",
    });
    expect(
      (h.run.mock.calls[1]![2] as Flow).parameters.map((p) => p.name),
    ).toEqual(["title", "count", "note"]);
    expect(runIdOf(h.run.mock.calls[1])).toBeDefined();
    expect(runIdOf(h.run.mock.calls[1])).not.toBe(runIdOf(h.run.mock.calls[0]));
    h.client.dispose();
  });

  it("a re-confirm Run refused as changed again asks again with the values just submitted", async () => {
    const h = await failedOnce(withNote);
    const dialog = await screen.findByRole("dialog", {}, { timeout: 2000 });
    await within(dialog).findByText(CHANGED);
    fireEvent.change(
      await within(dialog).findByRole("textbox", { name: "Title (required)" }),
      { target: { value: "Second" } },
    );
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Note (required)" }),
      { target: { value: "N" } },
    );
    vi.spyOn(h.client, "runFlow").mockRejectedValueOnce({
      code: "refused",
      id: "flow-changed",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    await settle();
    const again = await screen.findByRole("dialog", {}, { timeout: 2000 });
    // The drawer opened again for the second refusal, not the first one kept.
    expect(dialog.isConnected).toBe(false);
    expect(again).not.toBe(dialog);
    expect(await within(again).findByText(CHANGED)).toBeDefined();
    const title = await within(again).findByRole("textbox", {
      name: "Title (required)",
    });
    expect((title as HTMLInputElement).value).toBe("Second");
    expect(
      (
        within(again).getByRole("textbox", {
          name: "Note (required)",
        }) as HTMLInputElement
      ).value,
    ).toBe("N");
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });

  it("a changed document with nothing to ask still waits for Run", async () => {
    const h = await failedOnce(flowDocument([]));
    const dialog = await screen.findByRole("dialog", {}, { timeout: 2000 });
    expect(await within(dialog).findByText(CHANGED)).toBeDefined();
    const run = await within(dialog).findByRole("button", { name: "Run" });
    await settle();
    expect(h.run).toHaveBeenCalledTimes(1);
    fireEvent.click(run);
    await settle();
    expect(h.run).toHaveBeenCalledTimes(2);
    h.client.dispose();
  });

  it("a document that ran at once is the one its Retry checks against", async () => {
    let current = flowDocument([]);
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(undefined);
    const h = await chat({
      run: run as never,
      load: vi.fn(async () => structuredClone(current)),
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const alert = await flowAlert();
    expect(run).toHaveBeenCalledTimes(1);
    await reloadLists(h.client);
    current = flowDocument([parameters[0]!]);
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    const dialog = await screen.findByRole("dialog", {}, { timeout: 2000 });
    expect(await within(dialog).findByText(CHANGED)).toBeDefined();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });

  it("one refusal opens the drawer once, even when the panel mounts again", async () => {
    const h = await failedOnce(withNote);
    const dialog = await screen.findByRole("dialog", {}, { timeout: 2000 });
    fireEvent.click(
      await within(dialog).findByRole("button", { name: "Cancel" }),
    );
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    h.view.rerender(<WaypointChat client={h.client} features={["widgets"]} />);
    await settle();
    h.view.rerender(<WaypointChat client={h.client} />);
    await screen.findByRole("button", { name: "Rename" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    h.client.dispose();
  });

  it("a refusal while the same request's drawer is open fills it with the kept values", async () => {
    let current = flowDocument(parameters);
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(undefined);
    const h = await chat({
      run: run as never,
      load: vi.fn(async () => structuredClone(current)),
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await runFromDrawer("New");
    const alert = await flowAlert();
    await reloadLists(h.client);
    current = withNote;
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const plain = await screen.findByRole("dialog");
    await within(plain).findByRole("textbox", { name: "Note (required)" });
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText(CHANGED, {}, { timeout: 2000 }),
    ).toBeDefined();
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: "Title (required)",
          }) as HTMLInputElement
        ).value,
      ).toBe("New"),
    );
    expect(run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });

  // A Retry whose document load is held until `release`, after the
  // document changed: the refusal lands when the load ends.
  async function heldRefusal() {
    let current = flowDocument(parameters);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    let holding = false;
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(undefined);
    const load = vi.fn(async () => {
      const document = structuredClone(current);
      if (holding) await hold;
      return document;
    });
    const h = await chat({ run: run as never, load });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await runFromDrawer("New");
    const alert = await flowAlert();
    await reloadLists(h.client);
    current = withNote;
    holding = true;
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await settle();
    return { ...h, run, load, release };
  }

  it("a refusal that lands after the client was replaced opens nothing in the new one", async () => {
    const h = await heldRefusal();
    const base = config();
    const next = createWaypointClient({
      ...base,
      tabs: ["presets"],
      transport: { ...base.transport, read: async (id) => conversation(id) },
      flowSource: {
        list: () => [{ id: "flow-a", title: "Rename" }],
        setFavourite: () => {},
        run: vi.fn(async () => ({ conversationId: "conversation-a" })),
        load: async () => flowDocument(parameters),
      },
    });
    await next.ready;
    h.view.rerender(<WaypointChat client={next} />);
    await act(async () => {
      await next.loadFlows();
    });
    h.release();
    await settle();
    // The Retry loaded its document again and ran nothing more.
    expect(h.load).toHaveBeenCalledTimes(2);
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    h.client.dispose();
    next.dispose();
  });

  // Guards the core: a switch ends the superseded run before its refusal,
  // so the chat's own check is never reached here (see the next test).
  it("a Retry whose load ends after a conversation switch opens nothing there, as the core drops the run", async () => {
    const h = await heldRefusal();
    await act(async () => {
      await h.client.switchConversation("conversation-b");
    });
    h.release();
    await settle();
    // The Retry loaded its document again and ran nothing more.
    expect(h.load).toHaveBeenCalledTimes(2);
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    h.client.dispose();
  });

  it("a refusal a client reports after a conversation switch opens nothing there", async () => {
    const h = await chat();
    let refuse!: (problem: unknown) => void;
    vi.spyOn(h.client, "runFlow").mockImplementationOnce(
      () => new Promise((_resolve, reject) => (refuse = reject)),
    );
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await runFromDrawer("New");
    await settle();
    await act(async () => {
      await h.client.switchConversation("conversation-b");
    });
    await act(async () => {
      refuse({ code: "refused", id: "flow-changed" });
    });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    h.client.dispose();
  });

  // A run refused as changed while the flows panel is hidden; the panel
  // shows again after `between`.
  async function refusedWhileHidden(
    between: (h: Awaited<ReturnType<typeof chat>>) => Promise<unknown>,
  ) {
    const h = await chat();
    let refuse!: (problem: unknown) => void;
    vi.spyOn(h.client, "runFlow").mockImplementationOnce(
      () => new Promise((_resolve, reject) => (refuse = reject)),
    );
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await runFromDrawer("New");
    await settle();
    h.view.rerender(<WaypointChat client={h.client} features={["widgets"]} />);
    await act(async () => {
      refuse({ code: "refused", id: "flow-changed" });
    });
    await settle();
    const shown = (await between(h)) ?? h.client;
    h.view.rerender(<WaypointChat client={shown as typeof h.client} />);
    await settle();
    return h;
  }

  it("a refusal while the panel is hidden asks again when it shows", async () => {
    const h = await refusedWhileHidden(async () => undefined);
    const dialog = await screen.findByRole("dialog", {}, { timeout: 2000 });
    expect(await within(dialog).findByText(CHANGED)).toBeDefined();
    h.client.dispose();
  });

  // A behaviour baseline: StrictMode runs a drawer's own preparation twice
  // as it mounts, which hides whether the re-confirm effect itself ran
  // twice, so this pins one drawer and a plain open's loads rather than
  // the effect's guard.
  it("baseline: a panel mounting under StrictMode with a kept refusal shows one drawer", async () => {
    const base = config();
    const load = vi.fn(async (id: string) => ({
      ...flowDocument(parameters),
      id,
    }));
    const client = createWaypointClient({
      ...base,
      tabs: ["presets"],
      transport: { ...base.transport, read: async (id) => conversation(id) },
      flowSource: {
        list: () => [{ id: "flow-a", title: "Rename" }],
        setFavourite: () => {},
        run: vi.fn(async () => ({ conversationId: "conversation-a" })),
        load,
      },
    });
    await client.ready;
    let refuse!: (problem: unknown) => void;
    vi.spyOn(client, "runFlow").mockImplementationOnce(
      () => new Promise((_resolve, reject) => (refuse = reject)),
    );
    const strict = (features?: ["widgets"]) => (
      <StrictMode>
        <WaypointChat client={client} features={features} />
      </StrictMode>
    );
    const view = render(strict());
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    await within(screen.getByRole("dialog")).findByRole("textbox", {
      name: "Title (required)",
    });
    const plain = load.mock.calls.length;
    await runFromDrawer("New");
    await settle();
    view.rerender(strict(["widgets"]));
    await act(async () => {
      refuse({ code: "refused", id: "flow-changed" });
    });
    await settle();
    const before = load.mock.calls.length;
    view.rerender(strict());
    await screen.findByText(CHANGED, {}, { timeout: 2000 });
    await settle();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(load.mock.calls.length - before).toBe(plain);
    client.dispose();
  });

  it.each(["reselection", "return"])(
    "a refusal kept while the panel is hidden follows the panel's visibility after %s",
    async (navigation) => {
      const h = await refusedWhileHidden(async (h) => {
        await act(async () => {
          if (navigation === "return")
            await h.client.switchConversation("conversation-b");
          await h.client.switchConversation("conversation-a");
        });
      });
      try {
        if (navigation === "reselection") {
          expect(
            within(screen.getByRole("dialog")).getByText(CHANGED),
          ).toBeDefined();
        } else {
          expect(screen.queryByRole("dialog")).toBeNull();
          expect(screen.queryByText(CHANGED)).toBeNull();
        }
      } finally {
        h.client.dispose();
      }
    },
  );

  it("a refusal kept while the panel is hidden is dropped by a conversation switch", async () => {
    const h = await refusedWhileHidden(async (h) => {
      await act(async () => {
        await h.client.switchConversation("conversation-b");
      });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    h.client.dispose();
  });

  it("a refusal kept while the panel is hidden is dropped by a replaced client", async () => {
    let next: ReturnType<typeof createWaypointClient> | undefined;
    const h = await refusedWhileHidden(async () => {
      const base = config();
      next = createWaypointClient({
        ...base,
        tabs: ["presets"],
        transport: {
          ...base.transport,
          read: async (id) => conversation(id),
        },
        flowSource: {
          list: () => [{ id: "flow-a", title: "Rename" }],
          setFavourite: () => {},
          run: vi.fn(async () => ({ conversationId: "conversation-a" })),
          load: async () => flowDocument(parameters),
        },
      });
      await next.ready;
      return next;
    });
    await act(async () => {
      await next!.loadFlows();
    });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    h.client.dispose();
    next!.dispose();
  });

  it("Cancel of the asking drawer keeps the failure and its Retry", async () => {
    const h = await failedOnce(withNote);
    const dialog = await screen.findByRole("dialog", {}, { timeout: 2000 });
    const cancel = await within(dialog).findByRole("button", {
      name: "Cancel",
    });
    cancel.focus();
    fireEvent.click(cancel);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    const alert = await flowAlert();
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeDefined();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Rename" }),
    );
    expect(h.run).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });
});

describe("what a Retry runs", () => {
  it("Retry sends the values as pressed, whatever the host did to them", async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockImplementationOnce(async (_id, values) => {
        (values as Record<string, unknown>).title = "Changed";
        throw new Error("busy");
      })
      .mockResolvedValue(undefined);
    const h = await chat({ run: run as never });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await runFromDrawer("New");
    const alert = await flowAlert();
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]![1]).toEqual({ title: "New", count: 2 });
    h.client.dispose();
  });

  it("Retry checks against the document as reviewed, whatever the host did to it", async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockImplementationOnce(async (_id, _values, document) => {
        (document as { title: string }).title = "Changed by the host";
        throw new Error("busy");
      })
      .mockResolvedValue(undefined);
    const h = await chat({ run: run as never });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await runFromDrawer("New");
    const alert = await flowAlert();
    await reloadLists(h.client);
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await settle();
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
    h.client.dispose();
  });

  it("Retry of the kept document runs it, whatever the host did to it", async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockImplementationOnce(async (_id, _values, document) => {
        (document as { title: string }).title = "Changed by the host";
        throw new Error("busy");
      })
      .mockResolvedValue(undefined);
    const h = await chat({ run: run as never });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await runFromDrawer("New");
    const alert = await flowAlert();
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await settle();
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
    expect(h.load).toHaveBeenCalledTimes(1);
    // The Retry's host gets the document as reviewed, in its own copy.
    expect((run.mock.calls[1]![2] as Flow).title).toBe("Rename");
    expect(run.mock.calls[1]![2]).not.toBe(run.mock.calls[0]![2]);
    h.client.dispose();
  });

  it("an older press failing late never replaces the newer press's Retry", async () => {
    let failA!: (error: unknown) => void;
    let pressesOfB = 0;
    const run = vi.fn(async (id: string): Promise<RunResult> => {
      if (id === "flow-a")
        return new Promise<RunResult>((_, reject) => (failA = reject));
      if (++pressesOfB === 1) throw new Error("busy");
      return undefined;
    });
    const h = await chat({ run: run as never, load: undefined }, [
      { id: "flow-a", title: "Rename" },
      { id: "flow-b", title: "Archive" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await flowAlert();
    await act(async () => failA(new Error("late")));
    await settle();
    fireEvent.click(
      within(await flowAlert()).getByRole("button", { name: "Retry" }),
    );
    await settle();
    expect(run.mock.calls.map((call) => call[0])).toEqual([
      "flow-a",
      "flow-b",
      "flow-b",
    ]);
    h.client.dispose();
  });

  it("Retry sends the run id of the press it retries", async () => {
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(undefined);
    const h = await chat({ run: run as never, load: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const alert = await flowAlert();
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await settle();
    expect(run).toHaveBeenCalledTimes(2);
    expect(runIdOf(run.mock.calls[0])).toBeDefined();
    expect(runIdOf(run.mock.calls[1])).toBe(runIdOf(run.mock.calls[0]));
    h.client.dispose();
  });

  it("a Retry that goes hands focus to its row whatever characters its id has", async () => {
    const id = 'a"b]\\';
    const run = vi
      .fn<(...args: unknown[]) => Promise<RunResult>>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValue(undefined);
    const h = await chat({ run: run as never, load: undefined }, [
      { id, title: "Rename" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const alert = await flowAlert();
    const retry = within(alert).getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await settle();
    expect(run.mock.calls[1]![0]).toBe(id);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Rename" }),
    );
    h.client.dispose();
  });

  it("a number that does not parse blocks Run and Enter; an unchecked box runs as false", async () => {
    const h = await chat({
      load: async () =>
        flowDocument([
          { name: "title", type: "string", required: true, label: "Title" },
          { name: "count", type: "number", required: true, label: "Count" },
          { name: "flag", type: "boolean", required: false, label: "Flag" },
        ]),
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(
      await within(dialog).findByRole("textbox", { name: "Title (required)" }),
      { target: { value: "New" } },
    );
    const count = within(dialog).getByRole("spinbutton", {
      name: "Count (required)",
    });
    fireEvent.change(count, { target: { value: "abc" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    fireEvent.submit(dialog.querySelector("form")!);
    await settle();
    expect(h.run).not.toHaveBeenCalled();
    fireEvent.change(count, { target: { value: "3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    await settle();
    expect(h.run.mock.calls[0]![1]).toEqual({
      title: "New",
      count: 3,
      flag: false,
    });
    h.client.dispose();
  });
});

describe("a replaced client", () => {
  it("closes the drawer it did not open, and forgets only on the client that opened it", async () => {
    const make = () => {
      const base = config();
      const run = vi.fn(async () => ({ conversationId: "conversation-a" }));
      const client = createWaypointClient({
        ...base,
        tabs: ["presets"],
        transport: { ...base.transport, read: async (id) => conversation(id) },
        flowSource: {
          list: () => [{ id: "flow-a", title: "Rename" }],
          setFavourite: () => {},
          run,
          load: async () => flowDocument(parameters),
        },
      });
      return { client, run };
    };
    const a = make();
    const b = make();
    await a.client.ready;
    await b.client.ready;
    const view = render(<WaypointChat client={a.client} />);
    const row = await screen.findByRole("button", { name: "Rename" });
    row.focus();
    fireEvent.click(row);
    await within(screen.getByRole("dialog")).findByRole("textbox", {
      name: "Title (required)",
    });
    const forgetA = vi.spyOn(a.client, "prepareFlow");
    const forgetB = vi.spyOn(b.client, "prepareFlow");
    view.rerender(<WaypointChat client={b.client} />);
    await act(async () => {
      await b.client.loadFlows();
    });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(a.run).not.toHaveBeenCalled();
    expect(b.run).not.toHaveBeenCalled();
    expect(forgetA).toHaveBeenCalledWith();
    expect(forgetB).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Message" }),
    );
    a.client.dispose();
    b.client.dispose();
  });

  // React runs a removed drawer's effect cleanup after the commit, and may
  // give way to other work first: a document that loads in that gap finds
  // the drawer still open, though its client is already replaced.
  it("runs nothing for a document that loads as its client is replaced", async () => {
    const make = (load: () => Promise<Flow>) => {
      const base = config();
      const run = vi.fn(async () => ({ conversationId: "conversation-a" }));
      const client = createWaypointClient({
        ...base,
        tabs: ["presets"],
        transport: { ...base.transport, read: async (id) => conversation(id) },
        flowSource: {
          list: () => [{ id: "flow-a", title: "Rename" }],
          setFavourite: () => {},
          run,
          load,
        },
      });
      return { client, run };
    };
    let release!: (flow: Flow) => void;
    const a = make(() => new Promise((resolve) => (release = resolve)));
    const b = make(async () => flowDocument([]));
    await a.client.ready;
    await b.client.ready;
    function LoadsOnReplacement({ client }: { client: WaypointClient }) {
      useLayoutEffect(() => {
        if (client === a.client) return;
        release(flowDocument([]));
        // Longer than React keeps the thread, so it gives way here.
        const until = performance.now() + 20;
        while (performance.now() < until);
      }, [client]);
      return null;
    }
    const tree = (client: WaypointClient) => (
      <>
        <WaypointChat client={client} />
        <LoadsOnReplacement client={client} />
      </>
    );
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    act(() => root.render(tree(a.client)));
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Rename" },
        { timeout: 20_000 },
      ),
    );
    await waitFor(() => expect(release).toBeDefined());
    // Outside act, which would run the cleanup with the commit.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    try {
      root.render(tree(b.client));
      await new Promise((resolve) => setTimeout(resolve, 200));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(a.run).not.toHaveBeenCalled();
    expect(b.run).not.toHaveBeenCalled();
    act(() => root.unmount());
    container.remove();
    a.client.dispose();
    b.client.dispose();
  }, 30_000);

  it("leaves focus that already left the drawer where it is", async () => {
    const make = () => {
      const base = config();
      return createWaypointClient({
        ...base,
        tabs: ["presets"],
        transport: { ...base.transport, read: async (id) => conversation(id) },
        flowSource: {
          list: () => [{ id: "flow-a", title: "Rename" }],
          setFavourite: () => {},
          run: async () => ({ conversationId: "conversation-a" }),
          load: async () => flowDocument(parameters),
        },
      });
    };
    const a = make();
    const b = make();
    await a.ready;
    await b.ready;
    const outside = document.createElement("button");
    document.body.append(outside);
    const view = render(<WaypointChat client={a} />);
    const row = await screen.findByRole("button", { name: "Rename" });
    row.focus();
    fireEvent.click(row);
    await within(screen.getByRole("dialog")).findByRole("textbox", {
      name: "Title (required)",
    });
    outside.focus();
    expect(document.activeElement).toBe(outside);
    view.rerender(<WaypointChat client={b} />);
    await act(async () => {
      await b.loadFlows();
    });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(outside);
    outside.remove();
    a.dispose();
    b.dispose();
  });
});

describe("a list refresh while rows are shown", () => {
  const rows: FlowSummary[] = [
    { id: "flow-a", title: "Rename" },
    { id: "flow-b", title: "Archive" },
  ];
  it("keeps the rows and says the list is refreshing", async () => {
    const held = heldLists();
    const h = await loadedChat(held, rows);
    expect(screen.getByRole("button", { name: "Rename" })).toBeDefined();
    expect((await screen.findByText(REFRESHING)).getAttribute("role")).toBe(
      "status",
    );
    held.calls[1]!.resolve(rows);
    await settle();
    // The live region is there before the next refresh, and it is the one
    // that says it.
    const panel = screen.getByRole("tabpanel");
    const status = within(panel).getByRole("status");
    expect(status.textContent).toBe("");
    await act(async () => {
      void h.client.loadFlows();
    });
    await waitFor(() => expect(status.textContent).toBe(REFRESHING));
    expect(within(panel).getByRole("status")).toBe(status);
    expect(screen.getByRole("button", { name: "Rename" })).toBeDefined();
    h.client.dispose();
  });

  it("a refresh that fails shows its alert and Retry above the rows; the Retry reloads and hands focus to the first row", async () => {
    const held = heldLists();
    const h = await loadedChat(held, rows);
    await act(async () => held.calls[1]!.reject(new Error("offline")));
    const panel = screen.getByRole("tabpanel");
    const alert = await within(panel).findByRole("alert", undefined, {
      timeout: 2000,
    });
    const row = screen.getByRole("button", { name: "Rename" });
    expect(
      alert.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const retry = within(alert).getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(held.calls).toHaveLength(3));
    await act(async () => held.calls[2]!.resolve(rows));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Rename" }),
      ),
    );
    expect(within(panel).queryByRole("alert")).toBeNull();
    h.client.dispose();
  });

  it("the reload after a favourite write shows as the list's own refresh and failure", async () => {
    const held = heldLists();
    const setFavourite = vi.fn(async () => {});
    const h = await loadedChat(held, rows, { setFavourite });
    await act(async () => held.calls[1]!.resolve(rows));
    const toggle = screen.getByRole("button", { name: "Favourite: Rename" });
    fireEvent.click(toggle);
    await waitFor(() => expect(held.calls).toHaveLength(3));
    expect(await screen.findByText(REFRESHING)).toBeDefined();
    expect(toggle.getAttribute("aria-busy")).toBe("true");
    await act(async () => held.calls[2]!.reject(new Error("offline")));
    await settle();
    const panel = screen.getByRole("tabpanel");
    const alert = await within(panel).findByRole("alert", undefined, {
      timeout: 2000,
    });
    expect(alert.closest("[data-favourite-failure]")).toBeNull();
    expect(panel.querySelector("[data-favourite-failure]")).toBeNull();
    expect(screen.getByRole("button", { name: "Rename" })).toBeDefined();
    expect(setFavourite).toHaveBeenCalledTimes(1);
    h.client.dispose();
  });

  it("only the latest of two favourite reloads sets the list's state", async () => {
    for (const order of [1, 2]) {
      const held = heldLists();
      const h = await loadedChat(held, rows);
      await act(async () => held.calls[1]!.resolve(rows));
      fireEvent.click(
        screen.getByRole("button", { name: "Favourite: Rename" }),
      );
      await waitFor(() => expect(held.calls).toHaveLength(3));
      fireEvent.click(
        screen.getByRole("button", { name: "Favourite: Archive" }),
      );
      await waitFor(() => expect(held.calls).toHaveLength(4));
      const fresh = rows.map((row) => ({ ...row, favourite: true }));
      if (order === 1) {
        await act(async () => held.calls[3]!.resolve(fresh));
        await act(async () => held.calls[2]!.reject(new Error("late")));
        await settle();
        const panel = screen.getByRole("tabpanel");
        expect(within(panel).queryByRole("alert"), "order 1").toBeNull();
        for (const name of ["Favourite: Rename", "Favourite: Archive"]) {
          const toggle = screen.getByRole("button", { name });
          expect(toggle.getAttribute("aria-pressed"), name).toBe("true");
          expect(toggle.getAttribute("aria-busy"), name).toBeNull();
        }
      } else {
        await act(async () => held.calls[2]!.resolve(rows));
        await settle();
        expect(screen.queryByText(REFRESHING), "order 2").not.toBeNull();
        await act(async () => held.calls[3]!.resolve(fresh));
        await settle();
        expect(screen.queryByText(REFRESHING)).toBeNull();
      }
      h.client.dispose();
      cleanup();
    }
  });

  it("a replaced client's panel shows only its own loads", async () => {
    const heldA = heldLists();
    let write!: () => void;
    const a = await loadedChat(heldA, [{ id: "flow-a", title: "Rename" }], {
      setFavourite: () => new Promise<void>((resolve) => (write = resolve)),
    });
    await act(async () =>
      heldA.calls[1]!.resolve([{ id: "flow-a", title: "Rename" }]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Favourite: Rename" }));
    const heldB = heldLists();
    const base = config();
    const b = createWaypointClient({
      ...base,
      tabs: ["presets"],
      transport: { ...base.transport, read: async (id) => conversation(id) },
      flowSource: {
        list: heldB.list,
        setFavourite: () => {},
        run: async () => ({ conversationId: "conversation-a" }),
      },
    });
    await b.ready;
    const loadB = b.loadFlows();
    await waitFor(() => expect(heldB.calls).toHaveLength(1));
    heldB.calls[0]!.resolve([{ id: "flow-b", title: "Archive" }]);
    await loadB;
    const statuses: string[] = [];
    b.subscribe(() => statuses.push(b.getSnapshot().flowsLoad));
    a.view.rerender(<WaypointChat client={b} />);
    await waitFor(() => expect(heldB.calls).toHaveLength(2));
    expect(await screen.findByText(REFRESHING)).toBeDefined();
    expect(screen.getByRole("button", { name: "Archive" })).toBeDefined();
    await act(async () => write());
    await waitFor(() => expect(heldA.calls).toHaveLength(3));
    await act(async () =>
      heldA.calls[2]!.resolve([{ id: "flow-a", title: "From A" }]),
    );
    await settle();
    expect(screen.queryByRole("button", { name: "From A" })).toBeNull();
    expect(screen.getByText(REFRESHING)).toBeDefined();
    expect(b.getSnapshot().flowsLoad).toBe("loading");
    await act(async () =>
      heldB.calls[1]!.resolve([{ id: "flow-b", title: "Archive" }]),
    );
    await settle();
    expect(screen.queryByText(REFRESHING)).toBeNull();
    expect(b.getSnapshot().flowsLoad).toBe("done");
    expect(statuses.filter((s, i) => s !== statuses[i - 1])).toEqual([
      "loading",
      "done",
    ]);
    a.client.dispose();
    b.dispose();
  });

  it("a client with no flow source shows the empty list, never loading", async () => {
    const base = config();
    const client = createWaypointClient({
      ...base,
      tabs: ["presets"],
      transport: { ...base.transport, read: async (id) => conversation(id) },
    });
    await client.ready;
    render(<WaypointChat client={client} />);
    const panel = await screen.findByRole("tabpanel");
    await waitFor(() =>
      expect(panel.textContent).toBe("No saved requests here yet."),
    );
    expect(screen.queryByText("Loading saved requests…")).toBeNull();
    expect(client.getSnapshot().flowsLoad).toBe("done");
    client.dispose();
  });
});

it("a favourite write cannot reserve or fail a replacement client's row", async () => {
  const first = createWaypointClient(config()),
    second = createWaypointClient({
      ...config(),
      accountId: "another-account",
    });
  await Promise.all([first.ready, second.ready]);
  let fail!: (error: unknown) => void;
  let finish!: () => void;
  const oldWrite = vi.spyOn(first, "setFavourite").mockImplementation(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  const newWrite = vi.spyOn(second, "setFavourite").mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const rows = [{ id: "flow-a", title: "Rename" }];
  const draw = (client: typeof first) => (
    <WaypointProvider client={client}>
      <FlowPanel
        id="requests"
        labelledBy="heading"
        flows={rows}
        all={rows}
        list="done"
        onRetryList={() => {}}
        onRunFlow={() => {}}
      />
    </WaypointProvider>
  );
  try {
    const view = render(draw(first));
    const toggle = () =>
      screen.getByRole("button", { name: "Favourite: Rename" });
    fireEvent.click(toggle());
    expect(oldWrite).toHaveBeenCalledTimes(1);
    view.rerender(draw(second));
    expect(toggle().getAttribute("aria-busy")).not.toBe("true");
    fireEvent.click(toggle());
    expect(newWrite).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error("Earlier write failed")));
    expect(screen.queryByRole("alert")?.textContent ?? "").toBe("");
    expect(toggle().getAttribute("aria-busy")).toBe("true");
    await act(async () => finish());
    expect(toggle().getAttribute("aria-busy")).not.toBe("true");
  } finally {
    first.dispose();
    second.dispose();
  }
});

it("keeps a pending drawer after reselection until the core retires its load", async () => {
  let finish!: (flow: Flow) => void;
  const h = await chat({
    load: () =>
      new Promise<Flow>((resolve) => {
        finish = resolve;
      }),
  });
  try {
    fireEvent.click(
      await screen.findByRole("button", { name: "Rename" }, { timeout: 5000 }),
    );
    const drawer = screen.getByRole("dialog");
    await act(() => h.client.switchConversation("conversation-a"));
    expect(screen.getByRole("dialog")).toBe(drawer);
    expect(within(drawer).getByRole("status").textContent).toBe(
      "Loading request…",
    );
    await act(async () => finish(flowDocument([])));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.run).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")?.textContent ?? "").toBe("");
  } finally {
    h.client.dispose();
  }
});
