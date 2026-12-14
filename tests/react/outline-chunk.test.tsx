// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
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

async function pendingOutline(paused = false) {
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
    <StrictMode>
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
    </StrictMode>
  );
  if (paused) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const view = render(tree());
  const root = screen.getByRole("navigation", { name: "Message outline" });
  const button = within(root).getByRole("button", { name: "Message outline" });
  const body = document.getElementById(button.getAttribute("aria-controls")!)!;
  const status = () =>
    root.querySelector<HTMLElement>(
      ':scope > div:not([data-outline-filter]) > p[role="status"]',
    );
  expect(
    status(),
    "pending outline status is inside its hidden body",
  ).not.toBeNull();
  expect(status()!.closest("[hidden]")).toBe(body);
  expect(within(root).queryAllByRole("status")).toHaveLength(0);
  expect(status()!.textContent).toBe("");
  const fills: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node.nodeType === Node.TEXT_NODE && node.textContent === "Loading")
          fills.push("Loading");
  });
  observer.observe(body, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  const tick = () =>
    act(async () => {
      if (paused) await vi.advanceTimersByTimeAsync(0);
      else await new Promise((resolve) => setTimeout(resolve, 0));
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
    body,
    button,
    status,
    fills,
    hold,
    settle,
    tick,
    toggle: () => fireEvent.click(button),
    rerender: () => view.rerender(tree()),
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
      vi.useRealTimers();
      await settle();
      cleanup();
      h.client.dispose();
      next.dispose();
    },
  };
}
it.each(["ready", "failed"] as const)(
  "the outline's local status enters empty, speaks once in StrictMode and disappears when %s",
  async (outcome) => {
    const h = await pendingOutline();
    try {
      h.button.focus();
      h.toggle();
      expect(
        h.status()!.textContent,
        "opening commits an empty status before its timer",
      ).toBe("");
      expect(within(h.root).getAllByRole("status")).toEqual([h.status()]);
      await h.tick();
      expect(h.status()!.textContent).toBe("Loading");
      expect(within(h.root).getAllByText("Loading")).toEqual([h.status()]);
      h.rerender();
      await h.tick();
      expect(h.fills).toEqual(["Loading"]);
      expect(document.activeElement).toBe(h.button);
      loading.failure = outcome === "failed";
      await h.settle();
      expect(h.status(), "settled outline has no loading status").toBeNull();
      if (outcome === "ready")
        expect(within(h.root).getByRole("searchbox")).toBeDefined();
      else {
        expect(within(h.root).getByRole("alert")).toBeDefined();
        const retry = within(h.root).getByRole("button", { name: "Retry" });
        loading.failure = false;
        h.hold();
        retry.focus();
        fireEvent.click(retry);
        expect(
          h.status(),
          "Retry is announced only by the failure part",
        ).toBeNull();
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
    } finally {
      await h.close();
    }
  },
  30000,
);
it("closing a pending outline clears its text and reopening starts empty again", async () => {
  const h = await pendingOutline();
  try {
    h.toggle();
    expect(h.status()!.textContent).toBe("");
    await h.tick();
    expect(h.status()!.textContent).toBe("Loading");
    h.toggle();
    expect(h.status()!.textContent).toBe("");
    await h.tick();
    expect(within(h.root).queryAllByRole("status")).toHaveLength(0);
    h.toggle();
    expect(
      h.status()!.textContent,
      "reopening starts with an empty status",
    ).toBe("");
    await h.tick();
    expect(h.status()!.textContent).toBe("Loading");
    expect(h.fills).toEqual(["Loading", "Loading"]);
    expect(loading.calls).toBe(1);
  } finally {
    await h.close();
  }
}, 30000);
it("the local outline timer is cleared on closing and unmount", async () => {
  const h = await pendingOutline(true);
  try {
    expect(vi.getTimerCount()).toBe(0);
    h.toggle();
    expect(vi.getTimerCount()).toBe(1);
    h.toggle();
    expect(vi.getTimerCount(), "closing clears the pending outline timer").toBe(
      0,
    );
    h.toggle();
    expect(vi.getTimerCount()).toBe(1);
    h.view.unmount();
    expect(vi.getTimerCount(), "unmount clears the pending outline timer").toBe(
      0,
    );
  } finally {
    await h.close();
  }
}, 30000);
it("a controlled pending outline stays readable on client replacement without moving focus", async () => {
  const h = await pendingOutline();
  try {
    h.button.focus();
    h.toggle();
    await h.tick();
    h.replace();
    expect(h.status()!.textContent).toBe("Loading");
    expect(within(h.root).getAllByText("Loading")).toEqual([h.status()]);
    expect(document.activeElement).toBe(h.button);
    await h.settle();
    expect(h.status()).toBeNull();
    expect(document.activeElement).toBe(h.button);
  } finally {
    await h.close();
  }
}, 30000);
it("cached outline code reopens and remounts without a loading status", async () => {
  const h = await pendingOutline();
  try {
    h.toggle();
    await h.settle();
    h.toggle();
    h.toggle();
    h.remount();
    await h.tick();
    const root = screen.getByRole("navigation", { name: "Message outline" });
    expect(
      root.querySelector(
        ':scope > div:not([data-outline-filter]) > p[role="status"]',
      ),
    ).toBeNull();
    expect(within(root).getByRole("searchbox")).toBeDefined();
    expect(within(root).queryAllByText("Loading")).toHaveLength(0);
    expect(loading.calls).toBe(1);
  } finally {
    await h.close();
  }
}, 30000);
it("closed and loaded outlines add no status region beyond the chat's own and the filter's", async () => {
  let release!: () => void;
  loading.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await fixture();
  try {
    render(<h.WaypointChat client={h.client} features={[]} />);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const baseRegions = screen
      .getAllByRole("status")
      .filter((node) => !node.closest("[data-outline]"));
    expect(baseRegions).toEqual(
      expect.arrayContaining([
        ...document.querySelectorAll<HTMLElement>(
          '[data-reply-state][role="status"], .wp-composer-status[role="status"], [data-announcements][role="status"]',
        ),
      ]),
    );
    expect(screen.getAllByRole("status")).toEqual(baseRegions);
    fireEvent.click(screen.getByRole("button", { name: "Message outline" }));
    await act(async () => {
      release();
      await vi.dynamicImportSettled();
    });
    expect(new Set(screen.getAllByRole("status"))).toEqual(
      new Set([
        ...baseRegions,
        ...document.querySelectorAll<HTMLElement>(
          '[data-outline-filter] [role="status"]',
        ),
      ]),
    );
    expect(
      document.querySelector('[data-outline] > p[role="status"]'),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Message outline" }));
    expect(screen.getAllByRole("status")).toEqual(baseRegions);
  } finally {
    release();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    h.client.dispose();
  }
}, 30000);
