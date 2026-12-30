import { test, expect, type Page } from "@playwright/test";

import { minimumAntd } from "./antd-peer";

async function scan(page: Page, selector: string): Promise<string[]> {
  // Early rc-drawer drops data attributes on its content wrapper.
  const drawer = minimumAntd
    ? ".wp-drawer-owned[data-wp-modal-root]:has(.wp-dialog-owned)"
    : ".wp-drawer-owned:has(> [data-wp-owned])";
  return page.locator(selector).evaluateAll((roots, ownedDrawer) => {
    const ownedWaveControl =
      "button.wp-button-owned[data-wp-owned], label.wp-checkbox-owned:has(> span > input[data-wp-owned])";
    const vendorFrame = (node: Element): boolean => {
      if (node.matches("input, textarea")) return false;
      if (
        node.closest(
          ".wp-ui-owned[data-wp-owned] > .wp-picker-owned, .wp-ui-owned[data-wp-owned] > :has(input[data-wp-owned]), .wp-checkbox-owned:has(> span > input[data-wp-owned])",
        )
      )
        return true;
      if (node.closest(ownedDrawer)) {
        const dialog = node.closest(".wp-dialog-owned");
        if (!dialog) return true;
        const body = Array.from(dialog.querySelectorAll("div")).find(
          (element) =>
            /(?:^|\s)\S+-drawer-body(?:\s|$)/.test(element.className),
        );
        return !body || node === body || !body.contains(node);
      }
      return (
        node.parentElement?.matches("button.wp-button-owned[data-wp-owned]") ===
        true
      );
    };
    const vendorWave = (node: Element): boolean => {
      if (node.matches(".ant-wave")) return !!node.closest(ownedWaveControl);
      // Wave's imperative holder has no attribute channel; its shape is vendor-defined.
      return (
        node instanceof HTMLDivElement &&
        node.className === "" &&
        !!node.parentElement?.matches(ownedWaveControl) &&
        node.style.position === "absolute" &&
        node.style.left === "0px" &&
        node.style.top === "0px" &&
        [...node.children].every((child) => child.matches(".ant-wave"))
      );
    };
    return roots
      .flatMap((root) => [root, ...root.querySelectorAll("*")])
      .filter(
        (node) =>
          !node.hasAttribute("data-wp-owned") &&
          !node.closest("[data-host-canary]") &&
          !vendorFrame(node) &&
          !vendorWave(node),
      )
      .map(
        (node) =>
          `${node.tagName}.${node.getAttribute("class") ?? ""} parent=${node.parentElement?.className ?? ""}`,
      );
  }, drawer);
}

async function checkCanaries(page: Page): Promise<void> {
  const canaries = page.locator("#host [data-host-canary]");
  expect(await canaries.count()).toBeGreaterThan(0);
  const sample = page.locator(
    '#host section[data-host-canary="real-composer"]',
  );
  for (const tag of [
    "p",
    "ul",
    "ol",
    "li",
    "table",
    "h1",
    "h2",
    "h3",
    "blockquote",
    "img",
    "a",
    "code",
  ])
    expect(
      await sample.locator(tag).count(),
      `host canary ${tag}`,
    ).toBeGreaterThan(0);
  await expect(
    page.locator('#host [data-host-canary="real-composer"]'),
  ).toBeVisible();
  expect(
    await canaries.evaluateAll((nodes) =>
      nodes.some((node) => node.hasAttribute("data-wp-owned")),
    ),
  ).toBe(false);
  const matched = await canaries.evaluateAll((canaries) => {
    const sheet = document.querySelector<HTMLStyleElement>(
      'style[data-vite-dev-id$="/src/react/styles.css"]',
    )!.sheet!;
    const nodes = canaries.flatMap((node) => [
      node,
      ...node.querySelectorAll("*"),
    ]);
    const matches: string[] = [];
    const inspect = (rules: CSSRuleList): void => {
      for (const rule of rules) {
        if (
          rule instanceof CSSStyleRule &&
          nodes.some((node) => node.matches(rule.selectorText))
        )
          matches.push(rule.selectorText);
        else if ("cssRules" in rule)
          inspect((rule as CSSGroupingRule).cssRules);
      }
    };
    inspect(sheet.cssRules);
    return matches;
  });
  expect(matched).toEqual([]);
}

for (const skin of ["neutral", "antd"])
  for (const state of ["idle", "error", "plan", "outline", "drawer", "form"])
    test(`${skin}: ownership in the real ${state} state`, async ({ page }) => {
      if (state === "form") {
        await page.goto(
          `/tests/browser/form-fill.html?skin=${skin}&fields=all&open=1`,
        );
        await expect(page.getByRole("dialog")).toBeVisible();
        await expect(
          page
            .getByRole("dialog")
            .getByRole("button", { name: "Generate draft" }),
        ).toBeVisible();
        expect(await scan(page, '.waypoint [role="dialog"]')).toEqual([]);
        return;
      }
      const flags =
        state === "error"
          ? "&error=1"
          : state === "plan"
            ? "&plan=1"
            : state === "drawer"
              ? "&drawer=1"
              : "";
      await page.goto(
        `/tests/browser/host-styles.html?skin=${skin}&layout=panel&height=auto&width=768&short=1&canaries=1${flags}`,
      );
      await expect(
        page.locator('#host [data-part="composer"] textarea').first(),
      ).toBeVisible();
      await expect(page.locator("#host .wp-markdown td").first()).toBeVisible();
      if (state === "plan")
        await expect(
          page.locator("#host [data-plan] ol[data-wp-owned]"),
        ).toBeVisible();
      if (state === "outline") {
        await page
          .locator("#host")
          .getByRole("button", { name: "Message outline", exact: true })
          .click();
        await expect(
          page.locator("#host nav[data-outline] a").first(),
        ).toBeVisible();
      }
      if (state === "drawer") {
        await page
          .getByRole("button", { name: "Open drawer", exact: true })
          .click();
        await expect(
          page.getByRole("dialog", { name: "Style drawer" }),
        ).toBeVisible();
      }
      await checkCanaries(page);
      expect(await scan(page, "#host .waypoint")).toEqual([]);
      if (state === "idle") {
        const paragraph = page.locator("#host .wp-markdown p").first();
        await paragraph.evaluate((node) =>
          node.removeAttribute("data-wp-owned"),
        );
        try {
          expect(await scan(page, "#host .waypoint")).toContainEqual(
            expect.stringMatching(/^P\./),
          );
        } finally {
          await paragraph.evaluate((node) =>
            node.setAttribute("data-wp-owned", ""),
          );
        }
      }
    });

for (const skin of ["neutral", "antd"])
  test(`${skin}: library control framing is owned`, async ({ page }) => {
    await page.goto(
      `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=${skin}`,
    );
    await expect(
      page.getByRole("checkbox", { name: "Gallery checkbox" }),
    ).toBeVisible();
    const selector = "[data-library-controls] label";
    expect(await scan(page, selector)).toEqual([]);
    const field = page.getByRole("checkbox", { name: "Gallery checkbox" });
    await field.evaluate((node) => node.removeAttribute("data-wp-owned"));
    expect(await scan(page, selector)).toContainEqual(
      expect.stringMatching(/^INPUT\./),
    );
  });

for (const prefix of ["default", "custom"])
  test(`antd: picker feedback receives no ownership attribute with ${prefix} form prefix`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=antd&canaries=1&feedback=${prefix}`,
    );
    const feedback = page.locator("[data-form-feedback]");
    await expect(feedback).toBeVisible();
    expect(
      await feedback.evaluate((root) =>
        [root, ...root.querySelectorAll("*")].some((node) =>
          node.hasAttribute("data-wp-owned"),
        ),
      ),
    ).toBe(false);
    await checkCanaries(page);
    expect(await scan(page, "[data-library-controls] label")).toEqual([]);
  });

for (const prefix of ["ant", "custom"])
  test(`${prefix}: picker internal selection leaves vendor framing unmarked`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?controls=1&skin=antd&prefix=${prefix}${minimumAntd ? "&clear=default" : ""}`,
    );
    const input = page.getByRole("textbox", { name: "Gallery date" });
    await input.click();
    const popup = page.locator(`.${prefix}-picker-dropdown`);
    await expect(popup).toBeVisible();
    await expect(popup.locator("[data-wp-owned]")).toHaveCount(0);
    const cell = popup
      .locator(`.${prefix}-picker-cell-in-view .${prefix}-picker-cell-inner`)
      .first();
    await cell.click();
    await expect(popup).toBeVisible();
    await expect(input).toHaveAttribute("data-wp-owned", "");
    await expect(popup.locator("[data-wp-owned]")).toHaveCount(0);
    const clear = page.locator(`.wp-picker-owned .${prefix}-picker-clear`);
    await expect(clear).toBeAttached();
    await expect(clear).not.toHaveAttribute("data-wp-owned");
    const before = await popup
      .locator(`.${prefix}-picker-date-panel .${prefix}-picker-header-view`)
      .textContent();
    const next = minimumAntd
      ? popup.locator(`button.${prefix}-picker-header-next-btn`)
      : popup.getByRole("button", {
          name: "Next month (PageDown)",
          exact: true,
        });
    await next.click();
    await expect(
      popup.locator(
        `.${prefix}-picker-date-panel .${prefix}-picker-header-view`,
      ),
    ).not.toHaveText(before!);
    expect(await scan(page, "[data-library-controls]")).toEqual([]);
    await input.evaluate((node) => node.removeAttribute("data-wp-owned"));
    expect(await scan(page, "[data-library-controls]")).toContainEqual(
      expect.stringMatching(/^INPUT\./),
    );
  });

for (const prefix of ["ant", "custom"])
  test(`${prefix}: drawer and feedback ownership boundaries detect marker mutations`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?controls=1&skin=antd&prefix=${prefix}&inputFeedback=1&canaries=1`,
    );
    const field = page.getByRole("textbox", { name: "Gallery input" });
    await expect(field).toBeVisible();
    await expect(
      page.locator(`.wp-ui-owned > .${prefix}-input-affix-wrapper`),
    ).toBeVisible();
    expect(await scan(page, "[data-library-controls] label")).toEqual([]);
    await checkCanaries(page);
    await field.evaluate((node) => node.removeAttribute("data-wp-owned"));
    expect(await scan(page, "[data-library-controls] label")).toContainEqual(
      expect.stringMatching(/^INPUT\./),
    );
    await field.evaluate((node) => node.setAttribute("data-wp-owned", ""));
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Style drawer" });
    await expect(dialog).toBeVisible();
    expect(
      await page
        .locator(".wp-drawer-owned")
        .evaluate((node) => getComputedStyle(node).position),
    ).toBe(prefix === "ant" ? "fixed" : "absolute");
    await expect(page.locator(".wp-drawer-owned")).toHaveAttribute(
      "data-wp-modal-root",
      "",
    );
    expect(await scan(page, ".wp-drawer-owned")).toEqual([]);
    const reporter = dialog.locator("span[hidden][data-wp-owned]");
    await expect(reporter).toHaveCount(1);
    await reporter.evaluate((node) => node.removeAttribute("data-wp-owned"));
    expect(await scan(page, ".wp-drawer-owned")).toContainEqual(
      expect.stringMatching(/^SPAN\./),
    );
  });
test("a host replacement remains unmarked and adding ownership is detected", async ({
  page,
}) => {
  await page.goto(
    "/tests/browser/host-styles.html?skin=antd&replacement=1&canaries=1",
  );
  const replacements = page.locator('[data-host-canary="replacement"]');
  expect(await replacements.count()).toBeGreaterThan(0);
  expect(
    await replacements.evaluateAll((nodes) =>
      nodes.some((node) => node.hasAttribute("data-wp-owned")),
    ),
  ).toBe(false);
  await checkCanaries(page);
  await replacements
    .first()
    .evaluate((node) => node.setAttribute("data-wp-owned", ""));
  await expect(checkCanaries(page)).rejects.toThrow();
});
