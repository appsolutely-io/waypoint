// Parts that say it in the chat when the server could not give their code:
// a real press of Retry asks for the same address and brings the part.
import { expect, test, type Page } from "@playwright/test";

declare const window: {
  fixture: { stops(): number; end(): Promise<void> };
  said: [text: string, at: number][];
};
const RELOAD = "If it keeps failing, reload the page.";
const PART = "This part of the chat could not be loaded.";
const PICKER = "The file picker could not be loaded.";
const CONTROLS = "Stop and the other reply controls could not be loaded.";
const alerts = (page: Page) =>
  page.locator('[role="alert"]').filter({ hasText: /./ });
const retry = (page: Page) =>
  page.getByRole("button", { name: "Retry", exact: true });
const active = (page: Page, selector: string) =>
  page.evaluate((css) => !!document.activeElement?.closest(css), selector);
/** Breaks one module until `mend`, counting how often it is asked for. */
async function breakModule(page: Page, module: string) {
  const state = { asked: 0, broken: true };
  await page.route(
    (url) => url.pathname === `/src/react/${module}.tsx`,
    async (route) => {
      state.asked++;
      if (state.broken) await route.fulfill({ status: 404, body: "" });
      else await route.continue();
    },
  );
  return state;
}
const open = (page: Page, query = "") =>
  page.goto(`/tests/browser/part-failures.html${query}`);

test("message actions: one notice, and Retry brings Copy under each message", async ({
  page,
}) => {
  const code = await breakModule(page, "message-actions");
  await open(page);
  await expect(alerts(page)).toHaveCount(1);
  await expect(alerts(page)).toContainText(PART);
  await page.getByRole("textbox", { name: "Message" }).fill("Still usable");
  const copy = page.getByRole("button", { name: "Copy", exact: true });
  await expect(copy).toHaveCount(0);
  const before = code.asked;
  code.broken = false;
  await retry(page).press("Enter");
  await expect(copy).toHaveCount(4);
  await expect(alerts(page)).toHaveCount(0);
  expect(code.asked).toBe(before + 1);
  expect(await active(page, ".wp-transcript")).toBe(true);
});

test("Markdown: Retry stays, busy, while the messages load, then hands the focus to them", async ({
  page,
}) => {
  const code = await breakModule(page, "markdown");
  await open(page);
  await expect(alerts(page)).toHaveText(
    /Some messages can't be formatted right now\./,
  );
  code.broken = false;
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  await page.route(
    (url) => url.pathname === "/src/react/markdown.tsx",
    async (route) => {
      await held;
      await route.fallback();
    },
  );
  await retry(page).press("Enter");
  await expect(retry(page)).toHaveAttribute("aria-busy", "true");
  await expect(retry(page)).toBeFocused();
  release();
  await expect(alerts(page)).toHaveCount(0);
  await expect(page.locator("[data-markdown-fallback]")).toHaveCount(0);
  expect(await active(page, ".wp-transcript")).toBe(true);
});

// The server answers at once; a browser that does not ask again for an
// address that failed, or a module that throws, answers as fast.
for (const [how, answer] of [
  ["could not be loaded", { status: 404, body: "" }],
  [
    "threw while it started",
    {
      contentType: "text/javascript",
      body: 'throw new Error("Broken on start");',
    },
  ],
] as const)
  test(`each Retry of code that ${how} shows loading, then says to reload the page`, async ({
    page,
  }) => {
    let asked = 0;
    await page.route(
      (url) => url.pathname === "/src/react/composer-attachments.tsx",
      async (route) => {
        asked++;
        await route.fulfill(answer);
      },
    );
    await open(page);
    const composer = page.locator('[data-part="composer"]');
    await expect(composer.getByRole("alert")).toContainText(PICKER);
    await expect(page.getByText(RELOAD)).toHaveCount(0);
    await page.evaluate(() => {
      const status = document.querySelector(
        '[data-part="composer"] [role="alert"] + [role="status"]',
      )!;
      window.said = [];
      new MutationObserver(() =>
        window.said.push([status.textContent!, performance.now()]),
      ).observe(status, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    for (const times of [1, 2]) {
      await retry(page).press("Enter");
      await expect
        .poll(() => page.evaluate(() => window.said.length))
        .toBe(times * 2);
      await expect(composer.getByText(RELOAD)).toBeVisible();
      await expect(retry(page)).toBeFocused();
    }
    const said = await page.evaluate(() => window.said);
    expect(said.map(([text]) => text)).toEqual([
      "Loading",
      RELOAD,
      "Loading",
      RELOAD,
    ]);
    expect(said[1]![1] - said[0]![1]).toBeGreaterThan(400);
    expect(said[3]![1] - said[2]![1]).toBeGreaterThan(400);
    expect(asked).toBeGreaterThan(0);
    const field = page.getByRole("textbox", { name: "Message" });
    await field.fill("Still usable");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(field).toHaveValue("");
  });

for (const width of [320, 1400]) {
  test(`${width}px: attachments: the composer says it, and Retry brings the picker with the focus`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const code = await breakModule(page, "composer-attachments");
    await open(page);
    const composer = page.locator('[data-part="composer"]');
    await expect(composer.getByRole("alert")).toContainText(PICKER);
    const field = page.getByRole("textbox", { name: "Message" });
    await field.fill("A draft");
    await retry(page).press("Enter");
    await expect(composer.getByText(RELOAD)).toBeVisible();
    await expect(retry(page)).toBeFocused();
    code.broken = false;
    await retry(page).press("Enter");
    await expect(composer.locator('input[type="file"]')).toHaveCount(1);
    await expect(alerts(page)).toHaveCount(0);
    expect(await active(page, '[data-part="composer"] button')).toBe(true);
    await expect(field).toHaveValue("A draft");
  });
}

test("cards: the fallback stays, and Retry brings the card", async ({
  page,
}) => {
  const code = await breakModule(page, "blocks");
  await open(page);
  await expect(page.getByText("A choice between one and two")).toBeVisible();
  await expect(alerts(page)).toHaveCount(1);
  code.broken = false;
  await retry(page).press("Enter");
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(alerts(page)).toHaveCount(0);
});

for (const width of [320, 1400]) {
  test(`${width}px: reply controls: Enter pressed twice brings Stop and does not stop the reply`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const code = await breakModule(page, "reply-controls");
    await open(page, "?writing");
    const row = page.locator('[data-part="replyRow"]');
    await expect(row.getByRole("alert")).toContainText(CONTROLS);
    await retry(page).press("Enter");
    await expect(row.getByText(RELOAD)).toBeVisible();
    await expect(retry(page)).toBeFocused();
    code.broken = false;
    await retry(page).press("Enter");
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();
    expect(await active(page, "[data-reply-recovery]")).toBe(true);
    await expect(stop).not.toBeFocused();
    await page.keyboard.press("Enter");
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(await page.evaluate(() => window.fixture.stops())).toBe(0);
  });

  test(`${width}px: reply controls: a reply that ends takes its failure with it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await breakModule(page, "reply-controls");
    await open(page, "?writing");
    await retry(page).focus();
    await page.evaluate(() => window.fixture.end());
    await expect(alerts(page)).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
  });
}

test("a failed card scrolled out of the transcript keeps the notice and the focus on Retry", async ({
  page,
}) => {
  await breakModule(page, "blocks");
  await open(page, "?messages=600&page");
  await expect(alerts(page)).toHaveCount(1);
  await retry(page).focus();
  await page.locator(".wp-transcript").hover();
  await page.mouse.wheel(0, -1000000);
  await expect(page.getByText("A choice between one and two")).toHaveCount(0);
  await expect(page.getByText("Message 0", { exact: true })).toBeVisible();
  await expect(alerts(page)).toHaveCount(1);
  await expect(retry(page)).toBeFocused();
});

for (const width of [320, 1400])
  for (const broken of [false, true])
    test(`${width}px: overdue reply and blocked Send ${broken ? "with" : "without"} the controls notice`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 900 });
      if (broken) await breakModule(page, "reply-controls");
      await open(page, "?blocked&page");
      const row = page.locator('[data-part="replyRow"]');
      const field = page.getByRole("textbox", { name: "Message" });
      await expect(row.locator("[data-reply-state]")).toHaveAttribute(
        "data-reply-state",
        "expected-overdue",
      );
      await expect(page.locator("[data-writing]")).toHaveText(
        "Waiting for a reply",
      );
      await expect(page.locator("[data-writing]")).toBeVisible();
      await expect(field).toHaveValue("Next question");
      await expect(
        page.getByRole("button", { name: "Sending", exact: true }),
      ).toBeDisabled();
      if (broken) {
        await expect(row.getByRole("alert")).toContainText(CONTROLS);
        await field.focus();
        for (
          let tabs = 0;
          tabs < 12 &&
          !(await retry(page).evaluate(
            (button) => button === document.activeElement,
          ));
          tabs++
        )
          await page.keyboard.press("Shift+Tab");
        await expect(retry(page)).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(row.getByText(RELOAD)).toBeVisible();
        await expect(retry(page)).toBeFocused();
      } else await expect(row.getByRole("alert")).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      const geometry = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        pageWidth: document.documentElement.scrollWidth,
        chatWidth: document.querySelector(".waypoint")!.scrollWidth,
        chatBox: document.querySelector(".waypoint")!.clientWidth,
        boxes: [
          ".wp-transcript",
          '[data-part="replyRow"]',
          '[data-part="composer"]',
        ].map((css) => {
          const { top, bottom, left, right } = document
            .querySelector(css)!
            .getBoundingClientRect();
          return { top, bottom, left, right };
        }),
      }));
      expect(geometry.pageWidth).toBeLessThanOrEqual(geometry.viewport);
      expect(geometry.chatWidth).toBeLessThanOrEqual(geometry.chatBox);
      for (const box of geometry.boxes) {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
      }
      expect(geometry.boxes[0]!.bottom).toBeLessThanOrEqual(
        geometry.boxes[1]!.top,
      );
      expect(geometry.boxes[1]!.bottom).toBeLessThanOrEqual(
        geometry.boxes[2]!.top,
      );
      await page.screenshot({
        path: info.outputPath("overdue.png"),
        fullPage: true,
      });
    });

test("the composer and the reply row keep their boxes when nothing fails", async ({
  page,
}) => {
  await open(page, "?writing");
  await expect(page.locator('input[type="file"]')).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toBeVisible();
  // The picker starts where the composer does, and the controls fill the row.
  const boxes = await page.evaluate(() => {
    const box = (css: string) => {
      const { top, bottom } = document
        .querySelector(css)!
        .getBoundingClientRect();
      return { top, bottom };
    };
    return {
      composer: box('[data-part="composer"]').top,
      picker: box('[data-part="composer"] button').top,
      row: box('[data-part="replyRow"]'),
      controls: box("[data-reply-recovery]"),
    };
  });
  expect(boxes.picker).toBeCloseTo(boxes.composer, 0);
  expect(boxes.controls).toEqual(boxes.row);
});

for (const skin of ["default", "antd"])
  for (const locale of ["en", "zh-Hans"])
    for (const completion of ["before Retry", "held failure", "held success"])
      test(`${skin}/${locale}: reply completion ${completion} focuses the composer`, async ({
        page,
      }) => {
        const code = await breakModule(page, "reply-controls");
        await open(page, `?writing&skin=${skin}&locale=${locale}`);
        const row = page.locator('[data-part="replyRow"]');
        const button = row.getByRole("button", {
          name: locale === "en" ? "Retry" : /重\s*试/,
          exact: true,
        });
        await expect(button).toBeVisible();
        await button.focus();
        let release!: () => void;
        const held = new Promise<void>((done) => {
          release = done;
        });
        if (completion !== "before Retry") {
          await page.route(
            (url) => url.pathname === "/src/react/reply-controls.tsx",
            async (route) => {
              await held;
              await route.fallback();
            },
          );
          await button.press("Enter");
          await expect(button).toHaveAttribute("aria-busy", "true");
          await expect(button).toBeFocused();
        }
        await page.evaluate(() => window.fixture.end());
        await expect(button).toHaveCount(0);
        const field = page.locator('[data-part="composer"] textarea');
        await expect(field).toBeEnabled();
        await expect(field).toBeFocused();
        const answer =
          completion === "before Retry"
            ? undefined
            : page.waitForResponse(
                (response) =>
                  new URL(response.url()).pathname ===
                  "/src/react/reply-controls.tsx",
              );
        code.broken = completion !== "held success";
        release();
        if (answer) {
          const response = await answer;
          expect(response.status()).toBe(
            completion === "held success" ? 200 : 404,
          );
          if (completion === "held success")
            await expect(row.locator("[data-reply-recovery]")).toHaveCount(1);
          // A failed Retry publishes its state after its 500 ms display interval.
          else await page.waitForTimeout(501);
        }
        await expect(field).toBeFocused();
        expect(await page.evaluate(() => window.fixture.stops())).toBe(0);
      });
