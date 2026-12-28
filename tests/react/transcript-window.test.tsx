// @vitest-environment jsdom
// A long transcript mounts only the messages in and near view, with
// spacers for the rest, and keeps what the full transcript does: it rests
// pinned at the latest message, Back to latest returns there, the outline
// and a link reach any message, the message holding focus stays mounted,
// and every mounted message says its place among all of them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useContext, useRef, type ReactElement } from "react";
// Chunk loading has its own tests; these cases exercise the real renderer's layout.
import "../../src/react/markdown";
import { useTranscriptPosition } from "../../src/react/transcript";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { WaypointChat } from "../../src/react/index";
import { english } from "../../src/react/i18n";
import { createWaypointClient } from "../../src/core/client";
import type { TransportEvent } from "../../src/core/client";
import type {
  Conversation,
  ConversationPage,
  Message,
} from "../../src/protocol/generated";
import {
  OVERSCAN,
  WINDOW_FROM,
  TranscriptWindowThresholdContext,
  segmentsOf,
  useTranscriptWindow,
  windowRange,
} from "../../src/react/windowing";
import { config } from "../support/client";
import { assistant, awaitedHost, flush, user } from "../support/awaited";
import {
  installGeometry,
  installResizeObserver,
  type Geometry,
} from "../support/transcript-geometry";

const parses = vi.hoisted(() => [] as string[]);
vi.mock("react-markdown", async (original) => {
  const actual = await original<typeof import("react-markdown")>();
  const counted = (options: { children?: string }) => {
    parses.push(options.children ?? "");
    return actual.default(options);
  };
  return { ...actual, default: counted, Markdown: counted };
});

describe("the window's rows", () => {
  const sizes = Array.from({ length: 100 }, () => 100);
  it("pinned, counts back from the last row past the box and its overscan", () => {
    expect(windowRange(sizes, { top: 0, height: 300 }, true, 500)).toEqual([
      92, 99,
    ]);
  });
  it("otherwise, takes the rows within the overscan of the box", () => {
    expect(windowRange(sizes, { top: 5000, height: 300 }, false, 500)).toEqual([
      45, 57,
    ]);
  });
  it("puts one spacer for each run of rows not mounted, kept rows in place", () => {
    expect(segmentsOf([10, 20, 30, 40, 50], [3, 4], [1])).toEqual([
      { kind: "gap", from: 0, to: 0, height: 10 },
      { kind: "rows", from: 1, to: 1 },
      { kind: "gap", from: 2, to: 2, height: 30 },
      { kind: "rows", from: 3, to: 4 },
    ]);
  });
});

type TestClient = ReturnType<typeof createWaypointClient>;
const clients = new Set<TestClient>();
const idle = new Map<number, IdleRequestCallback>();
let geometry: Geometry;
let restoreObserver: () => void;
beforeEach(() => {
  parses.length = 0;
  vi.useFakeTimers({
    toFake: [
      "performance",
      "setTimeout",
      "clearTimeout",
      ...(typeof requestAnimationFrame === "function"
        ? (["requestAnimationFrame", "cancelAnimationFrame"] as const)
        : []),
    ],
  });
  let nextIdle = 0;
  // Hold every idle callback in this file: outline indexing and markdown preload.
  // These layout cases import the renderer up front.
  vi.stubGlobal("requestIdleCallback", (callback: IdleRequestCallback) => {
    idle.set(++nextIdle, callback);
    return nextIdle;
  });
  vi.stubGlobal("cancelIdleCallback", (handle: number) => idle.delete(handle));
  restoreObserver = installResizeObserver();
  geometry = installGeometry({ clientHeight: 300, defaultHeight: 100 });
});
afterEach(() => {
  try {
    cleanup();
    for (const client of clients) client.dispose();
  } finally {
    clients.clear();
    idle.clear();
    vi.clearAllTimers();
    geometry.restore();
    restoreObserver();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    history.replaceState(null, "", location.pathname);
  }
});

it("the window threshold defaults to the production boundary", () => {
  function ThresholdValue(): ReactElement {
    return <output>{useContext(TranscriptWindowThresholdContext)}</output>;
  }
  render(<ThresholdValue />);
  expect(screen.getByRole("status").textContent).toBe(String(WINDOW_FROM));
});

it("the controlled layout follows nested rows, spacers and live changes", () => {
  const host = document.createElement("div");
  host.innerHTML = `<div class="wp-transcript"><section><article data-message-id="a"></article><div data-transcript-gap style="block-size:17px"></div></section><article data-message-id="b"><div><article data-message-id="c"></article></div></article></div>`;
  document.body.append(host);
  geometry.clientHeight = 30;
  geometry.heights.set("a", 40);
  geometry.heights.set("b", 60);
  geometry.heights.set("c", 80);
  const first = host.querySelector<HTMLElement>('[data-message-id="a"]')!;
  const second = host.querySelector<HTMLElement>('[data-message-id="b"]')!;
  const nested = host.querySelector<HTMLElement>('[data-message-id="c"]')!;
  const spacer = host.querySelector<HTMLElement>("[data-transcript-gap]")!;
  try {
    expect(second.getBoundingClientRect().top).toBe(57);
    expect(nested.getBoundingClientRect().top).toBe(117);
    expect(geometry.box().scrollHeight).toBe(197);
    geometry.scrollTo(25);
    expect(second.getBoundingClientRect().top).toBe(32);
    first.remove();
    spacer.style.blockSize = "23px";
    geometry.heights.set("b", 70);
    expect(second.getBoundingClientRect().top).toBe(-2);
    expect(nested.getBoundingClientRect().top).toBe(68);
    expect(geometry.box().scrollHeight).toBe(173);
    second.remove();
    expect(geometry.box().scrollTop).toBe(0);
    expect(geometry.box().scrollHeight).toBe(30);
  } finally {
    host.remove();
  }
});

describe("controlled layout membership", () => {
  it("shares height and position reads across an unchanged layout", () => {
    const count = 100;
    render(
      <div className="wp-transcript">
        {Array.from({ length: count }, (_, index) => (
          <article key={index} data-message-id={String(index)} />
        ))}
      </div>,
    );
    const box = geometry.box();
    const reads = vi.spyOn(geometry.heights, "get");
    try {
      for (let pass = 0; pass < 2; pass++)
        [...box.children].forEach((row, index) => {
          expect(row.getBoundingClientRect().top).toBe(index * 100);
          expect(row.getBoundingClientRect().height).toBe(100);
        });
      expect(reads.mock.calls.length).toBeLessThanOrEqual(count * 2);
    } finally {
      reads.mockRestore();
    }
  });

  function PinnedLayout() {
    const box = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    useTranscriptPosition(box, content, "layout", 2, null);
    return (
      <div className="wp-transcript" ref={box}>
        <div ref={content}>
          <article data-message-id="a" />
          <div data-transcript-gap="" style={{ blockSize: 17 }} />
          <article data-message-id="b" />
        </div>
      </div>
    );
  }

  it("the product reads changed row and spacer heights before mutation delivery", () => {
    geometry.clientHeight = 30;
    render(<PinnedLayout />);
    const box = geometry.box();
    expect(box.scrollTop).toBe(187);
    geometry.heights.set("a", 40);
    geometry.layout();
    expect(box.scrollTop).toBe(127);
    const spacer = box.querySelector<HTMLElement>("[data-transcript-gap]")!;
    spacer.style.blockSize = "23px";
    geometry.layout();
    expect(box.scrollTop).toBe(133);
    expect(box.scrollHeight).toBe(163);
  });

  it("the product reads a changed viewport against cached row heights", () => {
    geometry.clientHeight = 30;
    render(<PinnedLayout />);
    const box = geometry.box();
    expect(box.scrollTop).toBe(187);
    geometry.clientHeight = 50;
    geometry.layout();
    expect(box.clientHeight).toBe(50);
    expect(box.scrollTop).toBe(167);
    geometry.clientHeight = 300;
    geometry.layout();
    expect(box.scrollTop).toBe(0);
    expect(box.scrollHeight).toBe(300);
  });

  it.each([false, true])(
    "reuses unchanged rows, including empty: %s",
    (populated) => {
      render(<div className="wp-transcript">{populated && <article />}</div>);
      const box = geometry.box();
      const query = vi.spyOn(box, "querySelectorAll");
      const walk = vi.spyOn(document, "createTreeWalker");
      try {
        const first = box.scrollHeight;
        expect(box.scrollHeight).toBe(first);
        expect(query.mock.calls.length + walk.mock.calls.length).toBe(1);
      } finally {
        query.mockRestore();
        walk.mockRestore();
      }
    },
  );

  it("reads synchronous insertion, reordering and selector changes", () => {
    render(
      <div className="wp-transcript">
        <article data-message-id="a" />
        <article data-message-id="b" />
      </div>,
    );
    const box = geometry.box();
    const first = box.children[0] as HTMLElement;
    const second = box.children[1] as HTMLElement;
    expect(second.getBoundingClientRect().top).toBe(100);
    box.prepend(second);
    expect(first.getBoundingClientRect().top).toBe(100);
    first.remove();
    const section = document.createElement("section");
    const spacer = document.createElement("div");
    spacer.style.blockSize = "17px";
    section.append(spacer);
    box.prepend(section);
    expect(second.getBoundingClientRect().top).toBeCloseTo(0);
    spacer.setAttribute("data-transcript-gap", "");
    expect(second.getBoundingClientRect().top).toBe(17);
    spacer.removeAttribute("data-transcript-gap");
    expect(second.getBoundingClientRect().top).toBeCloseTo(0);
    section.setAttribute("title", "irrelevant");
    section.append(document.createTextNode("not a row"));
    expect(second.getBoundingClientRect().top).toBeCloseTo(0);
  });

  it("refreshes after mutation delivery and then reuses the new rows", async () => {
    render(<div className="wp-transcript" />);
    const box = geometry.box();
    geometry.clientHeight = 10;
    const query = vi.spyOn(box, "querySelectorAll");
    const walk = vi.spyOn(document, "createTreeWalker");
    try {
      expect(box.scrollHeight).toBe(10);
      box.append(document.createElement("article"));
      await Promise.resolve();
      expect(box.scrollHeight).toBe(100);
      expect(box.scrollHeight).toBe(100);
      expect(query.mock.calls.length + walk.mock.calls.length).toBe(2);
      box.append(document.createElement("article"));
      expect(box.scrollHeight).toBe(200);
      await Promise.resolve();
      expect(box.scrollHeight).toBe(200);
    } finally {
      query.mockRestore();
      walk.mockRestore();
    }
  });

  it("keeps detached, reinserted and replacement boxes independent", () => {
    const { container } = render(
      <section>
        <div className="wp-transcript">
          <article />
          <article />
        </div>
        <div className="wp-transcript">
          <article />
        </div>
      </section>,
    );
    geometry.clientHeight = 10;
    const host = container.firstElementChild!;
    const first = host.children[0] as HTMLElement;
    const second = host.children[1] as HTMLElement;
    expect(first.scrollHeight).toBe(200);
    expect(second.scrollHeight).toBe(100);
    first.remove();
    first.append(document.createElement("article"));
    expect(first.scrollHeight).toBe(300);
    expect(second.scrollHeight).toBe(100);
    host.prepend(first);
    const replacement = document.createElement("div");
    replacement.className = first.className;
    replacement.append(document.createElement("article"));
    first.replaceWith(replacement);
    expect(replacement.scrollHeight).toBe(100);
    expect(first.scrollHeight).toBe(300);
  });

  it("reads current heights, keys and bounds without DOM membership changes", () => {
    render(
      <div className="wp-transcript">
        <article data-message-id="a" />
        <article data-message-id="b" />
      </div>,
    );
    const box = geometry.box();
    const first = box.children[0] as HTMLElement;
    const second = box.children[1] as HTMLElement;
    geometry.clientHeight = 10;
    expect(box.scrollHeight).toBe(200);
    geometry.heights.set("a", 40);
    expect(second.getBoundingClientRect().top).toBe(40);
    geometry.heights.delete("a");
    expect(second.getBoundingClientRect().top).toBe(100);
    geometry.heights.set("b", 30);
    geometry.heights.clear();
    expect(box.scrollHeight).toBe(200);
    geometry.heights.set("renamed", 20);
    first.setAttribute("data-message-id", "renamed");
    expect(second.getBoundingClientRect().top).toBe(20);
    geometry.scrollTo(100);
    geometry.clientHeight = 115;
    expect(box.scrollTop).toBe(5);
    expect(second.getBoundingClientRect().top).toBe(15);
  });

  it("does not resume observing or overwrite a newer installation after restore", async () => {
    render(
      <div className="wp-transcript">
        <article />
      </div>,
    );
    const box = geometry.box();
    geometry.clientHeight = 10;
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    let replacement: Geometry | undefined;
    try {
      expect(box.scrollHeight).toBe(100);
      box.append(document.createElement("article"));
      geometry.restore();
      await Promise.resolve();
      const calls = observe.mock.calls.length;
      expect(geometry.end()).toBe(190);
      expect(observe.mock.calls.length).toBe(calls);
      replacement = installGeometry({ clientHeight: 25 });
      geometry.restore();
      expect(box.clientHeight).toBe(25);
    } finally {
      replacement?.restore();
      observe.mockRestore();
    }
  });
});

const NAVIGATION_THRESHOLD = 24;
const many = (count: number) =>
  Array.from(
    { length: count },
    (_, index) =>
      ({
        id: `m${index + 1}`,
        role: index % 2 ? "assistant" : "user",
        content: `Message ${index + 1}`,
        blocks: [],
        createdAt: index,
        status: "completed",
      }) as Message,
  );
const deliverScrollTask = () =>
  act(() => {
    vi.advanceTimersByTime(0);
  });
const readWindowFrame = () =>
  act(() => {
    vi.advanceTimersToNextFrame();
  });
const measureLayout = () => act(() => geometry.layout());
const mounted = () =>
  [...document.querySelectorAll("article[data-message-id]")].map((row) =>
    row.getAttribute("data-message-id"),
  );

async function renderChat(
  client: TestClient,
  threshold?: number,
): Promise<void> {
  clients.add(client);
  await client.ready;
  const view: ReactElement = <WaypointChat client={client} />;
  render(
    threshold === undefined ? (
      view
    ) : (
      <TranscriptWindowThresholdContext.Provider value={threshold}>
        {view}
      </TranscriptWindowThresholdContext.Provider>
    ),
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

async function chat(count: number, threshold?: number): Promise<TestClient> {
  const base = config();
  const client = createWaypointClient({
    ...base,
    conversationId: "a",
    transport: {
      ...base.transport,
      read: async (id) =>
        ({
          protocol: "1.0",
          id,
          title: id,
          messages: many(count),
        }) as Conversation,
    },
  });
  await renderChat(client, threshold);
  expect(mounted()).toContain(`m${count}`);
  expect(document.querySelector(".wp-markdown")).not.toBeNull();
  deliverScrollTask();
  readWindowFrame();
  measureLayout();
  deliverScrollTask();
  readWindowFrame();
  return client;
}

it("a scroll changes the window only after its task and frame are delivered", async () => {
  const client = await chat(1000);
  const before = mounted();
  geometry.user("wheel", -50_000);
  expect(mounted()).toEqual(before);
  deliverScrollTask();
  expect(mounted()).toEqual(before);
  readWindowFrame();
  expect(mounted()).toContain("m498");
  expect(mounted()).not.toContain("m1000");
  client.dispose();
});

it("below the threshold, every message is mounted, with no spacer", async () => {
  const client = await chat(WINDOW_FROM - 1);
  expect(mounted()).toHaveLength(WINDOW_FROM - 1);
  expect(document.querySelector("[data-transcript-gap]")).toBeNull();
  client.dispose();
}, 120_000);

it("a long transcript mounts the latest messages, pinned at the end, and spaces the rest", async () => {
  const client = await chat(1000);
  const shown = mounted();
  expect(shown.length).toBeLessThan(40);
  expect(shown.at(-1)).toBe("m1000");
  expect(shown).not.toContain("m1");
  // The spacer stands for the rest at their measured heights.
  expect(geometry.box().scrollHeight).toBe(100 * 1000);
  expect(geometry.end()).toBe(0);
  const last = document.querySelector('[data-message-id="m1000"]')!;
  expect(last.getAttribute("aria-posinset")).toBe("1000");
  expect(last.getAttribute("aria-setsize")).toBe("1000");
  expect(screen.queryByText(english["chat.latest"])).toBeNull();
  client.dispose();
});

it("scrolled up, the window follows; Back to latest returns to the end, pinned", async () => {
  const client = await chat(1000);
  geometry.user("wheel", -50_000);
  const top = 100 * 1000 - 300 - 50_000;
  deliverScrollTask();
  readWindowFrame();
  expect(mounted()).toContain(`m${Math.floor(top / 100) + 1}`);
  const middle = mounted();
  expect(middle).not.toContain("m1000");
  expect(middle.length).toBeLessThan(40);
  expect(middle).toContain(`m${Math.floor(top / 100) + 1}`);
  act(() => {
    screen.getByText(english["chat.latest"]).click();
  });
  deliverScrollTask();
  readWindowFrame();
  measureLayout();
  deliverScrollTask();
  readWindowFrame();
  expect(mounted().at(-1)).toBe("m1000");
  expect(geometry.end()).toBe(0);
  expect(screen.queryByText(english["chat.latest"])).toBeNull();
  client.dispose();
});

it("the outline reaches a message the window has not mounted, and focuses it", async () => {
  const client = await chat(NAVIGATION_THRESHOLD, NAVIGATION_THRESHOLD);
  expect(document.querySelector('[data-message-id="m3"]')).toBeNull();
  expect(document.querySelector("[data-transcript-gap]")).not.toBeNull();
  act(() => {
    screen.getByRole("button", { name: english["chat.outline"] }).click();
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const link = document.querySelector<HTMLElement>('[data-outline-link="m3"]')!;
  // A pointer press on a link focuses it in Chromium and Firefox.
  link.focus();
  act(() => {
    link.click();
  });
  deliverScrollTask();
  readWindowFrame();
  await act(async () => {
    await Promise.resolve();
  });
  const target = document.querySelector('[data-message-id="m3"]');
  expect(target).not.toBeNull();
  expect(document.activeElement).toBe(target);
  expect(geometry.top()).toBe(200);
  client.dispose();
});

it("the message holding focus stays mounted while the box scrolls away", async () => {
  const client = await chat(1000);
  const focused = document.querySelector<HTMLElement>(
    '[data-message-id="m999"]',
  )!;
  act(() => {
    focused.focus();
  });
  deliverScrollTask();
  readWindowFrame();
  expect(document.activeElement).toBe(focused);
  expect(OVERSCAN).toBeGreaterThan(0);
  client.dispose();
});

it("a link to a message's anchor mounts it and shows it", async () => {
  const client = await chat(NAVIGATION_THRESHOLD, NAVIGATION_THRESHOLD);
  expect(document.querySelector('[data-message-id="m5"]')).toBeNull();
  expect(document.querySelector("[data-transcript-gap]")).not.toBeNull();
  // The anchor the outline links m5 by.
  act(() => {
    screen.getByRole("button", { name: english["chat.outline"] }).click();
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const href = document
    .querySelector('[data-outline-link="m5"]')!
    .getAttribute("href")!;
  await act(async () => {
    location.hash = href;
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  deliverScrollTask();
  readWindowFrame();
  expect(mounted()).toContain("m5");
  expect(geometry.top()).toBe(400);
  client.dispose();
});

describe("the address fragment", () => {
  const COUNT = NAVIGATION_THRESHOLD;
  const events = ["initial", "hashchange"] as const;
  type Event = (typeof events)[number];
  const spelled = (text: string) =>
    [...text].map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`);

  let errors: unknown[];
  const record = (event: ErrorEvent) => {
    errors.push(event.error ?? event.message);
    event.preventDefault();
  };
  beforeEach(() => {
    errors = [];
    window.addEventListener("error", record);
  });
  afterEach(() => window.removeEventListener("error", record));

  interface Chats {
    containers: HTMLElement[];
    clients: TestClient[];
    window: (on: boolean) => Promise<void>;
  }
  // Chats side by side with the same message ids. Windowing starts only
  // when asked, so a fragment can be in place before a transcript's first
  // windowed pass without remounting the page instance that owns it.
  async function chats(
    number: number,
    windowed: boolean,
    readPage?: (id: string) => Promise<ConversationPage>,
  ): Promise<Chats> {
    const base = config();
    const made = Array.from({ length: number }, () =>
      createWaypointClient({
        ...base,
        conversationId: "a",
        transport: {
          ...base.transport,
          ...(readPage && { readPage }),
          read: async (id) =>
            ({
              protocol: "1.0",
              id,
              title: id,
              messages: many(COUNT),
            }) as Conversation,
        },
      }),
    );
    for (const client of made) {
      clients.add(client);
      await client.ready;
    }
    const view = (on: boolean) => (
      <TranscriptWindowThresholdContext.Provider value={on ? COUNT : COUNT + 1}>
        {made.map((client, index) => (
          <section key={index} data-chat={index}>
            <WaypointChat client={client} />
          </section>
        ))}
      </TranscriptWindowThresholdContext.Provider>
    );
    const rendered = render(view(windowed));
    const settle = async () => {
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      deliverScrollTask();
      readWindowFrame();
      measureLayout();
      deliverScrollTask();
      readWindowFrame();
    };
    await settle();
    return {
      clients: made,
      containers: [
        ...rendered.container.querySelectorAll<HTMLElement>("[data-chat]"),
      ],
      window: async (on) => {
        rendered.rerender(view(on));
        await settle();
      },
    };
  }
  const mountedIn = (container: HTMLElement) =>
    [...container.querySelectorAll("article[data-message-id]")].map((row) =>
      row.getAttribute("data-message-id"),
    );
  const anchorOf = (container: HTMLElement, id: string) => {
    const open = container.querySelector<HTMLElement>("button[aria-controls]")!;
    if (open.getAttribute("aria-expanded") !== "true") act(() => open.click());
    return container
      .querySelector(`[data-outline-link="${id}"]`)!
      .getAttribute("href")!;
  };
  const flushScroll = () => {
    deliverScrollTask();
    readWindowFrame();
    deliverScrollTask();
    readWindowFrame();
  };
  // Puts the fragment in the address, then delivers it the way the event
  // names: before the transcript's first windowed pass, or as a change.
  async function deliver(target: Chats, fragment: string, event: Event) {
    if (event === "initial") {
      history.replaceState(null, "", fragment);
      await target.window(true);
    } else {
      await target.window(true);
      act(() => {
        history.replaceState(null, "", fragment);
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      flushScroll();
    }
  }
  const prepare = (event: Event, number = 1) =>
    chats(number, event === "hashchange");
  const fragments = (list: string[]) =>
    events.flatMap((event) =>
      list.map((fragment) => [event, fragment] as const),
    );

  it.each(events)(
    "a message's fragment reveals a loaded unmounted message (%s)",
    async (event) => {
      const target = await prepare(event);
      const [container] = target.containers;
      const href = anchorOf(container!, "m5");
      expect(mountedIn(container!).includes("m5")).toBe(event === "initial");
      await deliver(target, href, event);
      expect(mountedIn(container!)).toContain("m5");
      expect(location.hash).toBe(href);
      expect(errors).toEqual([]);
    },
  );

  it.each(events)(
    "the percent-encoded spelling of a message's fragment reveals it (%s)",
    async (event) => {
      const target = await prepare(event);
      const [container] = target.containers;
      const href = anchorOf(container!, "m5");
      await deliver(target, `#${spelled(href.slice(1)).join("")}`, event);
      expect(mountedIn(container!)).toContain("m5");
      expect(errors).toEqual([]);
    },
  );

  it.each(events)(
    "a fragment for a message that is not loaded does not load history (%s)",
    async (event) => {
      // The outline knows an earlier message whose body is not loaded.
      const messages = many(COUNT);
      const readPage = vi.fn(async (id: string): Promise<ConversationPage> => ({
        conversation: { protocol: "1.0", id, title: id, messages },
        snapshotId: "snapshot",
        outline: [
          { id: "earlier", role: "user", text: "Earlier", revision: "1" },
          ...messages.map((message) => ({
            id: message.id,
            role: message.role,
            text: message.content,
            revision: "1",
          })),
        ],
        olderCursor: "older",
        heldClientMessageIds: [],
      }));
      const target = await chats(1, event === "hashchange", readPage);
      const [container] = target.containers;
      const load = vi.spyOn(target.clients[0]!, "loadMessage");
      const href = anchorOf(container!, "earlier");
      const focused = document.activeElement;
      await deliver(target, href, event);
      expect(load).not.toHaveBeenCalled();
      expect(readPage).toHaveBeenCalledOnce();
      expect(mountedIn(container!)).not.toContain("earlier");
      expect(location.hash).toBe(href);
      expect(document.activeElement).toBe(focused);
      expect(errors).toEqual([]);
    },
  );

  it.each(events)(
    "a fragment stays within the chat that owns it (%s)",
    async (event) => {
      const target = await prepare(event, 2);
      const [first, second] = target.containers;
      const href = anchorOf(second!, "m5");
      expect(anchorOf(first!, "m5")).not.toBe(href);
      await deliver(target, href, event);
      expect(mountedIn(second!)).toContain("m5");
      expect(mountedIn(first!)).not.toContain("m5");
      expect(errors).toEqual([]);
    },
  );

  it.each(fragments(["", "#"]))(
    "an empty fragment changes nothing (%s, %j)",
    async (event, fragment) => {
      const target = await prepare(event);
      const [container] = target.containers;
      const load = vi.spyOn(target.clients[0]!, "loadMessage");
      const focused = document.activeElement;
      await deliver(target, `${location.pathname}${fragment}`, event);
      expect(mountedIn(container!)).not.toContain("m5");
      expect(load).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(focused);
      expect(errors).toEqual([]);
    },
  );

  it.each(events)(
    "text that is no message's fragment is ignored once decoded (%s)",
    async (event) => {
      const target = await prepare(event);
      const [container] = target.containers;
      await deliver(target, "#%E4%BD%A0%E5%A5%BD", event);
      expect(mountedIn(container!)).not.toContain("m5");
      expect(errors).toEqual([]);
    },
  );

  // "{anchor}" stands for the real fragment of a message of this chat.
  it.each(fragments(["#%E0", "#%", "{anchor}%E0", "#%77%70-%E0"]))(
    "a fragment that cannot be decoded is ignored and the chat still works (%s, %s)",
    async (event, fragment) => {
      const target = await prepare(event);
      const [container] = target.containers;
      const href = anchorOf(container!, "m5");
      await deliver(target, fragment.replace("{anchor}", href), event);
      expect(mountedIn(container!)).not.toContain("m5");
      const composer = container!.querySelector("textarea")!;
      act(() => {
        fireEvent.change(composer, { target: { value: "still typing" } });
      });
      expect(composer.value).toBe("still typing");
      expect(mountedIn(container!)).toContain("m24");
      expect(errors).toEqual([]);
      act(() => {
        history.replaceState(null, "", href);
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      flushScroll();
      expect(mountedIn(container!)).toContain("m5");
      expect(errors).toEqual([]);
    },
  );

  it("a malformed fragment in place before the first render leaves the chat usable", async () => {
    history.replaceState(null, "", "#%E0");
    const target = await chats(1, true);
    const [container] = target.containers;
    expect(mountedIn(container!)).toContain("m24");
    const composer = container!.querySelector("textarea")!;
    act(() => {
      fireEvent.change(composer, { target: { value: "hello" } });
    });
    expect(composer.value).toBe("hello");
    expect(errors).toEqual([]);
  });

  it("a malformed fragment leaves a transcript that is not windowed usable", async () => {
    history.replaceState(null, "", "#%E0");
    const target = await chats(1, false);
    const [container] = target.containers;
    expect(mountedIn(container!)).toHaveLength(COUNT);
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(mountedIn(container!)).toHaveLength(COUNT);
    expect(errors).toEqual([]);
  });
});

it("a message mounted again keeps its parse", async () => {
  const client = await chat(1000);
  const parsed = () => parses.filter((text) => text === "Message 1000").length;
  expect(parsed()).toBe(1);
  geometry.user("wheel", -60_000);
  deliverScrollTask();
  readWindowFrame();
  expect(mounted()).not.toContain("m1000");
  expect(mounted()).toContain("m398");
  act(() => {
    screen.getByText(english["chat.latest"]).click();
  });
  deliverScrollTask();
  readWindowFrame();
  expect(mounted()).toContain("m1000");
  expect(parsed()).toBe(1);
  client.dispose();
});

it("a message that crosses the threshold while scrolled up keeps the message read in place", async () => {
  // Short rows first, then long ones, so the first rows' heights say
  // nothing about where the message read is.
  for (let index = 1; index < WINDOW_FROM; index++)
    geometry.heights.set(`m${index}`, index <= 20 ? 80 : 480);
  const base = config();
  let listener: ((event: TransportEvent) => void) | undefined;
  const client = createWaypointClient({
    ...base,
    conversationId: "a",
    transport: {
      ...base.transport,
      read: async (id) =>
        ({
          protocol: "1.0",
          id,
          title: id,
          messages: many(WINDOW_FROM - 1),
        }) as Conversation,
      subscribe: (_id: string, on: (event: TransportEvent) => void) => {
        listener = on;
        on({ type: "status", status: "open" } as TransportEvent);
        return () => {};
      },
    },
  });
  await renderChat(client);
  expect(mounted()).toContain(`m${WINDOW_FROM - 1}`);
  deliverScrollTask();
  readWindowFrame();
  measureLayout();
  deliverScrollTask();
  readWindowFrame();
  expect(document.querySelector("[data-transcript-gap]")).toBeNull();
  // The reader scrolls up to message 60, with 10 px of it above the box.
  const read = () =>
    document.querySelector('[data-message-id="m60"]')?.getBoundingClientRect()
      .top;
  geometry.user("wheel", read()! + 10);
  deliverScrollTask();
  readWindowFrame();
  const before = read();
  expect(before).toBe(-10);
  act(() => {
    listener!({
      type: "frame",
      frame: {
        protocol: "1.0",
        sequence: 1,
        type: "message.start",
        messageId: "s1",
        role: "assistant",
      },
    } as TransportEvent);
  });
  deliverScrollTask();
  readWindowFrame();
  measureLayout();
  deliverScrollTask();
  readWindowFrame();
  // Windowed now, with the message read where it was.
  expect(document.querySelector("[data-transcript-gap]")).not.toBeNull();
  expect(read()).toBe(before);
  client.dispose();
}, 120_000);

// WAI-ARIA 1.2, "feed" (https://www.w3.org/TR/wai-aria-1.2/#feed), with
// the keys of the Authoring Practices' feed pattern
// (https://www.w3.org/WAI/ARIA/apg/patterns/feed/).
const key = (target: Element, init: KeyboardEventInit) =>
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, ...init }),
    );
  });

it("the messages are a feed of focusable articles, each with its place", async () => {
  const client = await chat(3);
  const feed = document.querySelector('[role="feed"]')!;
  const articles = [...feed.querySelectorAll("article[data-message-id]")];
  expect(articles).toHaveLength(3);
  articles.forEach((article, index) => {
    expect(article.getAttribute("tabindex")).toBe("-1");
    expect(article.getAttribute("aria-posinset")).toBe(String(index + 1));
    expect(article.getAttribute("aria-setsize")).toBe("3");
  });
  expect(feed.hasAttribute("aria-busy")).toBe(false);
  client.dispose();
});

it("Page Up moves to the previous message, mounting it first", async () => {
  const client = await chat(1000);
  const first = mounted()[0]!;
  const at = Number(first.slice(1));
  const article = document.querySelector<HTMLElement>(
    `[data-message-id="${first}"]`,
  )!;
  article.focus();
  key(article, { key: "PageUp" });
  deliverScrollTask();
  readWindowFrame();
  await act(async () => {
    await Promise.resolve();
  });
  const previous = `m${at - 1}`;
  expect(document.activeElement?.getAttribute("data-message-id")).toBe(
    previous,
  );
  key(document.activeElement!, { key: "PageDown" });
  deliverScrollTask();
  readWindowFrame();
  await act(async () => {
    await Promise.resolve();
  });
  expect(document.activeElement?.getAttribute("data-message-id")).toBe(first);
  client.dispose();
});

it("Control+Home and Control+End leave the feed", async () => {
  const client = await chat(3);
  const article = document.querySelector<HTMLElement>(
    '[data-message-id="m2"]',
  )!;
  article.focus();
  key(article, { key: "Home", ctrlKey: true });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: english["chat.outline"] }),
  );
  article.focus();
  key(article, { key: "End", ctrlKey: true });
  const feed = document.querySelector('[role="feed"]')!;
  expect(document.activeElement).not.toBe(article);
  expect(feed.contains(document.activeElement)).toBe(false);
  expect(
    feed.compareDocumentPosition(document.activeElement!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  client.dispose();
});

it("Page Down and Page Up reach a message still being sent", async () => {
  const base = config();
  let started!: () => void;
  const sending = new Promise<void>((resolve) => {
    started = resolve;
  });
  const client = createWaypointClient({
    ...base,
    conversationId: "a",
    transport: {
      ...base.transport,
      read: async (id) =>
        ({ protocol: "1.0", id, title: id, messages: many(2) }) as Conversation,
      // A send that never ends keeps its message pending.
      send: () => {
        started();
        return new Promise(() => {});
      },
    },
  });
  await renderChat(client);
  expect(mounted()).toContain("m2");
  await act(async () => {
    await client.setDraft("First");
    void client.send();
    await sending;
  });
  const pending = [
    ...document.querySelectorAll<HTMLElement>('article[data-role="pending"]'),
  ];
  expect(pending).toHaveLength(1);
  const last = document.querySelector<HTMLElement>('[data-message-id="m2"]')!;
  last.focus();
  key(last, { key: "PageDown" });
  expect(document.activeElement).toBe(pending[0]);
  // Nothing follows the last one.
  key(pending[0]!, { key: "PageDown" });
  expect(document.activeElement).toBe(pending[0]);
  key(pending[0]!, { key: "PageUp" });
  deliverScrollTask();
  readWindowFrame();
  expect(document.activeElement).toBe(last);
  client.dispose();
});

it("a field inside a message keeps its own Page Down", async () => {
  const client = await chat(3);
  const article = document.querySelector<HTMLElement>(
    '[data-message-id="m2"]',
  )!;
  const field = document.createElement("textarea");
  article.append(field);
  field.focus();
  key(field, { key: "PageDown" });
  expect(document.activeElement).toBe(field);
  field.remove();
  client.dispose();
});

it("scrolled up while waiting: the Sent message and the pending item stay mounted; a Sent message whose copy never comes does not keep later rows mounted; a reply outside the window unmounts unless it holds focus", async () => {
  // A host with client-message-ids that never stores a send by itself.
  const h = awaitedHost({ store: false, messages: many(1000) });
  await renderChat(h.client);
  deliverScrollTask();
  readWindowFrame();
  measureLayout();
  deliverScrollTask();
  readWindowFrame();
  const settle = (run: () => unknown) =>
    act(async () => {
      await run();
      await flush(20);
    });
  const sentId = (index: number) =>
    (
      h.log.sends.filter((reply) => reply.kind === "message")[index] as {
        clientMessageId: string;
      }
    ).clientMessageId;
  await settle(() => h.send("Question"));
  geometry.user("wheel", -50_000);
  deliverScrollTask();
  readWindowFrame();
  expect(mounted()).not.toContain("m1000");
  expect(document.querySelector('[data-pending-status="sent"]')).not.toBeNull();
  expect(document.querySelector("article[data-reply-placeholder]")).not.toBe(
    null,
  );
  // The reply is the pending item at the end, mounted while it is there.
  await settle(() =>
    h.frame({ type: "message.start", messageId: "a1", role: "assistant" }),
  );
  expect(mounted()).toContain("a1");
  // The read that holds the copy and the reply moves them out of the window.
  h.push(
    user("m-copy", "Question", sentId(0), 1000),
    assistant("a1", "Answer", "completed", 1001),
  );
  await settle(() => h.client.refresh());
  deliverScrollTask();
  readWindowFrame();
  expect(mounted()).not.toContain("a1");
  expect(mounted()).not.toContain("m1000");
  // A reply that holds focus stays mounted when it moves.
  await settle(() => h.send("Again"));
  await settle(() =>
    h.frame({ type: "message.start", messageId: "a2", role: "assistant" }),
  );
  const reply = document.querySelector<HTMLElement>('[data-message-id="a2"]')!;
  act(() => reply.focus());
  h.push(
    user("m-copy-2", "Again", sentId(1), 1002),
    assistant("a2", "Answer again", "completed", 1003),
  );
  await settle(() => h.client.refresh());
  deliverScrollTask();
  readWindowFrame();
  expect(document.querySelector('[data-message-id="a2"]')).toBe(reply);
  expect(document.activeElement).toBe(reply);
});

it("focus on a Sent message whose stored copy a read places outside the window mounts that copy and moves to it", async () => {
  const h = awaitedHost({ store: false, messages: many(1000) });
  await renderChat(h.client);
  deliverScrollTask();
  readWindowFrame();
  measureLayout();
  deliverScrollTask();
  readWindowFrame();
  const settle = (run: () => unknown) =>
    act(async () => {
      await run();
      await flush(20);
    });
  await settle(() => h.send("Question"));
  const sent = document.querySelector<HTMLElement>(
    'article[data-pending-id]:has([data-pending-status="sent"])',
  )!;
  act(() => sent.focus());
  geometry.user("wheel", -50_000);
  deliverScrollTask();
  readWindowFrame();
  expect(mounted()).not.toContain("m1000");
  const id = (
    h.log.sends.find((reply) => reply.kind === "message") as {
      clientMessageId: string;
    }
  ).clientMessageId;
  h.push(user("m-copy", "Question", id, 1000));
  await settle(() => h.client.refresh());
  deliverScrollTask();
  readWindowFrame();
  const copy = document.querySelector('[data-message-id="m-copy"]');
  expect(copy).not.toBeNull();
  expect(document.activeElement).toBe(copy);
});

function replacementWindow() {
  const box = document.createElement("div");
  const content = document.createElement("div");
  box.append(content);
  document.body.append(box);
  Object.defineProperty(box, "clientHeight", { value: 300 });
  const row = (id: string, height: number) => {
    const element = document.createElement("article");
    element.dataset.messageId = id;
    element.tabIndex = 0;
    element.getBoundingClientRect = () => ({
      top: 0,
      height,
      bottom: height,
      left: 0,
      right: 100,
      width: 100,
      x: 0,
      y: 0,
      toJSON() {},
    });
    return element;
  };
  content.append(row("m4999", 1000));
  const ids = Array.from({ length: 5000 }, (_, index) => `m${index}`);
  const boxRef = { current: box },
    contentRef = { current: content };
  const hook = renderHook(
    ({ scope }) =>
      useTranscriptWindow(boxRef, contentRef, ids, false, undefined, scope),
    {
      initialProps: { scope: "earlier" },
      wrapper: ({ children }) => (
        <TranscriptWindowThresholdContext.Provider value={1}>
          {children}
        </TranscriptWindowThresholdContext.Provider>
      ),
    },
  );
  return {
    box,
    content,
    row,
    hook,
    close() {
      hook.unmount();
      box.remove();
    },
  };
}
it("a replacement scope discards old measured heights even when message ids match", async () => {
  const h = replacementWindow();
  try {
    h.content.replaceChildren(h.row("m0", 10));
    await act(async () => {
      h.hook.rerender({ scope: "current" });
      await Promise.resolve();
    });
    const gaps = h.hook.result.current.segments.filter(
      (segment) => segment.kind === "gap",
    );
    expect(Math.max(...gaps.map((gap) => gap.height))).toBeLessThanOrEqual(
      50_000,
    );
  } finally {
    h.close();
  }
});
it("a replacement scope does not retain the row focused under the old owner", () => {
  const h = replacementWindow();
  try {
    act(() =>
      h.content.firstElementChild!.dispatchEvent(
        new FocusEvent("focusin", { bubbles: true }),
      ),
    );
    h.content.replaceChildren(h.row("m0", 10));
    act(() => h.hook.rerender({ scope: "current" }));
    expect(
      h.hook.result.current.segments.some(
        (segment) =>
          segment.kind === "rows" && segment.from <= 4999 && segment.to >= 4999,
      ),
    ).toBe(false);
  } finally {
    h.close();
  }
});
it("a replacement scope retires an old pending reveal without calling its completion", () => {
  const h = replacementWindow();
  const completed = vi.fn();
  try {
    act(() => h.hook.result.current.reveal("m25", completed));
    expect(h.hook.result.current.busy).toBe(true);
    act(() => h.hook.rerender({ scope: "current" }));
    h.content.replaceChildren(h.row("m25", 10));
    act(() => h.hook.rerender({ scope: "current" }));
    expect(completed).not.toHaveBeenCalled();
    expect(h.hook.result.current.busy).toBe(false);
  } finally {
    h.close();
  }
});
