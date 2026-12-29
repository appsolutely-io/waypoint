import { test, expect, type Locator } from "@playwright/test";

async function paint(target: Locator): Promise<string[]> {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.backgroundColor, style.color];
  });
}
for (const skin of ["neutral", "antd"])
  for (const first of [false, true])
    for (const state of ["normal", "hover", "unavailable"]) {
      test(`${skin}: paired host colors before=${first} remain coherent in ${state}`, async ({
        page,
      }) => {
        await page.goto(
          `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=${skin}`,
        );
        await expect(page.locator("#gallery-button")).toBeVisible();
        await page.addStyleTag({
          content:
            ".waypoint, .waypoint * { transition: none !important; animation: none !important; }",
        });
        const button = page.locator(
          state === "unavailable" ? "#gallery-unavailable" : "#gallery-button",
        );
        if (state === "hover") await button.hover();
        const targets = [
          button,
          page
            .locator(
              '#host [data-library-controls] input:not([type="checkbox"])',
            )
            .first(),
          page.locator("#host [data-library-controls] textarea"),
          page.locator("#gallery-select"),
          page.locator("#gallery-link"),
        ];
        const before = await Promise.all(targets.map(paint));
        const css = await page
          .locator('style[data-vite-dev-id$="/src/react/styles.css"]')
          .evaluate((element: HTMLStyleElement) => {
            element.sheet!.disabled = true;
            return element.textContent!;
          });
        await page
          .locator("body")
          .evaluate((element) => element.classList.add("app"));
        const host =
          ".app button,.app input,.app textarea,.app select,.app a{background:#0a5c36;color:#fff}";
        for (const content of first ? [host, css] : [css, host])
          await page.addStyleTag({ content });
        for (const [index, target] of targets.entries()) {
          const after = await paint(target);
          if (index === targets.length - 1 && first) {
            expect(after).toEqual(["rgb(10, 92, 54)", before[index]![1]]);
            continue;
          }
          expect(
            [before[index], ["rgb(10, 92, 54)", "rgb(255, 255, 255)"]],
            (await target.getAttribute("id")) ?? "native field",
          ).toContainEqual(after);
          if (skin === "neutral" && state === "normal")
            expect(after).toEqual(
              first ? before[index] : ["rgb(10, 92, 54)", "rgb(255, 255, 255)"],
            );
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
      ["#host .wp-shell", "paddingTop"],
      ["#host .wp-rail ul", "listStyleType"],
      ['#host [data-part="topBar"] h2', "marginTop"],
      ["#host span[data-wp-owned]", "color"],
    ] as const;
    const read = () =>
      Promise.all(
        targets.map(([selector, property]) =>
          page
            .locator(selector)
            .first()
            .evaluate(
              (element, name) => getComputedStyle(element)[name],
              property,
            ),
        ),
      );
    const before = await read();
    const broad = await page.addStyleTag({
      content:
        ".app div{padding-top:11px}.app ul{list-style-type:square}.app h2{margin-top:19px}.app span{color:rgb(3, 47, 19)}",
    });
    expect(await read()).toEqual(["11px", "square", "19px", "rgb(3, 47, 19)"]);
    await broad.evaluate((element) => {
      element.textContent =
        ".app .host-box{padding-top:11px}.app .host-list{list-style-type:square}.app .host-heading{margin-top:19px}.app .host-label{color:rgb(3, 47, 19)}";
    });
    expect(await read()).toEqual(before);
  });
