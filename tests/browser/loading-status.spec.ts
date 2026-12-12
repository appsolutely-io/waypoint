import { expect, test } from "@playwright/test";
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
