import { test, expect } from "@playwright/test";
import { titles } from "../support/plan-presentation";

for (const width of [390, 1440])
  for (const scheme of ["light", "dark"])
    for (const locale of ["en", "zh-Hans"])
      for (const items of ["labels", "values", "mixed"])
        test(`confirmation keeps changes inspectable: ${items} ${width} ${scheme} ${locale}`, async ({
          page,
        }, testInfo) => {
          await page.setViewportSize({ width, height: 900 });
          const query = new URLSearchParams({ items, scheme, locale });
          await page.goto(`/tests/browser/confirmation.html?${query}`);
          const panel = page.locator("[data-plan]");
          const apply = panel.getByRole("button", {
            name: locale === "en" ? "Apply updates" : "应用更新",
            exact: true,
          });
          await expect(apply).toBeEnabled();
          for (const pair of titles)
            for (const value of pair)
              await expect(
                panel.locator("dd").filter({ hasText: value }).first(),
              ).toBeVisible();
          const steps = panel.locator('[data-part="stepRow"]');
          await expect(steps).toHaveCount(2);
          if (items === "values") {
            await expect(steps.first()).not.toContainText(titles[0][0]);
          } else {
            await expect(steps.first()).toContainText(titles[0][0]);
            await expect(steps.last()).toContainText(titles[1][1]);
          }
          await page.evaluate(() => document.fonts.ready);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
          ).toBe(true);
          const clipped = await panel.evaluate((root) =>
            [...root.querySelectorAll("dt, dd, strong, button")]
              .filter(
                (element) => element.scrollWidth > element.clientWidth + 1,
              )
              .map((element) => element.tagName),
          );
          expect(clipped).toEqual([]);
          await apply.scrollIntoViewIfNeeded();
          await expect(apply).toBeInViewport({ ratio: 1 });
          const exposed = await apply.evaluate((button) => {
            const rect = button.getBoundingClientRect();
            const hit = document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            );
            return button === hit || button.contains(hit);
          });
          expect(exposed).toBe(true);
          await page.screenshot({
            path: testInfo.outputPath("confirmation.png"),
            fullPage: true,
          });
        });
