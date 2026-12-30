import { test, expect, type Page } from "@playwright/test";
import { compareStyles } from "./style-comparison";

const focusResets = {
  universal: ":focus { outline: none }",
  controls:
    "button:focus, input:focus, textarea:focus, select:focus, a:focus, summary:focus, div:focus { outline: none }",
  application:
    ".app button:focus, .app input:focus, .app textarea:focus, .app select:focus, .app a:focus, .app summary:focus, .app div:focus { outline: none }",
};
async function reset(page: Page, rule: string, first: boolean) {
  await page
    .locator("body")
    .evaluate((element) => element.classList.add("app"));
  await page
    .locator('style[data-vite-dev-id$="/src/react/styles.css"]')
    .evaluate(
      (sheet, { first, rule }) => {
        const reset = document.createElement("style");
        reset.textContent = rule;
        if (first) sheet.before(reset);
        else document.head.append(reset);
      },
      { first, rule },
    );
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
}
for (const skin of ["neutral", "antd"])
  for (const [name, rule] of Object.entries(focusResets))
    for (const first of [false, true])
      test(`${skin}: ${name} focus reset before=${first} retains outer and inset rings`, async ({
        page,
      }) => {
        await page.goto(
          `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=${skin}`,
        );
        await expect(page.locator("#gallery-button")).toBeVisible();
        await reset(page, rule, first);
        for (const selector of [
          "#gallery-button",
          "#gallery-unavailable",
          '#host [data-library-controls] input:not([type="checkbox"])',
          "#host [data-library-controls] textarea",
          "#gallery-select",
          "#gallery-link",
          '#host [data-library-controls] input[type="checkbox"]',
          "#host .wp-transcript",
        ]) {
          const target = page.locator(selector).first();
          await page.keyboard.press("Tab");
          await target.focus();
          await expect(target).toBeFocused();
          const ring = await compareStyles(target, [
            "outline-style",
            "outline-width",
            "outline-color",
            "outline-offset",
          ]);
          expect(ring.actual, selector).toEqual(ring.baseline);
          if (name !== "application") {
            expect(ring.actual["outline-style"], selector).toBe("solid");
            expect(
              parseFloat(ring.actual["outline-width"]!),
              selector,
            ).toBeGreaterThanOrEqual(2);
          }
        }
        await page
          .getByRole("button", { name: "Message outline", exact: true })
          .click();
        const link = page.locator("#host nav[data-outline] a").first();
        await page.keyboard.press("Tab");
        await link.focus();
        expect(
          await link.evaluate(
            (element) => getComputedStyle(element).outlineOffset,
          ),
        ).toBe("-2px");
        expect(
          await link.evaluate(
            (element) => getComputedStyle(element).outlineStyle,
          ),
        ).toBe("solid");
        expect(
          await link.evaluate((element) =>
            parseFloat(getComputedStyle(element).outlineWidth),
          ),
        ).toBeGreaterThanOrEqual(2);
        await expect(link).toBeFocused();
        await page
          .getByRole("button", { name: "Open drawer", exact: true })
          .click();
        const drawer = page.getByRole("dialog", { name: "Style drawer" });
        await expect(drawer).toBeVisible();
        await page.keyboard.press("Tab");
        await drawer.focus();
        expect(
          await drawer.evaluate(
            (element) => getComputedStyle(element).outlineOffset,
          ),
        ).toBe("-2px");
        expect(
          await drawer.evaluate(
            (element) => getComputedStyle(element).outlineStyle,
          ),
        ).toBe(name === "application" ? "none" : "solid");
        expect(
          await drawer.evaluate((element) =>
            parseFloat(getComputedStyle(element).outlineWidth),
          ),
        ).toBeGreaterThanOrEqual(2);
        await expect(drawer).toBeFocused();
        await drawer.evaluate((element) => {
          const rail = document.createElement("nav");
          rail.className = "wp-rail";
          rail.setAttribute("data-wp-owned", "");
          const details = document.createElement("details");
          details.setAttribute("data-wp-owned", "");
          const summary = document.createElement("summary");
          summary.setAttribute("data-wp-owned", "");
          summary.textContent = "Focus inset probe";
          details.append(summary);
          rail.append(details);
          element.append(rail);
        });
        const summary = drawer.getByText("Focus inset probe");
        await summary.focus();
        expect(
          await summary.evaluate(
            (element) => getComputedStyle(element).outlineOffset,
          ),
        ).toBe("-2px");
        expect(
          await summary.evaluate(
            (element) => getComputedStyle(element).outlineStyle,
          ),
        ).toBe(name === "application" ? "none" : "solid");
        expect(
          await summary.evaluate((element) =>
            parseFloat(getComputedStyle(element).outlineWidth),
          ),
        ).toBeGreaterThanOrEqual(2);
        await expect(summary).toBeFocused();
      });
