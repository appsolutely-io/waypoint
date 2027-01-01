// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { StrictMode, useId } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { WaypointChat, type WaypointChatProps } from "../../src/react/index";
import { antdSkin } from "../../src/skin-antd/index";
import { createWaypointClient } from "../../src/core/client";
import { config } from "../support/client";

afterEach(cleanup);

const legacy = ["panel", "page", "floating", "sheet"] as const;
type Layout = WaypointChatProps["layout"];
function Code() {
  return <input id={useId()} aria-label="Code" />;
}
const slots = {
  stepUpPrompt: () => <Code />,
  extraPanels: () => <div>Extra</div>,
};
const parts = (parent: Element) =>
  Array.from(
    parent.children,
    (child) =>
      child.getAttribute("data-part") ??
      child.getAttribute("role") ??
      child.tagName,
  );

it("legacy layouts retain direct children and attributes", async () => {
  const client = createWaypointClient(config());
  try {
    await client.ready;
    for (const skin of [{}, antdSkin]) {
      const markup = (layout?: Layout) =>
        renderToString(
          <WaypointChat
            client={client}
            slots={slots}
            quota="Quota"
            conversations={[{ id: "x", title: "Title" }]}
            {...skin}
            layout={layout}
          />,
        );
      expect(markup()).toBe(markup("panel"));
      for (const layout of legacy) {
        const box = document.createElement("div");
        box.innerHTML = markup(layout);
        const shell = box.querySelector(".wp-shell")!;
        expect(shell.parentElement?.dataset.layout).toBe(layout);
        expect(parts(shell)).toEqual(["rail", "MAIN", "extraPanels"]);
        expect(parts(shell.querySelector("main")!)).toEqual([
          "topBar",
          "transcript",
          "replyRow",
          "flowTabs",
          "composer",
          "actionBar",
          "stepUpPrompt",
          "quotaStrip",
          "status",
          "status",
          "alert",
        ]);
        expect(
          shell.querySelector(
            '[data-part="transcript"] > div > .wp-transcript',
          ),
        ).toBeTruthy();
      }
    }
  } finally {
    client.dispose();
  }
});

function verifyOrder(box: HTMLElement, first: Layout, current: Layout) {
  expect(box.querySelector(".waypoint")?.getAttribute("data-layout")).toBe(
    current,
  );
  const main = box.querySelector("main")!;
  const order = parts(main);
  expect(order.indexOf("stepUpPrompt") < order.indexOf("composer")).toBe(
    first === "column",
  );
  expect(main.querySelectorAll(":scope > [role=alert]")).toHaveLength(1);
  expect(main.querySelectorAll("[data-announcements]")).toHaveLength(1);
}

for (const other of legacy) {
  for (const [first, next] of [
    ["column", other],
    [other, "column"],
  ] as const) {
    it(`layout switches preserve the verification draft from ${first} to ${next} and back`, async () => {
      const client = createWaypointClient(config());
      try {
        await client.ready;
        const view = (layout: Layout, key = "chat") => (
          <StrictMode>
            <WaypointChat
              key={key}
              client={client}
              layout={layout}
              slots={slots}
            />
          </StrictMode>
        );
        const { container, rerender } = render(view(first));
        await act(async () =>
          client.report({ code: "refused", id: "send-42" }),
        );
        const code = container.querySelector<HTMLInputElement>(
          '[aria-label="Code"]',
        )!;
        const field = container.querySelector("textarea")!;
        const details =
          container.querySelector<HTMLDetailsElement>("main > details")!;
        const alert = container.querySelector('main > [role="alert"]');
        fireEvent.click(details.querySelector("summary")!);
        fireEvent.change(code, { target: { value: "12" } });
        fireEvent.change(field, { target: { value: "draft" } });
        for (const input of [code, field]) {
          input.focus();
          input.setSelectionRange(0, 1);
          for (const layout of [next, first]) {
            rerender(view(layout));
            verifyOrder(container, first, layout);
            expect(container.querySelector('[aria-label="Code"]')).toBe(code);
            expect(container.querySelector("textarea")).toBe(field);
            expect(container.querySelector("main > details")).toBe(details);
            expect(container.querySelector('main > [role="alert"]')).toBe(
              alert,
            );
            expect(details.open).toBe(true);
            expect(code.value).toBe("12");
            expect(field.value).toBe("draft");
            expect(document.activeElement).toBe(input);
            expect([input.selectionStart, input.selectionEnd]).toEqual([0, 1]);
          }
        }
        act(() => client.report({ code: "refused", id: "send-43" }));
        const replacement =
          container.querySelector<HTMLDetailsElement>("main > details")!;
        expect(replacement.textContent).toContain("send-43");
        expect(replacement.open).toBe(false);
        rerender(view(next, "new-chat"));
        verifyOrder(container, next, next);
        expect(container.querySelector('[aria-label="Code"]')).not.toBe(code);
      } finally {
        client.dispose();
      }
    });
  }
}

it.each(["column", "panel"] as const)(
  "hydrates both orders without replacing controls (%s)",
  async (first) => {
    const client = createWaypointClient(config());
    const box = document.createElement("div");
    document.body.append(box);
    const errors: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | null = null;
    try {
      await client.ready;
      const view = (layout: Layout) => (
        <WaypointChat client={client} layout={layout} slots={slots} />
      );
      box.innerHTML = renderToString(view(first));
      const input = box.querySelector<HTMLInputElement>('[aria-label="Code"]')!;
      const field = box.querySelector("textarea");
      input.value = "12";
      input.focus();
      await act(async () => {
        root = hydrateRoot(box, view(first), {
          onRecoverableError: (error) => errors.push(error),
        });
      });
      verifyOrder(box, first, first);
      const next = first === "column" ? "panel" : "column";
      await act(async () => root!.render(view(next)));
      verifyOrder(box, first, next);
      expect(errors).toEqual([]);
      expect(box.querySelector('[aria-label="Code"]')).toBe(input);
      expect(box.querySelector("textarea")).toBe(field);
      expect(input.value).toBe("12");
      expect(document.activeElement).toBe(input);
    } finally {
      await act(async () => root?.unmount());
      box.remove();
      client.dispose();
    }
  },
);
