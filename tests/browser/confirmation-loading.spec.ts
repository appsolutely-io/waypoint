import { test, expect } from "@playwright/test";

for (const width of [390, 1440])
  for (const scheme of ["light", "dark"])
    for (const dir of ["ltr", "rtl"])
      for (const chunk of ["confirmation-view", "blocks"])
        test(`local failed load: ${chunk} ${width} ${scheme} ${dir}`, async ({
          page,
        }, testInfo) => {
          await page.setViewportSize({ width, height: 900 });
          let requests = 0;
          let finish!: () => void;
          const pending = new Promise<void>((resolve) => {
            finish = resolve;
          });
          await page.route(`**/src/react/${chunk}.tsx*`, async (route) => {
            requests++;
            if (requests <= 2) await route.abort("failed");
            else {
              await pending;
              await route.continue();
            }
          });
          const query = new URLSearchParams({ items: "labels", scheme, dir });
          await page.goto(`/tests/browser/confirmation.html?${query}`);
          const panel = page.locator("[data-plan]");
          const retry = panel.getByRole("button", {
            name: "Retry",
            exact: true,
          });
          await expect(retry).toBeVisible();
          await expect(
            page.getByRole("textbox", { name: "Message", exact: true }),
          ).toBeVisible();
          if (chunk === "blocks") {
            const apply = panel.getByRole("button", {
              name: "Apply updates",
              exact: true,
            });
            await expect(apply).toHaveAttribute("aria-disabled", "true");
            await expect(apply).toHaveAccessibleDescription(
              /changes.*shown|values.*shown/i,
            );
          } else
            await expect(panel.locator('[data-part="stepRow"]')).toHaveCount(2);
          await page.screenshot({
            path: testInfo.outputPath("failed.png"),
            fullPage: true,
          });
          await retry.focus();
          await retry.press("Enter");
          await expect.poll(() => requests).toBe(2);
          await expect(retry).not.toHaveAttribute("aria-busy", "true");
          await expect(retry).toBeFocused();
          await retry.press("Enter");
          await expect.poll(() => requests).toBe(3);
          await expect(retry).toHaveAttribute("aria-busy", "true");
          await expect(retry).toBeFocused();
          finish();
          await expect(retry).toHaveCount(0);
          await expect(
            panel.getByRole("button", { name: "Apply updates", exact: true }),
          ).not.toHaveAttribute("aria-disabled", "true");
          expect(
            await panel.evaluate((root) =>
              root.contains(document.activeElement),
            ),
          ).toBe(true);
        });

for (const width of [320, 390, 1440])
  for (const scheme of ["light", "dark"])
    for (const dir of ["ltr", "rtl"])
      test(`long values stay readable: ${width} ${scheme} ${dir}`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 900 });
        const query = new URLSearchParams({ long: "1", scheme, dir });
        await page.goto(`/tests/browser/confirmation.html?${query}`);
        const values = page.locator("[data-plan] dd");
        await expect(values).toHaveCount(3);
        await page.evaluate(() => document.fonts.ready);
        expect(
          await values.evaluateAll((elements) =>
            elements.map((element) => {
              const rect = element.getBoundingClientRect();
              const panel = element
                .closest("[data-plan]")!
                .getBoundingClientRect();
              return {
                wraps: element.scrollWidth <= element.clientWidth + 1,
                inside: rect.left >= panel.left && rect.right <= panel.right,
              };
            }),
          ),
        ).toEqual(
          Array.from({ length: 3 }, () => ({ wraps: true, inside: true })),
        );
        const arrow = page.locator(
          '[data-part="stepRow"] dd [aria-hidden="true"]',
        );
        await expect(arrow).toHaveText("→");
        const bounds = await arrow.boundingBox();
        expect(bounds!.width).toBeGreaterThan(0);
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        await page.screenshot({
          path: testInfo.outputPath("long-values.png"),
          fullPage: true,
        });
      });

for (const width of [390, 1440])
  for (const scheme of ["light", "dark"])
    test(`complete confirmation failure retains step values: ${width} ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.route("**/src/react/confirmation-view.tsx*", (route) =>
        route.abort("failed"),
      );
      const query = new URLSearchParams({ items: "values", scheme });
      await page.goto(`/tests/browser/confirmation.html?${query}`);
      const panel = page.locator("[data-plan]");
      await expect(
        panel.getByRole("button", { name: "Retry", exact: true }),
      ).toBeVisible();
      await expect(panel.locator("[data-plan-values]")).toContainText(
        "Original heading",
      );
      await expect(panel.locator("[data-plan-values]")).toContainText(
        "Revised summary",
      );
      await page.screenshot({
        path: testInfo.outputPath("complete-confirmation-failed.png"),
        fullPage: true,
      });
    });

for (const scheme of ["light", "dark"])
  for (const comparison of ["rtl", "ltr", "mixed"])
    test(`comparison points from old to new in an RTL page: ${comparison} ${scheme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width: 390, height: 900 });
      const query = new URLSearchParams({
        items: "labels",
        comparison,
        scheme,
        dir: "rtl",
      });
      await page.goto(`/tests/browser/confirmation.html?${query}`);
      const row = page.locator('[data-part="stepRow"] dd');
      await expect(row).toHaveCount(1);
      await page.evaluate(() => document.fonts.ready);
      const direction = await row.evaluate((element) => {
        const arrow = element.querySelector('[aria-hidden="true"]')!;
        const range = document.createRange();
        range.setStart(element, 0);
        range.setEndBefore(arrow);
        const before = range.getBoundingClientRect();
        range.setStartAfter(arrow);
        range.setEnd(element, element.childNodes.length);
        const after = range.getBoundingClientRect();
        const center = arrow.getBoundingClientRect();
        return {
          before: before.x + before.width / 2,
          after: after.x + after.width / 2,
          arrow: center.x + center.width / 2,
          pointsRight: arrow.textContent === "→",
        };
      });
      expect(
        direction.pointsRight
          ? direction.before < direction.arrow &&
              direction.arrow < direction.after
          : direction.after < direction.arrow &&
              direction.arrow < direction.before,
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath("rtl-comparison.png"),
        fullPage: true,
      });
    });

for (const width of [390, 1440])
  test(`complete confirmation arrival preserves the reader on a step link: ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/src/react/confirmation-view.tsx*", async (route) => {
      await pending;
      await route.continue();
    });
    await page.goto("/tests/browser/confirmation.html?items=values");
    const steps = page.locator("[data-plan-values]");
    await expect(steps).toContainText("Original heading");
    const link = steps.getByRole("link").first();
    await link.focus();
    const scroll = await page.evaluate(() => scrollY);
    release();
    await expect(page.locator("[data-confirmation]")).toBeVisible();
    await expect(steps).not.toContainText("Original heading");
    await expect(link).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(scroll);
    await expect(
      page.locator('[data-confirmation] [role="status"]'),
    ).toHaveText("");
  });
