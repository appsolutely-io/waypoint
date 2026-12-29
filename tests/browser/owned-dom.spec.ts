import { test, expect, type Page } from "@playwright/test";

async function scan(page: Page, selector: string): Promise<string[]> {
  return page.locator(selector).evaluateAll((roots) => {
    const ownedWaveControl =
      "button.ant-btn[data-wp-owned], label.ant-checkbox-wrapper[data-wp-owned]";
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
          !vendorWave(node),
      )
      .map(
        (node) =>
          `${node.tagName}.${node.getAttribute("class") ?? ""} parent=${node.parentElement?.className ?? ""}`,
      );
  });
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
  test(`antd: host picker feedback stays unowned with ${prefix} form prefix`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=antd&canaries=1&feedback=${prefix}`,
    );
    const feedback = page.locator('[data-host-canary="picker-feedback"]');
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

test("antd: an open library picker owns its vendor framing", async ({
  page,
}) => {
  await page.goto(
    "/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=antd",
  );
  await page.getByRole("textbox", { name: "Gallery date" }).click();
  await expect(page.locator(".ant-picker-dropdown")).toBeVisible();
  expect(await scan(page, ".ant-picker-dropdown")).toEqual([]);
  const heading = page.locator(
    ".ant-picker-date-panel .ant-picker-header-view",
  );
  const before = await heading.textContent();
  await page
    .getByRole("button", { name: "Next month (PageDown)", exact: true })
    .click();
  await expect(heading).not.toHaveText(before!);
  expect(await scan(page, ".ant-picker-dropdown")).toEqual([]);
  await page
    .locator(".ant-picker-dropdown button")
    .first()
    .evaluate((node) => node.removeAttribute("data-wp-owned"));
  expect(await scan(page, ".ant-picker-dropdown")).toContainEqual(
    expect.stringMatching(/^BUTTON\./),
  );
});
