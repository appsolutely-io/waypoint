import { compareStyles } from "./style-comparison";
import { test, expect, type Page } from "@playwright/test";

import { minimumAntd } from "./antd-peer";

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

test("antd buttons retain their stock label layout", async ({ page }) => {
  await open(page, "antd");
  const display = await compareStyles(page.locator("#gallery-button"), [
    "display",
  ]);
  expect(display.baseline.display).toBe(
    minimumAntd ? "inline-block" : "inline-flex",
  );
  expect(display.actual).toEqual(display.baseline);
});

test("antd fields retain the historical inner border and textarea minimum", async ({
  page,
}) => {
  await open(page, "antd");
  const gallery = page.locator("[data-library-controls]");
  for (const [selector, property, value] of [
    [".ant-picker input", "border-top-width", "1px"],
    [".ant-picker", "height", "34px"],
    ["textarea", "min-height", "24px"],
  ] as const) {
    const sizes = await compareStyles(gallery.locator(selector), [property]);
    expect(sizes.baseline[property]).toBe(value);
    expect(sizes.actual).toEqual(sizes.baseline);
  }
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

for (const prefix of ["ant", "custom", "wp-antd"])
  test(`reduced motion with ${prefix} primitives alone stops vendor effects but leaves drawer content alone`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/host-styles.html?skin=antd&controls=1&primitives=1&popup=1&prefix=${prefix}`,
    );
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Style drawer" });
    const host = dialog.getByRole("textbox", { name: "Host drawer date" });
    await host.evaluate((node) => {
      node.style.transitionDuration = "2s";
    });
    await dialog
      .getByRole("textbox", { name: "Drawer date", exact: true })
      .click();
    const popup = `.wp-ui-owned.${prefix}-picker-dropdown`;
    await expect(dialog.locator(popup)).toBeVisible();
    await expect(host).toHaveCSS("transition-duration", "2s");
    for (const selector of [
      `.wp-checkbox-owned .${prefix}-checkbox-inner`,
      ".wp-picker-owned",
      `.wp-picker-owned .${prefix}-picker-suffix`,
      `.wp-drawer-owned > .${prefix}-drawer-mask`,
      popup,
      `.wp-ui-owned .${prefix}-picker-panel-container`,
      `.wp-ui-owned .${prefix}-picker-header-next-btn`,
    ]) {
      const target = page.locator(selector).first();
      const durations = await target.evaluate((node) => {
        if (node instanceof HTMLElement) node.style.transitionDuration = "2s";
        const style = getComputedStyle(node);
        return [
          style.transitionDuration,
          style.animationDuration,
          getComputedStyle(node, "::after").transitionDuration,
        ];
      });
      expect.soft(durations, selector).toEqual(["0s", "0s", "0s"]);
    }
    // Older drawers wrap the header and body together.
    await dialog.evaluate((node, prefix) => {
      const wrapper = document.createElement("div");
      wrapper.className = `${prefix}-drawer-wrapper-body`;
      wrapper.append(...node.children);
      const portal = document.createElement("div");
      portal.style.transitionDuration = "2s";
      node.append(wrapper, portal);
    }, prefix);
    await expect(dialog.locator(":scope > div:last-child")).toHaveCSS(
      "transition-duration",
      "2s",
    );
    expect(
      await host.evaluate((node) => getComputedStyle(node).transitionDuration),
    ).toBe("2s");
  });
