// @vitest-environment jsdom
import * as React from "react";
import {
  StrictMode,
  Suspense,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  act,
  cleanup,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { config } from "../support/client";
import { presentationRecord } from "../support/plan-presentation";
import type { WaypointClient } from "../../src/core/client";
import type { WaypointChatProps } from "../../src/react/ui";

function pendingCode(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

const loadingStatus = "[data-loading-status]";
const modules = [
  "flows-panel",
  "blocks",
  "confirmation-view",
  "recovery-panel",
  "markdown",
  "transcript-outline",
] as const;
type Module = (typeof modules)[number];
const clients: WaypointClient[] = [];
const releases: (() => void)[] = [];
const roots: Root[] = [];
const pendingTimers = new Map<
  ReturnType<typeof setTimeout>,
  { delay: number; origin: string }
>();
let antDesignSkin: typeof import("../../src/skin-antd").antdSkin;
beforeAll(async () => {
  const previous = Object.getOwnPropertyDescriptor(
    globalThis,
    "ResizeObserver",
  );
  // The polyfill's timers outlive a test and enter the next test's fake clock.
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  });
  try {
    antDesignSkin = (await import("../../src/skin-antd")).antdSkin;
  } finally {
    if (previous) Object.defineProperty(globalThis, "ResizeObserver", previous);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  }
}, 60000);
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach((root) => root.unmount());
    cleanup();
    releases.splice(0).forEach((release) => release());
    await Promise.resolve();
    await vi.dynamicImportSettled();
  });
  clients.splice(0).forEach((client) => client.dispose());
  for (const module of modules) vi.doUnmock(`../../src/react/${module}`);
  vi.restoreAllMocks();
  vi.useRealTimers();
  pendingTimers.clear();
  vi.unstubAllGlobals();
});

async function page(
  held: readonly Module[] = ["flows-panel"],
  skin = "neutral",
) {
  vi.resetModules();
  const gates = new Map<
    Module,
    { finish(): void; fail(): void; retry(): void }
  >();
  for (const module of held) {
    let gate = pendingCode();
    let failed = false;
    releases.push(() => gate.resolve());
    gates.set(module, {
      finish: () => gate.resolve(),
      fail: () => {
        failed = true;
        gate.resolve();
      },
      retry: () => {
        failed = false;
        gate = pendingCode();
      },
    });
    vi.doMock(`../../src/react/${module}`, async (original) => {
      await gate.promise;
      if (failed) throw new Error("Code download failed");
      return original();
    });
  }
  const ui = await import("../../src/react/ui");
  const { createWaypointClient } = await import("../../src/core/client");
  const skinProps =
    skin === "antd"
      ? {
          ...antDesignSkin,
          theme: (await import("../../src/tokens")).lightTheme,
        }
      : {};
  const make = async (plan = false, message = false) => {
    const base = config();
    const client = createWaypointClient({
      ...base,
      transport: {
        ...base.transport,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: "Chat",
          messages: message
            ? [
                {
                  id: "message",
                  role: "assistant",
                  content: "A **message**",
                  blocks: [
                    {
                      type: "table",
                      id: "message-block",
                      fallback: "Block fallback",
                      body: { columns: ["Name"], rows: [["Table content"]] },
                    },
                  ],
                  createdAt: 1,
                },
              ]
            : [],
        }),
      },
    });
    clients.push(client);
    await client.ready;
    if (plan) client.setPlan(presentationRecord());
    return client;
  };
  const first = await make();
  const Chat = (props: WaypointChatProps) => (
    <ui.WaypointChat {...skinProps} client={first} {...props} />
  );
  const finish = async (module: Module = "flows-panel", fail = false) => {
    await act(async () => {
      const gate = gates.get(module)!;
      if (fail) gate.fail();
      else gate.finish();
      await vi.dynamicImportSettled();
    });
  };
  return { ...ui, Chat, first, make, gates, finish };
}
async function clock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const schedule = globalThis.setTimeout;
  const cancel = globalThis.clearTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(
    (callback, delay, ...args) => {
      const origin =
        new Error().stack?.split("\n").slice(2, 10).join("\n") ??
        "origin unavailable";
      const timer = schedule(
        (...values: unknown[]) => {
          pendingTimers.delete(timer);
          Reflect.apply(callback, globalThis, values);
        },
        delay,
        ...args,
      );
      pendingTimers.set(timer, { delay: delay ?? 0, origin });
      return timer;
    },
  );
  vi.spyOn(globalThis, "clearTimeout").mockImplementation((timer) => {
    pendingTimers.delete(timer as ReturnType<typeof setTimeout>);
    cancel(timer);
  });
  await act(async () => {
    await Promise.resolve();
  });
}
function expectNoTimers(reason: string): void {
  const count = vi.getTimerCount();
  const records = [...pendingTimers.values()];
  const details = records
    .map(({ delay, origin }) => `${delay} ms\n${origin}`)
    .join("\n");
  const message = `${reason}\nPending fake timers: ${count}; recorded: ${records.length}; unrecorded: ${Math.max(0, count - records.length)}\n${details || "No recorded origins"}`;
  expect(count, message).toBe(0);
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function status(box: ParentNode = document) {
  const node = box.querySelector<HTMLElement>(loadingStatus);
  expect(
    node,
    "each mounted chat has its existing loading status",
  ).not.toBeNull();
  return node!;
}
function watch(node: HTMLElement) {
  const words: string[] = [];
  const observer = new MutationObserver(() => {
    if (node.textContent) words.push(node.textContent);
  });
  observer.observe(node, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  releases.push(() => observer.disconnect());
  return words;
}

for (const skin of ["neutral", "antd"]) {
  it(`${skin}: rendered_wait_starts_timer; slow_wait_fills_existing_status`, async () => {
    const p = await page(undefined, skin);
    await clock();
    const view = render(<p.Chat />);
    const node = status(view.container);
    expect(node.textContent).toBe("");
    expect(within(view.container).getByText("Loading").tagName).toBe("P");
    const words = watch(node);
    await advance(499);
    expect(node.textContent).toBe("");
    await advance(1);
    expect(status(view.container)).toBe(node);
    expect(node.textContent).toBe("Loading");
    await advance(1000);
    expect(words).toEqual(["Loading"]);
    await p.finish();
    expect(node.textContent).toBe("");
  });

  it(`${skin}: locale_changes_shown_text without rerendering chat slots on the deadline`, async () => {
    const p = await page(undefined, skin);
    const slot = vi.fn(({ children }: { children?: ReactNode }) => (
      <>{children}</>
    ));
    await clock();
    const tree = (locale = "en") => (
      <p.Chat
        locale={locale}
        assistantAnnouncements="host"
        slots={{ topBar: slot }}
      />
    );
    const view = render(tree());
    await advance(499);
    const renders = slot.mock.calls.length;
    await advance(1);
    expect(status().textContent).toBe("Loading");
    expect(slot.mock.calls).toHaveLength(renders);
    const timers = vi.getTimerCount();
    view.rerender(tree("zh-CN"));
    expect(status().textContent).toBe("加载中");
    expect(vi.getTimerCount()).toBe(timers);
  });
}

it("parts_share_deadline_and_speech; remaining_part_keeps_episode", async () => {
  const p = await page(["flows-panel", "blocks", "confirmation-view"]);
  await clock();
  render(<p.Chat />);
  const node = status();
  const words = watch(node);
  await advance(300);
  act(() => p.first.setPlan(presentationRecord()));
  await advance(200);
  expect(node.textContent).toBe("Loading");
  expect(words).toEqual(["Loading"]);
  await p.finish("flows-panel");
  expect(node.textContent).toBe("Loading");
  await advance(800);
  expect(words).toEqual(["Loading"]);
  await p.finish("blocks");
  await p.finish("confirmation-view");
  expect(node.textContent).toBe("");
});

it.each(["ready", "failed", "unmount"])(
  "last_wait_clears_status: %s",
  async (outcome) => {
    const p = await page();
    await clock();
    const view = render(<p.Chat />);
    await advance(500);
    const node = status();
    expect(node.textContent).toBe("Loading");
    if (outcome === "unmount") view.rerender(<p.Chat features={[]} />);
    else await p.finish("flows-panel", outcome === "failed");
    await advance(0);
    expect(node.textContent).toBe("");
  },
);

it("fast_wait_stays_silent", async () => {
  const p = await page();
  await clock();
  const view = render(<p.Chat />);
  const node = status();
  const words = watch(node);
  await advance(100);
  view.rerender(<p.Chat features={[]} />);
  await advance(1000);
  expect(
    node.textContent,
    "an expired timeout cannot fill a finished wait",
  ).toBe("");
  expect(words).toEqual([]);
});

it("empty_conversation_commit_starts_new_wait", async () => {
  const p = await page(["blocks", "confirmation-view"]);
  p.first.setPlan(presentationRecord());
  await clock();
  render(<p.Chat features={["plans"]} />);
  await advance(500);
  expect(status().textContent).toBe("Loading");
  await act(async () => {
    await p.first.switchConversation("another-conversation");
  });
  await advance(0);
  expect(status().textContent).toBe("");
  act(() => p.first.setPlan({ ...presentationRecord(), id: "another-plan" }));
  await advance(499);
  expect(status().textContent).toBe("");
  await advance(1);
  expect(status().textContent).toBe("Loading");
});

it("client_swap_keeps_nonempty_episode", async () => {
  const p = await page(["blocks", "confirmation-view"]);
  p.first.setPlan(presentationRecord());
  const next = await p.make(true);
  await clock();
  const tree = (client = p.first) => (
    <p.Chat client={client} features={["plans"]} />
  );
  const view = render(tree());
  const node = status();
  const words = watch(node);
  await advance(300);
  view.rerender(tree(next));
  await advance(200);
  expect(node.textContent).toBe("Loading");
  view.rerender(tree());
  await advance(800);
  expect(words).toEqual(["Loading"]);
});

it.each(["plan", "layout"])("new_plan_keeps_episode: %s", async (change) => {
  let width = 1000;
  let resize = () => {};
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, width, 800),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        if (element.classList.contains("waypoint"))
          resize = () => this.callback([], this as unknown as ResizeObserver);
      }
      disconnect() {}
      unobserve() {}
    },
  );
  const p = await page(["blocks", "confirmation-view"]);
  p.first.setPlan(presentationRecord());
  await clock();
  render(<p.Chat features={["plans"]} />);
  const node = status();
  const words = watch(node);
  await advance(300);
  if (change === "plan")
    act(() => p.first.setPlan({ ...presentationRecord(), id: "new-plan" }));
  else {
    act(() => {
      width = 400;
      resize();
    });
    expect(document.querySelector("[data-plan]")?.tagName).toBe("SECTION");
  }
  await advance(200);
  expect(node.textContent).toBe("Loading");
  if (change === "plan")
    act(() => p.first.setPlan({ ...presentationRecord(), id: "third-plan" }));
  await advance(800);
  expect(words).toEqual(["Loading"]);
});

it("client_swap_to_ready_is_silent", async () => {
  const p = await page(["blocks", "confirmation-view"]);
  p.first.setPlan(presentationRecord());
  const next = await p.make();
  await clock();
  const view = render(<p.Chat features={["plans"]} />);
  const node = status();
  await advance(300);
  view.rerender(<p.Chat client={next} features={["plans"]} />);
  await advance(100);
  act(() => next.setPlan(presentationRecord()));
  await advance(100);
  expect(
    node.textContent,
    "the replaced client's timeout cannot publish early",
  ).toBe("");
  await advance(400);
  expect(node.textContent).toBe("Loading");
});

it("strict_effect_replay_preserves_count", async () => {
  const p = await page();
  await clock();
  const tree = (flows: boolean) => (
    <StrictMode>
      <p.Chat features={flows ? ["flows"] : []} />
    </StrictMode>
  );
  const view = render(tree(true));
  const node = status();
  const words = watch(node);
  await advance(500);
  expect(node.textContent).toBe("Loading");
  view.rerender(tree(false));
  await advance(0);
  expect(node.textContent).toBe("");
  expectNoTimers("no fake timers may remain");
  view.rerender(tree(true));
  await advance(500);
  expect(words).toEqual(["Loading", "Loading"]);
});

it("retry_does_not_reenter_other_wait", async () => {
  const p = await page(["flows-panel", "blocks", "confirmation-view"]);
  p.first.setPlan(presentationRecord());
  await clock();
  render(<p.Chat />);
  await advance(500);
  await p.finish("blocks", true);
  await p.finish("confirmation-view");
  p.gates.get("blocks")!.retry();
  fireEvent.click(
    within(document.querySelector("[data-plan]") ?? document.body).getByRole(
      "button",
      { name: "Retry" },
    ),
  );
  await p.finish("flows-panel");
  await advance(0);
  expect(status().textContent).toBe("");
  await advance(1000);
  expect(
    status().textContent,
    "Retry does not register an initial loading paragraph",
  ).toBe("");
  await p.finish("blocks");
  expect(status().textContent).toBe("");
});

it("two_chats_isolate_waits; disabled_flows_chat_stays_silent", async () => {
  const p = await page();
  await clock();
  const tree = (first = true) => (
    <>
      <div data-first="">
        <p.Chat features={first ? ["flows"] : []} />
      </div>
      <div data-second="">
        <p.Chat />
      </div>
      <div data-disabled="">
        <p.Chat features={[]} />
      </div>
    </>
  );
  const view = render(tree());
  await advance(500);
  const first = status(view.container.querySelector("[data-first]")!);
  const second = status(view.container.querySelector("[data-second]")!);
  expect(first.textContent).toBe("Loading");
  expect(second.textContent).toBe("Loading");
  expect(
    status(view.container.querySelector("[data-disabled]")!).textContent,
  ).toBe("");
  view.rerender(tree(false));
  await advance(0);
  expect(first.textContent).toBe("");
  expect(second.textContent).toBe("Loading");
});

it("excluded_code_waits_stay_silent", async () => {
  const p = await page(["markdown", "blocks", "transcript-outline"]);
  const client = await p.make(false, true);
  await clock();
  render(<p.Chat client={client} features={[]} />);
  const article = document.querySelector<HTMLElement>(
    '[data-message-id="message"]',
  )!;
  const pending = within(article).getAllByText(/^Loading(?: message…)?$/);
  expect(pending).toHaveLength(2);
  expect(
    pending.filter((node) => node.closest('[data-part="widgetFrame"]')),
    "the table block waits inside its widget frame",
  ).toHaveLength(1);
  expect(
    pending.filter((node) => !node.closest('[data-part="widgetFrame"]')),
    "the message markdown waits outside the widget frame",
  ).toHaveLength(1);
  for (const paragraph of pending)
    expect(paragraph.closest("[hidden]")).toBeNull();
  const node = status();
  const words = watch(node);
  fireEvent.click(
    within(document.body).getByRole("button", { name: "Message outline" }),
  );
  await advance(0);
  const outline = document.querySelector<HTMLElement>("[data-outline]")!;
  expect(
    within(outline).getByRole("button").getAttribute("aria-expanded"),
  ).toBe("true");
  expect(within(outline).getByRole("status").textContent).toBe("Loading");
  expect(within(outline).getByRole("status").closest("[hidden]")).toBeNull();
  await advance(1000);
  expect(
    node.textContent,
    "excluded loading code cannot fill the chat status",
  ).toBe("");
  expect(words, "excluded loading code cannot fill the chat status").toEqual(
    [],
  );
});

it.each(["steps", "recovery"] as const)(
  "standalone_wait_remains_nonlive: %s",
  async (part) => {
    await page([part === "steps" ? "blocks" : "recovery-panel"]);
    const { chunkFixture } = await import("../support/chunk-parts");
    const fixture = await chunkFixture(part);
    clients.push(fixture.first, fixture.next);
    await clock();
    render(<fixture.Part client={fixture.first} />);
    expect(within(document.body).getByText("Loading").tagName).toBe("P");
    await advance(0);
    expectNoTimers("a standalone paragraph cannot start a chat timer");
    await advance(1000);
    expect(document.querySelector(loadingStatus)).toBeNull();
  },
);

it.each(["neutral", "antd"])(
  "%s: recovery paragraph joins the chat status",
  async (skin) => {
    const p = await page(["recovery-panel"], skin);
    const { chunkFixture } = await import("../support/chunk-parts");
    const fixture = await chunkFixture("recovery");
    clients.push(fixture.first, fixture.next);
    await clock();
    render(
      <p.Chat
        features={[]}
        slots={{ extraPanels: () => <fixture.Part client={fixture.first} /> }}
      />,
    );
    expect(document.querySelector("[data-recovery] p")?.textContent).toBe(
      "Loading",
    );
    await advance(500);
    expect(status().textContent).toBe("Loading");
    await p.finish("recovery-panel");
    expect(status().textContent).toBe("");
  },
);

it("chat_unmount_cancels_publication", async () => {
  const p = await page();
  await clock();
  const view = render(<p.Chat />);
  await advance(0);
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  view.unmount();
  await act(async () => {
    await Promise.resolve();
  });
  expectNoTimers(
    "unmount must cancel the loading timeout after reconciliation",
  );
});

const Activity = React.Activity;
for (const ready of [false, true]) {
  it.skipIf(!Activity)(
    ready
      ? "activity_first_visible_status_is_empty"
      : "activity_restart_clears_stale_text",
    async () => {
      const p = await page(["flows-panel", "blocks", "confirmation-view"]);
      await clock();
      const tree = (mode: "visible" | "hidden", plan = false) => (
        <Activity mode={mode}>
          <p.Chat features={plan ? ["plans"] : ["flows"]} />
        </Activity>
      );
      const view = render(tree("visible"));
      await advance(500);
      const node = status();
      expect(node.textContent).toBe("Loading");
      view.rerender(tree("hidden"));
      await advance(0);
      if (ready) await p.finish();
      else act(() => p.first.setPlan(presentationRecord()));
      view.rerender(tree("visible", !ready));
      expect(
        node.textContent,
        "the first visible status must not retain old speech",
      ).toBe("");
      await advance(499);
      expect(node.textContent).toBe("");
      await advance(1);
      expect(node.textContent).toBe(ready ? "" : "Loading");
      if (ready) expectNoTimers("a revealed ready chat cannot retain a timer");
    },
  );
}

for (const ready of [false, true]) {
  it(`whole_chat_suspense_reveal: ready=${ready}`, async () => {
    const p = await page(["flows-panel", "blocks", "confirmation-view"]);
    const gate = pendingCode();
    releases.push(() => gate.resolve());
    function Gate({ hidden }: { hidden: boolean }) {
      if (hidden) throw gate.promise;
      return null;
    }
    await clock();
    const tree = (hidden = false, plan = false) => (
      <Suspense fallback={<p>Host loading</p>}>
        <Gate hidden={hidden} />
        <p.Chat features={plan ? ["plans"] : ["flows"]} />
      </Suspense>
    );
    const view = render(tree());
    await advance(500);
    const node = status();
    expect(node.textContent).toBe("Loading");
    view.rerender(tree(true));
    await advance(0);
    if (ready) await p.finish();
    else act(() => p.first.setPlan(presentationRecord()));
    view.rerender(tree(false, !ready));
    expect(
      node.textContent,
      "Suspense reveal cannot expose retained loading text",
    ).toBe("");
    await advance(500);
    expect(node.textContent).toBe(ready ? "" : "Loading");
  });
}

it("whole_chat_same_task", async () => {
  const p = await page();
  const gate = pendingCode();
  releases.push(() => gate.resolve());
  function Gate({ hidden }: { hidden: boolean }) {
    if (hidden) throw gate.promise;
    return null;
  }
  await clock();
  const tree = (hidden = false) => (
    <Suspense fallback={<p>Host loading</p>}>
      <Gate hidden={hidden} />
      <p.Chat />
    </Suspense>
  );
  const view = render(tree());
  await advance(500);
  const node = status();
  expect(node.textContent).toBe("Loading");
  act(() => {
    flushSync(() => view.rerender(tree(true)));
    flushSync(() => view.rerender(tree()));
  });
  expect(node.textContent, "same-task reveal clears retained text").toBe("");
  await advance(1000);
  expect(
    node.textContent,
    "same-task reveal must not repeat the completed deadline",
  ).toBe("");
});

it("suspense_hidden_wait_is_not_counted", async () => {
  const p = await page();
  const gate = pendingCode();
  releases.push(() => gate.resolve());
  let hidden = false;
  function FlowSlot({ children }: { children?: ReactNode }) {
    if (hidden) throw gate.promise;
    return <>{children}</>;
  }
  await clock();
  const box = document.createElement("div");
  document.body.append(box);
  releases.push(() => box.remove());
  const root = createRoot(box);
  roots.push(root);
  function FlowBoundary({ children }: { children?: ReactNode }) {
    return (
      <Suspense fallback={<p>Host part loading</p>}>
        <FlowSlot>{children}</FlowSlot>
      </Suspense>
    );
  }
  const tree = () => <p.Chat slots={{ flowTabs: FlowBoundary }} />;
  flushSync(() => root.render(tree()));
  await advance(300);
  hidden = true;
  flushSync(() => root.render(tree()));
  await Promise.resolve();
  await advance(400);
  expect(
    status(box).textContent,
    "a Suspense-hidden paragraph is not waiting",
  ).toBe("");
  hidden = false;
  flushSync(() => root.render(tree()));
  await advance(500);
  expect(status(box).textContent).toBe("Loading");
});

it("async_removal_cancels_before_old_deadline", async () => {
  const p = await page();
  const box = document.createElement("div");
  document.body.append(box);
  releases.push(() => box.remove());
  const root = createRoot(box);
  roots.push(root);
  let remove!: () => void;
  let blocked = false;
  let blockedFrom = 0;
  let blockedUntil = 0;
  function Slot({ children }: { children?: ReactNode }) {
    useLayoutEffect(() => {
      if (blocked && blockedFrom === 0) {
        blockedFrom = performance.now();
        const end = blockedFrom + 550;
        while (performance.now() < end) {
          /* The host's commit crosses the timeout. */
        }
        blockedUntil = performance.now();
      }
    });
    return <>{children}</>;
  }
  function Host() {
    const [flows, setFlows] = useState(true);
    remove = () => {
      blocked = true;
      setFlows(false);
    };
    return (
      <p.Chat features={flows ? ["flows"] : []} slots={{ topBar: Slot }} />
    );
  }
  flushSync(() => root.render(<Host />));
  await Promise.resolve();
  const deadline = performance.now() + 500;
  const node = status(box);
  const words = watch(node);
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  expect(
    node.textContent,
    "removal precondition: the loading deadline has not published",
  ).toBe("");
  remove();
  await new Promise<void>((resolve) => setTimeout(resolve, 650));
  expect(
    blockedFrom,
    "the blocking layout effect ran before the deadline",
  ).toBeGreaterThan(0);
  expect(blockedFrom).toBeLessThan(deadline);
  expect(
    blockedUntil,
    "the blocking layout effect crossed the deadline",
  ).toBeGreaterThan(deadline);
  expect(blockedUntil - blockedFrom).toBeGreaterThanOrEqual(550);
  expect(
    node.textContent,
    "layout cleanup must beat the elapsed loading timeout",
  ).toBe("");
  expect(words, "layout cleanup must beat the elapsed loading timeout").toEqual(
    [],
  );
});

it("pre_hydration_time_does_not_count", async () => {
  const p = await page();
  await clock();
  const tree = <p.Chat />;
  const box = document.createElement("div");
  box.innerHTML = renderToString(tree);
  document.body.append(box);
  releases.push(() => box.remove());
  expect(status(box).textContent).toBe("");
  expectNoTimers("no fake timers may remain");
  await advance(2000);
  expect(status(box).textContent).toBe("");
  await act(async () => {
    roots.push(hydrateRoot(box, tree));
  });
  await advance(499);
  expect(status(box).textContent).toBe("");
  await advance(1);
  expect(status(box).textContent).toBe("Loading");
});
