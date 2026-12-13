// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  chunkParts,
  chunkModules,
  chunkRegions,
  type ChunkPart,
} from "../support/chunk-parts";

const stops: (() => void)[] = [];
afterEach(async () => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  for (const module of Object.values(chunkModules))
    vi.doUnmock(`../../src/react/${module}`);
  vi.restoreAllMocks();
});
async function open(
  part: ChunkPart,
  count = 1,
  paired = false,
  visibility = "visible",
) {
  vi.resetModules();
  let finish!: () => void;
  let failed = false;
  let gate: Promise<void>;
  const hold = () => {
    failed = false;
    gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    stops.push(finish);
  };
  hold();
  vi.doMock(`../../src/react/${chunkModules[part]}`, async (original) => {
    await gate;
    if (failed) throw new Error("Code download failed");
    return original();
  });
  const { chunkFixture } = await import("../support/chunk-parts");
  const h = await chunkFixture(part, count);
  stops.push(
    () => h.first.dispose(),
    () => h.next.dispose(),
  );
  const tree = (client = h.first, shown = true, visible = "visible") => (
    <StrictMode>
      <button>Keep focus</button>
      <div
        data-waiter="first"
        hidden={visible === "hidden"}
        inert={visible === "inert"}
        aria-hidden={visible === "aria-hidden" || undefined}
      >
        {shown && <h.Part client={client} />}
      </div>
      {paired && (
        <div data-waiter="second">
          <h.Part client={h.first} />
        </div>
      )}
    </StrictMode>
  );
  const view = render(tree(h.first, true, visibility));
  const focused = screen.getByRole("button", {
    name: part === "outline" ? "Message outline" : "Keep focus",
  });
  focused.focus();
  if (part === "outline") {
    fireEvent.click(focused);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  const settle = () =>
    act(async () => {
      finish();
      await vi.dynamicImportSettled();
    });
  return {
    ...h,
    view,
    tree,
    focused,
    hold,
    settle,
    fail: () => {
      failed = true;
    },
    root: () => document.querySelector<HTMLElement>(chunkRegions[part])!,
  };
}
function expectReadable(root: HTMLElement) {
  expect(
    within(root)
      .getAllByText("Loading")
      .filter(
        (node) => !node.closest('[hidden], [inert], [aria-hidden="true"]'),
      ),
  ).toHaveLength(1);
}
function expectSettled(root: HTMLElement) {
  expect(within(root).queryAllByText("Loading")).toHaveLength(0);
}
for (const part of chunkParts) {
  it.each(["success", "failure"] as const)(
    `${part} keeps loading readable and focus stable through %s and cached remount`,
    async (outcome) => {
      const h = await open(part);
      expectReadable(h.root());
      expect(document.activeElement).toBe(h.focused);
      h.view.rerender(h.tree());
      expectReadable(h.root());
      if (outcome === "failure") h.fail();
      await h.settle();
      expectSettled(h.root());
      if (outcome === "failure") {
        const retry = within(h.root()).getByRole("button", { name: "Retry" });
        h.hold();
        retry.focus();
        fireEvent.click(retry);
        expectReadable(h.root());
        const status = within(h.root())
          .getAllByRole("status")
          .filter((node) => node.textContent === "Loading");
        expect(status).toHaveLength(1);
        expect(status[0]!.closest('[role="alert"]')).toBeNull();
        expect(document.activeElement).toBe(retry);
        await h.settle();
        expectSettled(h.root());
        expect(h.root().querySelector('p[role="alert"]')).toBeNull();
      }
      h.view.rerender(h.tree(h.first, false));
      h.view.rerender(h.tree());
      if (part === "outline")
        fireEvent.click(
          screen.getByRole("button", { name: "Message outline" }),
        );
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expectSettled(h.root());
    },
    30000,
  );
  it(`${part} keeps the current client's pending load readable after replacement`, async () => {
    const h = await open(part);
    expectReadable(h.root());
    h.view.rerender(h.tree(h.next));
    if (part === "outline") {
      expectSettled(h.root());
      const button = within(h.root()).getByRole("button", {
        name: "Message outline",
      });
      expect(button.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(button);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    expectReadable(h.root());
    await h.settle();
    expectSettled(h.root());
  }, 30000);
}

it.each(["stay", "unmount", "replace"] as const)(
  "batched pending parts remain readable in StrictMode when the first will %s",
  async (action) => {
    const h = await open("recovery", 1, true);
    await act(async () => {
      if (action !== "stay")
        h.view.rerender(
          h.tree(action === "replace" ? h.next : h.first, action !== "unmount"),
        );
    });
    expectReadable(document.querySelector('[data-waiter="second"]')!);
    if (action !== "unmount")
      expectReadable(document.querySelector('[data-waiter="first"]')!);
    await h.settle();
    expectSettled(document.body);
  },
  30000,
);

it.each(["dialog", "details", "display", "visibility"] as const)(
  "without checkVisibility a part hidden by %s leaves its visible peer readable",
  async (hiddenBy) => {
    expect(Element.prototype.checkVisibility).toBeUndefined();
    const h = await open("recovery", 1, true);
    const part = <h.Part client={h.first} />;
    h.view.rerender(
      <StrictMode>
        <section>
          <div data-waiter="first">
            {hiddenBy === "dialog" ? (
              <dialog>{part}</dialog>
            ) : hiddenBy === "details" ? (
              <details>
                <summary>More information</summary>
                {part}
              </details>
            ) : (
              <div
                style={
                  hiddenBy === "display"
                    ? { display: "none" }
                    : { visibility: "hidden" }
                }
              >
                {part}
              </div>
            )}
          </div>
          <div data-waiter="second">
            <h.Part client={h.first} />
          </div>
        </section>
      </StrictMode>,
    );
    expectReadable(document.querySelector('[data-waiter="second"]')!);
    await h.settle();
    expectSettled(document.body);
  },
  30000,
);

it.each(["hidden", "inert", "aria-hidden"])(
  "an initially %s part and its peer stay readable when revealed",
  async (visibility) => {
    const h = await open("recovery", 1, true, visibility);
    expectReadable(document.querySelector('[data-waiter="second"]')!);
    h.view.rerender(h.tree());
    expectReadable(document.querySelector('[data-waiter="first"]')!);
    expectReadable(document.querySelector('[data-waiter="second"]')!);
    await h.settle();
    expectSettled(document.body);
  },
  30000,
);

for (const timing of ["before", "after"] as const)
  it.each(["unmount", "replace"] as const)(
    `a pending part can %s ${timing} a rerender without silencing its peer`,
    async (action) => {
      const h = await open("recovery", 1, true);
      const first = document.querySelector<HTMLElement>(
        '[data-waiter="first"]',
      )!;
      const second = document.querySelector<HTMLElement>(
        '[data-waiter="second"]',
      )!;
      expectReadable(first);
      expectReadable(second);
      if (timing === "after") h.view.rerender(h.tree());
      h.view.rerender(
        h.tree(action === "replace" ? h.next : h.first, action !== "unmount"),
      );
      expectReadable(second);
      if (action === "unmount") h.view.rerender(h.tree(h.next));
      if (timing === "before") h.view.rerender(h.tree(h.next));
      expectReadable(first);
      expectReadable(second);
      await h.settle();
      expectSettled(document.body);
    },
    30000,
  );

it("several plans keep each download and Retry wait readable", async () => {
  const h = await open("steps", 3);
  expect(within(h.root()).getAllByText("Loading")).toHaveLength(3);
  for (const plan of h.root().children) expectReadable(plan as HTMLElement);
  h.fail();
  await h.settle();
  expectSettled(h.root());
  const retries = within(h.root()).getAllByRole("button", { name: "Retry" });
  expect(retries).toHaveLength(3);
  h.hold();
  retries[0]!.focus();
  fireEvent.click(retries[0]!);
  for (const plan of h.root().children) expectReadable(plan as HTMLElement);
  expect(document.activeElement).toBe(retries[0]);
  expect(
    within(h.root())
      .getAllByRole("status")
      .filter((node) => node.textContent === "Loading"),
  ).toHaveLength(3);
  await h.settle();
  expectSettled(h.root());
}, 30000);
