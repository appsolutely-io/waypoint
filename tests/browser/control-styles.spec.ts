import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";

async function open(page: Page, skin: string): Promise<void> {
  await page.goto(
    `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=${skin}`,
  );
  await expect(page.locator("#gallery-button")).toBeVisible();
}

for (const skin of ["neutral", "antd"])
  test(`outline links keep full-row targets and inline text spacing: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await page.screenshot({
      path: test.info().outputPath("owned-controls.png"),
      fullPage: true,
    });
    await page
      .locator("#host")
      .getByRole("button", { name: "Message outline", exact: true })
      .click();
    const link = page.locator("#host nav[data-outline] a").first();
    await expect(link).toBeVisible();
    const box = await link.evaluate((element) => {
      const prefix = element.firstChild!;
      const range = document.createRange();
      range.setStart(prefix, prefix.textContent!.length - 1);
      range.setEnd(prefix, prefix.textContent!.length);
      return {
        display: getComputedStyle(element).display,
        width: element.getBoundingClientRect().width,
        row: element.parentElement!.getBoundingClientRect().width,
        space: range.getBoundingClientRect().width,
      };
    });
    expect(box.display).toBe("block");
    expect(box.width).toBeGreaterThanOrEqual(box.row - 1);
    expect(box.space).toBeGreaterThan(0);
  });

test("type and pseudo-class resets retain neutral paint and unavailable cursor", async ({
  page,
}) => {
  await open(page, "neutral");
  const read = () =>
    page
      .locator("#gallery-button, #gallery-unavailable")
      .evaluateAll((elements) =>
        elements.map((element) => {
          const style = getComputedStyle(element);
          return {
            background: style.backgroundColor,
            border: style.borderTopWidth,
            cursor: style.cursor,
            padding: style.padding,
          };
        }),
      );
  const before = await read();
  expect(before[1]!.cursor).toBe("not-allowed");
  await page.addStyleTag({
    content:
      "button,[type='button'],[type='reset'],[type='submit']{background-color:transparent;background-image:none}button:not(:disabled),[type='button']:not(:disabled){cursor:pointer}",
  });
  expect(await read()).toEqual(before);
});

test("antd buttons retain their flex label layout", async ({ page }) => {
  await open(page, "antd");
  expect(
    await page
      .locator("#gallery-button")
      .evaluate((element) => getComputedStyle(element).display),
  ).toBe("inline-flex");
});

test("antd fields retain the historical inner border and textarea minimum", async ({
  page,
}) => {
  await open(page, "antd");
  await page.addStyleTag({
    content:
      ".waypoint * { transition: none !important; animation: none !important; }",
  });
  const reference = readFileSync(
    new URL("./natural-controls-baseline.css", import.meta.url),
    "utf8",
  );
  const measured = await page
    .locator("[data-library-controls]")
    .evaluate((root, reference) => {
      const read = () => ({
        border: getComputedStyle(root.querySelector(".ant-picker input")!)
          .borderTopWidth,
        pickerHeight: root.querySelector(".ant-picker")!.getBoundingClientRect()
          .height,
        textareaMinimum: getComputedStyle(root.querySelector("textarea")!)
          .minHeight,
      });
      const sheet = document.querySelector<HTMLStyleElement>(
        'style[data-vite-dev-id$="/src/react/styles.css"]',
      )!;
      const current = sheet.textContent;
      const actual = read();
      try {
        sheet.textContent = reference;
        return { actual, baseline: read() };
      } finally {
        sheet.textContent = current;
      }
    }, reference);
  expect(measured).toEqual({
    baseline: { border: "1px", pickerHeight: 34, textareaMinimum: "24px" },
    actual: { border: "1px", pickerHeight: 34, textareaMinimum: "24px" },
  });
});

test.describe("coarse antd controls", () => {
  test.use({ hasTouch: true });
  test("textarea and picker retain a 44px target", async ({ page }) => {
    await open(page, "antd");
    for (const selector of [
      "[data-library-controls] textarea.ant-input",
      "[data-library-controls] .ant-picker",
    ]) {
      const control = page.locator(selector);
      await expect(
        page.locator(
          `${selector}[data-wp-owned], ${selector} input[data-wp-owned]`,
        ),
      ).toHaveCount(1);
      expect(
        await control.evaluate((element) =>
          parseFloat(getComputedStyle(element).minHeight),
        ),
      ).toBeGreaterThanOrEqual(44);
    }
  });
});

test("reduced motion covers vendor waves inside owned checkbox labels", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "antd");
  const durations = await page
    .locator("[data-library-controls] .ant-checkbox-wrapper")
    .evaluate((element) => {
      const wave = document.createElement("div");
      wave.className = "ant-wave";
      wave.style.animationDuration = "2s";
      wave.style.transitionDuration = "2s";
      element.append(wave);
      const style = getComputedStyle(wave);
      const result = {
        animation: style.animationDuration,
        transition: style.transitionDuration,
      };
      wave.remove();
      return result;
    });
  expect(durations).toEqual({ animation: "0s", transition: "0s" });
});
