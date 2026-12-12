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

const loading = { gate: Promise.resolve(), calls: 0 };
afterEach(() => {
  cleanup();
  vi.doUnmock("../../src/react/transcript-outline");
  vi.resetModules();
  vi.restoreAllMocks();
});
async function fixture() {
  vi.resetModules();
  loading.calls = 0;
  vi.doMock("../../src/react/transcript-outline", async (original) => {
    loading.calls++;
    await loading.gate;
    return original();
  });
  const ui = await import("../../src/react/ui");
  const { createWaypointClient } = await import("../../src/core/client");
  const base = config();
  const client = createWaypointClient({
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
  await client.ready;
  return { ...ui, client };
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
