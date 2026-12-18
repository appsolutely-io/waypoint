// The transcript's position in a real browser (Table T: T2, T4, T5 and the
// browser's clamp), where layout, scroll events and ResizeObserver timing
// are the browser's own.
import { test, expect, type Page, type Locator } from "@playwright/test";
import { boxesOf, gapBelow } from "../boxes";

// Headless Chromium hides scrollbars by default; the drag needs one.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const box = (page: Page) => page.locator(".wp-transcript");
const latest = (page: Page) =>
  page.getByRole("button", { name: "Back to latest", exact: true });
const end = (page: Page) =>
  box(page).evaluate(
    (element) =>
      element.scrollHeight - element.clientHeight - element.scrollTop,
  );
const show = (page: Page, contents: string[], ids?: string[]) =>
  page.evaluate(
    ([next, nextIds]) =>
      (
        window as unknown as {
          fixture: { show(c: string[], i?: string[]): Promise<void> };
        }
      ).fixture.show(next, nextIds),
    [contents, ids] as const,
  );
const rows = (count: number, height = "100") =>
  Array.from({ length: count }, () => height);
/** Arms a wait for the box's next scroll event; `scrolled` awaits it. */
const armScroll = (page: Page, timeout = 2000) =>
  box(page).evaluate((element, ms) => {
    (window as unknown as { scrolled: Promise<boolean> }).scrolled =
      new Promise<boolean>((resolve) => {
        const done = (value: boolean) => {
          element.removeEventListener("scroll", onScroll);
          resolve(value);
        };
        const onScroll = () => done(true);
        element.addEventListener("scroll", onScroll);
        setTimeout(() => done(false), ms);
      });
  }, timeout);
const scrolled = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { scrolled: Promise<boolean> }).scrolled,
  );
/** A scripted user scroll: a wheel input on the box, then the box moves. */
const userScrollTo = (page: Page, top: (max: number) => number) =>
  box(page).evaluate((element, source) => {
    const target = new Function("max", `return (${source})(max)`) as (
      max: number,
    ) => number;
    element.dispatchEvent(new WheelEvent("wheel", { deltaY: 1 }));
    element.scrollTop = target(element.scrollHeight - element.clientHeight);
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  }, top.toString());
const setHeight = (page: Page, index: number, height: number) =>
  page.evaluate(
    ([at, value]) => {
      const sized = document.querySelectorAll<HTMLElement>(
        ".wp-transcript [data-sized], .wp-transcript [data-nested]",
      )[at]!;
      sized.style.height = `${value}px`;
    },
    [index, height] as const,
  );
async function open(page: Page, skin: string) {
  await page.goto(`/tests/browser/transcript.html?skin=${skin}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("article[data-message-id]")).toHaveCount(10);
  await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
  await expect(latest(page)).toHaveCount(0);
}
async function unpinAtTop(page: Page) {
  await box(page).hover();
  await page.mouse.wheel(0, -10000);
  await expect(latest(page)).toBeVisible();
  await expect.poll(() => box(page).evaluate((e) => e.scrollTop)).toBe(0);
  // Let the wheel gesture end.
  await page.waitForTimeout(250);
}

for (const skin of ["neutral", "antd"])
  for (const width of [390, 1440])
    for (const dir of ["ltr", "rtl"])
      for (const scheme of ["light", "dark"])
        for (const layout of ["panel", "page"])
          test(`latest row leaves the final line exposed: ${skin} ${width} ${dir} ${scheme} ${layout}`, async ({
            page,
          }) => {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(
              `/tests/browser/transcript.html?skin=${skin}&scheme=${scheme}&dir=${dir}&layout=${layout}&prose=1`,
            );
            await show(
              page,
              Array.from(
                { length: 20 },
                (_, index) =>
                  `Review detail ${index + 1}. Keep the summary clear and check the wording.\n\nReview the current wording.`,
              ),
            );
            const line = page.locator(".wp-markdown p").last();
            await expect(line).toHaveText("Review the current wording.");
            await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
            await unpinAtTop(page);
            // A geometry move after the gesture ends must not repin.
            await box(page).evaluate((element) => {
              element.scrollTop = element.scrollHeight;
            });
            await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
            await expect(latest(page)).toBeVisible();
            const geometry = await line.evaluate((element) => {
              const range = document.createRange();
              range.selectNodeContents(element);
              const lines = [...range.getClientRects()];
              const last = lines[lines.length - 1]!;
              const scroller = element.closest(".wp-transcript")!;
              const clip = scroller.getBoundingClientRect();
              const row = scroller.parentElement!.querySelector(
                "[data-back-to-latest]",
              )!;
              const rowRect = row.getBoundingClientRect();
              const button = row.querySelector("button")!;
              const buttonRect = button.getBoundingClientRect();
              const hit = document.elementFromPoint(
                (last.left + last.right) / 2,
                (last.top + last.bottom) / 2,
              );
              return {
                inside:
                  last.top >= clip.top && last.bottom <= clip.bottom + 0.5,
                unobscured: !!hit && element.contains(hit),
                gap: rowRect.top - clip.bottom,
                space: parseFloat(getComputedStyle(row).marginBlockStart),
                reserved: getComputedStyle(row).flexShrink,
                buttonInside:
                  buttonRect.top >= rowRect.top &&
                  buttonRect.bottom <= rowRect.bottom + 0.5,
                sideways: scroller.scrollWidth > scroller.clientWidth + 1,
                live: !!button.closest(
                  '[aria-live], [role="status"], [role="alert"]',
                ),
              };
            });
            expect(geometry.inside).toBe(true);
            expect(geometry.unobscured).toBe(true);
            expect(geometry.gap).toBeGreaterThan(0);
            expect(geometry.gap).toBeCloseTo(geometry.space, 0);
            if (layout === "page") expect(geometry.reserved).toBe("0");
            expect(geometry.buttonInside).toBe(true);
            expect(geometry.sideways).toBe(false);
            expect(geometry.live).toBe(false);
            for (const key of ["Enter", "Space"]) {
              // The messages hold their own actions; the row is the next
              // stop back from the composer.
              await page
                .getByRole("textbox", { name: "Message", exact: true })
                .focus();
              await page.keyboard.press("Shift+Tab");
              await expect(latest(page)).toBeFocused();
              await page.keyboard.press(key);
              await expect(latest(page)).toHaveCount(0);
              await expect(box(page)).toBeFocused();
              await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
              if (key === "Enter") await unpinAtTop(page);
            }
          });

// WCAG relative luminance contrast of two computed rgb() colours.
const contrast = (a: string, b: string) => {
  const lum = (color: string) => {
    const [r, g, bl] = color
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map((value) => {
        const c = Number(value) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
// Whether a focused element's painted outline lies fully inside the scroller
// that holds it, and is a real outline (not none, at least 2 px).
const ringInside = (page: Page, link: string) =>
  page.locator(link).evaluate((element) => {
    const style = getComputedStyle(element);
    const width = parseFloat(style.outlineWidth) || 0;
    const offset = parseFloat(style.outlineOffset) || 0;
    const rect = element.getBoundingClientRect();
    const grow = width + offset;
    const scroller = element.closest("ol")!;
    const clip = scroller.getBoundingClientRect();
    const border = parseFloat(getComputedStyle(scroller).borderTopWidth) || 0;
    const painted = style.outlineStyle !== "none" && width >= 2;
    const inside =
      rect.left - grow >= clip.left + border - 0.5 &&
      rect.right + grow <= clip.right - border + 0.5 &&
      rect.top - grow >= clip.top + border - 0.5 &&
      rect.bottom + grow <= clip.bottom - border + 0.5;
    return { painted, inside };
  });
for (const skin of ["neutral", "antd"])
  for (const colors of ["light", "dark", "forced"])
    test(`the outline: a ring never clipped, a gap under the toggle, a visible scroller edge: ${skin} ${colors}`, async ({
      page,
    }) => {
      if (colors === "forced")
        await page.emulateMedia({ forcedColors: "active" });
      await page.goto(
        `/tests/browser/transcript.html?skin=${skin}&scheme=${colors === "dark" ? "dark" : "light"}`,
        { waitUntil: "domcontentloaded" },
      );
      await show(page, rows(30, "60"));
      const toggle = page.getByRole("button", { name: "Message outline" });
      await toggle.click();
      const list = page.locator("nav[data-outline] ol");
      await expect(list.locator("a")).toHaveCount(30);
      // A gap between the toggle and the list.
      const [toggleBox, listBox] = await boxesOf(page, [toggle, list]);
      expect(gapBelow(toggleBox, listBox)).toBeGreaterThanOrEqual(4);
      // A visible edge on the scroller.
      expect(
        await list.evaluate((e) =>
          parseFloat(getComputedStyle(e).borderTopWidth),
        ),
      ).toBeGreaterThanOrEqual(1);
      // The first, a middle and the last link, focused by keyboard.
      for (const index of [1, 15, 30]) {
        const selector = `nav[data-outline] li:nth-child(${index}) a`;
        await page.locator(selector).focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await expect(page.locator(selector)).toBeFocused();
        expect(await ringInside(page, selector)).toEqual({
          painted: true,
          inside: true,
        });
      }
    });
test("the ring checker rejects a box-shadow-only indicator under forced colors", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/tests/browser/transcript.html?skin=neutral", {
    waitUntil: "domcontentloaded",
  });
  await page.addStyleTag({
    content:
      ".waypoint nav[data-outline] a:focus-visible { outline: none !important; box-shadow: inset 0 0 0 2px #245ad1; }",
  });
  await page.getByRole("button", { name: "Message outline" }).click();
  const selector = "nav[data-outline] li:nth-child(1) a";
  await page.locator(selector).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  expect((await ringInside(page, selector)).painted).toBe(false);
});

for (const skin of ["neutral", "antd"])
  for (const scheme of ["light", "dark"])
    test(`the composer's boundary is 3:1 and native controls follow the scheme: ${skin} ${scheme}`, async ({
      page,
    }) => {
      await page.goto(
        `/tests/browser/transcript.html?skin=${skin}&scheme=${scheme}`,
        { waitUntil: "domcontentloaded" },
      );
      const field = page.getByRole("textbox", { name: "Message" });
      await expect(field).toBeVisible();
      const colors = await field.evaluate((element) => ({
        border: getComputedStyle(element).borderTopColor,
        background: getComputedStyle(element.closest(".waypoint")!)
          .backgroundColor,
        scheme: getComputedStyle(element.closest(".waypoint")!).colorScheme,
      }));
      expect(contrast(colors.border, colors.background)).toBeGreaterThanOrEqual(
        3,
      );
      expect(colors.scheme).toBe(scheme);
    });

for (const scheme of ["light", "dark"])
  test(`antd button text keeps 4.5:1 when hovered and pressed: ${scheme}`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/transcript.html?skin=antd&scheme=${scheme}`,
      { waitUntil: "domcontentloaded" },
    );
    const toggle = page.getByRole("button", { name: "Message outline" });
    await expect(toggle).toBeVisible();
    const measure = () =>
      toggle.evaluate((element) => ({
        text: getComputedStyle(element).color,
        background: getComputedStyle(element.closest(".waypoint")!)
          .backgroundColor,
      }));
    await toggle.hover();
    // Past antd's colour transition.
    await page.waitForTimeout(400);
    const hovered = await measure();
    expect(contrast(hovered.text, hovered.background)).toBeGreaterThanOrEqual(
      4.5,
    );
    await page.mouse.down();
    await page.waitForTimeout(400);
    const pressed = await measure();
    await page.mouse.up();
    expect(contrast(pressed.text, pressed.background)).toBeGreaterThanOrEqual(
      4.5,
    );
  });

for (const scheme of ["light", "dark"])
  test(`the antd focus ring has at least 3:1 contrast (WCAG 1.4.11): ${scheme}`, async ({
    page,
  }) => {
    await page.goto(
      `/tests/browser/transcript.html?skin=antd&scheme=${scheme}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    const toggle = page.getByRole("button", { name: "Message outline" });
    await expect(toggle).toBeVisible();
    // Keyboard focus, so the ring shows.
    await toggle.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(toggle).toBeFocused();
    const colors = await toggle.evaluate((element) => ({
      ring: getComputedStyle(element).outlineColor,
      width: getComputedStyle(element).outlineWidth,
      background: getComputedStyle(element.closest(".waypoint")!)
        .backgroundColor,
    }));
    expect(parseFloat(colors.width)).toBeGreaterThan(0);
    expect(contrast(colors.ring, colors.background)).toBeGreaterThanOrEqual(3);
  });

for (const skin of ["neutral", "antd"]) {
  test(`pinned through every size change and a browser clamp: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await show(page, rows(11));
    await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
    await show(page, [...rows(10), "400"]);
    await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
    // An earlier message grows without a snapshot (a late image).
    await setHeight(page, 0, 300);
    await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
    // The box itself is resized.
    await box(page).evaluate((element) => {
      element.style.maxBlockSize = "260px";
    });
    await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
    // A downward wheel at the end scrolls nothing; a shrink the browser
    // clamps; then a grow.
    await box(page).hover();
    await page.mouse.wheel(0, 200);
    await armScroll(page);
    await setHeight(page, 10, 10);
    expect(await scrolled(page)).toBe(true);
    await setHeight(page, 10, 600);
    await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
    await expect(latest(page)).toHaveCount(0);
  });

  test(`unpinned: a wheel a nested scroller consumed, then a geometry change, stays unpinned: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await show(page, ["200:nested", ...rows(9)]);
    await unpinAtTop(page);
    await page.locator("[data-nested]").hover();
    await page.mouse.wheel(0, 100);
    await expect
      .poll(() => page.locator("[data-nested]").evaluate((e) => e.scrollTop))
      .toBeGreaterThan(0);
    expect(await box(page).evaluate((e) => e.scrollTop)).toBe(0);
    await setHeight(page, 1, 300);
    await page.waitForTimeout(100);
    await expect(latest(page)).toBeVisible();
  });

  for (const [distance, pins] of [
    [23, true],
    [24, true],
    [25, false],
  ] as const)
    test(`a downward user scroll ending ${distance} px from the end pins: ${pins}: ${skin}`, async ({
      page,
    }) => {
      await open(page, skin);
      await unpinAtTop(page);
      await userScrollTo(
        page,
        new Function(`return (max) => max - ${distance}`)(),
      );
      expect(Math.round(await end(page))).toBe(distance);
      if (pins) await expect(latest(page)).toHaveCount(0);
      else await expect(latest(page)).toBeVisible();
    });

  test(`touch momentum reaching the end more than 150 ms after the last touchmove pins, through a reconciled delta: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await unpinAtTop(page);
    await box(page).evaluate(async (element) => {
      const frame = () =>
        new Promise((resolve) => requestAnimationFrame(resolve));
      const wait = (ms: number) =>
        new Promise((resolve) => setTimeout(resolve, ms));
      element.dispatchEvent(new Event("touchstart"));
      element.dispatchEvent(new Event("touchmove"));
      element.scrollTop = 100;
      await frame();
      document.dispatchEvent(new Event("touchend"));
      const max = () => element.scrollHeight - element.clientHeight;
      for (let step = 0; step < 6; step++) {
        await wait(40);
        // A delta lands between touchend and the last momentum scroll.
        if (step === 3)
          element.querySelector<HTMLElement>("[data-sized]")!.style.height =
            "180px";
        element.scrollTop = step === 5 ? max() : 100 + (step + 1) * 80;
        await frame();
      }
    });
    await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
    await expect(latest(page)).toHaveCount(0);
  });

  test(`a scrollbar drag down to the end pins, a drag up unpins: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    const gutter = await box(page).evaluate(
      (element) => (element as HTMLElement).offsetWidth - element.clientWidth,
    );
    expect(gutter).toBeGreaterThan(0);
    const rect = (await box(page).boundingBox())!;
    const x = rect.x + rect.width - gutter / 2;
    await page.mouse.move(x, rect.y + rect.height - 20);
    await page.mouse.down();
    await page.mouse.move(x, rect.y + rect.height - 120, { steps: 8 });
    await page.mouse.up();
    await expect(latest(page)).toBeVisible();
    await page.waitForTimeout(250);
    await page.mouse.move(x, rect.y + rect.height - 140);
    await page.mouse.down();
    await page.mouse.move(x, rect.y + rect.height + 200, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
    await expect(latest(page)).toHaveCount(0);
  });

  test(`Back to latest by a real click and by Enter: at the end, pinned, focus on the box: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    for (const how of ["click", "Enter"]) {
      await unpinAtTop(page);
      if (how === "click") await latest(page).click();
      else {
        await latest(page).focus();
        await page.keyboard.press("Enter");
      }
      await expect(latest(page)).toHaveCount(0);
      await expect(box(page)).toBeFocused();
      await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
    }
  });

  test(`an outline link moves the box itself, not the page by its URL: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await page.getByRole("button", { name: "Message outline" }).click();
    const pageTop = await page.evaluate(() => scrollY);
    await page.locator('[data-outline-link="m3"]').click();
    expect(await page.evaluate(() => location.hash)).toBe("");
    expect(await page.evaluate(() => scrollY)).toBe(pageTop);
    await expect
      .poll(() =>
        page
          .locator('article[data-message-id="m3"]')
          .evaluate(
            (row) =>
              row.getBoundingClientRect().top -
              row.closest(".wp-transcript")!.getBoundingClientRect().top,
          ),
      )
      .toBe(0);
    await expect(page.locator('article[data-message-id="m3"]')).toBeFocused();
    await expect(latest(page)).toBeVisible();
  });

  test(`a scrollbar drag that pauses before it moves is still the user's scroll: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    const gutter = await box(page).evaluate(
      (element) => (element as HTMLElement).offsetWidth - element.clientWidth,
    );
    expect(gutter).toBeGreaterThan(0);
    const rect = (await box(page).boundingBox())!;
    const x = rect.x + rect.width - gutter / 2;
    await page.mouse.move(x, rect.y + rect.height - 20);
    await page.mouse.down();
    // The pointer rests on the thumb while the content changes.
    await page.waitForTimeout(300);
    await setHeight(page, 9, 160);
    await page.waitForTimeout(300);
    await page.mouse.move(x, rect.y + rect.height - 140, { steps: 8 });
    await page.mouse.up();
    await expect(latest(page)).toBeVisible();
  });

  test(`the outline: the skin's button, apart from the messages, bounded, no list markers: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await show(page, rows(30, "60"));
    const toggle = page.getByRole("button", { name: "Message outline" });
    if (skin === "antd") await expect(toggle).toHaveClass(/ant-btn/);
    const gap = async () => {
      const [toggleBox, transcriptBox] = await boxesOf(page, [
        toggle,
        box(page),
      ]);
      return gapBelow(toggleBox, transcriptBox);
    };
    expect(await gap()).toBeGreaterThanOrEqual(8);
    await toggle.click();
    const list = page.locator("nav[data-outline] ol");
    await expect(list.locator("a")).toHaveCount(30);
    const listStyle = await list.evaluate((element) => ({
      role: element.getAttribute("role"),
      marker: getComputedStyle(element).listStyleType,
      overflow: getComputedStyle(element).overflowY,
      height: element.clientHeight,
      content: element.scrollHeight,
    }));
    expect(listStyle.role).toBe("list");
    expect(listStyle.marker).toBe("none");
    expect(listStyle.overflow).toBe("auto");
    expect(listStyle.height).toBeLessThanOrEqual(200);
    expect(listStyle.content).toBeGreaterThan(listStyle.height);
    expect(await gap()).toBeGreaterThanOrEqual(8);
  });

  test(`outline links are targets of at least 24 by 24 px that do not overlap (WCAG 2.5.8): ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await page.getByRole("button", { name: "Message outline" }).click();
    await expect(page.locator("nav[data-outline] a").nth(4)).toBeVisible();
    const boxes = await page
      .locator("nav[data-outline] a")
      .evaluateAll((links) =>
        links.slice(0, 5).map((link) => {
          const rect = link.getBoundingClientRect();
          return {
            top: rect.top,
            bottom: rect.bottom,
            w: rect.width,
            h: rect.height,
          };
        }),
      );
    for (const rect of boxes) {
      expect(rect.h).toBeGreaterThanOrEqual(24);
      expect(rect.w).toBeGreaterThanOrEqual(24);
    }
    for (let i = 1; i < boxes.length; i++)
      expect(boxes[i]!.top).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom);
  });

  test(`unpinned: the anchor keeps its offset under growth above it and its own removal: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await unpinAtTop(page);
    await userScrollTo(page, () => 350);
    await page.waitForTimeout(250);
    const anchor = () =>
      box(page).evaluate((element) => {
        const top = element.getBoundingClientRect().top;
        const first = [
          ...element.querySelectorAll<HTMLElement>("article[data-message-id]"),
        ].find((row) => row.getBoundingClientRect().bottom > top + 0.5)!;
        return {
          id: first.getAttribute("data-message-id"),
          offset: Math.round(first.getBoundingClientRect().top - top),
        };
      });
    const before = await anchor();
    await setHeight(page, 0, 400);
    await expect.poll(anchor).toEqual(before);
    await expect(latest(page)).toBeVisible();
    // The anchor itself goes: the next message takes its offset.
    const index = Number(before.id!.slice(1)) - 1;
    const next = rows(10).map((height, at) => (at === 0 ? "400" : height));
    const nextIds = next.map((_, at) => `m${at + 1}`);
    next.splice(index, 1);
    nextIds.splice(index, 1);
    await show(page, next, nextIds);
    await expect
      .poll(anchor)
      .toEqual({ id: `m${index + 2}`, offset: before.offset });
    await expect(latest(page)).toBeVisible();
  });
}

// The last reply's bubble, on a page whose last reply has the given status.
async function lastBubble(page: Page, query: string) {
  await page.goto(`/tests/browser/transcript.html?skin=neutral&${query}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("article[data-message-id]")).toHaveCount(10);
  return page.locator('article[data-message-id="m10"] [data-part="bubble"]');
}
test("a writingIndicator slot that returns null leaves the bubble as tall as the same reply finished", async ({
  page,
}) => {
  const writing = await lastBubble(page, "last=writing&indicator=none");
  await expect(
    page.locator('article[data-message-id="m10"][aria-busy="true"]'),
  ).toHaveCount(1);
  const without = (await writing.boundingBox())!.height;
  const finished = await lastBubble(page, "last=completed");
  expect((await finished.boundingBox())!.height).toBe(without);
});
for (const status of ["completed", "stopped", "failed", "writing"])
  test(`the writingIndicator Part is drawn only for a reply being written: ${status}`, async ({
    page,
  }) => {
    await lastBubble(page, `last=${status}`);
    await expect(
      page.locator(
        'article[data-message-id="m10"] [data-part="writingIndicator"]',
      ),
    ).toHaveCount(status === "writing" ? 1 : 0);
  });
const shortcutHint = (page: Page) =>
  page.locator("[data-back-to-latest] [data-shortcut-hint]");
for (const skin of ["neutral", "antd"])
  test(`the shortcut hint sits beside Back to latest on a fine pointer, on its line: ${skin}`, async ({
    page,
  }) => {
    await open(page, skin);
    await unpinAtTop(page);
    await expect(shortcutHint(page)).toBeVisible();
    const button = (await latest(page).boundingBox())!;
    const hint = (await shortcutHint(page).boundingBox())!;
    // Beside the button, not under it: their vertical extents overlap.
    expect(hint.y).toBeLessThan(button.y + button.height);
    expect(hint.y + hint.height).toBeGreaterThan(button.y);
    expect(hint.x).toBeGreaterThanOrEqual(button.x + button.width);
  });
test.describe("on a coarse pointer", () => {
  test.use({ hasTouch: true });
  test("the shortcut hint is hidden", async ({ page }) => {
    await page.goto("/tests/browser/transcript.html?skin=neutral", {
      waitUntil: "domcontentloaded",
    });
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    await expect(page.locator("article[data-message-id]")).toHaveCount(10);
    await unpinAtTop(page);
    await expect(shortcutHint(page)).toHaveCount(1);
    await expect(shortcutHint(page)).toBeHidden();
  });
});

// A send to a host with client-message-ids (send=1): the page holds the
// send and the read after it until the test releases them.
const sendFixture = (page: Page, name: string, arg?: unknown) =>
  page.evaluate(
    ([method, value]) =>
      (
        window as unknown as {
          fixture: Record<string, (value?: unknown) => unknown>;
        }
      ).fixture[method as string]!(value),
    [name, arg] as const,
  );
const feedArticles = (page: Page) =>
  page.locator('.wp-transcript [role="feed"] > article');
const placeholderBubble = (page: Page) =>
  page.locator('article[data-reply-placeholder] [data-part="bubble"]');
const replyBubble = (page: Page) =>
  page.locator('article[data-message-id="a1"] [data-part="bubble"]');
/** Where an element is drawn: its block start, inline start and size. */
const placeOf = (locator: ReturnType<Page["locator"]>) =>
  locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
    };
  });
/** The user's message and the assistant article below it, after the
 * earlier reply. */
const twoPlaces = async (page: Page) => {
  await expect(feedArticles(page)).toHaveCount(3);
  const [user, reply] = [feedArticles(page).nth(1), feedArticles(page).nth(2)];
  const at = async (locator: ReturnType<Page["locator"]>) => {
    const { top, left } = await placeOf(locator);
    return { top, left };
  };
  return { user: await at(user), reply: await at(reply) };
};
async function openSend(page: Page, skin: string, dir: string) {
  await page.goto(
    `/tests/browser/transcript.html?send=1&prose=1&skin=${skin}&dir=${dir}`,
    { waitUntil: "domcontentloaded" },
  );
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  // The earlier reply rendered, not its loading label: nothing above the
  // send changes height afterwards.
  await expect(
    page.locator("article[data-message-id] .wp-markdown"),
  ).toHaveText("Earlier reply");
  await sendFixture(page, "send", "Question");
  await expect(page.locator("article[data-reply-placeholder]")).toHaveCount(1);
}
const start = (page: Page) =>
  sendFixture(page, "frame", {
    type: "message.start",
    messageId: "a1",
    role: "assistant",
  });
const sentRead = async (page: Page) => {
  await sendFixture(page, "releaseSend");
  await expect(page.locator('[data-pending-status="sent"]')).toHaveCount(1);
  await expect
    .poll(() => sendFixture(page, "held"))
    .toEqual({ send: false, read: true });
};
/** Every measured number within half a pixel of the expected one: layout
 * floats differ in their last digits between frames. */
const near = (actual: unknown, expected: unknown) => {
  if (typeof expected === "number")
    expect(actual as number).toBeCloseTo(expected, 0);
  else
    for (const [key, value] of Object.entries(expected as object))
      near((actual as Record<string, unknown>)[key], value);
};
async function sendLayout(page: Page, skin: string) {
  await page.goto(
    `/tests/browser/transcript.html?send=1&prose=1&skin=${skin}&dir=ltr`,
    { waitUntil: "domcontentloaded" },
  );
  const composer = page.getByRole("textbox", { name: "Message" });
  await expect(composer).toBeVisible();
  await expect(
    page.locator("article[data-message-id] .wp-markdown"),
  ).toHaveText("Earlier reply");
  const replyRow = page.locator("[data-reply-state]");
  const transcript = page.locator(".wp-transcript");
  // The page grows with the feed, so the composer is measured from the
  // transcript's block end: what lies between them is the reply row and
  // the host activity below it.
  const measure = async () => {
    const box = await placeOf(transcript);
    return {
      composer: (await placeOf(composer)).top - (box.top + box.height),
      replyRow: (await placeOf(replyRow)).height,
    };
  };
  const before = await measure();
  await sendFixture(page, "send", "Question");
  await expect(page.locator("article[data-reply-placeholder]")).toHaveCount(1);
  await expect(replyRow).toHaveAttribute("data-reply-state", "writing");
  near(await measure(), before);
  return { before, measure, replyRow };
}
const placeholder = (page: Page) =>
  page.locator("article[data-reply-placeholder]");
for (const skin of ["neutral", "antd"]) {
  test(`the composer's block start and the reply row's block size are the same before a send, while its placeholder is drawn and after the host refuses it: ${skin}`, async ({
    page,
  }) => {
    const { before, measure } = await sendLayout(page, skin);
    await sendFixture(page, "releaseSend", {
      code: "retryable",
      id: "send-refused",
    });
    await expect(page.locator('[data-pending-status="failed"]')).toHaveCount(1);
    await expect(placeholder(page)).toHaveCount(0);
    near(await measure(), before);
  });
  for (const [ending, status] of [
    ["a read reports the reply failed", "failed"],
    ["a read ends the turn with no reply", "complete"],
  ] as const)
    test(`the composer's block start and the reply row's block size are the same before a send and while it waits once stored; when the placeholder leaves because ${ending}, they are those of the same turn opened with no send in the visit: ${skin}`, async ({
      page,
      browser,
    }) => {
      const { before, measure } = await sendLayout(page, skin);
      await sentRead(page);
      await sendFixture(page, "releaseRead");
      await expect(page.locator('[data-pending-status="sent"]')).toHaveCount(0);
      await expect(placeholder(page)).toHaveCount(1);
      near(await measure(), before);
      await sendFixture(page, "report", { replyStatus: status });
      await expect(placeholder(page)).toHaveCount(0);
      const left = await measure();
      // The same stored message and status, read on a fresh page: no
      // placeholder was ever drawn there.
      const fresh = await browser.newPage();
      await fresh.goto(
        `/tests/browser/transcript.html?send=1&prose=1&skin=${skin}&dir=ltr&stored=Question&status=${status}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(
        fresh.locator("article[data-message-id] .wp-markdown"),
      ).toHaveText(["Earlier reply", "Question"]);
      const freshComposer = fresh.getByRole("textbox", { name: "Message" });
      await expect(freshComposer).toBeVisible();
      const box = await placeOf(fresh.locator(".wp-transcript"));
      near(left, {
        composer: (await placeOf(freshComposer)).top - (box.top + box.height),
        replyRow: (await placeOf(fresh.locator("[data-reply-state]"))).height,
      });
      await fresh.close();
    });
  test(`the composer's block start and the reply row's block size are the same before a send and while the host announces the reply in the placeholder: ${skin}`, async ({
    page,
  }) => {
    const { before, measure, replyRow } = await sendLayout(page, skin);
    await sentRead(page);
    await sendFixture(page, "releaseRead");
    await sendFixture(page, "report", {
      replyStatus: "expected",
      replyExpectedId: "episode-1",
      replyLabel: "Checking the order",
    });
    await expect(replyRow).toHaveAttribute("data-reply-state", "expected");
    await expect(placeholder(page)).toContainText("Checking the order");
    near(await measure(), before);
  });
}

for (const skin of ["neutral", "antd"])
  for (const dir of ["ltr", "rtl"]) {
    test(`the bubble's block start, inline start, inline size and block size do not change from the placeholder to the reply at message.start: ${skin} ${dir}`, async ({
      page,
    }) => {
      await openSend(page, skin, dir);
      await sentRead(page);
      const before = await placeOf(placeholderBubble(page));
      await start(page);
      await expect(replyBubble(page)).toHaveCount(1);
      await expect(page.locator("article[data-reply-placeholder]")).toHaveCount(
        0,
      );
      near(await placeOf(replyBubble(page)), before);
      await sendFixture(page, "releaseRead");
    });
    for (const when of ["before", "after"])
      test(`the user's message and the placeholder do not move while the send has returned and the read is in flight: message.start ${when} the acknowledgement, ${skin} ${dir}`, async ({
        page,
      }) => {
        await openSend(page, skin, dir);
        if (when === "before") {
          await start(page);
          await expect(replyBubble(page)).toHaveCount(1);
        }
        const sending = await twoPlaces(page);
        await sentRead(page);
        near(await twoPlaces(page), sending);
        if (when === "after") {
          await start(page);
          await expect(replyBubble(page)).toHaveCount(1);
          near(await twoPlaces(page), sending);
        }
        await sendFixture(page, "releaseRead");
      });
  }

const hostNavigate = (
  page: Page,
  id: string,
  focus: "message" | "preserve" = "preserve",
) =>
  page.evaluate(
    ({ id, focus }) =>
      (
        window as unknown as {
          fixture: {
            navigate(
              id: string,
              options: { focus: "message" | "preserve" },
            ): Promise<{ ok: boolean; focus?: string; code?: string }>;
          };
        }
      ).fixture.navigate(id, { focus }),
    { id, focus },
  );
async function openHostNavigation(
  page: Page,
  skin: string,
  scheme: string,
  width: number,
  dir: string,
) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(
    `/tests/browser/transcript.html?navigation=1&skin=${skin}&scheme=${scheme}&dir=${dir}`,
    { waitUntil: "domcontentloaded" },
  );
  await expect(page.locator("article[data-message-id]")).toHaveCount(10);
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
}
for (const skin of ["neutral", "antd"])
  for (const scheme of ["light", "dark"])
    for (const width of [390, 768, 1280])
      for (const dir of ["ltr", "rtl"])
        test.describe(`host ${skin} ${scheme} ${width} ${dir}`, () => {
          test("focus-order, focus-visible, feed-keyboard, host-route-ownership", async ({
            page,
          }, info) => {
            await openHostNavigation(page, skin, scheme, width, dir);
            const url = page.url();
            const pageTop = await page.evaluate(() => scrollY);
            await page.locator("#host-navigation").focus();
            await page.keyboard.press("Enter");
            await expect(page.locator("#navigation-result")).toHaveText(
              '{"ok":true,"focus":"message"}',
            );
            const article = page.locator('article[data-message-id="m2"]');
            await expect(article).toBeFocused();
            const outline = await article.evaluate((element) => {
              const style = getComputedStyle(element);
              return {
                style: style.outlineStyle,
                width: parseFloat(style.outlineWidth),
              };
            });
            expect(outline.style).not.toBe("none");
            expect(outline.width).toBeGreaterThan(0);
            expect(page.url()).toBe(url);
            expect(await page.evaluate(() => scrollY)).toBe(pageTop);
            await page.keyboard.press("Tab");
            await expect(
              article.locator("button[data-message-control]"),
            ).toBeFocused();
            await article.focus();
            await page.keyboard.press("PageDown");
            await expect(
              page.locator('article[data-message-id="m3"]'),
            ).toBeFocused();
            await page.keyboard.press("Control+End");
            expect(
              await page
                .locator('[role="feed"]')
                .evaluate((feed) => feed.contains(document.activeElement)),
            ).toBe(false);
            if (width === 390 && dir === "ltr")
              await page.screenshot({
                path: info.outputPath(`host-${skin}-${scheme}.png`),
              });
          });
          test("focus-not-obscured: loaded/windowed, new/retained, impossible and hidden views", async ({
            page,
          }) => {
            await openHostNavigation(page, skin, scheme, width, dir);
            for (const count of [10, 600]) {
              const id = count === 600 ? "m60" : "m2";
              await show(
                page,
                count === 600
                  ? Array.from({ length: count }, (_, index) =>
                      String(40 + ((index * 73) % 300)),
                    )
                  : rows(count, "40"),
              );
              await page.evaluate((id) => {
                document.querySelector("[data-nav-overlay]")?.remove();
                const style = document.createElement("style");
                style.textContent = `article[data-message-id="${id}"] { block-size:40px; min-block-size:0; overflow:hidden; box-sizing:border-box } article[data-message-id="${id}"] [data-sized] {height:8px!important}`;
                document.head.append(style);
                const scroller =
                  document.querySelector<HTMLElement>(".wp-transcript")!;
                const overlay = document.createElement("div");
                overlay.dataset.navOverlay = "";
                Object.assign(overlay.style, {
                  position: "sticky",
                  top: "0px",
                  height: "64px",
                  minHeight: "64px",
                  width: "100%",
                  zIndex: "100",
                  background: "#888",
                });
                scroller.prepend(overlay);
                scroller.style.scrollPaddingTop = "64px";
                document
                  .querySelector<HTMLElement>("#host-navigation")!
                  .focus({ preventScroll: true });
              }, id);
              const pageBefore = await page.evaluate(() => ({
                x: scrollX,
                y: scrollY,
              }));
              expect(await hostNavigate(page, id, "message")).toEqual({
                ok: true,
                focus: "message",
              });
              const article = page.locator(`article[data-message-id="${id}"]`);
              await expect(article).toBeFocused();
              const exposed = await article.evaluate((element) => {
                const target = element.getBoundingClientRect();
                const overlay = document
                  .querySelector("[data-nav-overlay]")!
                  .getBoundingClientRect();
                const clip = element
                  .closest(".wp-transcript")!
                  .getBoundingClientRect();
                const top = Math.max(target.top, overlay.bottom, clip.top);
                const bottom = Math.min(target.bottom, clip.bottom);
                return { height: target.height, visible: bottom - top };
              });
              expect(exposed.height).toBe(40);
              expect(exposed.visible).toBeCloseTo(40, 0);
              expect(await hostNavigate(page, id, "message")).toEqual({
                ok: true,
                focus: "message",
              });
              await expect(article).toBeFocused();
              await page
                .getByRole("textbox", { name: "Host field" })
                .evaluate((element) => element.focus({ preventScroll: true }));
              expect(await hostNavigate(page, id)).toEqual({
                ok: true,
                focus: "preserved",
              });
              await expect(
                page.getByRole("textbox", { name: "Host field" }),
              ).toBeFocused();
              expect(
                await page.evaluate(() => ({ x: scrollX, y: scrollY })),
              ).toEqual(pageBefore);
            }
            await page.evaluate(() => {
              const overlay =
                document.querySelector<HTMLElement>("[data-nav-overlay]")!;
              overlay.style.height = `${document.querySelector(".wp-transcript")!.clientHeight}px`;
              overlay.style.minHeight = overlay.style.height;
              document.querySelector<HTMLElement>(
                ".wp-transcript",
              )!.style.scrollPaddingTop =
                `${document.querySelector(".wp-transcript")!.clientHeight}px`;
            });
            expect(await hostNavigate(page, "m2", "message")).toEqual({
              ok: false,
              code: "unavailable",
            });
            await expect(
              page.getByRole("textbox", { name: "Host field" }),
            ).toBeFocused();
            await page.evaluate(() =>
              document.querySelector(".waypoint")!.setAttribute("inert", ""),
            );
            expect(await hostNavigate(page, "m2")).toEqual({
              ok: false,
              code: "unavailable",
            });
          });
          test("already-focused-tall-article, focused-anchor-retention, preserve-other-article-focus", async ({
            page,
          }) => {
            await openHostNavigation(page, skin, scheme, width, dir);
            const tall = Array.from({ length: 600 }, (_, index) =>
              String(40 + ((index * 73) % 300)),
            );
            tall[589] = "900";
            await show(page, tall);
            const initial = await settledNavigationGeometry(
              page,
              "m590",
              "message",
            );
            expect(initial.result).toEqual({ ok: true, focus: "message" });
            expect(
              initial.visible,
              "initial tall target is visible before reader scrolling",
            ).toBeGreaterThanOrEqual(1);
            expect(Math.abs(initial.alignment)).toBeLessThanOrEqual(0.5);
            const control = page.locator(
              'article[data-message-id="m590"] [data-message-control]',
            );
            await control.evaluate((element) => {
              const box = element.closest<HTMLElement>(".wp-transcript")!;
              element.focus({ preventScroll: true });
              const a = element.getBoundingClientRect(),
                b = box.getBoundingClientRect();
              box.dispatchEvent(new WheelEvent("wheel", { deltaY: 1 }));
              box.scrollTop += a.bottom - b.bottom + 32;
            });
            await expect(control).toBeFocused();
            await page.evaluate(
              () =>
                new Promise<void>((resolve) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                  ),
                ),
            );
            // End the reader gesture before admitting a host request.
            await page.waitForTimeout(200);
            await expect(control).toBeInViewport();
            const position = await control.evaluate(
              (element) =>
                element.getBoundingClientRect().top -
                element.closest(".wp-transcript")!.getBoundingClientRect().top,
            );
            const pageTop = await page.evaluate(() => scrollY);
            expect(await hostNavigate(page, "m590", "message")).toEqual({
              ok: true,
              focus: "message",
            });
            expect(await hostNavigate(page, "m590")).toEqual({
              ok: true,
              focus: "preserved",
            });
            await expect(control).toBeFocused();
            expect(
              await control.evaluate(
                (element) =>
                  element.getBoundingClientRect().top -
                  element.closest(".wp-transcript")!.getBoundingClientRect()
                    .top,
              ),
            ).toBeCloseTo(position, 0);
            const visible = await control.evaluate((element) => {
              const a = element.getBoundingClientRect(),
                b = element.closest(".wp-transcript")!.getBoundingClientRect();
              return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            });
            expect(visible).toBeGreaterThan(0);
            expect(await hostNavigate(page, "m2")).toEqual({
              ok: false,
              code: "interrupted",
            });
            await expect(control).toBeFocused();
            expect(
              await control.evaluate(
                (element) =>
                  element.getBoundingClientRect().top -
                  element.closest(".wp-transcript")!.getBoundingClientRect()
                    .top,
              ),
            ).toBeCloseTo(position, 0);
            await show(page, [...tall, "100"]);
            await expect(control).toBeFocused();
            expect(
              await control.evaluate(
                (element) =>
                  element.getBoundingClientRect().top -
                  element.closest(".wp-transcript")!.getBoundingClientRect()
                    .top,
              ),
            ).toBeCloseTo(position, 0);
            expect(await page.evaluate(() => scrollY)).toBe(pageTop);
          });
        });

for (const skin of ["neutral", "antd"])
  for (const focus of ["preserve", "message"] as const)
    for (const padding of [
      "auto",
      "sticky-header",
      "percentage",
      "calc",
      "no-area",
      "no-horizontal-area",
      "zero-height",
      "zero-width",
      "undeclared",
    ] as const)
      test(`focus-not-obscured: declared area ${padding}, ${focus}, ${skin}`, async ({
        page,
      }) => {
        await openHostNavigation(page, skin, "light", 1280, "ltr");
        await show(page, rows(40, "40"));
        await page.evaluate((kind) => {
          const scroller =
            document.querySelector<HTMLElement>(".wp-transcript")!;
          const style = document.createElement("style");
          style.textContent =
            'article[data-message-id="m9"] { block-size:40px; min-block-size:0; overflow:hidden; box-sizing:border-box } article[data-message-id="m9"] [data-sized] {height:8px!important}';
          document.head.append(style);
          if (kind === "percentage")
            scroller.style.scrollPadding = "10% 20% 15% 25%";
          if (kind === "calc")
            scroller.style.scrollPadding = "calc(10% + 16px) calc(5% + 8px)";
          if (kind === "no-area") scroller.style.scrollPaddingTop = "100%";
          if (kind === "no-horizontal-area")
            scroller.style.scrollPaddingRight = "100%";
          if (kind === "sticky-header") {
            const header = document.createElement("div");
            header.dataset.declaredHeader = "";
            Object.assign(header.style, {
              position: "sticky",
              top: "0px",
              height: "64px",
              minHeight: "64px",
              background: "#888",
            });
            scroller.prepend(header);
            scroller.style.scrollPaddingTop = "64px";
          }
          if (kind === "zero-height" || kind === "zero-width") {
            const article = document.querySelector<HTMLElement>(
              'article[data-message-id="m9"]',
            )!;
            if (kind === "zero-height")
              Object.assign(article.style, {
                height: "0px",
                minHeight: "0px",
                padding: "0px",
                border: "0px",
              });
            else
              Object.assign(article.style, {
                width: "0px",
                minWidth: "0px",
                padding: "0px",
                border: "0px",
              });
          }
          if (kind === "undeclared") {
            style.textContent +=
              "@keyframes backdrop-opacity { from { opacity:.7 } to { opacity:.9 } }";
            const overlay = document.createElement("div"),
              toast = document.createElement("div"),
              background = document.createElement("div");
            Object.assign(overlay.style, {
              position: "fixed",
              inset: "0px",
              zIndex: "9999",
              background: "#888",
              pointerEvents: "none",
            });
            Object.assign(toast.style, {
              position: "fixed",
              inset: "0px",
              zIndex: "10000",
              pointerEvents: "none",
            });
            Object.assign(background.style, {
              position: "fixed",
              inset: "0px",
              zIndex: "-1",
              background: "#eee",
              animation: "backdrop-opacity 1s infinite alternate",
              pointerEvents: "none",
            });
            document.body.append(overlay, toast, background);
          }
        }, padding);
        const field = page.getByRole("textbox", { name: "Host field" });
        await field.evaluate((element) =>
          element.focus({ preventScroll: true }),
        );
        const pageBefore = await page.evaluate(() => ({
          x: scrollX,
          y: scrollY,
        }));
        const before = await box(page).evaluate((element) => element.scrollTop);
        const unavailable = [
          "no-area",
          "no-horizontal-area",
          "zero-height",
          "zero-width",
        ].includes(padding);
        expect(await hostNavigate(page, "m9", focus)).toEqual(
          unavailable
            ? { ok: false, code: "unavailable" }
            : {
                ok: true,
                focus: focus === "message" ? "message" : "preserved",
              },
        );
        expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual(
          pageBefore,
        );
        if (unavailable) {
          await expect(field).toBeFocused();
          expect(await box(page).evaluate((element) => element.scrollTop)).toBe(
            before,
          );
        } else {
          const article = page.locator('article[data-message-id="m9"]');
          if (focus === "message") await expect(article).toBeFocused();
          else await expect(field).toBeFocused();
          if (padding !== "undeclared") {
            const visible = await article.evaluate((element, kind) => {
              const target = element.getBoundingClientRect();
              const scroller = element.closest<HTMLElement>(".wp-transcript")!;
              const bounds = scroller.getBoundingClientRect();
              const topPadding =
                kind === "sticky-header"
                  ? 64
                  : kind === "percentage"
                    ? scroller.clientHeight * 0.1
                    : kind === "calc"
                      ? scroller.clientHeight * 0.1 + 16
                      : 0;
              const bottomPadding =
                kind === "percentage"
                  ? scroller.clientHeight * 0.15
                  : kind === "calc"
                    ? scroller.clientHeight * 0.1 + 16
                    : 0;
              const leftPadding =
                kind === "percentage"
                  ? scroller.clientWidth * 0.25
                  : kind === "calc"
                    ? scroller.clientWidth * 0.05 + 8
                    : 0;
              const rightPadding =
                kind === "percentage"
                  ? scroller.clientWidth * 0.2
                  : kind === "calc"
                    ? scroller.clientWidth * 0.05 + 8
                    : 0;
              return {
                height:
                  Math.min(
                    target.bottom,
                    bounds.top +
                      scroller.clientTop +
                      scroller.clientHeight -
                      bottomPadding,
                  ) -
                  Math.max(
                    target.top,
                    bounds.top + scroller.clientTop + topPadding,
                  ),
                width:
                  Math.min(
                    target.right,
                    bounds.left +
                      scroller.clientLeft +
                      scroller.clientWidth -
                      rightPadding,
                  ) -
                  Math.max(
                    target.left,
                    bounds.left + scroller.clientLeft + leftPadding,
                  ),
              };
            }, padding);
            expect(visible.height).toBeGreaterThanOrEqual(1);
            expect(visible.width).toBeGreaterThanOrEqual(1);
          }
        }
      });

for (const skin of ["neutral", "antd"])
  for (const focus of ["preserve", "message"] as const)
    for (const scenario of [
      "short",
      "tall",
      "end",
      "clipped",
      "clipped-unpadded",
      "unpadded",
    ] as const)
      test(`focus-not-obscured: article start ${scenario}, ${focus}, ${skin}`, async ({
        page,
      }, info) => {
        await openHostNavigation(page, skin, "light", 1280, "ltr");
        await show(page, rows(40, "40"));
        const id = scenario === "end" ? "m40" : "m9";
        const article = page.locator(`article[data-message-id="${id}"]`);
        if (scenario !== "end")
          expect(
            await article.evaluate(
              (element) => element.getBoundingClientRect().bottom,
            ),
          ).toBeLessThan(
            await box(page).evaluate(
              (element) => element.getBoundingClientRect().top,
            ),
          );
        await page.evaluate(
          ({ id, scenario }) => {
            const scroller =
              document.querySelector<HTMLElement>(".wp-transcript")!;
            const style = document.createElement("style");
            const height =
              scenario === "tall" ? scroller.clientHeight + 80 : 40;
            const selector = `article[data-message-id="${id}"]`;
            style.textContent = `${selector} { block-size:${height}px; min-block-size:0; overflow:hidden; box-sizing:border-box } ${selector} [data-sized] { height:8px!important }`;
            document.head.append(style);
            if (scenario !== "unpadded" && scenario !== "clipped-unpadded") {
              const header = document.createElement("div");
              header.dataset.declaredHeader = "";
              Object.assign(header.style, {
                position: "sticky",
                top: "0px",
                height: "64px",
                minHeight: "64px",
                background: "#888",
                zIndex: "100",
              });
              scroller.prepend(header);
              scroller.style.scrollPaddingTop = "64px";
            }
            if (scenario === "clipped" || scenario === "clipped-unpadded")
              scroller.style.transform = `translateY(${-80 - scroller.getBoundingClientRect().top}px)`;
          },
          { id, scenario },
        );
        await page.evaluate(() => document.fonts.ready);
        const field = page.getByRole("textbox", { name: "Host field" });
        await field.evaluate((element) =>
          element.focus({ preventScroll: true }),
        );
        const pageBefore = await page.evaluate(() => ({
          x: scrollX,
          y: scrollY,
        }));
        expect(await hostNavigate(page, id, focus)).toEqual({
          ok: true,
          focus: focus === "message" ? "message" : "preserved",
        });
        if (focus === "message") await expect(article).toBeFocused();
        else await expect(field).toBeFocused();
        const geometry = await article.evaluate((element) => {
          const target = element.getBoundingClientRect();
          const scroller = element.closest<HTMLElement>(".wp-transcript")!;
          const bounds = scroller.getBoundingClientRect();
          const header = scroller.querySelector("[data-declared-header]");
          const areaTop =
            Math.max(bounds.top + scroller.clientTop, 0) + (header ? 64 : 0);
          const areaBottom = Math.min(
            bounds.top + scroller.clientTop + scroller.clientHeight,
            innerHeight,
          );
          return {
            top: target.top,
            height: target.height,
            visible:
              Math.min(target.bottom, areaBottom) -
              Math.max(target.top, areaTop),
            areaTop,
            areaBottom,
            boxTop: bounds.top,
            headerBottom: header?.getBoundingClientRect().bottom,
            scrollTop: scroller.scrollTop,
            maximum: scroller.scrollHeight - scroller.clientHeight,
          };
        });
        if (scenario === "clipped" || scenario === "clipped-unpadded")
          expect(geometry.boxTop).toBeLessThan(0);
        if (scenario === "end") {
          expect(geometry.scrollTop).toBeCloseTo(geometry.maximum, 0);
          expect(geometry.top).toBeGreaterThan(geometry.areaTop + 1);
        } else if (scenario === "short") {
          expect(
            geometry.visible,
            "the whole 40 px article is exposed",
          ).toBeCloseTo(40, 0);
        } else {
          expect(
            geometry.top,
            "article start aligns with the permitted start",
          ).toBeCloseTo(geometry.areaTop, 0);
        }
        if (scenario === "tall") {
          expect(geometry.height).toBeGreaterThan(
            geometry.areaBottom - geometry.areaTop,
          );
        } else {
          expect(geometry.height).toBe(40);
          expect(geometry.visible).toBeCloseTo(40, 0);
          if (geometry.headerBottom !== undefined)
            expect(geometry.top + 0.5).toBeGreaterThanOrEqual(
              geometry.headerBottom,
            );
        }
        expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual(
          pageBefore,
        );
        if (scenario === "short" && focus === "message")
          await page.screenshot({
            path: info.outputPath(`article-start-${skin}.png`),
          });
      });

async function settledNavigationGeometry(
  page: Page,
  id: string,
  focus: "preserve" | "message" | null,
) {
  return page.evaluate(
    async ({ id, focus }) => {
      const result =
        focus === null
          ? null
          : await (
              window as unknown as {
                fixture: {
                  navigate(
                    id: string,
                    options: { focus: "preserve" | "message" },
                  ): Promise<{ ok: boolean; code?: string; focus?: string }>;
                };
              }
            ).fixture.navigate(id, { focus });
      const scroller = document.querySelector<HTMLElement>(".wp-transcript")!;
      const target = scroller.querySelector<HTMLElement>(
        `article[data-message-id="${id}"]`,
      )!;
      const bounds = scroller.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      const top = Math.max(bounds.top + scroller.clientTop, 0);
      const bottom = Math.min(
        bounds.top + scroller.clientTop + scroller.clientHeight,
        innerHeight,
      );
      const preferred = Math.max(
        0,
        Math.min(
          scroller.scrollHeight - scroller.clientHeight,
          scroller.scrollTop + rect.top - top,
        ),
      );
      return {
        result,
        visible: Math.min(rect.bottom, bottom) - Math.max(rect.top, top),
        alignment: scroller.scrollTop - preferred,
        active: document.activeElement
          ?.closest("article")
          ?.getAttribute("data-message-id"),
        x: scrollX,
        y: scrollY,
      };
    },
    { id, focus },
  );
}

async function unequalTranscript(
  page: Page,
  skin: string,
  start: "top" | "end",
) {
  await openHostNavigation(page, skin, "light", 1280, "ltr");
  await show(
    page,
    Array.from({ length: 600 }, (_, index) =>
      String(40 + ((index * 73) % 300)),
    ),
  );
  await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
  if (start === "top") {
    await userScrollTo(page, () => 0);
    // The independent wheel gesture must end before a host request is admitted.
    await page.waitForTimeout(200);
  }
  await page
    .getByRole("textbox", { name: "Host field" })
    .evaluate((element) => element.focus({ preventScroll: true }));
}

for (const skin of ["neutral", "antd"])
  for (const start of ["top", "end"] as const)
    for (const focus of ["preserve", "message"] as const)
      for (const id of ["m60", "m300", "m540"])
        test(`windowed-settled-geometry: ${start}, ${focus}, ${id}, ${skin}`, async ({
          page,
        }) => {
          await unequalTranscript(page, skin, start);
          const pageBefore = await page.evaluate(() => ({
            x: scrollX,
            y: scrollY,
          }));
          for (const visit of [1, 2]) {
            const first = await settledNavigationGeometry(page, id, focus);
            expect(first.result).toEqual({
              ok: true,
              focus: focus === "message" ? "message" : "preserved",
            });
            expect(
              first.visible,
              `visible at settlement, visit ${visit}`,
            ).toBeGreaterThanOrEqual(1);
            expect(
              Math.abs(first.alignment),
              `preferred position at settlement, visit ${visit}`,
            ).toBeLessThanOrEqual(0.5);
            if (focus === "message") expect(first.active).toBe(id);
            else
              await expect(
                page.getByRole("textbox", { name: "Host field" }),
              ).toBeFocused();
            await page.waitForTimeout(1000);
            const after = await settledNavigationGeometry(page, id, null);
            expect(
              after.visible,
              `visible without input, visit ${visit}`,
            ).toBeGreaterThanOrEqual(1);
            expect(Math.abs(after.alignment)).toBeLessThanOrEqual(0.5);
            expect({ x: after.x, y: after.y }).toEqual(pageBefore);
          }
        });

for (const skin of ["neutral", "antd"])
  for (const start of ["top", "end"] as const)
    for (const id of ["m60", "m300", "m540"])
      test(`windowed-settled-geometry: outline ${start}, ${id}, ${skin}`, async ({
        page,
      }) => {
        await unequalTranscript(page, skin, start);
        await page
          .getByRole("button", { name: "Message outline", exact: true })
          .click();
        await page.locator(`[data-outline-link="${id}"]`).click();
        await expect(
          page.locator(`article[data-message-id="${id}"]`),
        ).toBeFocused();
        const first = await settledNavigationGeometry(page, id, null);
        expect(
          first.visible,
          "outline target is visible after activation",
        ).toBeGreaterThanOrEqual(1);
        expect(Math.abs(first.alignment)).toBeLessThanOrEqual(0.5);
        await page.waitForTimeout(1000);
        const after = await settledNavigationGeometry(page, id, null);
        expect(after.visible).toBeGreaterThanOrEqual(1);
        expect(Math.abs(after.alignment)).toBeLessThanOrEqual(0.5);
      });

for (const skin of ["neutral", "antd"])
  for (const terminal of ["interrupted", "timeout"] as const)
    test(`windowed-settled-geometry: ${terminal} between layouts, ${skin}`, async ({
      page,
    }) => {
      await unequalTranscript(page, skin, "end");
      const outcome = await page.evaluate(async (terminal) => {
        const scroller = document.querySelector<HTMLElement>(".wp-transcript")!;
        const rect = Element.prototype.getBoundingClientRect;
        const now = performance.now.bind(performance);
        let offset = 0;
        let placed = false;
        let fired = false;
        let activeBefore: string | undefined;
        Element.prototype.getBoundingClientRect = function () {
          const result = rect.call(this);
          if (
            this.getAttribute("data-message-id") === "m60" &&
            result.top >= 0 &&
            result.top < innerHeight
          )
            placed = true;
          return result;
        };
        Object.defineProperty(performance, "now", {
          configurable: true,
          value: () => now() + offset,
        });
        const originals = new Map<string, (...args: Node[]) => Node>();
        const prototype = Node.prototype as unknown as Record<
          string,
          (this: Node, ...args: Node[]) => Node
        >;
        for (const method of ["appendChild", "insertBefore", "removeChild"]) {
          const original = prototype[method]!;
          originals.set(method, original);
          prototype[method] = function (...args) {
            const result = Reflect.apply(original, this, args) as Node;
            if (
              placed &&
              !fired &&
              this instanceof Element &&
              (this === scroller || scroller.contains(this))
            ) {
              fired = true;
              activeBefore =
                document.activeElement?.getAttribute("aria-label") ?? undefined;
              if (terminal === "timeout") offset = 1000000;
              else {
                scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 80 }));
                scroller.scrollTop += 80;
                scroller.dispatchEvent(new Event("scroll"));
              }
            }
            return result;
          };
        }
        try {
          const result = await (
            window as unknown as {
              fixture: {
                navigate(
                  id: string,
                  options: { focus: "message"; timeoutMs: number },
                ): Promise<{ ok: boolean; code?: string }>;
              };
            }
          ).fixture.navigate("m60", { focus: "message", timeoutMs: 5000 });
          return {
            result,
            placed,
            fired,
            activeBefore,
            success:
              document
                .querySelector("[data-navigation-status]")
                ?.textContent?.includes("Message shown") ?? false,
          };
        } finally {
          Element.prototype.getBoundingClientRect = rect;
          for (const [method, original] of originals)
            prototype[method] = original;
          Object.defineProperty(performance, "now", {
            configurable: true,
            value: now,
          });
        }
      }, terminal);
      expect(outcome.placed).toBe(true);
      expect(
        outcome.fired,
        "the interruption happened after initial placement",
      ).toBe(true);
      expect(outcome.result).toEqual({ ok: false, code: terminal });
      expect(
        outcome.activeBefore,
        "focus is not committed before the final layout",
      ).toBe("Host field");
      expect(outcome.success).toBe(false);
      await expect(
        page.getByRole("textbox", { name: "Host field" }),
      ).toBeFocused();
    });

for (const skin of ["neutral", "antd"])
  for (const dir of ["ltr", "rtl"])
    for (const logical of [false, true])
      for (const kind of [
        "min",
        "max",
        "clamp",
        "nested",
        "horizontal-empty",
      ] as const)
        test(`focus-not-obscured: browser math ${kind}, logical=${logical}, ${dir}, ${skin}`, async ({
          page,
        }) => {
          await openHostNavigation(page, skin, "light", 1280, dir);
          await show(page, rows(40, "40"));
          const before = await page.evaluate(
            ({ kind, logical }) => {
              const scroller =
                document.querySelector<HTMLElement>(".wp-transcript")!;
              const values = {
                min: "min(10%, 60px)",
                max: "max(10%, 60px)",
                clamp: "clamp(10px, 10%, 60px)",
                nested: "calc(min(10%, 60px) + max(2px, 1%))",
                "horizontal-empty": "min(100%, 9999px)",
              };
              if (logical) {
                scroller.style.scrollPaddingBlockStart =
                  kind === "horizontal-empty" ? "0px" : values[kind];
                scroller.style.scrollPaddingInlineStart = values[kind];
              } else {
                scroller.style.scrollPaddingTop =
                  kind === "horizontal-empty" ? "0px" : values[kind];
                scroller.style.scrollPaddingLeft = values[kind];
              }
              return {
                x: scrollX,
                y: scrollY,
                children: document.body.childElementCount,
              };
            },
            { kind, logical },
          );
          await page
            .getByRole("textbox", { name: "Host field" })
            .evaluate((element) => element.focus({ preventScroll: true }));
          expect(await hostNavigate(page, "m9", "preserve")).toEqual(
            kind === "horizontal-empty"
              ? { ok: false, code: "unavailable" }
              : { ok: true, focus: "preserved" },
          );
          await expect(
            page.getByRole("textbox", { name: "Host field" }),
          ).toBeFocused();
          const after = await page
            .locator('article[data-message-id="m9"]')
            .evaluate((element, kind) => {
              const scroller = element.closest<HTMLElement>(".wp-transcript")!;
              const axis = scroller.clientHeight;
              const padding =
                kind === "min"
                  ? Math.min(axis * 0.1, 60)
                  : kind === "max"
                    ? Math.max(axis * 0.1, 60)
                    : kind === "clamp"
                      ? Math.min(60, Math.max(10, axis * 0.1))
                      : Math.min(axis * 0.1, 60) + Math.max(2, axis * 0.01);
              return {
                top: element.getBoundingClientRect().top,
                expected:
                  scroller.getBoundingClientRect().top +
                  scroller.clientTop +
                  padding,
                x: scrollX,
                y: scrollY,
                children: document.body.childElementCount,
              };
            }, kind);
          if (kind !== "horizontal-empty")
            expect(Math.abs(after.top - after.expected)).toBeLessThanOrEqual(
              0.5,
            );
          expect({ x: after.x, y: after.y, children: after.children }).toEqual(
            before,
          );
        });

for (const skin of ["neutral", "antd"])
  test(`windowed-settled-geometry: changing measurements reach the deadline, ${skin}`, async ({
    page,
  }) => {
    await unequalTranscript(page, skin, "end");
    const result = await page.evaluate(async () => {
      const rect = Element.prototype.getBoundingClientRect;
      const now = performance.now.bind(performance);
      let elapsed = 0;
      let reads = 0;
      Element.prototype.getBoundingClientRect = function () {
        if (
          this instanceof HTMLElement &&
          this.getAttribute("data-message-id") === "m60" &&
          elapsed < 5000
        ) {
          elapsed += 100;
          this.style.marginBottom = ++reads % 2 ? "20px" : "40px";
        }
        return rect.call(this);
      };
      Object.defineProperty(performance, "now", {
        configurable: true,
        value: () => now() + elapsed,
      });
      try {
        const outcome = await (
          window as unknown as {
            fixture: {
              navigate(
                id: string,
                options: { focus: "message"; timeoutMs: number },
              ): Promise<{ ok: boolean; code?: string }>;
            };
          }
        ).fixture.navigate("m60", { focus: "message", timeoutMs: 5000 });
        return {
          outcome,
          elapsed,
          reads,
          active: document.activeElement?.getAttribute("aria-label"),
        };
      } finally {
        Element.prototype.getBoundingClientRect = rect;
        Object.defineProperty(performance, "now", {
          configurable: true,
          value: now,
        });
      }
    });
    expect(result.reads).toBeGreaterThan(1);
    expect(result.outcome).toEqual({ ok: false, code: "timeout" });
    expect(result.active).toBe("Host field");
  });

for (const skin of ["neutral", "antd"])
  test(`windowed-settled-geometry: continuous layout reaches the real deadline, ${skin}`, async ({
    page,
  }) => {
    await unequalTranscript(page, skin, "end");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const result = await page.evaluate(async () => {
      const original = Element.prototype.getBoundingClientRect;
      let reads = 0;
      const started = performance.now();
      Element.prototype.getBoundingClientRect = function () {
        if (
          this instanceof HTMLElement &&
          this.getAttribute("data-message-id") === "m60"
        )
          this.style.marginBottom = ++reads % 2 ? "20px" : "40px";
        return original.call(this);
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const outcome = await Promise.race([
          (
            window as unknown as {
              fixture: {
                navigate(
                  id: string,
                  options: { focus: "message"; timeoutMs: number },
                ): Promise<{ ok: true | false; code?: string }>;
              };
            }
          ).fixture.navigate("m60", { focus: "message", timeoutMs: 5000 }),
          new Promise<{ pending: true }>((resolve) => {
            timer = setTimeout(() => resolve({ pending: true }), 7000);
          }),
        ]);
        return {
          outcome,
          reads,
          elapsed: performance.now() - started,
          active: document.activeElement?.getAttribute("aria-label"),
        };
      } finally {
        clearTimeout(timer);
        Element.prototype.getBoundingClientRect = original;
      }
    });
    expect(result.reads).toBeGreaterThan(1);
    expect(result.outcome).toEqual({ ok: false, code: "timeout" });
    expect(result.elapsed).toBeGreaterThanOrEqual(5000);
    expect(result.active).toBe("Host field");
    expect(errors).toEqual([]);
  });

for (const skin of ["neutral", "antd"])
  for (const windowed of [false, true])
    for (const navigation of ["never", "settled"] as const)
      for (const change of [
        "append",
        "refresh",
        "older messages",
        "row resize",
        "box resize",
      ] as const)
        test(`inactive-navigation-writers: ${change}, windowed=${windowed}, ${navigation}, ${skin}`, async ({
          page,
        }) => {
          const count = windowed ? 520 : 24;
          await page.setViewportSize({ width: 1280, height: 900 });
          await page.goto(
            `/tests/browser/transcript.html?navigation=1&paged=1&pageSize=${count}&rows=${count + 10}&unequal=1&skin=${skin}`,
            { waitUntil: "domcontentloaded" },
          );
          await expect(
            page.locator("article[data-message-id]").first(),
          ).toBeVisible();
          await page.evaluate(() => document.fonts.ready);
          const heights = Array.from({ length: count + 10 }, (_, index) =>
            String(70 + ((index * 73) % 180)),
          );
          await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
          const host = page.getByRole("textbox", { name: "Host field" });
          await host.evaluate((element) =>
            element.focus({ preventScroll: true }),
          );
          if (navigation === "settled") {
            expect(
              await hostNavigate(page, `m${10 + Math.floor(count / 2)}`),
            ).toEqual({ ok: true, focus: "preserved" });
          } else {
            await userScrollTo(page, (max) => Math.max(0, max - 800));
            await page.waitForTimeout(200);
          }
          const chosen = await box(page).evaluate((element) => {
            element.scrollTop = Math.max(0, element.scrollTop - 180);
            const bounds = element.getBoundingClientRect();
            const top = bounds.top + element.clientTop;
            const articles = [
              ...element.querySelectorAll<HTMLElement>(
                "article[data-message-id]",
              ),
            ];
            const index = articles.findIndex((article) => {
              const rect = article.getBoundingClientRect();
              return (
                rect.bottom > top + 0.5 && rect.top < top + element.clientHeight
              );
            });
            const target = articles[index]!;
            return {
              id: target.dataset.messageId!,
              offset: target.getBoundingClientRect().top - top,
              preceding: articles[index - 1]?.dataset.messageId,
              height: element.clientHeight,
            };
          });
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
          if (change === "append") await show(page, [...heights, "140"]);
          else if (change === "refresh") await show(page, heights);
          else if (change === "older messages")
            expect(await sendFixture(page, "loadOlder")).toBe(true);
          else if (change === "row resize") {
            expect(chosen.preceding).toBeDefined();
            await page
              .locator(
                `article[data-message-id="${chosen.preceding}"] [data-sized]`,
              )
              .evaluate((element) => {
                element.style.height = `${element.getBoundingClientRect().height + 60}px`;
              });
          } else {
            await box(page).evaluate((element) => {
              element.style.blockSize = `${element.clientHeight - 40}px`;
            });
            expect(
              await box(page).evaluate((element) => element.clientHeight),
            ).not.toBe(chosen.height);
          }
          await expect
            .poll(async () =>
              page
                .locator(`article[data-message-id="${chosen.id}"]`)
                .evaluate((element) => {
                  const scroller =
                    element.closest<HTMLElement>(".wp-transcript")!;
                  return (
                    element.getBoundingClientRect().top -
                    scroller.getBoundingClientRect().top -
                    scroller.clientTop
                  );
                }),
            )
            .toBeCloseTo(chosen.offset, 0);
          await expect(
            page.getByRole("button", { name: /^Back to latest/ }),
          ).toBeVisible();
          await expect(host).toBeFocused();
        });

for (const skin of ["neutral", "antd"])
  test(`focus-changed-layout: host CSS reacting to the focused article repositions once: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto(
      `/tests/browser/transcript.html?navigation=1&skin=${skin}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator("article[data-message-id]")).toHaveCount(10);
    await page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent = `
        body:has(article[data-message-id]:focus) .wp-transcript { scroll-padding-top: 250px; }
        body.tall:has(article[data-message-id]:focus) .wp-transcript { scroll-padding-top: 1200px; }
      `;
      document.head.append(style);
    });
    const field = page.getByRole("textbox", { name: "Host field" });
    // The host's scroll padding grows with the article's focus: the layout
    // the position was chosen for changes, and the nearest permitted
    // position is chosen again instead of failing the navigation.
    await field.focus();
    expect(await hostNavigate(page, "m5", "message")).toEqual({
      ok: true,
      focus: "message",
    });
    const article = page.locator('article[data-message-id="m5"]');
    await expect(article).toBeFocused();
    const exposed = await article.evaluate((element) => {
      const box = element.closest(".wp-transcript")!;
      const rect = element.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(box).scrollPaddingTop);
      const clip = box.getBoundingClientRect();
      return (
        Math.min(rect.bottom, clip.bottom) -
        Math.max(rect.top, clip.top + padding)
      );
    });
    expect(exposed).toBeGreaterThanOrEqual(1);
    // With no permitted position left at all, the result is unavailable and
    // focus returns to the control that had it before.
    await page.evaluate(() => document.body.classList.add("tall"));
    await field.focus();
    expect(await hostNavigate(page, "m6", "message")).toEqual({
      ok: false,
      code: "unavailable",
    });
    await expect(field).toBeFocused();
  });

// The host navigation's placement under a declared scroll padding, with the
// transcript paged: the placement holds the target article at the requested
// offset while older pages are still landing above it.
async function openPaddedPaged(
  page: Page,
  skin: string,
  rows: number,
  hold: boolean,
) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(
    `/tests/browser/transcript.html?navigation=1&paged=1&pageSize=10&rows=${rows}&skin=${skin}${hold ? "&holdPages=1" : ""}`,
    { waitUntil: "domcontentloaded" },
  );
  await expect(page.locator("article[data-message-id]").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = ".wp-transcript { scroll-padding-top: 64px; }";
    document.head.append(style);
  });
  await page
    .getByRole("textbox", { name: "Host field" })
    .evaluate((element) => element.focus({ preventScroll: true }));
}
const placementOffset = (page: Page, id: string) =>
  page.locator(`article[data-message-id="${id}"]`).evaluate((element) => {
    const scroller = element.closest<HTMLElement>(".wp-transcript")!;
    return (
      element.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      scroller.clientTop
    );
  });
const settledAt = (page: Page, id: string, timeout = 5_000) =>
  expect
    .poll(async () => Math.round(await placementOffset(page, id)), {
      timeout,
    })
    .toBe(64);
const anchorBelowTop = (page: Page) =>
  box(page).evaluate((element) => {
    const top = element.getBoundingClientRect().top + element.clientTop;
    const first = [
      ...element.querySelectorAll<HTMLElement>("article[data-message-id]"),
    ].find((row) => row.getBoundingClientRect().bottom > top + 0.5)!;
    return {
      id: first.dataset.messageId,
      offset: Math.round(first.getBoundingClientRect().top - top),
    };
  });
for (const skin of ["neutral", "antd"])
  for (const focus of ["preserve", "message"] as const)
    test(`first-placement-padding: the older page after placement brings the article to the padding: ${skin}, ${focus}`, async ({
      page,
    }) => {
      await openPaddedPaged(page, skin, 34, true);
      const result = hostNavigate(page, "m15", focus);
      // The walk's page for the target is the first held one.
      await page.waitForTimeout(150);
      await sendFixture(page, "releasePages");
      expect(await result).toEqual({
        ok: true,
        focus: focus === "message" ? "message" : "preserved",
      });
      // The target is the first mounted row, so the requested offset does
      // not fit yet and the top clamps the landing.
      expect(await placementOffset(page, "m15")).toBeLessThan(63);
      await page.waitForTimeout(150);
      // The page above lands: the article stands at the requested offset.
      await sendFixture(page, "releasePages");
      await settledAt(page, "m15");
    });
for (const skin of ["neutral", "antd"])
  for (const focus of ["preserve", "message"] as const)
    test(`first-placement-padding: a size change of the mounted message before a fully placed target leaves the target: ${skin}, ${focus}`, async ({
      page,
    }) => {
      await openPaddedPaged(page, skin, 34, false);
      while (await sendFixture(page, "loadOlder"))
        await page.waitForTimeout(100);
      await page.waitForTimeout(200);
      expect(await hostNavigate(page, "m15", focus)).toEqual({
        ok: true,
        focus: focus === "message" ? "message" : "preserved",
      });
      await settledAt(page, "m15");
      // The message before the target grows: the target stays where the
      // placement put it.
      await setHeight(page, 13, 260);
      await settledAt(page, "m15");
    });
for (const skin of ["neutral", "antd"])
  for (const focus of ["preserve", "message"] as const)
    test(`first-placement-padding: pages landing one after the other keep the requested offset: ${skin}, ${focus}`, async ({
      page,
    }) => {
      await openPaddedPaged(page, skin, 34, true);
      const result = hostNavigate(page, "m15", focus);
      await page.waitForTimeout(150);
      await sendFixture(page, "releasePages");
      expect(await result).toEqual({
        ok: true,
        focus: focus === "message" ? "message" : "preserved",
      });
      expect(await placementOffset(page, "m15")).toBeLessThan(63);
      await page.waitForTimeout(150);
      await sendFixture(page, "releasePages");
      await settledAt(page, "m15");
      // A further page lands above while the offset is already held.
      const loading = sendFixture(page, "loadOlder");
      await page.waitForTimeout(150);
      await sendFixture(page, "releasePages");
      expect(await loading).toBe(true);
      await settledAt(page, "m15");
    });
for (const skin of ["neutral", "antd"])
  for (const focus of ["preserve", "message"] as const)
    test(`first-placement-padding: a transcript that starts near the target keeps what the top allows: ${skin}, ${focus}`, async ({
      page,
    }) => {
      await openPaddedPaged(page, skin, 8, false);
      await page.evaluate(() => {
        const style = document.createElement("style");
        style.textContent = `article[data-message-id="m1"] { block-size: 20px; min-block-size: 0; overflow: hidden; box-sizing: border-box; }`;
        document.head.append(style);
      });
      expect(await hostNavigate(page, "m2", focus)).toEqual({
        ok: true,
        focus: focus === "message" ? "message" : "preserved",
      });
      const offset = await placementOffset(page, "m2");
      expect(offset).toBeLessThan(63);
      // No older page is coming; the article stays at what the top allows.
      await page.waitForTimeout(300);
      expect(await placementOffset(page, "m2")).toBeCloseTo(offset, 0);
    });
for (const skin of ["neutral", "antd"])
  test(`first-placement-padding: a reader scroll between placement and the older page keeps the reader's position: ${skin}`, async ({
    page,
  }) => {
    await openPaddedPaged(page, skin, 34, true);
    const result = hostNavigate(page, "m15", "preserve");
    await page.waitForTimeout(150);
    await sendFixture(page, "releasePages");
    expect(await result).toEqual({ ok: true, focus: "preserved" });
    await box(page).hover();
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(250);
    const reader = await anchorBelowTop(page);
    await page.waitForTimeout(100);
    // The older page lands after the reader moved: the reader's own
    // position is kept.
    await sendFixture(page, "releasePages");
    await expect.poll(() => anchorBelowTop(page)).toEqual(reader);
  });

// A host navigation that keeps focus on a control inside a tall target
// article: the placement's own range decides where the article lands, and
// the offset it is held at follows the same rule, so a restore without
// reader input keeps the control visible and the article where the
// placement put it.
async function openTallControl(page: Page, skin: string) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/tests/browser/transcript.html?navigation=1&skin=${skin}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("article[data-message-id]").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await show(page, ["200", "2000", "200", "200", "200", "200"]);
  await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
}
const tallControl = (page: Page) =>
  page.locator('article[data-message-id="m2"] [data-message-control]');
const controlExposed = (page: Page) =>
  tallControl(page).evaluate((element) => {
    const box = element.closest(".wp-transcript")!;
    const clip = box.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top);
  });
for (const skin of ["neutral", "antd"])
  for (const focus of ["preserve", "message"] as const)
    for (const side of ["below", "above"] as const)
      test(`held-minimum: a kept control ${side} the box stays visible through a restore: ${skin}, ${focus}`, async ({
        page,
      }) => {
        await openTallControl(page, skin);
        await tallControl(page).focus();
        // The helper stringifies its callback for the page, so the target
        // is inlined rather than closed over.
        await userScrollTo(
          page,
          side === "below"
            ? (max: number) => Math.min(1200, max)
            : (max: number) => Math.min(2400, max),
        );
        await page.waitForTimeout(250);
        expect(await hostNavigate(page, "m2", focus)).toEqual({
          ok: true,
          focus: focus === "message" ? "message" : "preserved",
        });
        // The placement itself pulls the landing far enough for the kept
        // control (a restore must not give that room back).
        if (focus === "preserve")
          expect(await controlExposed(page)).toBeGreaterThanOrEqual(1);
        const placed = await placementOffset(page, "m2");
        // A size change of an earlier row restores the anchor with no
        // reader input at all.
        await setHeight(page, 0, 340);
        await page.waitForTimeout(200);
        if (focus === "preserve")
          expect(await controlExposed(page)).toBeGreaterThanOrEqual(1);
        expect(await placementOffset(page, "m2")).toBeCloseTo(placed, 0);
      });
for (const skin of ["neutral", "antd"])
  test(`held-minimum: a removed held target hands the neighbour the offset: ${skin}`, async ({
    page,
  }) => {
    await openPaddedPaged(page, skin, 34, true);
    const result = hostNavigate(page, "m15", "preserve");
    await page.waitForTimeout(150);
    await sendFixture(page, "releasePages");
    expect(await result).toEqual({ ok: true, focus: "preserved" });
    expect(await placementOffset(page, "m15")).toBeLessThan(63);
    // The held target leaves the transcript: the neighbour takes the
    // offset, the way any anchor's neighbour does.
    const ids = Array.from({ length: 34 }, (_, at) => `m${at + 1}`).filter(
      (id) => id !== "m15",
    );
    await show(page, rows(33), ids);
    await page.waitForTimeout(200);
    const kept = await placementOffset(page, "m16");
    expect(Math.abs(kept - 64)).toBeLessThan(1);
    // An older page lands above the neighbour: it keeps the offset.
    const loading = sendFixture(page, "loadOlder");
    await page.waitForTimeout(150);
    await sendFixture(page, "releasePages");
    expect(await loading).toBe(true);
    await page.waitForTimeout(200);
    const settled = await placementOffset(page, "m16");
    expect(Math.abs(settled - kept)).toBeLessThan(1);
  });

// A pointer press on Back to latest during a held older-message walk: the
// press itself changes nothing — the focus it gives the button is not the
// reader's move — and the decision comes from the press's result: the
// activation supersedes, a release without one interrupts, and focus that
// arrives without a press interrupts at once.
async function openHeldWalk(page: Page, skin: string) {
  await page.goto(
    `/tests/browser/transcript.html?navigation=1&paged=1&pageSize=10&rows=34&skin=${skin}&holdPages=1`,
    { waitUntil: "domcontentloaded" },
  );
  await expect(page.locator("article[data-message-id]").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
}
const statusText = (page: Page) =>
  page
    .locator("[data-navigation-status]")
    .evaluate((element) => element.textContent);
const latestButton = (page: Page) =>
  page.locator("[data-back-to-latest] button");
// A real press's activating click is the mouseup's default action, fired in
// the same task, so it clears the press before the retire microtask runs.
// Playwright's mouse.up() and touchscreen.tap() deliver that click in a later
// task than the mouseup; dispatch the release together with its click to
// match the browser's task semantics.
const releaseWithClick = (button: Locator) =>
  button.evaluate((element) => {
    element.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, button: 0 }),
    );
    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, button: 0 }),
    );
  });
const tapWithClick = (button: Locator) =>
  button.evaluate((element) => {
    const el = element as HTMLElement;
    el.dispatchEvent(
      new TouchEvent("touchstart", { bubbles: true, cancelable: true }),
    );
    el.dispatchEvent(
      new TouchEvent("touchend", { bubbles: true, cancelable: true }),
    );
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    el.focus();
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  });
test.describe("press-target: a touch tap", () => {
  test.use({ hasTouch: true });
  for (const skin of ["neutral", "antd"])
    for (const width of [390, 1280] as const)
      test(`decides by its activation: ${skin}, ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        const result = hostNavigate(page, "m15", "preserve");
        await page.waitForTimeout(150);
        const button = latestButton(page);
        await expect(button).toBeVisible();
        expect(await statusText(page)).toBe("Loading message.");
        await tapWithClick(button);
        await page.waitForTimeout(100);
        // The button stayed under the finger, so the tap activated it and
        // the still-loading navigation ended as superseded.
        expect(await result).toEqual({ ok: false, code: "superseded" });
        expect(await statusText(page)).toBe("");
        await expect
          .poll(() => page.locator("[data-back-to-latest]").count())
          .toBe(0);
        // The view is at the latest message and following resumed: a new
        // message stays in view.
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
        await sendFixture(page, "send", "After the press");
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
      });
});
test.describe("press-target: a mouse press", () => {
  for (const skin of ["neutral", "antd"])
    for (const width of [390, 1280] as const) {
      test(`held 300 ms still decides by its activation: ${skin}, ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        const result = hostNavigate(page, "m15", "preserve");
        await page.waitForTimeout(150);
        const button = latestButton(page);
        await expect(button).toBeVisible();
        const before = (await button.boundingBox())!;
        await page.mouse.move(
          before.x + before.width / 2,
          before.y + before.height / 2,
        );
        await page.mouse.down();
        await page.waitForTimeout(300);
        // Nothing changed because of the press: same status, same box.
        expect(await statusText(page)).toBe("Loading message.");
        expect(await button.boundingBox()).toEqual(before);
        await releaseWithClick(button);
        await page.waitForTimeout(100);
        expect(await result).toEqual({ ok: false, code: "superseded" });
        expect(await statusText(page)).toBe("");
        await expect
          .poll(() => page.locator("[data-back-to-latest]").count())
          .toBe(0);
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
        await sendFixture(page, "send", "After the press");
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
      });
      test(`released outside interrupts without moving anything: ${skin}, ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        const result = hostNavigate(page, "m15", "preserve");
        await page.waitForTimeout(150);
        const button = latestButton(page);
        await expect(button).toBeVisible();
        const scrollBefore = await box(page).evaluate(
          (element) => element.scrollTop,
        );
        const before = (await button.boundingBox())!;
        await page.mouse.move(
          before.x + before.width / 2,
          before.y + before.height / 2,
        );
        await page.mouse.down();
        await page.waitForTimeout(100);
        // The press alone still changes nothing.
        expect(await statusText(page)).toBe("Loading message.");
        expect(await button.boundingBox()).toEqual(before);
        // Released outside the button, without activating it.
        await page.mouse.move(before.x + 220, before.y + 120);
        await page.mouse.up();
        await page.waitForTimeout(100);
        expect(await result).toEqual({ ok: false, code: "interrupted" });
        expect(await statusText(page)).toBe("");
        // The position is kept and following is still paused.
        expect(await box(page).evaluate((element) => element.scrollTop)).toBe(
          scrollBefore,
        );
        await expect(button).toBeVisible();
        await sendFixture(page, "send", "While paused");
        await page.waitForTimeout(300);
        expect(await end(page)).toBeGreaterThan(1);
      });
      test(`Tab focuses without a press and interrupts at once: ${skin}, ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        const result = hostNavigate(page, "m15", "preserve");
        await page.waitForTimeout(150);
        const button = latestButton(page);
        await expect(button).toBeVisible();
        // Backwards from the composer: the button is the tab stop before
        // it, ahead of the articles' own controls.
        await page
          .getByRole("textbox", { name: "Message" })
          .evaluate((element) => element.focus({ preventScroll: true }));
        for (
          let at = 0;
          at < 8 &&
          !(await button.evaluate(
            (el) => el === el.ownerDocument.activeElement,
          ));
          at += 1
        )
          await page.keyboard.press("Shift+Tab");
        await expect(button).toBeFocused();
        expect(await statusText(page)).toBe("");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(100);
        expect(await result).toEqual({ ok: false, code: "interrupted" });
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
      });
    }
});

// A press that begins while the reader's focus is in the composer — the
// common state after sending a message: the browser sends the composer's
// focusout (with the button as where the focus goes) before the button's
// focusin, and the press still changes nothing until its result decides.
const focusComposer = (page: Page) =>
  page
    .getByRole("textbox", { name: "Message" })
    .evaluate((element) => element.focus({ preventScroll: true }));
test.describe("press-target: a touch tap from the composer", () => {
  test.use({ hasTouch: true });
  for (const skin of ["neutral", "antd"])
    for (const width of [390, 1280] as const)
      test(`decides by its activation: ${skin}, ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        await focusComposer(page);
        const result = hostNavigate(page, "m15", "preserve");
        await page.waitForTimeout(150);
        const button = latestButton(page);
        await expect(button).toBeVisible();
        expect(await statusText(page)).toBe("Loading message.");
        await tapWithClick(button);
        await page.waitForTimeout(100);
        expect(await result).toEqual({ ok: false, code: "superseded" });
        expect(await statusText(page)).toBe("");
        await expect
          .poll(() => page.locator("[data-back-to-latest]").count())
          .toBe(0);
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
        await sendFixture(page, "send", "After the press");
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
      });
});
test.describe("press-target: a mouse press from the composer", () => {
  for (const skin of ["neutral", "antd"])
    for (const width of [390, 1280] as const)
      test(`held 300 ms still decides by its activation: ${skin}, ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        await focusComposer(page);
        const result = hostNavigate(page, "m15", "preserve");
        await page.waitForTimeout(150);
        const button = latestButton(page);
        await expect(button).toBeVisible();
        const before = (await button.boundingBox())!;
        await page.mouse.move(
          before.x + before.width / 2,
          before.y + before.height / 2,
        );
        await page.mouse.down();
        await page.waitForTimeout(300);
        // Nothing changed because of the press, not even its focus
        // transfer out of the composer: same status, same box.
        expect(await statusText(page)).toBe("Loading message.");
        expect(await button.boundingBox()).toEqual(before);
        await releaseWithClick(button);
        await page.waitForTimeout(100);
        expect(await result).toEqual({ ok: false, code: "superseded" });
        expect(await statusText(page)).toBe("");
        await expect
          .poll(() => page.locator("[data-back-to-latest]").count())
          .toBe(0);
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
        await sendFixture(page, "send", "After the press");
        await expect.poll(() => end(page)).toBeLessThanOrEqual(1);
      });
});

// A press whose activation cannot land: the host disables the button in its
// own mouseup handler, so no click follows. The press must retire then, and
// a later press-less focus into the region must still interrupt — the
// retired press may not exempt it.
const heldNavigate = (page: Page, id: string, timeoutMs: number) =>
  page.evaluate(
    ({ id, timeoutMs }) =>
      (
        window as unknown as {
          fixture: {
            navigate(
              id: string,
              options: { focus: "preserve"; timeoutMs: number },
            ): Promise<{ ok: boolean; code?: string }>;
          };
        }
      ).fixture.navigate(id, { focus: "preserve", timeoutMs }),
    { id, timeoutMs },
  );
const focusLatestButton = (page: Page) =>
  page.evaluate(() => {
    document
      .querySelector<HTMLElement>("[data-back-to-latest] button")!
      .focus();
  });
test.describe("press-target: a press whose click is suppressed", () => {
  for (const skin of ["neutral", "antd"])
    for (const width of [390, 1280] as const)
      test(`a later press-less focus still interrupts: ${skin}, ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        const first = hostNavigate(page, "m15", "preserve");
        await page.waitForTimeout(150);
        await page.evaluate(() => {
          const button = document.querySelector<HTMLButtonElement>(
            "[data-back-to-latest] button",
          )!;
          button.addEventListener("mouseup", () => {
            button.disabled = true;
          });
        });
        const button = latestButton(page);
        const box = (await button.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForTimeout(100);
        // The disabled button lost its focus, so the press ended without
        // activating and interrupted the walk.
        expect(await first).toEqual({ ok: false, code: "interrupted" });
        await page.evaluate(() => {
          const button = document.querySelector<HTMLButtonElement>(
            "[data-back-to-latest] button",
          );
          if (button) button.disabled = false;
        });
        const second = heldNavigate(page, "m15", 1500);
        await page.waitForTimeout(150);
        // Focus reaches the button with no press (a script focus): the
        // reader's own move, which the retired press may not exempt.
        await focusLatestButton(page);
        expect(await second).toEqual({ ok: false, code: "interrupted" });
      });
});
test.describe("press-target: a press on the region padding", () => {
  for (const skin of ["neutral", "antd"])
    for (const width of [390, 1280] as const)
      test(`exempts no focus into the region: ${skin}, ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        const result = heldNavigate(page, "m15", 1500);
        await page.waitForTimeout(150);
        const region = (await page
          .locator("[data-back-to-latest]")
          .boundingBox())!;
        const button = (await latestButton(page).boundingBox())!;
        // A point inside the region but off the button (the gap beside it).
        const px = (button.x + button.width + region.x + region.width) / 2;
        const py = region.y + region.height / 2;
        await page.mouse.move(px, py);
        await page.mouse.down();
        await page.waitForTimeout(80);
        // A press-less focus into the region while the padding press is
        // held: the padding press exempts nothing, so this interrupts.
        await focusLatestButton(page);
        await page.waitForTimeout(80);
        expect(await result).toEqual({ ok: false, code: "interrupted" });
        await page.mouse.up();
      });
});

// A click-less primary release that keeps the focus on the button: the host
// suppresses the click, so the press must interrupt at the release, silently,
// instead of deferring to the deadline where the timeout guard would speak.
test.describe("press-target: a click-less release with the focus kept", () => {
  for (const skin of ["neutral", "antd"])
    for (const width of [390, 1280] as const)
      test(`interrupts silently at the release, not at the deadline: ${skin}, ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 700 });
        await openHeldWalk(page, skin);
        const result = heldNavigate(page, "m15", 1200);
        await page.waitForTimeout(150);
        // The press focuses the button and releases on it, but no click
        // follows (the host suppresses it) and the button keeps the focus.
        await page.evaluate(() => {
          const button = document.querySelector<HTMLElement>(
            "[data-back-to-latest] button",
          )!;
          button.dispatchEvent(
            new MouseEvent("mousedown", { bubbles: true, button: 0 }),
          );
          button.focus();
          button.dispatchEvent(
            new MouseEvent("mouseup", { bubbles: true, button: 0 }),
          );
        });
        await page.waitForTimeout(120);
        expect(await result).toEqual({ ok: false, code: "interrupted" });
        // Silent: no timeout announcement was spoken.
        expect(await statusText(page)).toBe("");
      });
});
