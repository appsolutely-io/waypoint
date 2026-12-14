import { expect, test, type Locator, type Page } from "@playwright/test";
import { chunkModules, chunkParts, chunkRegions } from "../support/chunk-parts";

async function expectReadable(root: Locator) {
  await expect(root.getByText("Loading", { exact: true })).toBeVisible();
  expect((await root.ariaSnapshot()).match(/\bLoading\b/g) ?? []).toHaveLength(
    1,
  );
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
for (const part of chunkParts)
  for (const outcome of [
    "success",
    "failure",
    "replacement",
    "several",
  ] as const) {
    if (outcome === "several" && part !== "steps") continue;
    test(`${part} readable loading: ${outcome}`, async ({ page }) => {
      let release!: () => void;
      let held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let fail = false;
      await page.route(
        `**/src/react/${chunkModules[part]}.tsx*`,
        async (route) => {
          await held;
          if (fail) await route.abort("failed");
          else await route.continue();
        },
      );
      const query = new URLSearchParams({ part });
      if (outcome === "several") query.set("several", "1");
      await page.goto(`/tests/browser/chunk-loading.html?${query}`);
      const root = page.locator(chunkRegions[part]);
      if (part === "outline")
        await page
          .getByRole("button", { name: "Message outline", exact: true })
          .click();
      else
        await page
          .getByRole("button", { name: "Keep focus", exact: true })
          .focus();
      try {
        if (outcome === "several") {
          const plans = root.locator(":scope > div");
          await expect(plans).toHaveCount(3);
          for (const plan of await plans.all()) await expectReadable(plan);
          await expectLoadingCount(page, 3);
        } else await expectReadable(root);
        const focused = await page.evaluate(
          () => document.activeElement?.textContent,
        );
        const loading = root.getByText("Loading", { exact: true }).first();
        await expect(loading).toBeVisible();
        const size = await loading.evaluate((node) => ({
          font: getComputedStyle(node).fontSize,
          margin: getComputedStyle(node).marginBottom,
        }));
        if (outcome === "replacement") {
          await page
            .getByRole("button", { name: "Replace client", exact: true })
            .click();
          if (part === "outline") {
            const button = root.getByRole("button", {
              name: "Message outline",
              exact: true,
            });
            await expect(button).toHaveAttribute("aria-expanded", "false");
            await expect(
              root.getByText("Loading", { exact: true }),
            ).toHaveCount(0);
            await button.click();
          }
          await expectReadable(root);
        }
        if (outcome === "failure" || outcome === "several") fail = true;
        release();
        await expect(root.getByText("Loading", { exact: true })).toHaveCount(0);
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
          await expect(retry).toBeFocused();
          if (outcome === "several") {
            for (const plan of await root.locator(":scope > div").all())
              await expectReadable(plan);
            await expectLoadingCount(page, 3);
          } else await expectReadable(root);
          const statuses = root
            .getByRole("status")
            .filter({ hasText: /^Loading$/ });
          await expect(statuses).toHaveCount(outcome === "several" ? 3 : 1);
          expect(
            await statuses.evaluateAll((nodes) =>
              nodes.some((node) => !!node.closest('[role="alert"]')),
            ),
          ).toBe(false);
          release();
          await expect(retry).toHaveCount(0);
          if (part === "recovery")
            await expect(root.locator("h3").first()).toBeFocused();
          await expect(root.getByText("Loading", { exact: true })).toHaveCount(
            0,
          );
        } else if (outcome !== "replacement")
          expect(
            await page.evaluate(() => document.activeElement?.textContent),
          ).toBe(focused);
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
        await expect(root.getByText("Loading", { exact: true })).toHaveCount(0);
        expect(size.font).toBe("16px");
        expect(size.margin).toBe("16px");
      } finally {
        release();
      }
    });
  }

async function openPair(page: Page, visibility = "visible") {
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
    paired: "1",
    visibility,
  });
  await page.goto(`/tests/browser/chunk-loading.html?${query}`);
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
for (const hiddenBy of ["dialog", "details"])
  test(`without checkVisibility a closed ${hiddenBy} leaves its visible peer readable`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(Element.prototype, "checkVisibility");
    });
    const h = await openPair(page, hiddenBy);
    try {
      expect(
        await page.evaluate(() => typeof Element.prototype.checkVisibility),
      ).toBe("undefined");
      await expectReadable(h.second);
      await expectLoadingCount(page, 1);
    } finally {
      h.release();
    }
    await expect(h.second.getByText("Loading", { exact: true })).toHaveCount(0);
  });

for (const visibility of [
  "hidden",
  "inert",
  "aria-hidden",
  "css-hidden",
  "css-invisible",
])
  test(`a first ${visibility} recovery and its peer stay readable when revealed`, async ({
    page,
  }) => {
    const h = await openPair(page, visibility);
    try {
      await expectReadable(h.second);
      await expectLoadingCount(page, 1);
      await page
        .getByRole("button", { name: "Reveal first", exact: true })
        .click();
      await expectReadable(h.first);
      await expectReadable(h.second);
      await expectLoadingCount(page, 2);
    } finally {
      h.release();
    }
    await expect(h.second.getByText("Loading", { exact: true })).toHaveCount(0);
  });

for (const timing of ["before", "after"] as const)
  for (const action of timing === "before"
    ? ["unmount", "replace"]
    : ["unmount", "replace", "hide", "inert"])
    test(`a pending recovery can ${action} ${timing} its peer is inspected without silencing it`, async ({
      page,
    }) => {
      const h = await openPair(page);
      try {
        if (timing === "after") {
          await expectReadable(h.first);
          await expectReadable(h.second);
          await expectLoadingCount(page, 2);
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
        await expectLoadingCount(page, 2);
      } finally {
        h.release();
      }
      await expect(h.second.getByText("Loading", { exact: true })).toHaveCount(
        0,
      );
    });
