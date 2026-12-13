// @vitest-environment jsdom
import { StrictMode } from "react";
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
import {
  loadingParts,
  loadingModules,
  loadingRegions,
  observeLoading,
  type LoadingPart,
} from "../support/loading-parts";

const stops: (() => void)[] = [];
afterEach(async () => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  for (const module of Object.values(loadingModules))
    vi.doUnmock(`../../src/react/${module}`);
  vi.restoreAllMocks();
});
async function open(
  part: LoadingPart,
  count = 1,
  shared = false,
  paused = false,
  initialVisibility = "visible",
) {
  vi.resetModules();
  let finish!: () => void;
  let failed = false;
  let gate: Promise<void>;
  const hold = (failure = false) => {
    failed = failure;
    gate = new Promise<void>((resolve) => (finish = resolve));
  };
  hold();
  vi.doMock(`../../src/react/${loadingModules[part]}`, async (original) => {
    await gate;
    if (failed) throw new Error("Code download failed");
    return original();
  });
  const { waitingFixture } = await import("../support/loading-parts");
  const h = await waitingFixture(part, count);
  stops.push(
    () => h.first.dispose(),
    () => h.next.dispose(),
  );
  const audit = observeLoading(loadingRegions[part]);
  stops.push(audit.stop);
  const tree = (client = h.first, shown = true, visibility = "visible") => (
    <StrictMode>
      <button>Keep focus</button>
      <div
        data-waiter="first"
        hidden={visibility === "hidden"}
        inert={visibility === "inert"}
        aria-hidden={visibility === "aria-hidden" || undefined}
      >
        {shown && <h.Part client={client} />}
      </div>
      {shared && (
        <div data-waiter="second">
          <h.Part client={h.first} />
        </div>
      )}
    </StrictMode>
  );
  if (paused) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const view = render(tree(h.first, true, initialVisibility));
  const focused =
    part === "outline"
      ? screen.getByRole("button", { name: "Message outline" })
      : screen.getByRole("button", { name: "Keep focus" });
  focused.focus();
  if (part === "outline") fireEvent.click(focused);
  const settle = () =>
    act(async () => {
      finish();
      await vi.dynamicImportSettled();
    });
  stops.push(finish);
  return {
    ...h,
    audit,
    view,
    tree,
    focused,
    hold,
    settle,
    fail: () => {
      failed = true;
    },
    root: () => document.querySelector<HTMLElement>(loadingRegions[part])!,
  };
}

for (const part of loadingParts) {
  it.each(["success", "failure"] as const)(
    `${part} announces an initial wait and clears it on %s`,
    async (outcome) => {
      const h = await open(part);
      await waitFor(() =>
        expect(h.audit.events).toEqual([{ mountedWithText: false }]),
      );
      expect(h.audit.filled()).toBe(1);
      expect(h.audit.insideAlert()).toBe(false);
      expect(document.activeElement).toBe(h.focused);
      h.view.rerender(h.tree());
      expect(h.audit.events).toHaveLength(1);
      if (outcome === "failure") h.fail();
      await h.settle();
      await waitFor(() => expect(h.audit.filled()).toBe(0));
      if (outcome === "failure") {
        const retry = within(h.root()).getByRole("button", {
          name: "Retry",
        });
        h.hold();
        retry.focus();
        fireEvent.click(retry);
        await waitFor(() => expect(h.audit.events).toHaveLength(2));
        expect(h.audit.events.every((event) => !event.mountedWithText)).toBe(
          true,
        );
        expect(h.audit.filled()).toBe(1);
        expect(h.audit.insideAlert()).toBe(false);
        expect(document.activeElement).toBe(retry);
        await h.settle();
        await waitFor(() => expect(h.audit.filled()).toBe(0));
        expect(h.root().querySelector('p[role="alert"]')).toBeNull();
      }
      const announcements = h.audit.events.length;
      h.view.rerender(h.tree(h.first, false));
      h.view.rerender(h.tree());
      if (part === "outline")
        fireEvent.click(
          screen.getByRole("button", { name: "Message outline" }),
        );
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(h.audit.filled()).toBe(0);
      expect(h.audit.events).toHaveLength(announcements);
    },
    30000,
  );

  it(`${part} does not carry an earlier client's waiting announcement to its replacement`, async () => {
    const h = await open(part);
    await waitFor(() => expect(h.audit.events).toHaveLength(1));
    h.view.rerender(h.tree(h.next));
    await waitFor(() => expect(h.audit.filled()).toBe(0));
    await h.settle();
    expect(h.audit.filled()).toBe(0);
    expect(h.audit.events).toHaveLength(1);
  }, 30000);
}

it.each(["stay", "unmount", "replace"] as const)(
  "batched shared timers announce once in StrictMode when the first part will %s",
  async (action) => {
    const h = await open("recovery", 1, true, true);
    const first = document.querySelector<HTMLElement>('[data-waiter="first"]')!;
    const second = document.querySelector<HTMLElement>(
      '[data-waiter="second"]',
    )!;
    expect(h.audit.events).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(0);
      if (action !== "stay")
        h.view.rerender(
          h.tree(action === "replace" ? h.next : h.first, action !== "unmount"),
        );
    });
    expect(h.audit.events).toEqual([{ mountedWithText: false }]);
    expect(h.audit.filled()).toBe(1);
    expect(
      (action === "stay" ? first : second).querySelector('[role="status"]')
        ?.textContent,
    ).toBe("Loading");
    expectReadable(second);
    if (action !== "unmount") expectReadable(first);
    await h.settle();
    expect(h.audit.filled()).toBe(0);
  },
  30000,
);

it.each(["dialog", "details", "display", "visibility"] as const)(
  "without checkVisibility a first part hidden by %s leaves the announcement available",
  async (hiddenBy) => {
    expect(Element.prototype.checkVisibility).toBeUndefined();
    const h = await open("recovery", 1, true, true);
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
    const first = document.querySelector<HTMLElement>('[data-waiter="first"]')!;
    const second = document.querySelector<HTMLElement>(
      '[data-waiter="second"]',
    )!;
    await act(async () => {
      vi.advanceTimersByTime(0);
    });
    expect(first.querySelector('[role="status"]')?.textContent).toBe("");
    expect(second.querySelector('[role="status"]')?.textContent).toBe(
      "Loading",
    );
    expect(h.audit.events).toEqual([{ mountedWithText: false }]);
    expectReadable(second);
    await h.settle();
    expect(h.audit.filled()).toBe(0);
  },
  30000,
);

function expectReadable(root: HTMLElement) {
  expect(
    within(root)
      .getAllByText("Loading")
      .filter(
        (node) => !node.closest('[hidden], [inert], [aria-hidden="true"]'),
      ),
  ).toHaveLength(1);
}

it.each(["hidden", "inert", "aria-hidden"])(
  "an initially %s part leaves the shared announcement to a readable part",
  async (visibility) => {
    const h = await open("recovery", 1, true, true, visibility);
    const first = document.querySelector<HTMLElement>('[data-waiter="first"]')!;
    const second = document.querySelector<HTMLElement>(
      '[data-waiter="second"]',
    )!;
    expect(h.audit.events).toHaveLength(0);
    expectReadable(second);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(first.querySelector('[role="status"]')?.textContent).toBe("");
    expect(second.querySelector('[role="status"]')?.textContent).toBe(
      "Loading",
    );
    expectReadable(second);
    h.view.rerender(h.tree());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expectReadable(first);
    expectReadable(second);
    expect(h.audit.events).toEqual([{ mountedWithText: false }]);
    await h.settle();
    expect(h.audit.filled()).toBe(0);
  },
  30000,
);

for (const timing of ["before", "after"] as const) {
  it.each(["unmount", "replace"] as const)(
    `the speaker can %s ${timing} its announcement without silencing its survivor`,
    async (action) => {
      const h = await open("recovery", 1, true, true);
      const first = document.querySelector<HTMLElement>(
        '[data-waiter="first"]',
      )!;
      const second = document.querySelector<HTMLElement>(
        '[data-waiter="second"]',
      )!;
      expectReadable(first);
      expectReadable(second);
      expect(h.audit.events).toHaveLength(0);
      if (timing === "after") {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(first.querySelector('[role="status"]')?.textContent).toBe(
          "Loading",
        );
      }
      h.view.rerender(
        h.tree(action === "replace" ? h.next : h.first, action !== "unmount"),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expectReadable(second);
      expect(h.audit.events).toEqual([{ mountedWithText: false }]);
      if (action === "unmount") {
        h.view.rerender(h.tree(h.next));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
      }
      expectReadable(first);
      expectReadable(second);
      expect(h.audit.events).toEqual([{ mountedWithText: false }]);
      await h.settle();
      expect(h.audit.filled()).toBe(0);
    },
    30000,
  );
}

it("several plans announce one shared download and one shared Retry", async () => {
  const h = await open("steps", 3);
  await waitFor(() =>
    expect(h.audit.events).toEqual([{ mountedWithText: false }]),
  );
  expect(
    [...h.root().querySelectorAll("p")].filter(
      (node) => node.textContent === "Loading",
    ),
  ).toHaveLength(3);
  expect(h.audit.filled()).toBe(1);
  for (const plan of h.root().children) expectReadable(plan as HTMLElement);
  h.fail();
  await h.settle();
  expect(h.audit.filled()).toBe(0);
  const retries = within(h.root()).getAllByRole("button", {
    name: "Retry",
  });
  expect(retries).toHaveLength(3);
  h.hold();
  fireEvent.click(retries[0]!);
  await waitFor(() => expect(h.audit.events).toHaveLength(2));
  expect(h.audit.filled()).toBe(1);
  for (const plan of h.root().children) expectReadable(plan as HTMLElement);
  expect(h.audit.events.every((event) => !event.mountedWithText)).toBe(true);
  await h.settle();
  expect(h.audit.filled()).toBe(0);
}, 30000);
