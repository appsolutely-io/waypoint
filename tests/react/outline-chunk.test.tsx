// @vitest-environment jsdom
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
import { renderToString } from "react-dom/server";
import { config } from "../support/client";
import type { InputProps } from "../../src/react/ui";

const loading = { gate: Promise.resolve(), calls: 0, failure: false };
afterEach(() => {
  cleanup();
  vi.doUnmock("../../src/react/transcript-outline");
  vi.resetModules();
  vi.restoreAllMocks();
});
async function fixture() {
  vi.resetModules();
  loading.calls = 0;
  loading.failure = false;
  vi.doMock("../../src/react/transcript-outline", async (original) => {
    loading.calls++;
    await loading.gate;
    if (loading.failure) throw new Error("Outline download unavailable");
    return original();
  });
  const ui = await import("../../src/react/ui");
  const { createWaypointClient } = await import("../../src/core/client");
  const base = config();
  const make = () =>
    createWaypointClient({
      ...base,
      conversationId: "a",
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: id,
          messages: [
            {
              id: "m",
              role: "user",
              content: "Searchable message",
              blocks: [],
              createdAt: 1,
            },
          ],
        }),
      },
    });
  const client = make();
  await client.ready;
  return { ...ui, client, make };
}
it("an initially open outline renders its controlled shell on the server without requesting code", async () => {
  loading.gate = Promise.resolve();
  const h = await fixture();
  try {
    for (const name of ["window", "document", "navigator"])
      vi.stubGlobal(name, undefined);
    const html = renderToString(
      <h.WaypointProvider client={h.client}>
        <h.TranscriptOutline
          messages={[]}
          excerpts={[]}
          anchor={(id) => id}
          open
          onToggle={() => {}}
          onNavigate={() => {}}
          query=""
          onQuery={() => {}}
          owner="a"
          visibilityUnknown={false}
          markdownPending={false}
          visibleOf={() => ""}
          requestMarkdown={() => {}}
        />
      </h.WaypointProvider>,
    );
    expect(html).toContain('aria-expanded="true"');
    const id = html.match(/aria-controls="([^"]+)"/)![1];
    expect(html).toContain(`id="${id}"`);
    expect(html).not.toContain('role="alert"');
    expect(loading.calls).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    h.client.dispose();
  }
});
it("an initially open outline loads on mount without moving focus", async () => {
  let release!: () => void;
  loading.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await fixture();
  try {
    render(
      <h.WaypointProvider client={h.client}>
        <h.TranscriptOutline
          messages={[]}
          excerpts={[]}
          anchor={(id) => id}
          open
          onToggle={() => {}}
          onNavigate={() => {}}
          query=""
          onQuery={() => {}}
          owner="a"
          visibilityUnknown={false}
          markdownPending={false}
          visibleOf={() => ""}
          requestMarkdown={() => {}}
        />
      </h.WaypointProvider>,
    );
    const button = screen.getByRole("button", { name: "Message outline" });
    button.focus();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    await screen.findByRole("searchbox", { name: "Filter messages" });
    expect(document.activeElement).toBe(button);
    expect(loading.calls).toBe(1);
  } finally {
    h.client.dispose();
  }
});
it("a throwing outline uses the shared failure part and Retry preserves the chat", async () => {
  loading.gate = Promise.resolve();
  const h = await fixture();
  let broken = true;
  const Input = (props: InputProps) => {
    if (broken && props.type === "search")
      throw new Error("Unavailable outline field");
    return <h.defaults.input {...props} />;
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    render(<h.WaypointChat client={h.client} primitives={{ input: Input }} />);
    const button = screen.getByRole("button", { name: "Message outline" });
    await act(async () => {
      fireEvent.click(button);
      await vi.dynamicImportSettled();
    });
    const outline = within(
      screen.getByRole("navigation", { name: "Message outline" }),
    );
    await waitFor(() =>
      expect(outline.getByRole("alert").textContent).toContain(
        "The request could not be completed.",
      ),
    );
    const composer = screen.getByRole("textbox", { name: "Message" });
    broken = false;
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    const filter = await screen.findByRole("searchbox", {
      name: "Filter messages",
    });
    await waitFor(() => expect(document.activeElement).toBe(filter));
    expect(screen.getByRole("textbox", { name: "Message" })).toBe(composer);
    expect(button.isConnected).toBe(true);
  } finally {
    h.client.dispose();
  }
});

async function pendingOutline() {
  let release!: () => void;
  const hold = () => {
    loading.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  hold();
  const h = await fixture();
  const next = h.make();
  await next.ready;
  let client = h.client;
  let open = false;
  const tree = () => (
    <h.WaypointProvider client={client}>
      <h.TranscriptOutline
        messages={[]}
        excerpts={[]}
        anchor={(id) => id}
        open={open}
        onToggle={() => {
          open = !open;
          view.rerender(tree());
        }}
        onNavigate={() => {}}
        query=""
        onQuery={() => {}}
        owner="controlled"
        visibilityUnknown={false}
        markdownPending={false}
        visibleOf={() => ""}
        requestMarkdown={() => {}}
      />
    </h.WaypointProvider>
  );
  const view = render(tree());
  const root = screen.getByRole("navigation", { name: "Message outline" });
  const button = within(root).getByRole("button", { name: "Message outline" });
  const region = root.querySelector<HTMLElement>('p[role="status"]');
  expect(region, "outline status exists before opening").not.toBeNull();
  expect(
    region!.closest("[hidden]"),
    "outline status starts outside hidden content",
  ).toBeNull();
  expect(region!.parentElement).toBe(root);
  expect(region!.textContent).toBe("");
  let previous = "";
  const fills: string[] = [];
  const observer = new MutationObserver(() => {
    const text = region!.textContent ?? "";
    if (text === "Loading" && text !== previous) fills.push(text);
    previous = text;
  });
  observer.observe(region!, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  const settle = () =>
    act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
  return {
    ...h,
    view,
    root,
    button,
    region: region!,
    fills,
    hold,
    settle,
    toggle: () => fireEvent.click(button),
    replace: () => {
      client = next;
      view.rerender(tree());
    },
    remount: () => {
      view.rerender(<h.WaypointProvider client={client} />);
      view.rerender(tree());
    },
    close: async () => {
      observer.disconnect();
      await settle();
      cleanup();
      h.client.dispose();
      next.dispose();
    },
  };
}

it.each(["ready", "failed"] as const)(
  "the outline's own status announces its initial load and clears when %s",
  async (outcome) => {
    const h = await pendingOutline();
    try {
      h.button.focus();
      h.toggle();
      await waitFor(() => expect(h.fills).toEqual(["Loading"]));
      expect(h.region.textContent).toBe("Loading");
      expect(within(h.root).getAllByText("Loading")).toEqual([h.region]);
      expect(document.activeElement).toBe(h.button);
      loading.failure = outcome === "failed";
      await h.settle();
      expect(h.region.textContent).toBe("");
      if (outcome === "ready") {
        expect(within(h.root).getByRole("searchbox")).toBeDefined();
      } else {
        expect(within(h.root).getByRole("alert")).toBeDefined();
        const retry = within(h.root).getByRole("button", { name: "Retry" });
        loading.failure = false;
        h.hold();
        retry.focus();
        fireEvent.click(retry);
        expect(
          h.region.textContent,
          "outline status is silent during Retry",
        ).toBe("");
        expect(
          within(h.root)
            .getAllByRole("status")
            .filter((node) => node.textContent === "Loading"),
        ).toHaveLength(1);
        expect(within(h.root).getAllByText("Loading")).toHaveLength(1);
        expect(document.activeElement).toBe(retry);
        await h.settle();
        await waitFor(() =>
          expect(document.activeElement).toBe(
            within(h.root).getByRole("searchbox"),
          ),
        );
      }
      expect(h.fills).toEqual(["Loading"]);
      expect(h.region.textContent).toBe("");
    } finally {
      await h.close();
    }
  },
  30000,
);

it("the outline's own status clears while closed and returns on reopening a pending load", async () => {
  const h = await pendingOutline();
  try {
    h.toggle();
    expect(h.region.textContent).toBe("Loading");
    h.toggle();
    expect(h.region.textContent, "closed outline status is empty").toBe("");
    expect(within(h.root).queryAllByText("Loading")).toHaveLength(0);
    h.toggle();
    expect(h.region.textContent).toBe("Loading");
    await waitFor(() => expect(loading.calls).toBe(1));
  } finally {
    await h.close();
  }
}, 30000);

it("the outline's own status stays readable on controlled client replacement without moving focus", async () => {
  const h = await pendingOutline();
  try {
    h.button.focus();
    h.toggle();
    await waitFor(() => expect(h.fills).toHaveLength(1));
    h.replace();
    expect(h.region.isConnected).toBe(true);
    expect(h.region.textContent).toBe("Loading");
    expect(within(h.root).getAllByText("Loading")).toEqual([h.region]);
    expect(document.activeElement).toBe(h.button);
    await h.settle();
    expect(h.region.textContent).toBe("");
    expect(document.activeElement).toBe(h.button);
    expect(h.fills).toEqual(["Loading"]);
  } finally {
    await h.close();
  }
}, 30000);

it("the outline's own status never fills when cached code is reopened or remounted", async () => {
  const h = await pendingOutline();
  try {
    h.toggle();
    await h.settle();
    h.toggle();
    const cachedFills: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node.textContent === "Loading") cachedFills.push("Loading");
    });
    observer.observe(h.root.parentElement!, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    try {
      h.toggle();
      h.remount();
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      const root = screen.getByRole("navigation", { name: "Message outline" });
      expect(root.querySelector('p[role="status"]')!.textContent).toBe("");
      expect(within(root).getByRole("searchbox")).toBeDefined();
      expect(cachedFills).toEqual([]);
      expect(loading.calls).toBe(1);
    } finally {
      observer.disconnect();
    }
  } finally {
    await h.close();
  }
}, 30000);
