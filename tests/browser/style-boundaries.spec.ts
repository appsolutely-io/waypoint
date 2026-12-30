import { expect, test } from "@playwright/test";
import { hostResets as resets } from "./reset-fixtures";

for (const layout of ["panel", "page", "floating", "sheet"]) {
  test(`${layout}: adjacent alert actions keep their four-pixel gap`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?layout=${layout}&width=600&height=600&short=1`,
    );
    await expect(page.locator("#host textarea")).toBeVisible();
    const gap = await page.locator("#host .waypoint").evaluate((root) => {
      const alert = document.createElement("div");
      alert.setAttribute("data-wp-owned", "");
      alert.setAttribute("role", "alert");
      for (const text of ["One", "Two"]) {
        const button = document.createElement("button");
        button.setAttribute("data-wp-owned", "");
        button.textContent = text;
        alert.append(button);
      }
      root.querySelector("main")!.append(alert);
      const [first, second] = Array.from(alert.children).map((node) =>
        node.getBoundingClientRect(),
      );
      return second!.left - first!.right;
    });
    expect(gap).toBe(4);
  });
}

for (const skin of ["neutral", "antd"])
  for (const [name, reset] of Object.entries(resets))
    test(`${skin}: owned controls and every host slot under ${name}`, async ({
      page,
    }) => {
      await page.goto(
        `/tests/browser/host-styles.html?layout=panel&canaries=1&skin=${skin}`,
      );
      await expect(page.locator("#host textarea").first()).toBeVisible();
      expect(
        await page.locator('#host [data-host-canary="real-composer"]').count(),
      ).toBe(1);
      if (reset) await page.addStyleTag({ content: reset });
      const capture = () =>
        page.locator("#host [data-host-canary]").evaluateAll((canaries) =>
          canaries.flatMap((canary) =>
            [...canary.querySelectorAll("*")].map((element) => {
              const style = getComputedStyle(element);
              return [
                style.display,
                style.padding,
                style.margin,
                style.border,
                style.backgroundColor,
                style.minHeight,
                style.font,
                style.textAlign,
                style.color,
                style.outline,
              ];
            }),
          ),
        );
      const enabled = await capture();
      const librarySheet = page.locator(
        'style[data-vite-dev-id$="/src/react/styles.css"]',
      );
      await librarySheet.evaluate((element: HTMLStyleElement) => {
        element.sheet!.disabled = true;
      });
      expect(await capture()).toEqual(enabled);
      await librarySheet.evaluate((element: HTMLStyleElement) => {
        element.sheet!.disabled = false;
      });
      const matches = await page
        .locator("#host [data-host-canary]")
        .evaluateAll((canaries) => {
          const sheet = document.querySelector<HTMLStyleElement>(
            'style[data-vite-dev-id$="/src/react/styles.css"]',
          )!.sheet!;
          const matched: string[] = [];
          const nodes = canaries.flatMap((node) => [
            node,
            ...node.querySelectorAll("*"),
          ]);
          const inspect = (rules: CSSRuleList) => {
            for (const rule of rules) {
              if (
                rule instanceof CSSStyleRule &&
                nodes.some((node) => node.matches(rule.selectorText))
              )
                matched.push(rule.selectorText);
              else if ("cssRules" in rule)
                inspect((rule as CSSGroupingRule).cssRules);
            }
          };
          inspect(sheet.cssRules);
          return matched;
        });
      expect(matches).toEqual([]);
      const send = page
        .locator('#host [data-part="composer"]')
        .getByRole("button", { name: "Send", exact: true });
      await send.focus();
      const style = await send.evaluate((element) => {
        const value = getComputedStyle(element);
        return {
          padding: parseFloat(value.paddingLeft),
          border: parseFloat(value.borderLeftWidth),
          outline: parseFloat(value.outlineWidth),
          display: value.display,
        };
      });
      expect(style.padding).toBeGreaterThan(0);
      expect(style.border).toBeGreaterThan(0);
      expect(style.outline).toBeGreaterThan(0);
      if (name === "unset" && skin === "neutral")
        expect(style.display).toBe("inline");
      else expect(style.display).not.toBe("inline");
    });
