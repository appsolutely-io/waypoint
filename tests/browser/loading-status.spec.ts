import { expect, test, type Locator, type Page } from "@playwright/test";

async function expectReadable(root: Locator) {
  expect((await root.ariaSnapshot()).match(/\bLoading\b/g) ?? []).toHaveLength(
    1,
  );
}
import {
  loadingModules,
  loadingParts,
  loadingRegions,
} from "../support/loading-parts";

for (const part of loadingParts) {
  for (const outcome of [
    "success",
    "failure",
    "replacement",
    "several",
  ] as const) {
    if (outcome === "several" && part !== "steps") continue;
    test(`${part} waiting status: ${outcome}`, async ({ page }) => {
      let release!: () => void;
      let held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let fail = false;
      await page.route(
        `**/src/react/${loadingModules[part]}.tsx*`,
        async (route) => {
          await held;
          if (fail) await route.abort("failed");
          else await route.continue();
        },
      );
      const query = new URLSearchParams({ part });
      if (outcome === "several") query.set("several", "1");
      await page.goto(`/tests/browser/loading-status.html?${query}`);
      const root = page.locator(loadingRegions[part]);
      if (part === "outline")
        await page
          .getByRole("button", { name: "Message outline", exact: true })
          .click();
      else
        await page
          .getByRole("button", { name: "Keep focus", exact: true })
          .focus();
      await expect
        .poll(() => page.evaluate(() => window.waitingAudit.events))
        .toEqual([{ mountedWithText: false }]);
      await expect
        .poll(() => page.evaluate(() => window.waitingAudit.filled()))
        .toBe(1);
      expect(await page.evaluate(() => window.waitingAudit.insideAlert())).toBe(
        false,
      );
      if (outcome === "several") {
        const plans = root.locator(":scope > div");
        await expect(plans).toHaveCount(3);
        for (const plan of await plans.all()) await expectReadable(plan);
        await expectLoadingCount(page, 3);
      } else await expectReadable(root);
      const focused = await page.evaluate(
        () => document.activeElement?.textContent,
      );
      const paragraph = root
        .locator("p")
        .filter({ hasText: /^Loading$/ })
        .first();
      await expect(paragraph).toBeVisible();
      const size = await paragraph.evaluate((node) => ({
        font: getComputedStyle(node).fontSize,
        margin: getComputedStyle(node).marginBottom,
      }));
      if (outcome === "replacement") {
        await page
          .getByRole("button", { name: "Replace client", exact: true })
          .click();
        await expect
          .poll(() => page.evaluate(() => window.waitingAudit.filled()))
          .toBe(0);
      }
      if (outcome === "failure" || outcome === "several") fail = true;
      release();
      await expect
        .poll(() => page.evaluate(() => window.waitingAudit.filled()))
        .toBe(0);
      if (fail) {
        const retry = root
          .getByRole("button", { name: "Retry", exact: true })
          .first();
        await expect(retry).toBeVisible();
        fail = false;
        held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await retry.focus();
        await retry.press("Enter");
        await expect
          .poll(() => page.evaluate(() => window.waitingAudit.events.length))
          .toBe(2);
        await expect
          .poll(() => page.evaluate(() => window.waitingAudit.filled()))
          .toBe(1);
        await expect(retry).toBeFocused();
        if (outcome === "several") {
          for (const plan of await root.locator(":scope > div").all())
            await expectReadable(plan);
          await expectLoadingCount(page, 3);
        } else await expectReadable(root);
        expect(
          await page.evaluate(() => window.waitingAudit.insideAlert()),
        ).toBe(false);
        release();
        await expect(retry).toHaveCount(0);
        await expect
          .poll(() => page.evaluate(() => window.waitingAudit.filled()))
          .toBe(0);
      } else if (outcome !== "replacement") {
        expect(
          await page.evaluate(() => document.activeElement?.textContent),
        ).toBe(focused);
      }
      const announcements =
        outcome === "failure" || outcome === "several" ? 2 : 1;
      await page
        .getByRole("button", { name: "Toggle part", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Toggle part", exact: true })
        .click();
      if (part === "outline")
        await page
          .getByRole("button", { name: "Message outline", exact: true })
          .click();
      await expect(
        root.locator("p").filter({ hasText: /^Loading$/ }),
      ).toHaveCount(0);
      expect(await page.evaluate(() => window.waitingAudit.events)).toEqual(
        Array.from({ length: announcements }, () => ({
          mountedWithText: false,
        })),
      );
      expect(size.font).toBe("16px");
      expect(size.margin).toBe("16px");
    });
  }
}

declare global {
  interface Window {
    flushWaitingTimers(): void;
  }
}

async function expectLoadingCount(page: Page, count: number) {
  const session = await page.context().newCDPSession(page);
  try {
    const { nodes } = await session.send("Accessibility.getFullAXTree");
    expect(
      nodes.filter(
        (node) =>
          !node.ignored &&
          node.role?.value === "StaticText" &&
          node.name?.value === "Loading",
      ),
    ).toHaveLength(count);
  } finally {
    await session.detach();
  }
}

async function openShared(page: Page, visibility = "visible", paused = false) {
  if (paused)
    await page.addInitScript(() => {
      const timers: WindowOrWorkerGlobalScope = window;
      const schedule = timers.setTimeout.bind(window);
      const cancel = timers.clearTimeout.bind(window);
      const pending = new Map<number, () => void>();
      let held = true;
      timers.setTimeout = (callback, delay, ...args) => {
        if (!held || delay !== 0 || typeof callback !== "function")
          return schedule(callback, delay, ...args);
        const id = schedule(() => {}, 60_000);
        pending.set(id, () => callback(...args));
        return id;
      };
      timers.clearTimeout = (id) => {
        if (id !== undefined) pending.delete(id);
        cancel(id);
      };
      window.flushWaitingTimers = () => {
        held = false;
        for (const [id, run] of pending) {
          cancel(id);
          schedule(run, 0);
        }
        pending.clear();
      };
    });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/src/react/recovery-panel.tsx*", async (route) => {
    await held;
    await route.continue();
  });
  const query = new URLSearchParams({
    part: "recovery",
    shared: "1",
    visibility,
  });
  await page.goto(`/tests/browser/loading-status.html?${query}`);
  const first = page.locator('[data-waiter="first"]');
  const second = page.locator('[data-waiter="second"]');
  await expect(first.locator("p").filter({ hasText: /^Loading$/ })).toHaveCount(
    1,
  );
  await expect(
    second.locator("p").filter({ hasText: /^Loading$/ }),
  ).toHaveCount(1);
  return { first, second, release };
}

for (const hiddenBy of ["dialog", "details"]) {
  test(`without checkVisibility a closed ${hiddenBy} leaves the shared announcement available`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(Element.prototype, "checkVisibility");
    });
    const h = await openShared(page, hiddenBy);
    try {
      expect(
        await page.evaluate(() => typeof Element.prototype.checkVisibility),
      ).toBe("undefined");
      await expect
        .poll(() => page.evaluate(() => window.waitingAudit.events))
        .toEqual([{ mountedWithText: false }]);
      await expect(
        h.first.getByRole("status", { includeHidden: true }),
      ).toHaveText("");
      await expect(h.second.getByRole("status")).toHaveText("Loading");
      await expectReadable(h.second);
      await expectLoadingCount(page, 1);
    } finally {
      h.release();
    }
    await expect(h.second.locator('span[role="status"]')).toHaveText("");
  });
}

for (const visibility of [
  "hidden",
  "inert",
  "aria-hidden",
  "css-hidden",
  "css-invisible",
]) {
  test(`a first ${visibility} recovery leaves a shared wait readable and announceable`, async ({
    page,
  }) => {
    const h = await openShared(page, visibility);
    try {
      await expect
        .poll(() => page.evaluate(() => window.waitingAudit.events))
        .toEqual([{ mountedWithText: false }]);
      await expect(
        h.first.getByRole("status", { includeHidden: true }),
      ).toHaveText("");
      await expect(h.second.getByRole("status")).toHaveText("Loading");
      await expectReadable(h.second);
      await expectLoadingCount(page, 1);
      await page
        .getByRole("button", { name: "Reveal first", exact: true })
        .click();
      await expectReadable(h.first);
      await expectReadable(h.second);
      expect(await page.evaluate(() => window.waitingAudit.events)).toEqual([
        { mountedWithText: false },
      ]);
    } finally {
      h.release();
    }
    await expect(h.second.locator('span[role="status"]')).toHaveText("");
  });
}

for (const timing of ["before", "after"] as const) {
  for (const action of timing === "before"
    ? ["unmount", "replace"]
    : ["unmount", "replace", "hide", "inert"]) {
    test(`a recovery speaker can ${action} ${timing} announcing without silencing its survivor`, async ({
      page,
    }) => {
      const h = await openShared(page, "visible", timing === "before");
      try {
        if (timing === "before") {
          expect(await page.evaluate(() => window.waitingAudit.events)).toEqual(
            [],
          );
          await expectReadable(h.first);
          await expectReadable(h.second);
          await expectLoadingCount(page, 2);
        } else {
          await expect(h.first.getByRole("status")).toHaveText("Loading");
          await expectReadable(h.first);
          await expectReadable(h.second);
        }
        const name =
          action === "unmount"
            ? "Toggle part"
            : action === "replace"
              ? "Replace client"
              : action === "hide"
                ? "Hide first"
                : "Make first inert";
        await page.getByRole("button", { name, exact: true }).click();
        if (timing === "before")
          await page.evaluate(() => window.flushWaitingTimers());
        await expect
          .poll(() => page.evaluate(() => window.waitingAudit.events))
          .toEqual([{ mountedWithText: false }]);
        await expectReadable(h.second);
        if (action === "unmount")
          await page
            .getByRole("button", { name: "Toggle part", exact: true })
            .click();
        if (action === "hide" || action === "inert")
          await page
            .getByRole("button", { name: "Reveal first", exact: true })
            .click();
        await expectReadable(h.first);
        await expectReadable(h.second);
        expect(await page.evaluate(() => window.waitingAudit.events)).toEqual([
          { mountedWithText: false },
        ]);
      } finally {
        h.release();
      }
      await expect(h.second.locator('span[role="status"]')).toHaveText("");
    });
  }
}
