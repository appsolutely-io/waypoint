import { compareStyles, reference } from "./style-comparison";
import { expect, test, type Locator } from "@playwright/test";

import { minimumAntd } from "./antd-peer";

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
  test(`${skin}: transcript, rail and heading retain their historical styles`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/host-styles.html?skin=${skin}&rail=1&attachments=1`,
    );
    await expect(page.locator("#host .wp-markdown blockquote")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const selector of [
      ".wp-markdown blockquote",
      ".wp-rail ul",
      '[data-part="topBar"] h2',
      ".wp-markdown td",
      ".wp-markdown th",
      ".wp-markdown .task-list-item",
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
    const attachment = page.locator("#host .wp-attachment-name");
    await expect(attachment).toBeVisible();
    const nameStyles = await compareStyles(attachment, [
      "min-inline-size",
      "overflow-wrap",
    ]);
    expect(nameStyles.baseline).toEqual({
      "min-inline-size": "0px",
      "overflow-wrap": "anywhere",
    });
    expect(nameStyles.actual, "attachment name sizing and wrapping").toEqual(
      nameStyles.baseline,
    );
  });
}

test("antd: a later host button class retains historical focus precedence", async ({
  page,
}) => {
  await page.goto("/tests/browser/host-styles.html?skin=antd&controls=1");
  const target = page.locator("#gallery-button");
  await expect(target).toBeVisible();
  await page.locator("body").evaluate((node) => node.classList.add("app"));
  await page.addStyleTag({
    content:
      ".app .ant-btn:focus-visible { outline: 4px dashed rgb(93, 26, 135); outline-offset: 5px }",
  });
  await page.keyboard.press("Tab");
  await target.focus();
  await expect(target).toBeFocused();
  const ring = await compareStyles(target, [
    "outline-style",
    "outline-width",
    "outline-color",
    "outline-offset",
  ]);
  expect(ring.baseline).toEqual({
    "outline-style": "dashed",
    "outline-width": "4px",
    "outline-color": "rgb(93, 26, 135)",
    "outline-offset": "5px",
  });
  expect(ring.actual, "late host button focus ring").toEqual(ring.baseline);
});

test("flow tab rows and parameter form retain their historical layout", async ({
  page,
}) => {
  await page.goto("/tests/browser/flows.html?skin=antd");
  const list = page.locator('[role="tabpanel"] > ul').first();
  const row = list.locator("> li").first();
  const open = row.getByRole("button", { name: "Rename item", exact: true });
  await expect(open).toBeVisible();
  const listStyles = await compareStyles(list, [
    "padding-inline-start",
    "list-style-type",
  ]);
  expect.soft(listStyles.actual, "flow tab list").toEqual(listStyles.baseline);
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

async function addLegacyFocusReset(target: Locator, selectors: string) {
  await target.evaluate((sheet, selectors) => {
    const reset = document.createElement("style");
    reset.textContent = `${selectors} { outline: 0; }`;
    sheet.before(reset);
  }, selectors);
}

for (const { coarse, prefix, closeLabel } of [
  { coarse: false, prefix: "ant" },
  { coarse: true, prefix: "ant" },
  { coarse: true, prefix: "host-antd", closeLabel: "Dismiss drawer" },
]) {
  test(`direct drawer close is named, focusable and sized for ${coarse ? "coarse" : "fine"} pointer (${closeLabel ?? "default label"})`, async ({
    page,
  }) => {
    if (coarse) {
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
      });
    }
    const customLabel = closeLabel
      ? `&closeLabel=${encodeURIComponent(closeLabel)}`
      : "";
    await page.goto(
      `/tests/browser/host-styles.html?skin=antd&drawer=1&directDrawer=1&prefix=${prefix}${customLabel}`,
    );
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Direct drawer" });
    const header = dialog.locator(`.${prefix}-drawer-header`).first();
    await expect(header.getByRole("button")).toHaveCount(1);
    const close = header.getByRole("button", {
      name: closeLabel ?? "Close",
      exact: true,
    });
    await expect(close).toBeVisible();
    const sheet = page.locator(
      'style[data-vite-dev-id$="/src/react/styles.css"]',
    );
    await addLegacyFocusReset(
      sheet,
      `.${prefix}-drawer .${prefix}-drawer-close:focus-visible, .${prefix}-btn:focus-visible`,
    );
    await page.keyboard.press("Tab");
    await close.focus();
    await expect(close).toBeFocused();
    await expect(close).toHaveCSS("outline-style", "solid");
    const ring = await compareStyles(close, [
      "outline-width",
      "outline-offset",
      "outline-color",
    ]);
    expect(ring.actual).toEqual(ring.baseline);
    if (coarse) {
      await expect(close).toHaveCSS("min-block-size", "44px");
      await expect(close).toHaveCSS("min-inline-size", "44px");
      const box = await close.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.width).toBeGreaterThanOrEqual(44);
    }

    const hostButtons = dialog.locator(`.${prefix}-drawer-body button`);
    await expect(hostButtons).toHaveCount(2);
    const hostStyles = () =>
      hostButtons.evaluateAll((buttons) =>
        buttons.map((button) => {
          const style = getComputedStyle(button);
          return [
            style.minBlockSize,
            style.minInlineSize,
            style.padding,
            style.borderTopWidth,
            style.backgroundColor,
            style.color,
          ];
        }),
      );
    const actual = await hostStyles();
    await sheet.evaluate((node: HTMLStyleElement) => {
      node.sheet!.disabled = true;
    });
    expect(await hostStyles()).toEqual(actual);
    await sheet.evaluate((node: HTMLStyleElement) => {
      node.sheet!.disabled = false;
    });

    await close.press("Enter");
    await expect(dialog).toHaveCount(0);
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
    page.locator(".wp-picker-owned"),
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
    const input = page.locator(
      "[data-library-controls] .wp-ui-owned input.ant-input",
    );
    await expect(input).toBeVisible();
    const properties = ["border-top-color", "border-top-width", "height"];
    await input.hover();
    const hovered = await compareStyles(input, properties);
    expect.soft(hovered.actual).toEqual(hovered.baseline);
    await input.focus();
    const focused = await compareStyles(input, properties);
    expect(focused.actual).toEqual(focused.baseline);
  });

for (const prefix of ["custom", "wp-antd"]) {
  test(`${prefix}: drawer and picker preserve stock styles without styling host controls`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/host-styles.html?skin=antd&controls=1&directDrawer=1&hostPicker=1&primitives=1&prefix=${prefix}`,
    );
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Direct drawer" });
    const nested = minimumAntd
      ? dialog.getByRole("dialog").filter({ hasText: "Nested drawer" })
      : page.getByRole("dialog", { name: "Nested drawer" });
    await expect(nested).toBeVisible();
    const drawers = page.locator(`.${prefix}-drawer-inline`);
    await expect(drawers).toHaveCount(2);
    const position = await compareStyles(drawers.first(), ["position"]);
    expect.soft(position.actual).toEqual(position.baseline);
    await page.keyboard.press("Tab");
    await dialog.focus();
    await expect(dialog).toBeFocused();
    const ring = await compareStyles(dialog, ["outline-offset"]);
    expect.soft(ring.actual).toEqual(ring.baseline);
    const ownPicker = page.locator(`.wp-ui-owned .${prefix}-picker`);
    const hostPicker = nested.locator(`.${prefix}-picker`);
    for (const picker of [ownPicker, hostPicker])
      await picker.evaluate((node: HTMLElement) => {
        node.style.transitionDuration = "2s";
      });
    const motion = await compareStyles(ownPicker, ["transition-duration"]);
    expect.soft(motion.actual).toEqual(motion.baseline);
    const hostMotion = await compareStyles(
      hostPicker,
      ["transition-duration"],
      "",
    );
    expect(hostMotion.baseline["transition-duration"]).toBe("2s");
    expect.soft(hostMotion.actual).toEqual(hostMotion.baseline);
    const hostPosition = await compareStyles(drawers.last(), ["position"], "");
    expect.soft(hostPosition.actual).toEqual(hostPosition.baseline);
  });
}

async function controlDifferences(gallery: Locator) {
  return gallery.evaluate((root, reference) => {
    const sheet = document.querySelector<HTMLStyleElement>(
      'style[data-vite-dev-id$="/src/react/styles.css"]',
    )!;
    const current = sheet.textContent;
    const properties = [
      "box-sizing",
      "min-height",
      "min-width",
      "padding-top",
      "padding-right",
      "padding-bottom",
      "padding-left",
      "color",
      "background-color",
      "border-top-color",
      "outline",
      "outline-offset",
      "transition-duration",
      "animation-duration",
    ];
    const host = root.querySelector('[data-host-canary="fields"]')!;
    const controls = Array.from(root.children).filter(
      (node) =>
        node !== host &&
        (node.matches("textarea") ||
          node.querySelector('input:not([type="checkbox"]), textarea')),
    );
    if (controls.length !== 3)
      throw new Error(`Expected three controls, got ${controls.length}`);
    const changes: string[] = [];
    function compare(scope: string, roots: Element[], css: string) {
      const nodes = roots.flatMap((node) => [
        node,
        ...node.querySelectorAll("*"),
      ]);
      const read = () =>
        nodes.map((node) => {
          const style = getComputedStyle(node);
          return properties.map((name) => style.getPropertyValue(name));
        });
      const actual = read();
      try {
        sheet.textContent = css;
        read().forEach((values, i) =>
          values.forEach((value, j) => {
            const received = actual[i]![j];
            if (received !== value)
              changes.push(
                `${scope} ${nodes[i]!.tagName}.${nodes[i]!.getAttribute("class")} ${properties[j]} ${received} vs ${value}`,
              );
          }),
        );
      } finally {
        sheet.textContent = current;
      }
    }
    compare("control", controls, reference);
    compare("host", [host], "");
    return changes;
  }, reference);
}

for (const prefix of ["ant", "custom"])
  for (const clear of ["default", "custom"])
    test(`${prefix}: populated controls with ${clear} clear icons match the base and leave host fields alone`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(
        `/tests/browser/host-styles.html?skin=antd&controls=1&prefix=${prefix}&clear=${clear}`,
      );
      const gallery = page.locator("[data-library-controls]");
      const host = gallery.locator('[data-host-canary="fields"]');
      await expect(host).toBeVisible();
      // The minimum provider cannot supply clear icons to inputs or textareas.
      const clearCount = minimumAntd ? 0 : 4;
      await expect(gallery.locator(`.${prefix}-input-clear-icon`)).toHaveCount(
        clearCount,
      );
      await expect(
        gallery.locator(`button.${prefix}-input-clear-icon`),
      ).toHaveCount(clearCount);
      await expect(gallery.locator(`.${prefix}-picker-clear`)).toHaveCount(2);
      if (clear === "custom")
        await expect(gallery.locator("[data-clear-icon]")).toHaveCount(
          clearCount,
        );
      await page.addStyleTag({
        content:
          "* { box-sizing: content-box; transition-property: none !important } [data-library-controls] { color: navy }",
      });
      const target = gallery.locator(
        minimumAntd
          ? ".wp-picker-owned input"
          : `label button.${prefix}-input-clear-icon`,
      );
      await page.keyboard.press("Tab");
      await target.focus();
      await expect(target).toBeFocused();
      for (const coarse of [false, true]) {
        if (coarse) {
          const session = await page.context().newCDPSession(page);
          await session.send("Emulation.setTouchEmulationEnabled", {
            enabled: true,
          });
        }
        expect(
          await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
        ).toBe(coarse);
        const differences = await controlDifferences(gallery);
        expect.soft(differences, `coarse pointer: ${coarse}`).toEqual([]);
      }
    });

test("reduced motion reaches the affix and validation icon of a form input", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/browser/host-styles.html?skin=antd&controls=1&primitives=1&inputFeedback=stock",
  );
  const label = page.locator(
    "[data-library-controls] .wp-ui-owned:has(.ant-input-affix-wrapper)",
  );
  await label.locator("input").focus();
  for (const selector of [
    ".ant-input-affix-wrapper",
    ".ant-form-item-feedback-icon",
  ]) {
    const target = label.locator(selector);
    await expect(target).toBeVisible();
    const motion = await compareStyles(target, [
      "transition-duration",
      "animation-duration",
    ]);
    expect.soft(motion.actual, selector).toEqual(motion.baseline);
  }
});

test("the calendar icon retains the chat box model under a host reset", async ({
  page,
}) => {
  await page.goto("/tests/browser/host-styles.html?skin=antd&controls=1");
  await page.addStyleTag({ content: "* { box-sizing: content-box }" });
  const icon = page.locator(".wp-ui-owned .anticon-calendar");
  await expect(icon).toBeVisible();
  for (const target of [icon, icon.locator("svg")]) {
    const sizing = await compareStyles(target, ["box-sizing"]);
    expect(sizing.baseline["box-sizing"]).toBe("border-box");
    expect.soft(sizing.actual).toEqual(sizing.baseline);
  }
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
  await expect(page.locator(".wp-drawer-owned > [data-wp-owned]")).toHaveCount(
    0,
  );
  expect(
    await page
      .locator(".wp-drawer-owned")
      .evaluate((node) => getComputedStyle(node).position),
  ).toBe("fixed");
  await expect(page.locator(".wp-drawer-owned .ant-drawer-mask")).toHaveCSS(
    "position",
    "absolute",
  );
  const mask = await page
    .locator(".wp-drawer-owned .ant-drawer-mask")
    .boundingBox();
  expect(mask).toEqual({ x: 0, y: 0, width: 900, height: 700 });
  await page.keyboard.press("Tab");
  await dialog.focus();
  await expect(dialog).toHaveCSS("outline-style", "solid");
  await expect(dialog).toHaveCSS("outline-width", "2px");
  await expect(dialog).toHaveCSS("outline-offset", "-2px");
});

for (const [prefix, scheme] of [
  ["ant", "light"],
  ["ant", "dark"],
  ["custom", "light"],
] as const)
  test(`${prefix} ${scheme}: owned date popup retains coarse targets and leaves a host picker untouched`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `/tests/browser/host-styles.html?skin=antd&controls=1&popup=1&prefix=${prefix}${scheme === "dark" ? "&dark=1" : ""}`,
    );
    await expect(page.locator("#gallery-button")).toBeVisible();
    await page
      .getByRole("button", { name: "Open drawer", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Style drawer" });
    await expect(dialog).toBeVisible();
    const input = page.getByRole("textbox", {
      name: "Drawer date",
      exact: true,
    });
    const popup = dialog.locator(`.${prefix}-picker-dropdown`);
    const ok = popup.getByRole("button", { name: "OK", exact: true });
    expect(
      await page.evaluate(() => matchMedia("(pointer: fine)").matches),
    ).toBe(true);
    await input.click();
    await expect(popup).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const geometry = await compareStyles(ok, [
      "height",
      "max-inline-size",
      "white-space",
    ]);
    expect
      .soft(geometry.actual, "fine-pointer popup confirmation geometry")
      .toEqual(geometry.baseline);
    if (prefix !== "ant") {
      await expect(ok).toHaveJSProperty("disabled", true);
      const tone = await compareStyles(ok, ["color"]);
      expect
        .soft(tone.actual, "native-disabled popup confirmation tone")
        .toEqual(tone.baseline);
    }
    const next = popup.locator(`.${prefix}-picker-header-next-btn`);
    await next.hover();
    expect(await next.evaluate((node) => node.matches(":hover"))).toBe(true);
    const border = await compareStyles(next, ["border-top-color"]);
    expect(border.actual).toEqual(border.baseline);

    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    await expect(popup).toBeVisible();
    const coarse = await compareStyles(ok, ["height"]);
    expect
      .soft(coarse.actual, "coarse-pointer popup confirmation height")
      .toEqual(coarse.baseline);
    const sheet = page.locator(
      'style[data-vite-dev-id$="/src/react/styles.css"]',
    );
    await addLegacyFocusReset(
      sheet,
      ":where(.wp-ui-owned button):focus-visible",
    );
    // ArrowLeft switches to keyboard input without closing the popup like Tab does.
    await input.press("ArrowLeft");
    await next.focus();
    await expect(next).toBeFocused();
    const ring = await compareStyles(next, [
      "outline-style",
      "outline-width",
      "outline-color",
      "outline-offset",
    ]);
    expect
      .soft(ring.baseline)
      .toMatchObject({ "outline-style": "solid", "outline-width": "2px" });
    expect.soft(ring.actual).toEqual(ring.baseline);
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
    for (const target of [next, ok]) {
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
    await expect(hostPopup).not.toHaveClass(/wp-ui-owned/);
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
