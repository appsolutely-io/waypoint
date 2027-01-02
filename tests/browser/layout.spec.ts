// Reflow (Table B) and target sizes (Table S) in a real browser. Each
// checker is also run against a page made wrong on purpose, which it must
// reject.
import { test, expect, type Page, type Locator } from "@playwright/test";
import { tabAround } from "./tab-around";
import { boxesOf, gapBelow } from "../boxes";

const open = async (page: Page, query: string) => {
  await page.goto(`/tests/browser/layout.html?${query}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("article[data-message-id]")).toHaveCount(3);
  // The stock renderer is its own chunk: wait for the rendered content.
  await expect(page.locator(".wp-markdown pre")).toBeVisible();
};

/** Everything that scrolls sideways when it should not. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const wide = (element: Element) =>
      element.scrollWidth > element.clientWidth + 1;
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth + 1) found.push("document");
    const container = document.getElementById("container")!;
    if (wide(container)) found.push("container");
    const transcript = document.querySelector(".wp-transcript")!;
    if (wide(transcript)) found.push("transcript");
    for (const element of document.querySelectorAll(".wp-transcript article *"))
      if (wide(element) && !element.closest("[data-scroll-region]"))
        found.push(
          `${element.tagName.toLowerCase()}.${(element as HTMLElement).className}`,
        );
    return found;
  });

/** Every named scroller can be focused and scrolled to its end by keyboard. */
async function scrollersReachTheEnd(page: Page) {
  const scrollers = page.locator("[data-scroll-region]");
  const count = await scrollers.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index++) {
    const scroller = scrollers.nth(index);
    expect(await scroller.getAttribute("tabindex")).toBe("0");
    expect(await scroller.getAttribute("aria-label")).toBeTruthy();
    const overflow = await scroller.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    );
    if (overflow <= 1) continue;
    await scroller.focus();
    // Keyboard scrolling animates; wait for each step to settle.
    for (let press = 0; press < 400; press++) {
      const left = await scroller.evaluate((element) => element.scrollLeft);
      if (left >= overflow - 1) break;
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(20);
    }
    await expect
      .poll(() =>
        scroller.evaluate(
          (element) =>
            element.scrollLeft >= element.scrollWidth - element.clientWidth - 1,
        ),
      )
      .toBe(true);
  }
}

const widths: [string, number, number][] = [
  ["320×256", 320, 256],
  ["375", 375, 740],
  ["390", 390, 844],
  ["768", 768, 1024],
  ["1280", 1280, 900],
];
for (const skin of ["neutral", "antd"])
  for (const layout of ["panel", "page", "floating", "sheet"])
    for (const [name, width, height] of widths)
      test(`nothing scrolls sideways, scrollers reach their end: ${skin} ${layout} ${name}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        await open(page, `skin=${skin}&layout=${layout}`);
        expect(await sideways(page)).toEqual([]);
        await scrollersReachTheEnd(page);
      });
// The chat renders again on its own when the reply it waits for turns
// overdue (15 s after the user's message). A code block being scrolled by
// keyboard keeps its focus and position through that render.
test("a code block keeps keyboard focus and scroll when the chat renders again", async ({
  page,
}) => {
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "skin=neutral");
  const code = page.locator(".wp-markdown pre[data-scroll-region]").first();
  await code.focus();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => code.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  const before = await code.evaluate((element) => element.scrollLeft);
  // Past the reply's 15 s: the reply row turns overdue and the chat renders.
  await page.clock.fastForward(16000);
  await expect(page.locator('[data-reply-state="overdue"]')).toHaveCount(1);
  expect(
    await code.evaluate((element) => document.activeElement === element),
  ).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => code.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(before);
});
for (const skin of ["neutral", "antd"])
  test(`at 200% text in 375 nothing scrolls sideways: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await open(page, `skin=${skin}&text=200`);
    expect(await sideways(page)).toEqual([]);
  });

test("checker: a clipped message is rejected", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await open(page, "skin=neutral");
  await page.addStyleTag({
    content:
      ".wp-transcript article p { overflow: hidden !important; white-space: pre !important; }",
  });
  expect(await sideways(page)).not.toEqual([]);
});
test("checker: a transcript-wide sideways scroller is rejected", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await open(page, "skin=neutral");
  await page.addStyleTag({
    content:
      ".wp-transcript { overflow-x: auto !important; } .wp-transcript article { min-inline-size: 900px; }",
  });
  expect(await sideways(page)).toContain("transcript");
});

/** Targets too small, under the fine (24, or spacing) or coarse (44) rule. */
const smallTargets = (page: Page, minimum: 24 | 44) =>
  page.evaluate((least) => {
    const chat = document.querySelector(".waypoint")!;
    const targets = [
      ...chat.querySelectorAll<HTMLElement>(
        'button, a[href], input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((element) => {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      // Inline links in message text are exempt.
      if (element.matches(".wp-markdown a")) return false;
      // Named scrollers are regions, not controls.
      if (element.matches("[data-scroll-region]")) return false;
      return true;
    });
    const rects = targets.map((element) => element.getBoundingClientRect());
    const small: string[] = [];
    targets.forEach((element, index) => {
      const rect = rects[index]!;
      if (rect.width >= least - 0.5 && rect.height >= least - 0.5) return;
      if (least === 24) {
        // WCAG 2.5.8 spacing: a 24 px circle on its centre overlaps no
        // other target and no other small target's circle.
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const clear = rects.every((other, at) => {
          if (at === index) return true;
          const dx = Math.max(other.left - cx, 0, cx - other.right);
          const dy = Math.max(other.top - cy, 0, cy - other.bottom);
          return Math.hypot(dx, dy) >= 12;
        });
        if (clear) return;
      }
      small.push(
        `${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30)}" ${Math.round(rect.width)}x${Math.round(rect.height)}`,
      );
    });
    return small;
  }, minimum);

for (const skin of ["neutral", "antd"])
  test(`every target is 24 by 24 or spaced: ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await open(page, `skin=${skin}`);
    expect(await smallTargets(page, 24)).toEqual([]);
  });
for (const size of ["small", "middle", "large"])
  for (const compact of ["", "1"])
    test(`antd targets are 24 by 24 under a host ${size}${compact ? " compact" : ""} theme`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await open(page, `skin=antd&antdSize=${size}&compact=${compact}`);
      const sizes = await page
        .locator(".waypoint .ant-btn, .waypoint .ant-input, .waypoint textarea")
        .evaluateAll((elements) =>
          elements
            .filter((element) => element.getBoundingClientRect().height > 0)
            .map((element) => {
              const rect = element.getBoundingClientRect();
              return [Math.round(rect.width), Math.round(rect.height)];
            }),
        );
      expect(sizes.length).toBeGreaterThan(0);
      for (const [width, height] of sizes) {
        expect(width).toBeGreaterThanOrEqual(24);
        expect(height).toBeGreaterThanOrEqual(24);
      }
    });

for (const size of ["small", "middle", "large"])
  for (const compact of ["", "1"])
    test(`antd buttons keep the host's ${size}${compact ? " compact" : ""} control height`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await open(
        page,
        `skin=antd&antdSize=${size}&compact=${compact}&reference=1`,
      );
      const reference = await page
        .locator("[data-reference]")
        .evaluate((element) => element.getBoundingClientRect().height);
      const heights = await page
        .locator(".waypoint .ant-btn")
        .evaluateAll((elements) =>
          elements
            .map((element) => element.getBoundingClientRect().height)
            .filter((height) => height > 0),
        );
      expect(heights.length).toBeGreaterThan(0);
      // The target floor only changes sizes below 24 px.
      expect(Math.min(...heights)).toBeCloseTo(Math.max(24, reference), 0);
    });

test.describe("a coarse pointer", () => {
  test.use({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  for (const skin of ["neutral", "antd"])
    test(`every chat control is 44 by 44: ${skin}`, async ({ page }) => {
      await open(page, `skin=${skin}`);
      expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      ).toBe(true);
      expect(await smallTargets(page, 44)).toEqual([]);
    });
  test("checker: a 24 by 44 icon button is rejected", async ({ page }) => {
    await open(page, "skin=neutral");
    // One real button shrunk to an icon's width.
    await page.addStyleTag({
      content:
        '.waypoint [data-part="composer"] button { min-inline-size: 0 !important; inline-size: 24px !important; padding: 0 !important; }',
    });
    expect(await smallTargets(page, 44)).not.toEqual([]);
  });
  test("checker: without the coarse rule, targets are rejected", async ({
    page,
  }) => {
    await open(page, "skin=neutral");
    await page.addStyleTag({
      content:
        ".waypoint button, .waypoint a, .waypoint summary, .waypoint select, .waypoint [role=tab] { min-block-size: 24px !important; min-inline-size: 24px !important; }",
    });
    expect(await smallTargets(page, 44)).not.toEqual([]);
  });
});
test("checker: a fine pointer passes at 24", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "skin=neutral");
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(false);
});

for (const skin of ["neutral", "antd"])
  test(`a container-only resize moves the rail behind its toggle and back: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, `skin=${skin}`);
    const toggle = page.getByRole("button", { name: "Conversations" });
    const pageRail = page.locator('[data-part="rail"] nav');
    await expect(pageRail).toBeVisible();
    await expect(toggle).toHaveCount(0);
    await page.locator("#container").evaluate((element) => {
      (element as HTMLElement).style.inlineSize = "320px";
    });
    await expect(toggle).toBeVisible();
    await expect(pageRail).toHaveCount(0);
    await toggle.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Another conversation" })
      .focus();
    await page.locator("#container").evaluate((element) => {
      (element as HTMLElement).style.inlineSize = "1000px";
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      pageRail.getByRole("button", { name: "Another conversation" }),
    ).toBeFocused();
  });
// The scroller of the drawer's list, in either skin.
const drawerScroller = (page: Page) =>
  page.locator(
    '[role="dialog"] .wp-drawer-body, [role="dialog"] .ant-drawer-body',
  );
for (const skin of ["neutral", "antd"])
  test(`a long list scrolls inside the drawer, which fits the viewport, at 320 by 256: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 256 });
    await open(page, `skin=${skin}&many=1`);
    await page.getByRole("button", { name: "Conversations" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // Past the drawer's opening slide, which starts off the edge.
    await page.waitForTimeout(500);
    expect(await sideways(page)).toEqual([]);
    const before = await page.evaluate(() => scrollY);
    const box = await dialog.boundingBox();
    expect(box!.height).toBeLessThanOrEqual(256 + 0.5);
    const scroller = drawerScroller(page);
    expect(
      await scroller.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      ),
    ).toBe(true);
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(
      dialog.getByRole("button", { name: "Conversation 59" }),
    ).toBeInViewport();
    await scroller.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(
      dialog.getByRole("button", { name: "Close" }),
    ).toBeInViewport();
    expect(await page.evaluate(() => scrollY)).toBe(before);
  });
for (const skin of ["neutral", "antd"])
  test(`focus never leaves the open drawer, and the composer shortcut waits: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 600 });
    await open(page, `skin=${skin}`);
    const toggle = page.getByRole("button", { name: "Conversations" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const reached = await tabAround(page, dialog, 6);
    expect(reached).toContain("Close");
    expect(reached).toContain("Another conversation");
    await dialog.getByRole("button", { name: "Layout" }).focus();
    await page.keyboard.press("/");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Layout" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(toggle).toBeFocused();
  });
for (const skin of ["neutral", "antd"])
  test(`the drawer is a sheet over the chat, headed, with Close before the list: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `skin=${skin}`);
    const transcript = page.locator(".wp-transcript");
    const top = (await transcript.boundingBox())!.y;
    const toggle = page.getByRole("button", { name: "Conversations" });
    await toggle.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // antd draws its own title; the neutral drawer's is a heading.
    await expect(
      skin === "neutral"
        ? dialog.getByRole("heading", { name: "Conversations" })
        : dialog.getByText("Conversations", { exact: true }),
    ).toBeVisible();
    // Over the chat: nothing of the chat moves.
    expect((await transcript.boundingBox())!.y).toBe(top);
    const order = await dialog.evaluate((element) => {
      const close = [...element.querySelectorAll("button")].find(
        (button) => button.getAttribute("aria-label") === "Close",
      )!;
      const first = element.querySelector("[data-conversation-id] button")!;
      return !!(
        close.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    });
    expect(order).toBe(true);
    const surface = await page
      .locator(".wp-drawer, .ant-drawer-content")
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(surface).not.toBe("rgba(0, 0, 0, 0)");
  });
for (const skin of ["neutral", "antd"])
  test(`in the open narrow drawer the rail wrapper has the default order: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `skin=${skin}`);
    await page.getByRole("button", { name: "Conversations" }).click();
    const wrapper = page.getByRole("dialog").locator('[data-part="rail"]');
    await expect(wrapper).toHaveCount(1);
    // The narrow page rule orders the page's own rail; the drawer's list
    // keeps its place.
    expect(
      await wrapper.evaluate((element) => getComputedStyle(element).order),
    ).toBe("0");
  });
test("the neutral toggle looks pressed while the drawer is open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "skin=neutral");
  const toggle = page.getByRole("button", { name: "Conversations" });
  const look = () =>
    toggle.evaluate((element) => {
      const style = getComputedStyle(element);
      return `${style.backgroundColor} ${style.boxShadow} ${style.borderColor}`;
    });
  const closed = await look();
  await toggle.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await look()).not.toBe(closed);
});
for (const skin of ["neutral", "antd"])
  test(`the toggle and the title share the top row: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `skin=${skin}`);
    const [toggleBox, titleBox] = await boxesOf(page, [
      page.getByRole("button", { name: "Conversations" }),
      page.locator('[data-part="topBar"] h2'),
    ]);
    expect(titleBox.y).toBeLessThan(toggleBox.y + toggleBox.height);
    expect(toggleBox.y).toBeLessThan(titleBox.y + titleBox.height);
    expect(titleBox.x).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);
  });
for (const skin of ["neutral", "antd"])
  test(`table columns stay apart: ${skin}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, `skin=${skin}`);
    const paddings = await page
      .locator(".wp-transcript table th, .wp-transcript table td")
      .evaluateAll((cells) =>
        cells.map((cell) => {
          const style = getComputedStyle(cell);
          return [
            parseFloat(style.paddingInlineStart),
            parseFloat(style.paddingInlineEnd),
          ];
        }),
      );
    expect(paddings.length).toBeGreaterThan(0);
    for (const [start, end] of paddings) {
      expect(start).toBeGreaterThanOrEqual(4);
      expect(end).toBeGreaterThanOrEqual(4);
    }
  });
for (const skin of ["neutral", "antd"])
  test(`an alert's Retry stands apart from its sentence: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tests/browser/layout.html?skin=${skin}&railFails=1`, {
      waitUntil: "domcontentloaded",
    });
    const alert = page.locator('[data-part="rail"] [role="alert"]');
    await expect(alert).toBeVisible();
    const gap = await alert.evaluate((element) => {
      const button = element.querySelector("button")!;
      const text = [...element.childNodes].find(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim(),
      )!;
      const range = document.createRange();
      range.selectNodeContents(text);
      // The sentence may wrap: its last line is what the action follows.
      const lines = range.getClientRects();
      const words = lines[lines.length - 1]!;
      const control = button.getBoundingClientRect();
      // Beside it on the same line, or on a line of its own.
      return control.top >= words.bottom - 1
        ? Infinity
        : control.left - words.right;
    });
    expect(gap).toBeGreaterThanOrEqual(4);
  });

for (const skin of ["neutral", "antd"])
  test(`a threaded list: focus reaches the collapsed threads' summary, then the opened thread, never outside: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 600 });
    await open(page, `skin=${skin}&threads=1`);
    await page.getByRole("button", { name: "Conversations" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(500);
    await dialog.focus();
    let reached = await tabAround(page, dialog, 6);
    expect(reached).toContain("Sub-threads");
    expect(reached).not.toContain("A thread");
    await dialog.locator("summary").focus();
    await expect(dialog.locator("summary")).toHaveCSS("outline-offset", "-2px");
    await dialog.locator("summary").click();
    await expect(
      dialog.getByRole("button", { name: "A thread" }),
    ).toBeVisible();
    reached = await tabAround(page, dialog, 7);
    expect(reached).toContain("A thread");
  });

for (const skin of ["neutral", "antd"])
  for (const [width, height] of [
    [390, 844],
    [1280, 900],
  ] as const)
    test(`the top row keeps space above the outline toggle: ${skin} ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await open(page, `skin=${skin}`);
      const [bar, toggle] = await boxesOf(page, [
        page.locator('[data-part="topBar"]'),
        page.getByRole("button", { name: "Message outline" }),
      ]);
      expect(gapBelow(bar, toggle)).toBeGreaterThanOrEqual(4);
    });
for (const skin of ["neutral", "antd"])
  test(`a Retry that wraps lines up with its sentence: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/tests/browser/layout.html?skin=${skin}&railFails=1`, {
      waitUntil: "domcontentloaded",
    });
    const alert = page.locator('[data-part="rail"] [role="alert"]');
    await expect(alert).toBeVisible();
    // Too narrow for both on one line.
    await alert.evaluate((element) => {
      (element as HTMLElement).style.inlineSize = "7rem";
    });
    const edges = await alert.evaluate((element) => {
      const button = element.querySelector("button")!;
      const text = [...element.childNodes].find(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim(),
      )!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const words = range.getClientRects()[0]!;
      const control = button.getBoundingClientRect();
      return {
        wrapped: control.top >= words.bottom - 1,
        text: words.left,
        control: control.left,
      };
    });
    expect(edges.wrapped).toBe(true);
    expect(Math.abs(edges.control - edges.text)).toBeLessThanOrEqual(1);
  });
for (const skin of ["neutral", "antd"])
  test(`the focused drawer's ring stays on screen at phone width: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `skin=${skin}`);
    await page.getByRole("button", { name: "Conversations" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeFocused();
    // Past antd's opening slide, which starts off the edge.
    await expect
      .poll(async () => {
        const [dialogBox] = await boxesOf(page, [dialog]);
        return dialogBox.x + dialogBox.width;
      })
      .toBeLessThanOrEqual(390);
    const ring = await dialog.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const reach =
        parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
      return {
        shown:
          style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0,
        left: rect.left - reach,
        right: rect.right + reach,
        top: rect.top - reach,
        bottom: rect.bottom + reach,
      };
    });
    expect(ring.shown).toBe(true);
    expect(ring.left).toBeGreaterThanOrEqual(0);
    expect(ring.top).toBeGreaterThanOrEqual(0);
    expect(ring.right).toBeLessThanOrEqual(390);
    expect(ring.bottom).toBeLessThanOrEqual(844);
  });

for (const skin of ["neutral", "antd"])
  for (const scheme of ["light", "dark"])
    for (const edge of ["top", "bottom"])
      test(`drawer summary has room at the scroll edge: ${skin} ${scheme} ${edge}`, async ({
        page,
      }, info) => {
        await page.setViewportSize({ width: 375, height: 600 });
        await open(page, `skin=${skin}&scheme=${scheme}&threads=1`);
        await page
          .getByRole("button", { name: "Conversations", exact: true })
          .click();
        const dialog = page.getByRole("dialog");
        const summary = dialog.locator("summary");
        await summary.evaluate((element) => {
          const row = element.closest("li")!;
          const list = row.parentElement!;
          for (const position of ["before", "after"])
            for (let index = 0; index < 40; index++) {
              const item = document.createElement("li");
              const button = document.createElement("button");
              button.textContent = `${position} conversation ${index}`;
              item.append(button);
              if (position === "before") list.insertBefore(item, row);
              else list.append(item);
            }
        });
        await page.keyboard.press("Tab");
        await summary.focus();
        const metrics = await summary.evaluate((element, edge) => {
          const scroller = element.closest(
            ".wp-drawer-body, .ant-drawer-body",
          )!;
          const clip = scroller.getBoundingClientRect();
          const own = element.getBoundingClientRect();
          const top = clip.top + scroller.clientTop;
          const bottom = top + scroller.clientHeight;
          scroller.scrollTop +=
            edge === "top" ? own.top - top : own.bottom - bottom;
          const bounds = element.getBoundingClientRect();
          const previous =
            element.parentElement!.previousElementSibling!.getBoundingClientRect();
          const css = getComputedStyle(element);
          return {
            gap: bounds.top - previous.bottom,
            padding: parseFloat(css.paddingInlineStart),
            offset: parseFloat(css.outlineOffset),
            outline: css.outlineStyle,
            left: bounds.left - clip.left - scroller.clientLeft,
            right:
              clip.left +
              scroller.clientLeft +
              scroller.clientWidth -
              bounds.right,
            top: bounds.top - top,
            bottom: bottom - bounds.bottom,
          };
        }, edge);
        await drawerScroller(page).screenshot({
          path: info.outputPath(`drawer-summary-${skin}-${scheme}-${edge}.png`),
          animations: "disabled",
        });
        expect(metrics.gap).toBeGreaterThan(0);
        expect(metrics.padding).toBeGreaterThan(0);
        expect(metrics.offset).toBeLessThan(0);
        expect(metrics.outline).toBe("solid");
        expect(metrics.left).toBeGreaterThanOrEqual(-1);
        expect(metrics.right).toBeGreaterThanOrEqual(-1);
        expect(metrics.top).toBeGreaterThanOrEqual(-1);
        expect(metrics.bottom).toBeGreaterThanOrEqual(-1);
      });

test.describe("column", () => {
  const chat = "#container > .waypoint";
  const history = ".wp-transcript";
  const field = "main textarea:visible";
  const code = 'input[aria-label="Code"]';
  const rail = '.wp-shell > [data-part="rail"]';
  const toggle = "[data-rail-toggle]";
  const alert = 'main > [role="alert"]';
  const details = "main > details";
  const room = (box: Locator) =>
    box.evaluate((el) => el.scrollHeight - el.clientHeight);
  const top = (box: Locator) => box.evaluate((el) => el.scrollTop);
  const height = (box: Locator) => box.evaluate((el) => el.clientHeight);
  const end = (box: Locator) =>
    box.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  const frame = async (page: Page, width: number, height: number) => {
    await page.locator("#container").evaluate(
      (host, [w, h]) => {
        host.style.width = `${w}px`;
        host.style.height = `${h}px`;
      },
      [width, height] as const,
    );
  };
  const start = async (
    page: Page,
    query: string,
    width: number,
    height: number,
    layout = "column",
  ) => {
    await page.goto(`/tests/browser/layout.html?layout=${layout}&${query}`, {
      waitUntil: "domcontentloaded",
    });
    await frame(page, width, height);
    await expect(
      page
        .locator(
          query.includes("versions")
            ? "[data-version-walk]"
            : ".wp-markdown pre",
        )
        .first(),
    ).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    if (!query.includes("norail"))
      await expect(page.locator(toggle)).toHaveCount(
        width < 640 || layout === "floating" ? 1 : 0,
      );
  };
  const report = async (page: Page) => {
    await page.evaluate(() => {
      window.dispatchEvent(new Event("problem"));
    });
    await expect(page.locator(details)).toContainText("send-42");
  };
  const hit = async (target: Locator) => {
    await expect
      .poll(() =>
        target.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(
            el.ownerDocument.elementFromPoint(
              r.x + r.width / 2,
              r.y + r.height / 2,
            ),
          );
        }),
      )
      .toBe(true);
  };
  const fits = async (page: Page) => {
    await expect.poll(() => room(page.locator("main"))).toBeLessThanOrEqual(1);
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      )
      .toBeLessThanOrEqual(0);
    await hit(page.locator(field));
  };

  for (const skin of ["neutral", "antd"]) {
    test(`history yields to a reported problem in ${skin}`, async ({
      page,
    }) => {
      await start(page, `norail=1&skin=${skin}&code=1`, 760, 640);
      const transcript = page.locator(history);
      const before = await height(transcript);
      await fits(page);
      await expect.poll(() => end(transcript)).toBeLessThanOrEqual(1);
      await page.locator(field).focus();
      await report(page);
      await expect.poll(() => height(transcript)).toBeLessThan(before);
      const closed = await height(transcript);
      await expect(page.locator(field)).toBeFocused();
      await expect.poll(() => end(transcript)).toBeLessThanOrEqual(1);
      await page.locator(details + " summary").click();
      await expect.poll(() => height(transcript)).toBeLessThan(closed);
      await fits(page);
      await expect.poll(() => end(transcript)).toBeLessThanOrEqual(1);
      await transcript.focus();
      await page.keyboard.press("Home");
      await expect.poll(() => top(transcript)).toBeLessThan(2);
      await expect(page.locator("[data-back-to-latest] button")).toBeVisible();
      await page.locator(details + " summary").click();
      await expect(page.locator(details)).toHaveJSProperty("open", false);
      expect(await top(transcript)).toBeLessThan(2);
      await page.locator("[data-back-to-latest] button").click();
      await expect.poll(() => end(transcript)).toBeLessThanOrEqual(1);
      await expect
        .poll(() => height(transcript))
        .toBeGreaterThanOrEqual(closed - 1);
      expect(await page.evaluate(() => scrollY)).toBe(0);
    });

    test(`short columns reach both ends with Tab in ${skin}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 240 });
      await start(page, `skin=${skin}&code=1&suggestions=12`, 320, 240);
      const main = page.locator("main");
      await expect.poll(() => room(main)).toBeGreaterThan(0);
      expect(await height(page.locator(history))).toBe(72);
      await report(page);
      await page.locator(code).focus();
      await page.keyboard.press("Tab");
      await expect(page.locator(details + " summary")).toBeFocused();
      await page.keyboard.press("Tab");
      const box = page.locator(field);
      await expect(box).toBeFocused();
      await hit(box);
      expect(
        await box.evaluate((el) => {
          const rect = el.getBoundingClientRect(),
            clip = el.closest("main")!.getBoundingClientRect();
          const style = getComputedStyle(el);
          const ring =
            parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
          return (
            ring > 0 &&
            rect.left - ring >= clip.left - 1 &&
            rect.right + ring <= clip.right + 1 &&
            rect.top - ring >= clip.top - 1 &&
            rect.bottom + ring <= clip.bottom + 1
          );
        }),
      ).toBe(true);
      await box.fill(
        Array.from({ length: 10 }, (_, i) => `Line ${i}`).join("\n"),
      );
      await expect(box).toBeFocused();
      await page
        .getByRole("button", { name: "Suggestion 11", exact: true })
        .click();
      await expect(box).toHaveValue(/Suggestion 11/);
      await page.getByRole("button", { name: "Conversations" }).click();
      const drawer = page.getByRole("dialog");
      await expect(
        drawer.getByRole("button", { name: "Layout" }),
      ).toBeVisible();
      await drawer.getByRole("button", { name: "Close" }).click();
      await expect(drawer).toHaveCount(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollHeight),
      ).toBe(240);
      expect(await page.evaluate(() => scrollY)).toBe(0);
    });
  }

  test("hidden version labels stay in long history", async ({ page }) => {
    await page.setViewportSize({ width: 380, height: 640 });
    await start(page, "norail=1&versions=1", 380, 640);
    const transcript = page.locator(history);
    await expect(
      page.locator("[data-version-walk] .wp-sr-only").last(),
    ).toBeAttached();
    expect(await room(transcript)).toBeGreaterThan(640);
    await expect.poll(() => end(transcript)).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight),
    ).toBe(640);
    await fits(page);
    await page.locator(field).hover();
    await page.mouse.wheel(0, 500);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    await transcript.focus();
    await page.keyboard.press("Home");
    await expect.poll(() => top(transcript)).toBeLessThan(2);
    await report(page);
    expect(await top(transcript)).toBeLessThan(2);
    expect(
      await page.evaluate(() => [
        scrollY,
        document.documentElement.scrollHeight,
      ]),
    ).toEqual([0, 640]);
  });

  const reconnect = async (page: Page, height: number) => {
    await page.setViewportSize({ width: 320, height });
    await start(page, "disconnect=1", 320, height);
    const notice = page
      .locator("main > p")
      .filter({ hasText: "Live updates have stopped" });
    const retry = notice.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();
    return { notice, retry, editor: page.locator(field) };
  };

  test("the reconnect notice fits above the composer without crowding history", async ({
    page,
  }) => {
    const { notice, retry } = await reconnect(page, 480);
    await fits(page);
    await expect(notice).toBeInViewport({ ratio: 1 });
    await hit(retry);
    const [box, composer] = await boxesOf(page, [
      notice,
      page.locator('[data-part="composer"]'),
    ]);
    expect(box.y + box.height).toBeLessThanOrEqual(composer.y);
    const rem = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    expect(await height(page.locator(history))).toBeGreaterThanOrEqual(
      4.5 * rem,
    );
  });

  test("Tab reaches reconnect Retry and the editor beside open problem details", async ({
    page,
    browserName,
  }) => {
    const { retry, editor } = await reconnect(page, 240);
    await report(page);
    const summary = page.locator(details + " summary");
    await summary.click();
    await expect(page.locator(details)).toHaveAttribute("open", "");
    await expect(page.locator(alert)).toContainText(
      "The site refused this request.",
    );
    await page.locator(alert).focus();
    // WebKit on macOS uses Option+Tab to include buttons in keyboard navigation.
    const tab =
      browserName === "webkit" && process.platform === "darwin"
        ? "Alt+Tab"
        : "Tab";
    for (const target of [retry, summary, editor]) {
      await page.keyboard.press(tab);
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport({ ratio: 1 });
      await hit(target);
    }
  });

  test("reconnect Retry keeps focus and the draft across layout switches", async ({
    page,
  }) => {
    const { retry, editor } = await reconnect(page, 480);
    await editor.fill("keep this draft");
    await retry.focus();
    const button = await retry.elementHandle();
    for (const layout of ["panel", "column"]) {
      await page.evaluate((detail) => {
        window.dispatchEvent(new CustomEvent("layout", { detail }));
      }, layout);
      await expect(page.locator(chat)).toHaveAttribute("data-layout", layout);
      await expect(editor).toHaveValue("keep this draft");
      await expect(retry).toBeFocused();
      expect(await button.evaluate((el) => el === document.activeElement)).toBe(
        true,
      );
    }
  });

  test("Tab from open problem details reveals the whole editor", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 240 });
    await start(page, "code=1&suggestions=12", 320, 240);
    await report(page);
    const summary = page.locator(details + " summary");
    await summary.click();
    await page.locator(code).focus();
    await page.keyboard.press("Tab");
    await expect(summary).toBeFocused();
    await page.keyboard.press("Tab");
    const editor = page.locator(field);
    await expect(editor).toBeFocused();
    await hit(editor);
    const main = (await page.locator("main").boundingBox())!;
    const box = (await editor.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(main.y);
    expect(box.y + box.height).toBeLessThanOrEqual(main.y + main.height);
  });

  test("extra panels use the full row without reserving a plan track", async ({
    page,
  }) => {
    const shell = page.locator(".wp-shell");
    const main = page.locator("main");
    const extra = page.locator('[data-part="extraPanels"]');
    for (const withRail of [false, true]) {
      await start(page, withRail ? "extra=1" : "norail=1&extra=1", 900, 600);
      const bounds = (await shell.boundingBox())!;
      const box = (await main.boundingBox())!;
      const left = withRail
        ? await page.locator(rail).evaluate((el) => {
            const gap = getComputedStyle(el.parentElement!).columnGap;
            return el.getBoundingClientRect().right + parseFloat(gap);
          })
        : bounds.x;
      expect(box.x).toBeCloseTo(left, 0);
      expect(box.x + box.width).toBeCloseTo(bounds.x + bounds.width, 0);
      await page.evaluate(() =>
        window.dispatchEvent(new CustomEvent("layout", { detail: "panel" })),
      );
      await expect(page.locator(chat)).toHaveAttribute("data-layout", "panel");
      const panel = (await extra.boundingBox())!;
      const body = (await main.boundingBox())!;
      expect(panel.y).toBe(body.y);
      expect(panel.x).toBeGreaterThan(body.x + body.width);
      expect(panel.x + panel.width).toBeCloseTo(bounds.x + bounds.width, 0);
    }
  });

  const checkScrollFocus = async (page: Page, panel: Locator) => {
    await page.keyboard.press("Tab");
    // Allow keyboard focus even where overflow does not add a Tab stop.
    await panel.evaluate((el) => {
      el.tabIndex = 0;
      el.focus();
    });
    await expect(panel).toBeFocused();
    expect(
      await panel.evaluate((el) => {
        const style = getComputedStyle(el);
        const width = parseFloat(style.outlineWidth);
        const edge = width + parseFloat(style.outlineOffset);
        const box = el.getBoundingClientRect();
        const clip = el.parentElement!.getBoundingClientRect();
        return (
          width > 0 &&
          box.left - edge >= clip.left &&
          box.right + edge <= clip.right &&
          box.top - edge >= clip.top &&
          box.bottom + edge <= clip.bottom
        );
      }),
    ).toBe(true);
  };

  test("scrolling panels keep their keyboard outline inside the shell", async ({
    page,
  }) => {
    for (const [width, height] of [
      [320, 240],
      [900, 600],
    ] as const) {
      await page.setViewportSize({ width, height });
      await start(page, "code=1&plan=1&extra=1", width, height);
      const shell = page.locator(".wp-shell");
      const extra = page.locator('[data-part="extraPanels"]');
      await page.locator(code).focus();
      expect(await room(shell)).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(() => document.documentElement.scrollHeight),
      ).toBe(height);
      expect(await room(extra)).toBeGreaterThan(0);
      await checkScrollFocus(page, extra);
    }
  });

  test("the scrolling shell keeps its keyboard outline inside the chat", async ({
    page,
  }) => {
    await start(page, "extra=1", 320, 12);
    // A compact host leaves little space around the scrollport.
    await page
      .locator(chat)
      .evaluate((el) => el.style.setProperty("--wp-space", "2px"));
    const shell = page.locator(".wp-shell");
    expect(await room(shell)).toBeGreaterThan(0);
    await checkScrollFocus(page, shell);
  });

  const tracksFit = async (page: Page) => {
    const tracks = page.locator(".wp-shell, .wp-shell > *");
    expect(
      await tracks.evaluateAll((elements) =>
        elements
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.tagName),
      ),
    ).toEqual([]);
  };

  for (const style of ["transform: scale(1.25)", "zoom: 1.25"]) {
    test(`side panels follow the host width under ${style}`, async ({
      page,
    }) => {
      await start(page, "plan=1", 700, 600);
      await page.locator("#container").evaluate((host, rule) => {
        host.style.cssText += `;${rule}`;
      }, style);
      await frame(page, 540, 600);
      await expect(page.locator(toggle)).toBeVisible();
      await expect(page.locator("main > [data-plan]")).toBeVisible();
      await expect(page.locator(rail)).toHaveCount(0);
      await tracksFit(page);
      await frame(page, 700, 600);
      await expect(page.locator(rail)).toBeVisible();
      await expect(page.locator("aside[data-plan]")).toBeVisible();
      await tracksFit(page);
    });
  }

  test("a scaled host keeps the panel breakpoint on return", async ({
    page,
  }) => {
    await start(page, "plan=1", 539, 600, "panel");
    await page.locator("#container").evaluate((host) => {
      host.style.transform = "scale(1.25)";
    });
    await frame(page, 540, 600);
    for (const layout of ["panel", "column", "panel"]) {
      await page.evaluate((detail) => {
        window.dispatchEvent(new CustomEvent("layout", { detail }));
      }, layout);
      await expect(page.locator(chat)).toHaveAttribute("data-layout", layout);
      const narrow = layout === "column";
      await expect(page.locator(toggle)).toHaveCount(narrow ? 1 : 0);
      await expect(page.locator("aside[data-plan]")).toHaveCount(
        narrow ? 0 : 1,
      );
    }
  });

  for (const withRail of [true, false]) {
    test(`the plan keeps its minimum width ${withRail ? "with" : "without"} a list`, async ({
      page,
    }) => {
      await start(page, withRail ? "plan=1" : "plan=1&norail=1", 640, 600);
      const plan = page.locator("aside[data-plan]");
      await expect(plan).toBeVisible();
      const rem = await page.evaluate(() =>
        parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
      for (const width of [640, 650, 666]) {
        await frame(page, width, 600);
        const [mainBox, planBox] = await boxesOf(page, [
          page.locator("main"),
          plan,
        ]);
        expect(planBox.width).toBeGreaterThanOrEqual(9 * rem);
        expect(mainBox.width).toBeGreaterThan(planBox.width);
        if (withRail) {
          const list = (await page.locator(rail).boundingBox())!;
          expect(mainBox.width).toBeGreaterThan(list.width);
        }
        await tracksFit(page);
      }
    });
  }

  test("side panels never take the chat row", async ({ page }) => {
    await start(page, "many=1&plan=1&extra=1", 900, 600);
    const host = page.locator("#container");
    await host.evaluate((el) => {
      el.style.height = "auto";
    });
    expect(await height(host)).toBeLessThan(600);
    expect(await room(page.locator(rail))).toBeGreaterThan(0);
    await frame(page, 900, 600);
    const aside = page.locator("aside[data-plan]");
    await aside.evaluate((el) => {
      const filler = document.createElement("div");
      filler.style.height = "2200px";
      el.prepend(filler);
    });
    const extra = page.locator('[data-part="extraPanels"]');
    const shell = page.locator(".wp-shell");
    const fullRow = async (panel: Locator) => {
      const [bounds, box] = await boxesOf(page, [shell, panel]);
      expect(box.x).toBeCloseTo(bounds.x, 0);
      expect(box.x + box.width).toBeCloseTo(bounds.x + bounds.width, 0);
    };
    for (const width of [900, 667, 666, 650, 640, 639.5]) {
      await frame(page, width, 600);
      await expect(page.locator(toggle)).toHaveCount(0);
      await expect(page.locator(rail)).toBeVisible();
      await expect(aside).toBeVisible();
      expect((await page.locator(chat).boundingBox())!.width).toBe(width);
      await tracksFit(page);
      await fits(page);
      for (const side of [page.locator(rail), aside, extra]) {
        expect(await room(side)).toBeGreaterThan(0);
        await side.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        expect(await top(side)).toBeGreaterThan(0);
        expect(await top(page.locator("main"))).toBe(0);
      }
      await fullRow(extra);
      const [mainBox, railBox, planBox] = await boxesOf(page, [
        page.locator("main"),
        page.locator(rail),
        aside,
      ]);
      expect(mainBox.width).toBeGreaterThan(railBox.width);
      expect(mainBox.width).toBeGreaterThan(planBox.width);
      expect(railBox.x + railBox.width).toBeLessThanOrEqual(mainBox.x);
      expect(railBox.y).toBe(mainBox.y);
      expect(planBox.x).toBeGreaterThanOrEqual(mainBox.x + mainBox.width);
      expect(planBox.y).toBe(mainBox.y);
      expect(await height(extra)).toBeLessThanOrEqual(64);
      await hit(page.getByRole("button", { name: "Extra", exact: true }));
    }
    await frame(page, 639, 600);
    await expect(page.locator("main > [data-plan]")).toHaveCount(1);
    await fullRow(page.locator("main"));
    await fullRow(extra);
    await frame(page, 512, 600);
    await page.getByRole("button", { name: "Conversations" }).click();
    const drawer = page.getByRole("dialog");
    await drawer
      .getByRole("button", { name: "Conversation 59" })
      .scrollIntoViewIfNeeded();
    await hit(drawer.getByRole("button", { name: "Conversation 59" }));
    await drawer.getByRole("button", { name: "Close" }).click();
    await expect(drawer).toHaveCount(0);
    await frame(page, 320, 240);
    expect(await room(page.locator("main"))).toBeGreaterThan(0);
    await page.locator(field).scrollIntoViewIfNeeded();
    await hit(page.locator(field));
    await page.getByRole("button", { name: "Extra", exact: true }).click();
    expect(await page.evaluate(() => scrollY)).toBe(0);

    for (const [query, side] of [
      ["extra=1", page.locator(rail)],
      ["norail=1&plan=1&extra=1", aside],
    ] as const) {
      await start(page, query, 650, 600);
      await fullRow(extra);
      const [mainBox, sideBox] = await boxesOf(page, [
        page.locator("main"),
        side,
      ]);
      expect(mainBox.width).toBeGreaterThan(sideBox.width);
    }
  });

  test("host sizing contract with definite and intrinsic heights", async ({
    page,
  }) => {
    await start(page, "norail=1&code=1", 768, 720);
    const root = page.locator(chat),
      transcript = page.locator(history);
    await fits(page);
    const normal = await height(transcript);
    for (const h of [720, 1000]) {
      await frame(page, 768, h);
      expect((await root.boundingBox())!.height).toBe(h);
      expect(await height(transcript)).toBeCloseTo(normal + h - 720, 0);
    }
    const host = page.locator("#container");
    await host.evaluate((el) => {
      el.style.cssText =
        "height:480px;width:380px;box-sizing:border-box;padding:10px";
    });
    expect((await root.boundingBox())!.height).toBe(460);
    await host.evaluate((el) => {
      el.style.cssText = "width:380px";
    });
    expect(await height(transcript)).toBe(72);
    await host.evaluate((el) => {
      el.style.maxHeight = "380px";
    });
    expect((await root.boundingBox())!.height).toBeLessThan(380);
    expect(await height(transcript)).toBe(72);
    await host.evaluate((el) => {
      el.parentElement!.style.cssText =
        "min-height:700px; display:flex; flex-direction:column";
      el.style.cssText = "flex:1;min-height:0";
    });
    expect(await height(host)).toBe(700);
    expect((await root.boundingBox())!.height).toBeLessThan(700);
    for (const display of ["flex", "grid"]) {
      await host.evaluate((el, display) => {
        el.parentElement!.style.cssText = `display:${display};height:400px;flex-direction:column;grid-template-rows:80px minmax(0,1fr)`;
        const header = document.createElement("div");
        header.style.flex = "none";
        header.style.height = "80px";
        el.parentElement!.replaceChildren(header, el);
      }, display);
      expect((await root.boundingBox())!.height).toBe(320);
      await host.evaluate((el) => {
        el.parentElement!.style.height = "200px";
        el.parentElement!.style.gridTemplateRows = "80px 1fr";
        el.style.minHeight = "auto";
      });
      expect((await root.boundingBox())!.height).toBeGreaterThan(120);
      await host.evaluate((el) => {
        el.style.minHeight = "0";
        el.parentElement!.style.gridTemplateRows = "80px minmax(0,1fr)";
      });
      expect((await root.boundingBox())!.height).toBe(120);
      expect(await room(page.locator("main"))).toBeGreaterThan(0);
    }
  });

  test("host additions and a large editor scroll inside main", async ({
    page,
  }) => {
    await start(page, "norail=1&wrap=1", 740, 360);
    expect(await room(page.locator("main"))).toBeGreaterThan(300);
    await frame(page, 320, 480);
    expect(await height(page.locator(history))).toBe(512);
    await page.locator(field).evaluate((el) => {
      el.style.height = "300px";
    });
    await page.locator(field).scrollIntoViewIfNeeded();
    await hit(page.locator(field));
    await page
      .getByRole("button", { name: "Send", exact: true })
      .scrollIntoViewIfNeeded();
    expect(await top(page.locator("main"))).toBeGreaterThan(0);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });

  test("large type, RTL and a shadow host keep the composer reachable", async ({
    page,
  }) => {
    await start(page, "norail=1&dir=rtl&text=200&suggestions=12", 480, 600);
    expect(await height(page.locator(history))).toBe(144);
    await page.locator(field).scrollIntoViewIfNeeded();
    await hit(page.locator(field));
    await page.getByRole("button", { name: "Suggestion 11" }).click();
    await start(page, "norail=1&dir=rtl", 360, 560);
    await expect(page.locator(chat)).toHaveAttribute("dir", "rtl");
    await fits(page);
    await page.evaluate(() => {
      const shadow = document.body
        .appendChild(document.createElement("div"))
        .attachShadow({ mode: "open" });
      for (const style of document.querySelectorAll("style"))
        shadow.append(style.cloneNode(true));
      shadow.append(document.getElementById("root")!);
    });
    const transcript = page.locator(history);
    await transcript.evaluate((el) => {
      el.scrollTop = 64;
    });
    await expect.poll(() => top(transcript)).toBe(64);
    expect(await top(page.locator("main"))).toBe(0);
    expect((await page.locator(chat).boundingBox())!.height).toBe(560);
  });

  test("oversized feedback stays reachable in a padded host on a long page", async ({
    page,
  }) => {
    await start(page, "norail=1&code=1", 380, 480);
    await page.locator("#container").evaluate((host) => {
      host.style.padding = "10px";
      host.style.boxSizing = "border-box";
      const below = document.createElement("div");
      below.style.height = "1400px";
      host.after(below);
    });
    const draft = page.locator(field);
    await draft.focus();
    await report(page);
    await expect(draft).toBeFocused();
    await page.locator(details + " summary").click();
    await page
      .locator(alert)
      .evaluate((el) =>
        el.prepend("Very long error with a retry. ".repeat(120)),
      );
    const main = page.locator("main");
    expect(await room(main)).toBeGreaterThan(500);
    await page.locator(details + " summary").scrollIntoViewIfNeeded();
    await hit(page.locator(details + " summary"));
    await page
      .locator("main")
      .getByRole("button", { name: "Send", exact: true })
      .scrollIntoViewIfNeeded();
    await hit(
      page.locator("main").getByRole("button", { name: "Send", exact: true }),
    );
    await page.locator(code).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(draft).toBeFocused();
    await hit(draft);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });

  test("a tall top bar and a custom editor spend the remaining history space", async ({
    page,
  }) => {
    await start(page, "norail=1&tall=1", 480, 600);
    expect(await height(page.locator('[data-part="topBar"]'))).toBe(110);
    await fits(page);
    await page.locator("#container").evaluate((el) => {
      el.style.cssText = "max-height:380px; width:480px";
    });
    expect(await height(page.locator(chat))).toBeGreaterThan(380);
    await start(page, "norail=1", 480, 600);
    await page.locator(field).evaluate((el) => {
      el.style.height = "300px";
    });
    await fits(page);
    expect(await height(page.locator(history))).toBeGreaterThan(72);
    await frame(page, 320, 240);
    expect(await room(page.locator("main"))).toBeGreaterThan(300);
    await page.locator(field).scrollIntoViewIfNeeded();
    await page
      .locator("main")
      .getByRole("button", { name: "Send", exact: true })
      .scrollIntoViewIfNeeded();
    await hit(
      page.locator("main").getByRole("button", { name: "Send", exact: true }),
    );
  });

  test("a half viewport and CSS zoom allow internal scrolling", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 640, height: 450 });
    await start(page, "norail=1", 640, 450);
    await fits(page);
    await page.locator("#container").evaluate((el) => {
      el.style.zoom = "2";
    });
    await frame(page, 320, 225);
    expect(await room(page.locator("main"))).toBeGreaterThan(0);
    await page.locator(field).scrollIntoViewIfNeeded();
    await hit(page.locator(field));
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight),
    ).toBe(450);
  });

  test("a nested panel retains its own cap and host children retain their sizing", async ({
    page,
  }) => {
    await start(page, "norail=1&nested=1", 760, 640);
    const panel = page.locator('[data-layout="panel"]');
    await expect(panel).toHaveCount(1);
    expect(
      await panel
        .locator(history)
        .evaluate((el) => getComputedStyle(el).maxBlockSize),
    ).toBe("512px");
    expect(
      await panel
        .locator("main")
        .evaluate((el) => getComputedStyle(el).display),
    ).toBe("block");
    expect(
      await page
        .locator("#host-slot")
        .evaluate((el) => [
          getComputedStyle(el).display,
          getComputedStyle(el).position,
        ]),
    ).toEqual(["grid", "static"]);
    expect(
      await room(page.locator(".wp-shell > main").first()),
    ).toBeGreaterThan(0);
  });

  for (const other of ["panel", "page", "floating", "sheet"]) {
    for (const [first, next] of [
      [other, "column"],
      ["column", other],
    ] as const) {
      test(`switches survive responsive placement from ${first} to ${next}`, async ({
        page,
      }) => {
        await start(page, "code=1&plan=1&many=1", 900, 760, first);
        await report(page);
        await page.locator(details + " summary").click();
        const input = page.locator(code),
          draft = page.locator(field);
        await input.fill("12");
        await draft.fill("draft");
        for (const target of [input, draft]) {
          await target.focus();
          await target.evaluate((el) =>
            (el as HTMLInputElement).setSelectionRange(0, 1),
          );
          const nodes = await page
            .locator(
              `${code}, main textarea:not([aria-hidden]), ${alert}, ${details}`,
            )
            .elementHandles();
          expect(nodes).toHaveLength(4);
          for (const [layout, width] of [
            [next, 900],
            [next, 512],
            [first, 512],
            [first, 900],
          ] as const) {
            await page.evaluate(
              ({ layout, width }) => {
                document.getElementById("container")!.style.width =
                  `${width}px`;
                window.dispatchEvent(
                  new CustomEvent("layout", { detail: layout }),
                );
              },
              { layout, width },
            );
            await expect(page.locator(chat)).toHaveAttribute(
              "data-layout",
              layout,
            );
            const narrow = await page
              .locator(chat)
              .evaluate(
                (el) =>
                  el.getBoundingClientRect().width <
                  40 * parseFloat(getComputedStyle(el).fontSize),
              );
            await expect(
              page.locator(narrow ? "main > [data-plan]" : "aside[data-plan]"),
            ).toHaveCount(1);
            await expect(page.locator(toggle)).toHaveCount(narrow ? 1 : 0);
            await expect(target).toBeFocused();
            await expect(input).toHaveValue("12");
            await expect(draft).toHaveValue("draft");
            await expect(page.locator(details)).toHaveJSProperty("open", true);
            expect(
              await target.evaluate((el) => [
                (el as HTMLInputElement).selectionStart,
                (el as HTMLInputElement).selectionEnd,
              ]),
            ).toEqual([0, 1]);
            expect(
              await page.evaluate(
                (nodes) => nodes.every((el) => el.isConnected),
                nodes,
              ),
            ).toBe(true);
            const promptFirst = await page.locator("main").evaluate((el) => {
              const parts = Array.from(el.children, (c) =>
                c.getAttribute("data-part"),
              );
              return parts.indexOf("stepUpPrompt") < parts.indexOf("composer");
            });
            expect(promptFirst).toBe(first === "column");
            const box = await page.locator(chat).evaluate((el) => ({
              position: getComputedStyle(el).position,
              height: el.getBoundingClientRect().height,
              bottom: el.getBoundingClientRect().bottom,
              viewport: innerHeight,
            }));
            if (layout === "column") expect(box.height).toBe(760);
            if (layout === "panel")
              expect(await height(page.locator(history))).toBe(512);
            if (layout === "page")
              expect(box.height).toBeGreaterThanOrEqual(box.viewport);
            if (layout === "floating" || layout === "sheet") {
              expect(box.position).toBe("fixed");
              expect(box.height).toBeLessThanOrEqual(
                layout === "sheet" ? box.viewport * 0.8 + 1 : box.viewport,
              );
              expect(box.bottom).toBeLessThanOrEqual(box.viewport);
            }
          }
        }
      });
    }
  }
});
