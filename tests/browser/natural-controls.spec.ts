import { readFileSync } from "node:fs";
import { expect, test, type Locator } from "@playwright/test";

const reference = readFileSync(
  new URL("./natural-controls-baseline.css", import.meta.url),
  "utf8",
);

async function geometry(target: Locator, kind: "tabs" | "label") {
  return target.evaluate(
    (node, { reference, kind }) => {
      const read = () => {
        if (kind === "label") {
          const style = getComputedStyle(node);
          return {
            width: node.getBoundingClientRect().width,
            padding: [style.paddingInlineStart, style.paddingInlineEnd],
          };
        }
        const tabs = Array.from(
          node.querySelectorAll<HTMLElement>('[role="tab"]'),
        );
        const rects = tabs.map((tab) => tab.getBoundingClientRect());
        return {
          widths: rects.map((rect) => rect.width),
          gaps: rects
            .slice(1)
            .map((rect, index) => rect.left - rects[index]!.right),
        };
      };
      const actual = read();
      const sheet = document.querySelector<HTMLStyleElement>(
        'style[data-vite-dev-id$="/src/react/styles.css"]',
      )!;
      const current = sheet.textContent;
      try {
        sheet.textContent = reference;
        return { actual, baseline: read() };
      } finally {
        sheet.textContent = current;
      }
    },
    { reference, kind },
  );
}

for (const skin of ["neutral", "antd"])
  for (const layout of ["panel", "page"])
    test(`${skin} ${layout}: real tab gaps and checkbox label width retain base geometry`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/flows.html?layout=${layout}&tabs=3&skin=${skin}`,
      );
      await expect(page.locator(".waypoint").first()).toHaveAttribute(
        "data-layout",
        layout,
      );
      const tabs = page.getByRole("tablist").first();
      await expect(tabs.getByRole("tab")).toHaveCount(3);
      await page.evaluate(() => document.fonts.ready);
      const tabGeometry = await geometry(tabs, "tabs");
      expect(tabGeometry.actual).toEqual(tabGeometry.baseline);
      await page.goto(
        `/tests/browser/host-styles.html?layout=${layout}&width=768&height=auto&short=1&controls=1&skin=${skin}`,
      );
      await expect(page.locator("#host > .waypoint")).toHaveAttribute(
        "data-layout",
        layout,
      );
      const label = page
        .locator(
          '#host [data-library-controls] label:has(input[type="checkbox"])',
        )
        .first();
      await expect(label).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const labelGeometry = await geometry(label, "label");
      expect(labelGeometry.actual).toEqual(labelGeometry.baseline);
    });

for (const skin of ["neutral", "antd"])
  for (const layout of ["panel", "page", "sheet", "floating"])
    for (const mode of ["single", "multiple"])
      test(`${skin} ${layout} ${mode}: real choice options retain native and host margins`, async ({
        page,
      }) => {
        await page.goto(
          `/tests/browser/host-styles.html?skin=${skin}&layout=${layout}&choice=${mode}`,
        );
        const card = page.getByRole("group", { name: "Choose an option" });
        await expect(card.getByLabel("First option")).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        for (const hostMargin of [false, true]) {
          if (hostMargin)
            await page.addStyleTag({ content: "input { margin: 9px }" });
          const values = await card.evaluate((node, reference) => {
            const read = () =>
              Array.from(node.querySelectorAll("input"), (input) => {
                const style = getComputedStyle(input);
                const box = input.getBoundingClientRect();
                const label = input.closest("label")!.getBoundingClientRect();
                return {
                  left: style.marginLeft,
                  right: style.marginRight,
                  width: box.width,
                  height: box.height,
                  labelWidth: label.width,
                  inset: box.left - label.left,
                };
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
          expect(values.baseline).toHaveLength(2);
          for (const option of values.baseline) {
            expect(option.left).toBe(
              hostMargin ? "9px" : mode === "single" ? "5px" : "4px",
            );
            expect(option.right).toBe(hostMargin ? "9px" : "3px");
          }
          expect(values.actual).toEqual(values.baseline);
        }
      });
