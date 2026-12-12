// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  StrictMode,
  useCallback,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { WaypointChat, type WaypointChatProps } from "../../src/react/index";
import { defaults } from "../../src/react/ui";
import { deepActiveElement } from "../../src/react/focus";
import { createWaypointClient } from "../../src/core/client";
import { config, flush } from "../support/client";
import { installBrowserClock } from "../support/browser-clock";
import {
  installGeometry,
  installResizeObserver,
} from "../support/transcript-geometry";

type Binding = "focusComposer" | "latest";
type Side = "outer" | "inner";
type Shortcuts = WaypointChatProps["shortcuts"];
const bindings: Binding[] = ["focusComposer", "latest"];
const clients = new Set<ReturnType<typeof createWaypointClient>>();
let restoreClock: () => void;
let restoreGeometry: () => void;
let restoreObserver: () => void;
beforeEach(async () => {
  await import("../../src/react/problem-messages");
  restoreClock = installBrowserClock();
  restoreObserver = installResizeObserver();
  restoreGeometry = installGeometry().restore;
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.dispose();
  clients.clear();
  restoreGeometry();
  restoreObserver();
  restoreClock();
});
const layout = () =>
  act(() => {
    vi.advanceTimersByTime(0);
    vi.advanceTimersToNextFrame();
    vi.advanceTimersByTime(0);
  });
const focus = (element: HTMLElement) =>
  act(() => {
    if (element === document.body)
      (deepActiveElement(document) as HTMLElement)?.blur();
    else element.focus();
    expect(deepActiveElement(document)).toBe(element);
  });
const key = (binding: Binding, target: HTMLElement) =>
  fireEvent.keyDown(target, {
    key: binding === "focusComposer" ? "/" : "k",
    altKey: binding === "latest",
    composed: true,
  });
const enabled = (binding: Binding, on: boolean | string): Shortcuts => ({
  focusComposer: false,
  latest: false,
  [binding]:
    typeof on === "string"
      ? on
      : on
        ? binding === "focusComposer"
          ? "/"
          : "Alt+k"
        : false,
});
function Shadow({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (element)
      setTarget(
        (
          element.shadowRoot ?? element.attachShadow({ mode: "open" })
        ).appendChild(document.createElement("div")),
      );
  }, []);
  return (
    <div data-shadow="" ref={ref}>
      {target && createPortal(children, target)}
    </div>
  );
}
async function pair({
  shadow = false,
  siblings = false,
  separate = false,
} = {}) {
  const make = async (side: Side) => {
    const cfg = config({ conversationId: side });
    const send = vi.fn(cfg.transport.send);
    const client = createWaypointClient({
      ...cfg,
      transport: {
        ...cfg.transport,
        send,
        read: async (id) => ({
          protocol: "1.0",
          id,
          title: side,
          messages: Array.from({ length: 4 }, (_, index) => ({
            id: `${side}-${index}`,
            role: "assistant" as const,
            content: "",
            blocks: [],
            createdAt: 1,
            status: "completed" as const,
          })),
        }),
      },
    });
    clients.add(client);
    await client.ready;
    await client.setDraft(`${side} draft`);
    return { client, send };
  };
  const outer = await make("outer");
  const inner = await make("inner");
  let shortcuts: Record<Side, Shortcuts> = {
    outer: undefined,
    inner: undefined,
  };
  let portals: Partial<Record<Side, ReactNode>> = {};
  let textarea = defaults.textarea;
  const controls = (side: Side) => (
    <>
      <button data-control={side}>{side} button</button>
      <input data-input={side} aria-label={`${side} field`} />
      <select data-select={side} aria-label={`${side} select`}>
        <option>Choice</option>
      </select>
      <div data-editable={side} contentEditable tabIndex={0} />
      <div data-destination={side} />
      {portals[side]}
    </>
  );
  const inside = () => (
    <WaypointChat
      client={inner.client}
      shortcuts={shortcuts.inner}
      quota={controls("inner")}
    />
  );
  const tree = () => (
    <>
      <WaypointChat
        client={outer.client}
        primitives={{ textarea }}
        shortcuts={shortcuts.outer}
        quota={
          <>
            {controls("outer")}
            <div className="waypoint" data-bridge="">
              <button data-control="bridge">Bridge button</button>
              {siblings || separate ? (
                <div data-separate="" />
              ) : shadow ? (
                <Shadow>{inside()}</Shadow>
              ) : (
                inside()
              )}
            </div>
          </>
        }
      />
      {siblings ? inside() : null}
    </>
  );
  const view = await act(async () => render(tree()));
  const separateView = separate
    ? render(inside(), {
        container:
          view.container.querySelector<HTMLElement>("[data-separate]")!,
      })
    : undefined;
  const scope = () =>
    shadow
      ? view.container.querySelector("[data-shadow]")!.shadowRoot!
      : view.container;
  const control = (side: Side | "bridge") =>
    scope().querySelector<HTMLElement>(`[data-control="${side}"]`) ??
    view.container.querySelector<HTMLElement>(`[data-control="${side}"]`)!;
  const root = (side: Side) =>
    control(side).closest<HTMLElement>("section.waypoint")!;
  const own = <T extends HTMLElement>(side: Side, selector: string): T =>
    [...root(side).querySelectorAll<T>(selector)].find(
      (element) => element.closest("section.waypoint") === root(side),
    )!;
  const composer = (side: Side) => own<HTMLTextAreaElement>(side, "textarea");
  const box = (side: Side) => own<HTMLElement>(side, ".wp-transcript");
  const unpin = () => {
    for (const side of ["outer", "inner"] as const) {
      if (box(side).scrollTop > 0) {
        act(() => {
          fireEvent.wheel(box(side));
          box(side).scrollTop = 0;
        });
        layout();
      }
      expect(root(side).querySelector("[data-back-to-latest]")).not.toBeNull();
      expect(box(side).scrollTop).toBe(0);
    }
  };
  const update = (
    next: Record<Side, Shortcuts>,
    nextPortals = portals,
    nextTextarea = textarea,
  ) => {
    shortcuts = next;
    portals = nextPortals;
    textarea = nextTextarea;
    view.rerender(tree());
    separateView?.rerender(inside());
    layout();
  };
  layout();
  unpin();
  return {
    outer,
    inner,
    view,
    root,
    control,
    composer,
    box,
    unpin,
    update,
    scope,
  };
}
type Pair = Awaited<ReturnType<typeof pair>>;
function check(
  h: Pair,
  binding: Binding,
  origin: HTMLElement,
  active: HTMLElement,
  actor?: Side,
) {
  h.unpin();
  focus(active);
  expect(
    key(binding, origin),
    `${binding}: ${origin.textContent} / ${active.tagName}`,
  ).toBe(!actor);
  if (binding === "latest" && actor) layout();
  expect(deepActiveElement(document)).toBe(
    actor
      ? binding === "focusComposer"
        ? h.composer(actor)
        : h.box(actor)
      : active,
  );
  for (const side of ["outer", "inner"] as const) {
    expect(h.box(side).scrollTop > 0).toBe(
      binding === "latest" && actor === side,
    );
    expect(h[side].send).not.toHaveBeenCalled();
    expect(h[side].client.getSnapshot().draft).toBe(`${side} draft`);
  }
}
const configurations = [
  { outer: true, inner: true },
  { outer: true, inner: false },
  { outer: false, inner: true },
  { outer: true, inner: "Alt+z" },
] as const;
const cases = bindings.flatMap((binding) =>
  configurations.map((cfg) => ({ binding, ...cfg })),
);
it.each(cases)(
  "$binding belongs to the nearest chat ($outer / $inner)",
  async ({ binding, ...cfg }) => {
    const h = await pair();
    const bubbled = vi.fn();
    h.view.container.addEventListener("keydown", bubbled);
    h.update({
      outer: enabled(binding, cfg.outer),
      inner: enabled(binding, cfg.inner),
    });
    const innerActs = cfg.inner === true;
    const outerActs = cfg.outer;
    check(
      h,
      binding,
      h.control("inner"),
      h.control("inner"),
      innerActs ? "inner" : undefined,
    );
    check(
      h,
      binding,
      h.control("outer"),
      h.control("outer"),
      outerActs ? "outer" : undefined,
    );
    check(
      h,
      binding,
      h.control("bridge"),
      h.control("bridge"),
      outerActs ? "outer" : undefined,
    );
    check(h, binding, h.control("inner"), h.control("outer"));
    check(h, binding, h.control("outer"), h.control("inner"));
    check(h, binding, h.control("inner"), document.body);
    check(h, binding, h.control("outer"), document.body);
    check(h, binding, document.body, h.control("inner"));
    for (const element of [
      h.composer("inner"),
      ...["input", "select", "editable"].map((kind) =>
        h.root("inner").querySelector<HTMLElement>(`[data-${kind}="inner"]`)!,
      ),
    ]) {
      check(h, binding, element, element);
      check(h, binding, h.control("outer"), element);
    }
    expect(bubbled).toHaveBeenCalled();
  },
);
it.each(cases)(
  "$binding cannot cross an open shadow chat boundary ($outer / $inner)",
  async ({ binding, ...cfg }) => {
    const h = await pair({ shadow: true });
    h.update({
      outer: enabled(binding, cfg.outer),
      inner: enabled(binding, cfg.inner),
    });
    check(
      h,
      binding,
      h.control("inner"),
      h.control("inner"),
      cfg.inner === true ? "inner" : undefined,
    );
    check(h, binding, h.control("inner"), h.control("outer"));
    check(h, binding, h.control("outer"), h.control("inner"));
  },
);
it.each(cases)(
  "$binding keeps sibling ownership separate ($outer / $inner)",
  async ({ binding, ...cfg }) => {
    const h = await pair({ siblings: true });
    h.update({
      outer: enabled(binding, cfg.outer),
      inner: enabled(binding, cfg.inner),
    });
    check(
      h,
      binding,
      h.control("inner"),
      h.control("inner"),
      cfg.inner === true ? "inner" : undefined,
    );
    check(h, binding, h.control("outer"), h.control("inner"));
    check(h, binding, h.control("inner"), h.control("outer"));
  },
);
it.each(cases)(
  "$binding uses DOM ownership when nested portals bubble through another chat ($outer / $inner)",
  async ({ binding, ...cfg }) => {
    const h = await pair();
    const outside = document.body.appendChild(document.createElement("div"));
    try {
      const shortcuts = {
        outer: enabled(binding, cfg.outer),
        inner: enabled(binding, cfg.inner),
      };
      h.update(shortcuts, {
        outer: createPortal(
          <button data-portal="outer">Outer portal</button>,
          h.root("inner").querySelector("[data-destination]")!,
        ),
        inner: createPortal(
          <button data-portal="inner">Inner portal</button>,
          h.root("outer").querySelector("[data-destination]")!,
        ),
      });
      const outerPortal = h
        .root("inner")
        .querySelector<HTMLElement>("[data-portal=outer]")!;
      const innerPortal = h
        .root("outer")
        .querySelector<HTMLElement>("[data-portal=inner]")!;
      check(h, binding, outerPortal, outerPortal);
      check(
        h,
        binding,
        innerPortal,
        innerPortal,
        cfg.outer ? "outer" : undefined,
      );
      h.update(shortcuts, {
        outer: createPortal(
          <button data-portal="outer">Outer portal</button>,
          outside,
        ),
        inner: createPortal(
          <button data-portal="inner">Inner portal</button>,
          outside,
        ),
      });
      for (const target of outside.querySelectorAll<HTMLElement>("button")) {
        check(h, binding, target, target);
        check(h, binding, target, h.control("inner"));
        check(h, binding, h.control("inner"), target);
      }
    } finally {
      outside.remove();
    }
  },
);
it.each(cases)(
  "$binding admits only the DOM owner across independent React roots ($outer / $inner)",
  async ({ binding, ...cfg }) => {
    const h = await pair({ separate: true });
    h.update(
      {
        outer: enabled(binding, cfg.outer),
        inner: enabled(binding, cfg.inner),
      },
      {
        outer: createPortal(
          <button data-portal="outer">Outer portal</button>,
          h.root("inner").querySelector("[data-destination]")!,
        ),
      },
    );
    const target = h
      .root("inner")
      .querySelector<HTMLElement>("[data-portal=outer]")!;
    check(h, binding, target, target, cfg.inner === true ? "inner" : undefined);
  },
);
it("a matching latest shortcut in the inner chat never becomes outer composer focus", async () => {
  const h = await pair();
  h.update({
    outer: { focusComposer: "Alt+k", latest: false },
    inner: { focusComposer: false, latest: "Alt+k" },
  });
  check(h, "latest", h.control("inner"), h.control("inner"), "inner");
  h.update({
    outer: { focusComposer: false, latest: "/" },
    inner: { focusComposer: "/", latest: false },
  });
  check(h, "focusComposer", h.control("inner"), h.control("inner"), "inner");
});
it("send belongs only to the chat that owns its focused composer", async () => {
  const h = await pair();
  for (const cfg of configurations.slice(0, 3)) {
    h.update({
      outer: { send: cfg.outer ? "Enter" : false },
      inner: { send: cfg.inner ? "Enter" : false },
    });
    await act(async () => {
      await h.inner.client.setDraft("inner draft");
      focus(h.composer("inner"));
      expect(fireEvent.keyDown(h.composer("inner"), { key: "Enter" })).toBe(
        !cfg.inner,
      );
      await flush();
    });
    expect(h.outer.send).not.toHaveBeenCalled();
  }
  expect(h.inner.send).toHaveBeenCalledTimes(2);
});
it("send refuses an outer composer portalled into the inner chat", async () => {
  const h = await pair();
  const Textarea = defaults.textarea;
  const destination = h.root("inner").querySelector("[data-destination]")!;
  const PortalTextarea: typeof Textarea = (props) =>
    createPortal(<Textarea {...props} />, destination);
  h.update({ outer: undefined, inner: undefined }, {}, PortalTextarea);
  const composer = destination.querySelector<HTMLTextAreaElement>("textarea")!;
  focus(composer);
  expect(fireEvent.keyDown(composer, { key: "Enter" })).toBe(true);
  await act(flush);
  expect(h.outer.send).not.toHaveBeenCalled();
  expect(h.inner.send).not.toHaveBeenCalled();
  expect(h.outer.client.getSnapshot().draft).toBe("outer draft");
});
it.each(bindings)(
  "%s leaves an owned portal widget's key to the widget",
  async (binding) => {
    const h = await pair();
    const destination = h.root("inner").querySelector("[data-destination]")!;
    h.update(
      { outer: enabled(binding, true), inner: enabled(binding, true) },
      {
        inner: createPortal(
          <>
            <button>Shortcut control</button>
            <div role="grid" tabIndex={0}>
              Portal widget
            </div>
          </>,
          destination,
        ),
      },
    );
    const control = destination.querySelector<HTMLButtonElement>("button")!;
    const widget = destination.querySelector<HTMLElement>("[role=grid]")!;
    check(h, binding, control, control, "inner");
    check(h, binding, widget, widget);
  },
);
it.each(bindings)(
  "%s leaves an owned portal modal button's key to the modal",
  async (binding) => {
    const h = await pair();
    const destination = h.root("inner").querySelector("[data-destination]")!;
    const shortcuts = {
      outer: enabled(binding, true),
      inner: enabled(binding, true),
    };
    h.update(shortcuts, {
      inner: createPortal(<button>Shortcut control</button>, destination),
    });
    const control = destination.querySelector<HTMLButtonElement>("button")!;
    check(h, binding, control, control, "inner");
    h.update(shortcuts, {
      inner: createPortal(
        <div role="dialog" aria-modal="true">
          <button>Modal target</button>
        </div>,
        destination,
      ),
    });
    const modalButton = destination.querySelector<HTMLButtonElement>("button")!;
    check(h, binding, modalButton, modalButton);
  },
);
it("a newly mounted single chat owns shortcuts before passive effects and after remount", async () => {
  const cfg = config();
  const client = createWaypointClient(cfg);
  clients.add(client);
  await client.ready;
  const handled: boolean[] = [];
  const target = { current: null as HTMLButtonElement | null };
  function App() {
    useLayoutEffect(() => {
      target.current!.focus();
      handled.push(
        target.current!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "/",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
    }, []);
    return (
      <WaypointChat
        client={client}
        quota={<button ref={target}>Mount target</button>}
      />
    );
  }
  const view = await act(async () =>
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  );
  expect(handled.length).toBeGreaterThan(0);
  expect(handled.every((unconsumed) => !unconsumed)).toBe(true);
  expect(deepActiveElement(document)).toBe(
    view.container.querySelector("textarea"),
  );
  view.unmount();
  handled.length = 0;
  const remounted = await act(async () => render(<App />));
  expect(handled).toEqual([false]);
  expect(deepActiveElement(document)).toBe(
    remounted.container.querySelector("textarea"),
  );
  await act(flush);
});
