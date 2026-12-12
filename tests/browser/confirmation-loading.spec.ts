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
