import { test, expect } from "@playwright/test";

for (const forced of [false, true])
  test(`late antd sheets preserve owned framing and unavailable controls, forced=${forced}`, async ({
    page,
  }) => {
    if (forced) await page.emulateMedia({ forcedColors: "active" });
    await page.goto(
      "/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=antd",
    );
    const button = page.locator("#gallery-button");
    await expect(button).toBeVisible();
    await button
      .locator("span")
      .last()
      .evaluate((element) => {
        element.textContent =
          "A long action name that must wrap without hiding its content ".repeat(
            12,
          );
      });
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Style drawer" }),
    ).toBeVisible();
    const expectedTone = await page
      .locator("#gallery-unavailable")
      .evaluate((element) => {
        const probe = document.createElement("span");
        probe.style.color = matchMedia("(forced-colors: active)").matches
          ? "GrayText"
          : "var(--wp-muted)";
        element.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      });
    const vendor = await page.locator("style[data-css-hash]").allTextContents();
    expect(vendor.some((css) => css.includes("ant-drawer-inline"))).toBe(true);
    expect(vendor.some((css) => css.includes("ant-btn"))).toBe(true);
    for (const content of vendor) await page.addStyleTag({ content });
    await page.addStyleTag({
      content:
        ".waypoint, .waypoint *{transition:none!important;animation:none!important}",
    });
    expect(
      await page
        .locator(".ant-drawer-inline")
        .evaluate((element) => getComputedStyle(element).position),
    ).toBe("fixed");
    await page
      .getByRole("dialog", { name: "Style drawer" })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    const unavailable = page.locator("#gallery-unavailable");
    await unavailable.hover();
    expect(
      await unavailable.evaluate((element) => getComputedStyle(element).color),
    ).toBe(expectedTone);
    expect(
      await unavailable.evaluate((element) => getComputedStyle(element).cursor),
    ).toBe("not-allowed");
    const size = await button.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      minimum: parseFloat(
        getComputedStyle(element).getPropertyValue("--wp-btn"),
      ),
    }));
    expect(size.height).toBeGreaterThan(size.minimum);
    expect(
      await button.evaluate((element) => getComputedStyle(element).whiteSpace),
    ).toBe("normal");
  });

for (const state of [
  "",
  "controlSize=small",
  "controlSize=large",
  "inputError=1",
  "disabledControls=1",
  "dark=1",
]) {
  test(`antd fields preserve their layout in either stylesheet order (${state || "default"})`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?skin=antd&controls=1&${state}`,
    );
    const gallery = page.locator("[data-library-controls]");
    await expect(gallery).toBeVisible();
    const readFields = () =>
      gallery.evaluate((root) => ({
        inputDisplay: getComputedStyle(
          root.querySelector("input.wp-antd-input")!,
        ).display,
        checkboxAlignment: getComputedStyle(
          root.querySelector("label.wp-antd-checkbox")!,
        ).alignItems,
        textareaMinimum: getComputedStyle(
          root.querySelector("textarea.wp-antd-textarea")!,
        ).minBlockSize,
      }));
    await page.addStyleTag({
      content: ".waypoint * { transition: none !important; }",
    });
    const normal = await readFields();
    expect(normal).toEqual({
      inputDisplay: "block",
      checkboxAlignment: "center",
      textareaMinimum: "24px",
    });

    const vendor = await page.locator("style[data-css-hash]").allTextContents();
    expect(vendor.some((css) => css.includes("ant-input"))).toBe(true);
    expect(vendor.some((css) => css.includes("ant-checkbox-wrapper"))).toBe(
      true,
    );
    for (const content of vendor) await page.addStyleTag({ content });
    expect(await readFields()).toEqual(normal);
  });
}
