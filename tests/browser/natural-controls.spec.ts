import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test, type Locator } from "@playwright/test";

const reference = readFileSync(
  new URL("./natural-controls-baseline.css", import.meta.url),
  "utf8",
);

test("historical geometry stylesheet matches the accepted base", () => {
  expect(reference.replace(/^\/\*[^\n]*\*\/\n/, "")).toBe(
    execFileSync("git", ["show", "1002883:src/react/styles.css"], {
      encoding: "utf8",
    }),
  );
});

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

test("button children and checkbox flex boxes retain master geometry", async ({
  page,
}) => {
  await page.goto("/tests/browser/host-styles.html?skin=antd&structures=1");
  await expect(page.locator("[data-structures]")).toBeVisible();
  await page.addStyleTag({
    content:
      "*, *::before, *::after { transition: none !important; animation: none !important; }",
  });
  await page.evaluate(() => document.fonts.ready);
  const measured = await page
    .locator("[data-structures]")
    .evaluate((root, reference) => {
      const measure = (node: Element) => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          width: box.width,
          height: box.height,
          gap: style.columnGap,
          children: Array.from(node.childNodes).map((child) => {
            const range = document.createRange();
            range.selectNode(child);
            const rect = range.getBoundingClientRect();
            return { width: rect.width, left: rect.left - box.left };
          }),
        };
      };
      const actual = Array.from(
        root.querySelectorAll('[data-structure="adapter"] button'),
        measure,
      );
      const checkbox = measure(
        root.querySelector("[data-checkbox-adapter] > label")!,
      );
      const sheet = document.querySelector<HTMLStyleElement>(
        'style[data-vite-dev-id$="/src/react/styles.css"]',
      )!;
      const current = sheet.textContent;
      try {
        sheet.textContent = reference;
        return {
          actual,
          checkbox,
          baseline: Array.from(
            root.querySelectorAll('[data-structure="baseline"] button'),
            measure,
          ),
          baselineCheckbox: measure(
            root.querySelector("[data-checkbox-baseline] > label")!,
          ),
        };
      } finally {
        sheet.textContent = current;
      }
    }, reference);
  expect(measured.actual).toHaveLength(5);
  expect(measured.actual).toEqual(measured.baseline);
  expect(measured.checkbox).toEqual(measured.baselineCheckbox);
});

async function compareStyles(target: Locator, properties: readonly string[]) {
  await target.page().addStyleTag({
    content: "*, *::before, *::after { transition: none !important; }",
  });
  return target.evaluate(
    (node, { reference, properties }) => {
      const read = () => {
        const style = getComputedStyle(node);
        return Object.fromEntries(
          properties.map((name) => [name, style.getPropertyValue(name)]),
        );
      };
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
    },
    { reference, properties },
  );
}

for (const skin of ["neutral", "antd"]) {
  test(`${skin}: coarse outline retains its historical compact targets`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/host-styles.html?skin=${skin}&controls=1`);
    await expect(page.locator("#gallery-button")).toBeVisible();
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    await page
      .getByRole("button", { name: "Message outline", exact: true })
      .click();
    for (const selector of [".wp-outline a", ".wp-outline input"]) {
      const target = page.locator(`#host ${selector}`).first();
      await expect(target).toBeVisible();
      const values = await compareStyles(target, [
        "min-block-size",
        "min-inline-size",
        "display",
        "padding",
      ]);
      expect(values.baseline["min-block-size"]).toBe("24px");
      expect(values.actual).toEqual(values.baseline);
    }
  });
  test(`${skin}: later host keyboard focus paint retains base precedence`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/host-styles.html?skin=${skin}&controls=1`);
    await expect(page.locator("#gallery-button")).toBeVisible();
    await page.locator("body").evaluate((node) => node.classList.add("app"));
    await page.addStyleTag({
      content:
        ".app button:focus-visible, .app input:focus-visible { outline: 4px solid rgb(93, 26, 135); outline-offset: 5px }",
    });
    for (const selector of [
      "#gallery-primary",
      '#host [data-library-controls] input:not([type="checkbox"])',
    ]) {
      const target = page.locator(selector).first();
      await page.keyboard.press("Tab");
      await target.focus();
      const values = await compareStyles(target, [
        "outline-width",
        "outline-color",
        "outline-offset",
      ]);
      expect(values.baseline["outline-width"]).toBe("4px");
      expect(values.actual).toEqual(values.baseline);
    }
  });
  for (const layout of ["panel", "page", "sheet", "floating"])
    test(`${skin} ${layout}: root layout retains precedence over a host chat class`, async ({
      page,
    }) => {
      await page.goto(
        `/tests/browser/host-styles.html?skin=${skin}&layout=${layout}`,
      );
      const root = page.locator("#host > .waypoint");
      await expect(root).toHaveAttribute("data-layout", layout);
      await page.addStyleTag({
        content:
          ".waypoint { position: relative; display: block; inline-size: 500px; min-block-size: 7px; border: 5px solid red; border-radius: 30px }",
      });
      const values = await compareStyles(root, [
        "position",
        "display",
        "inline-size",
        "min-block-size",
        "border-top-width",
        "border-radius",
      ]);
      expect(values.actual).toEqual(values.baseline);
    });
  test(`${skin}: quotation, rail list, heading and table cells retain base styles`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/host-styles.html?skin=${skin}&rail=1`);
    await expect(page.locator("#host .wp-markdown blockquote")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const selector of [
      ".wp-markdown blockquote",
      ".wp-rail ul",
      '[data-part="topBar"] h2',
      ".wp-markdown td",
      ".wp-markdown th",
    ]) {
      const target = page.locator(`#host ${selector}`).first();
      await expect(target).toBeVisible();
      const values = await compareStyles(target, [
        "margin",
        "padding",
        "border-inline-start-width",
        "font-size",
        "list-style-type",
        "white-space",
        "overflow-wrap",
      ]);
      expect(values.actual).toEqual(values.baseline);
    }
  });
}
test("flow tab rows and parameter form retain their historical layout", async ({
  page,
}) => {
  await page.goto("/tests/browser/flows.html?skin=antd");
  const row = page.locator('[role="tabpanel"] > ul > li').first();
  const open = row.getByRole("button", { name: "Rename item", exact: true });
  await expect(open).toBeVisible();
  const rowStyles = await compareStyles(row, [
    "display",
    "flex-wrap",
    "align-items",
    "gap",
    "margin-block-end",
  ]);
  expect.soft(rowStyles.actual, "flow tab row").toEqual(rowStyles.baseline);
  await open.click();
  const form = page
    .getByRole("dialog", { name: "Rename item" })
    .locator(".wp-flow-form");
  await expect(form).toBeVisible();
  const formStyles = await compareStyles(form, [
    "display",
    "flex-direction",
    "align-items",
    "gap",
  ]);
  expect(formStyles.actual, "flow parameter form").toEqual(formStyles.baseline);
});

test("plan step facts retain their historical layout", async ({ page }) => {
  await page.goto("/tests/browser/host-styles.html?skin=antd&plan=1");
  const facts = page.locator("[data-plan] .wp-step-facts").first();
  await expect(facts).toBeVisible();
  const styles = await compareStyles(facts, [
    "display",
    "flex-wrap",
    "gap",
    "margin",
    "padding",
    "list-style-type",
  ]);
  expect(styles.actual).toEqual(styles.baseline);
});

test("form suggestion and its actions retain their historical layout", async ({
  page,
}) => {
  await page.goto("/tests/browser/form-fill.html?skin=antd&suggestion=1");
  const suggestion = page.locator("[data-suggestion]");
  await expect(suggestion).toBeVisible();
  const aside = await compareStyles(suggestion, [
    "display",
    "gap",
    "padding-inline-start",
    "border-inline-start-width",
  ]);
  expect.soft(aside.actual).toEqual(aside.baseline);
  const title = await compareStyles(suggestion.locator("> p:first-child"), [
    "color",
    "font-size",
    "font-weight",
  ]);
  expect.soft(title.actual, "suggestion title").toEqual(title.baseline);
  const actions = await compareStyles(suggestion.locator(".wp-actions"), [
    "display",
    "flex-wrap",
    "align-items",
    "gap",
  ]);
  expect(actions.actual).toEqual(actions.baseline);
});

test("forced colors retain the rail toggle and current conversation edges", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/tests/browser/layout.html?skin=antd&width=480");
  const toggle = page.locator("[data-rail-toggle] button");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const current = page.locator('.wp-rail [aria-current="page"]');
  await expect(current).toBeVisible();
  for (const target of [toggle, current]) {
    const edge = await compareStyles(target, [
      "border-block-end-width",
      "border-block-end-color",
    ]);
    expect(edge.baseline["border-block-end-width"]).toBe("2px");
    expect(edge.actual).toEqual(edge.baseline);
  }
});

test("forced colors retain neutral rail and user bubble border widths", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/tests/browser/layout.html");
  const current = page.locator('.wp-rail [aria-current="page"]');
  const bubble = page
    .locator('article[data-role="user"] [data-part="bubble"]')
    .first();
  await expect(current).toBeVisible();
  await expect(bubble).toBeVisible();
  const buttonBorder = await compareStyles(current, [
    "border-block-end-width",
    "border-block-end-color",
  ]);
  const bubbleBorder = await compareStyles(bubble, [
    "border-inline-start-width",
    "border-inline-end-width",
  ]);
  expect.soft(buttonBorder.actual).toEqual(buttonBorder.baseline);
  expect(bubbleBorder.actual).toEqual(bubbleBorder.baseline);
});

for (const { coarse, prefix, legacy } of [
  { coarse: false, prefix: "ant", legacy: false },
  { coarse: true, prefix: "host-antd", legacy: false },
  { coarse: true, prefix: "host-antd", legacy: true },
]) {
  test(`stock drawer close keeps its historical styles, coarse=${coarse}, legacy=${legacy}`, async ({
    page,
  }) => {
    if (coarse) {
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
      });
    }
    await page.goto(
      `/tests/browser/host-styles.html?skin=antd&drawer=1&stockClose=1&prefix=${prefix}`,
    );
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    const close = page
      .locator(
        `.wp-antd-dialog .${prefix}-drawer-header .${prefix}-drawer-close`,
      )
      .first();
    await expect(close).toBeVisible();
    if (legacy) {
      await page.locator(".wp-antd-dialog").evaluate((dialog, vendorPrefix) => {
        const wrapper = document.createElement("div");
        wrapper.className = `${vendorPrefix}-drawer-wrapper-body`;
        wrapper.append(...dialog.children);
        dialog.append(wrapper);
      }, prefix);
    }
    const properties = [
      "width",
      "height",
      "min-inline-size",
      "min-block-size",
      "padding",
      "border-top-width",
      "border-radius",
      "background-color",
      "color",
    ];
    const styles = await compareStyles(close, properties);
    expect.soft(styles.baseline.height).toBe(coarse ? "44px" : "24px");
    expect.soft(styles.actual).toEqual(styles.baseline);

    const hostButtons = page.locator(
      `.wp-antd-dialog .${prefix}-drawer-body button`,
    );
    await expect(hostButtons).toHaveCount(2);
    const hostStyles = () =>
      hostButtons.evaluateAll(
        (buttons, names) =>
          buttons.map((button) =>
            Object.fromEntries(
              names.map((name) => [
                name,
                getComputedStyle(button).getPropertyValue(name),
              ]),
            ),
          ),
        properties,
      );
    const actual = await hostStyles();
    await page
      .locator('style[data-vite-dev-id$="/src/react/styles.css"]')
      .evaluate((node: HTMLStyleElement) => {
        node.sheet!.disabled = true;
      });
    expect(await hostStyles()).toEqual(actual);
  });
}

test("coarse antd buttons keep the historical target with a large host scale", async ({
  page,
}) => {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await page.goto("/tests/browser/host-styles.html?skin=antd&controls=1");
  const button = page.locator("#gallery-button");
  await button.evaluate((node: HTMLElement) =>
    node.style.setProperty("--wp-btn", "48"),
  );
  const values = await compareStyles(button, ["min-block-size", "height"]);
  expect(values.baseline["min-block-size"]).toBe("44px");
  expect(values.actual).toEqual(values.baseline);
});

test("antd date field and textarea retain base inner border, height and minimum", async ({
  page,
}) => {
  await page.goto("/tests/browser/host-styles.html?skin=antd&controls=1");
  const date = page.getByRole("textbox", { name: "Gallery date", exact: true });
  await expect(date).toBeVisible();
  for (const target of [
    date,
    page.locator(".wp-antd-picker"),
    page.getByRole("textbox", { name: "Gallery text", exact: true }),
  ]) {
    const values = await compareStyles(target, [
      "border-top-width",
      "height",
      "min-block-size",
      "min-height",
    ]);
    expect(values.actual).toEqual(values.baseline);
  }
});

for (const feedback of [false, true])
  test(`antd text input retains its historical border and height (feedback: ${feedback})`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?skin=antd&controls=1${feedback ? "&inputFeedback=stock" : ""}`,
    );
    const input = page.locator("[data-library-controls] .wp-input-label input");
    await expect(input).toBeVisible();
    const properties = ["border-top-color", "border-top-width", "height"];
    await input.hover();
    const hovered = await compareStyles(input, properties);
    expect.soft(hovered.actual).toEqual(hovered.baseline);
    await input.focus();
    const focused = await compareStyles(input, properties);
    expect(focused.actual).toEqual(focused.baseline);
  });

test("old antd drawer without forwarded data attributes covers the viewport and keeps inset focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    "/tests/browser/host-styles.html?skin=antd&controls=1&width=500",
  );
  await page.getByRole("button", { name: "Open drawer", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Style drawer" });
  await expect(dialog).toBeVisible();
  await dialog.evaluate((node) =>
    node.parentElement!.removeAttribute("data-wp-owned"),
  );
  await expect(page.locator(".wp-antd-drawer > [data-wp-owned]")).toHaveCount(
    0,
  );
  expect(
    await page
      .locator(".wp-antd-drawer")
      .evaluate((node) => getComputedStyle(node).position),
  ).toBe("fixed");
  await expect(page.locator(".wp-antd-drawer .ant-drawer-mask")).toHaveCSS(
    "position",
    "absolute",
  );
  const mask = await page
    .locator(".wp-antd-drawer .ant-drawer-mask")
    .boundingBox();
  expect(mask).toEqual({ x: 0, y: 0, width: 900, height: 700 });
  await page.keyboard.press("Tab");
  await dialog.focus();
  await expect(dialog).toHaveCSS("outline-style", "solid");
  await expect(dialog).toHaveCSS("outline-width", "2px");
  await expect(dialog).toHaveCSS("outline-offset", "-2px");
});

for (const prefix of ["ant", "custom"])
  test(`${prefix}: owned date popup retains coarse targets and leaves a host picker untouched`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/host-styles.html?skin=antd&controls=1&popup=1&prefix=${prefix}`,
    );
    await expect(page.locator("#gallery-button")).toBeVisible();
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Style drawer" });
    await expect(dialog).toBeVisible();
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    await page
      .getByRole("textbox", { name: "Drawer date", exact: true })
      .click();
    const popup = dialog.locator(`.${prefix}-picker-dropdown`);
    await expect(popup).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const direction of ["prev", "next"]) {
      const header = popup.locator(`.${prefix}-picker-header-${direction}-btn`);
      const icon = header.locator(`.${prefix}-picker-${direction}-icon`);
      const layout = await compareStyles(header, ["display"]);
      expect.soft(layout.actual).toEqual(layout.baseline);
      const shape = await compareStyles(icon, ["width", "height", "transform"]);
      expect.soft(shape.actual).toEqual(shape.baseline);
      expect.soft((await icon.boundingBox())?.width).toBeGreaterThan(0);
    }
    const now = popup.getByText("Now", { exact: true });
    const nowStyle = await compareStyles(now, ["width", "height", "color"]);
    expect
      .soft(nowStyle.baseline)
      .toMatchObject({ width: "44px", height: "44px" });
    expect.soft(nowStyle.actual).toEqual(nowStyle.baseline);
    for (const target of [
      popup.locator(`.${prefix}-picker-header-next-btn`).first(),
      popup.getByRole("button", { name: "OK", exact: true }),
    ]) {
      const values = await compareStyles(target, [
        "min-block-size",
        "min-inline-size",
        "font-size",
        "padding",
        "background-color",
        "border-top-width",
      ]);
      expect(values.baseline["min-block-size"]).toBe("44px");
      expect(values.actual).toEqual(values.baseline);
      const box = await target.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    await page.reload();
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    await expect(dialog).toBeVisible();
    await page
      .getByRole("textbox", { name: "Host drawer date", exact: true })
      .click();
    const hostPopup = dialog.locator(".host-date-popup");
    await expect(hostPopup).toBeVisible();
    await expect(hostPopup).not.toHaveClass(/wp-antd-date-popup/);
    const button = hostPopup
      .locator(`.${prefix}-picker-header-next-btn`)
      .first();
    const style = await button.evaluate((node) => ({
      min: getComputedStyle(node).minBlockSize,
      background: getComputedStyle(node).backgroundColor,
    }));
    await page
      .locator('style[data-vite-dev-id$="/src/react/styles.css"]')
      .evaluate((node: HTMLStyleElement) => {
        node.sheet!.disabled = true;
      });
    expect(
      await button.evaluate((node) => ({
        min: getComputedStyle(node).minBlockSize,
        background: getComputedStyle(node).backgroundColor,
      })),
    ).toEqual(style);
  });
