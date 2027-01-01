import { it, expect, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { WaypointChat } from "../../src/react/index";
import { createWaypointClient } from "../../src/core/client";
import {
  createScriptedTransport,
  createTestPlatform,
} from "../../src/testing/transport";
import { awaitedHost, flush } from "../support/awaited";
import { lazyChunk, type Chunk } from "../../src/react/chunks";

const { requested } = vi.hoisted(() => ({ requested: vi.fn() }));
vi.mock("../../src/react/chunks", async (importOriginal) => {
  const chunks =
    await importOriginal<typeof import("../../src/react/chunks")>();
  return {
    ...chunks,
    lazyChunk<Module>(load: () => Promise<Module>): Chunk<Module> {
      const chunk = chunks.lazyChunk(load);
      const request = chunk.request.bind(chunk);
      vi.spyOn(chunk, "request").mockImplementation((again?: boolean) => {
        requested();
        request(again);
      });
      return chunk;
    },
  };
});

// Every DOM global throws while `render` runs.
function withoutBrowser<T>(render: () => T): T {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  try {
    for (const name of ["window", "document", "navigator"]) {
      descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
          throw new Error(`DOM access: ${name}`);
        },
      });
    }
    return render();
  } finally {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}
it("renders the real fixture client shell without touching browser globals", async () => {
  const fixture = createScriptedTransport();
  const client = createWaypointClient({
    accountId: "fixture-account",
    conversationId: "fixture-conversation",
    platform: createTestPlatform(),
    transport: fixture.transport,
  });
  await client.ready;
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  try {
    for (const name of ["window", "document", "navigator"]) {
      descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
          throw new Error(`DOM access: ${name}`);
        },
      });
    }
    const html = renderToString(<WaypointChat client={client} />);
    for (const part of ["rail", "transcript", "composer"])
      expect(html).toContain(`data-part="${part}"`);
    // A shortcut binding is resolved after mount, never while rendering.
    for (const latest of ["Mod+ArrowDown", "Alt+End", false] as const)
      expect(
        renderToString(<WaypointChat client={client} shortcuts={{ latest }} />),
      ).toContain('data-part="transcript"');
  } finally {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    client.dispose();
  }
});
it("renders a chat with a send in flight without touching browser globals, and with no placeholder", async () => {
  const h = awaitedHost();
  try {
    await h.ready();
    h.holdSends();
    void h.send("Question");
    await flush(20);
    expect(h.snapshot().pending).toHaveLength(1);
    const html = withoutBrowser(() =>
      renderToString(<WaypointChat client={h.client} />),
    );
    expect(html).toContain("Question");
    expect(html).toContain("data-pending-id");
    expect(html).not.toContain("data-reply-placeholder");
    h.releaseSend();
    await flush(20);
  } finally {
    h.client.dispose();
  }
});

it("server rendering Markdown never requests the browser-only Markdown chunk", async () => {
  requested.mockClear();
  const h = awaitedHost({
    messages: [
      {
        id: "markdown-message",
        role: "assistant",
        content: "**Server text**",
        blocks: [],
        createdAt: 0,
      },
    ],
  });
  try {
    await h.ready();
    const html = withoutBrowser(() =>
      renderToString(<WaypointChat client={h.client} />),
    );
    expect(html).toContain('data-message-id="markdown-message"');
    expect(html).toContain("Loading");
    expect(html).not.toContain("<strong>Server text</strong>");
    expect(requested).not.toHaveBeenCalled();
  } finally {
    h.client.dispose();
  }
});

it("records a lazy request synchronously during server rendering", () => {
  const chunk = lazyChunk(() => Promise.resolve({}));
  function RequestDuringRender() {
    chunk.request();
    return null;
  }
  requested.mockClear();
  renderToString(<RequestDuringRender />);
  expect(requested).toHaveBeenCalledTimes(1);
});

it("column renders feedback first without a DOM", async () => {
  const h = awaitedHost();
  try {
    await h.ready();
    h.client.report({ code: "refused", id: "send-42" });
    const html = withoutBrowser(() =>
      renderToString(<WaypointChat client={h.client} layout="column" />),
    );
    expect(html).toContain('data-layout="column"');
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    expect(main).toMatch(
      /data-part="transcript".*data-part="stepUpPrompt".*data-part="quotaStrip".*data-announcement.*role="alert".*<details.*data-part="composer".*data-part="actionBar"/s,
    );
    expect(main.match(/role="alert"/g)).toHaveLength(1);
    expect(main.match(/data-announcements=""/g)).toHaveLength(1);
  } finally {
    h.client.dispose();
  }
});
