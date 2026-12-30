import { test, expect } from "@playwright/test";
import { compareStyles } from "./style-comparison";

for (const skin of ["neutral", "antd"])
  for (const first of [false, true])
    for (const state of ["normal", "hover", "unavailable"]) {
      test(`${skin}: host colors before=${first} keep historical precedence in ${state}`, async ({
        page,
      }) => {
        await page.goto(
          `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=${skin}`,
        );
        await expect(page.locator("#gallery-button")).toBeVisible();
        const button = page.locator(
          state === "unavailable" ? "#gallery-unavailable" : "#gallery-button",
        );
        if (state === "hover") await button.hover();
        const targets = [
          button,
          page.locator("#gallery-primary"),
          page
            .locator(
              '#host [data-library-controls] input:not([type="checkbox"])',
            )
            .first(),
          page.locator("#host [data-library-controls] textarea"),
          page.locator("#gallery-select"),
          page.locator("#gallery-link"),
        ];
        await page
          .locator("body")
          .evaluate((element) => element.classList.add("app"));
        const sheet = page.locator(
          'style[data-vite-dev-id$="/src/react/styles.css"]',
        );
        await sheet.evaluate((element, first) => {
          const host = document.createElement("style");
          host.textContent =
            ".app input,.app textarea,.app select,.app a{background:#0a5c36;color:#fff}.app button{color:white;background:navy}";
          if (first) element.before(host);
          else document.head.append(host);
        }, first);
        for (const target of targets) {
          const colors = await compareStyles(target, [
            "color",
            "background-color",
          ]);
          expect(colors.actual).toEqual(colors.baseline);
        }
      });
    }

for (const skin of ["neutral", "antd"])
  test(`${skin}: host-owned classes isolate non-control styling`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&rail=1&skin=${skin}`,
    );
    await expect(page.locator("#host .wp-rail ul").first()).toBeVisible();
    await page
      .locator("body")
      .evaluate((element) => element.classList.add("app"));
    const targets = [
      ["#host .wp-shell", "padding-top"],
      ["#host .wp-rail ul", "list-style-type"],
      ['#host [data-part="topBar"] h2', "margin-top"],
      ["#host span[data-wp-owned]", "color"],
    ] as const;
    const read = () =>
      Promise.all(
        targets.map(([selector, property]) =>
          compareStyles(page.locator(selector).first(), [property]),
        ),
      );
    const before = await read();
    const broad = await page.addStyleTag({
      content:
        ".app div{padding-top:11px}.app ul{list-style-type:square}.app h2{margin-top:19px}.app span{color:rgb(3, 47, 19)}",
    });
    for (const { actual, baseline } of await read())
      expect(actual).toEqual(baseline);
    await broad.evaluate((element) => {
      element.textContent =
        ".app .host-box{padding-top:11px}.app .host-list{list-style-type:square}.app .host-heading{margin-top:19px}.app .host-label{color:rgb(3, 47, 19)}";
    });
    expect(await read()).toEqual(before);
  });
