import { expect, test } from "@playwright/test";

const path = "/tests/browser/suggestions.html";
for (const skin of ["neutral", "antd"]) {
  for (const layout of ["panel", "floating"]) {
    for (const [width, height] of [
      [320, 240],
      [900, 600],
    ] as const) {
      test(`late suggestion brings the composer into view without moving a visible field: ${skin}, ${layout}, ${width}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        await page.goto(`${path}?skin=${skin}&layout=${layout}&many`, {
          waitUntil: "domcontentloaded",
        });
        const field = page.getByRole("textbox", {
          name: "Message",
          exact: true,
        });
        const last = page.getByRole("button", {
          name: "Suggestion 23",
          exact: true,
        });
        await expect(last).toBeVisible();
        const transcript = page.locator(".wp-transcript");
        await expect(transcript.locator(".wp-markdown p").last()).toHaveText(
          "Reply 19",
        );
        await page.evaluate(() => document.fonts.ready);
        await transcript.evaluate((el) => {
          el.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
          el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
        });
        await expect(
          page.getByRole("button", { name: "Back to latest" }),
        ).toBeVisible();
        await last.focus();
        await expect(last).toBeFocused();
        const position = () =>
          page.evaluate(() => ({
            window: [scrollX, scrollY],
            root: document.querySelector(".waypoint")!.scrollTop,
            transcript: document.querySelector(".wp-transcript")!.scrollTop,
            field: document
              .querySelector("main textarea")!
              .getBoundingClientRect().top,
          }));
        const before = await position();
        expect(before.transcript).toBeGreaterThan(0);
        if (width === 320) await expect(field).not.toBeInViewport();
        else await expect(field).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Enter");
        await expect(field).toHaveValue("Suggestion 23");
        await expect(field).toBeFocused();
        await expect(field).toBeInViewport({ ratio: 1 });
        const after = await position();
        expect(after.transcript).toBe(before.transcript);
        if (width === 900) expect(after).toEqual(before);
      });
    }
  }
  for (const action of [
    "Enter",
    "held Enter",
    "Space",
    "double click",
    "touch tap",
    "two taps",
  ]) {
    test(`suggestions insert once without sending and leave the caret at the end: ${skin}, ${action}`, async ({
      browser,
      baseURL,
    }) => {
      const context = await browser.newContext({ baseURL, hasTouch: true });
      const page = await context.newPage();
      try {
        await page.goto(`${path}?skin=${skin}`);
        const button = page.getByRole("button", {
          name: "Suggested",
          exact: true,
        });
        const field = page.getByRole("textbox", {
          name: "Message",
          exact: true,
        });
        await expect(button).toBeVisible();
        if (action === "double click") await button.dblclick();
        else if (action === "touch tap" || action === "two taps") {
          await button.tap();
          if (action === "two taps") await button.tap();
        } else {
          await button.focus();
          const key = action === "Space" ? "Space" : "Enter";
          await page.keyboard.down(key);
          if (action === "held Enter") {
            await expect(field).toBeFocused();
            for (let repeat = 0; repeat < 3; repeat++)
              await page.keyboard.down(key);
          }
          await page.keyboard.up(key);
        }
        await expect(field).toHaveValue("Suggested");
        await expect(field).toBeFocused();
        await expect
          .poll(() => page.evaluate(() => window.suggestionFixture.state()))
          .toEqual({ draft: "Suggested", sends: 0 });
        expect(
          await field.evaluate((element: HTMLTextAreaElement) => [
            element.selectionStart,
            element.selectionEnd,
          ]),
        ).toEqual([9, 9]);
        if (action === "Enter" || action === "held Enter") {
          await page.keyboard.press("Enter");
          await expect
            .poll(() => page.evaluate(() => window.suggestionFixture.state()))
            .toEqual({ draft: "", sends: 1 });
        }
      } finally {
        await context.close();
      }
    });
  }
  test(`held Enter inserts once when composer focus cannot move: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`${path}?skin=${skin}&unfocusable`);
    const button = page.getByRole("button", { name: "Suggested", exact: true });
    const field = page.getByRole("textbox", { name: "Message", exact: true });
    await button.focus();
    await page.keyboard.down("Enter");
    await expect(field).toHaveValue("Suggested");
    for (let repeat = 0; repeat < 3; repeat++)
      await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(button).toBeFocused();
    await expect(field).toHaveValue("Suggested");
    await expect
      .poll(() => page.evaluate(() => window.suggestionFixture.state()))
      .toEqual({ draft: "Suggested", sends: 0 });
    expect(
      await field.evaluate((element: HTMLTextAreaElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]),
    ).toEqual([9, 9]);
  });
}

for (const skin of ["neutral", "antd"]) {
  test(`held suggestion Enter stays inert with Mod+Enter and ends at keyup: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`${path}?skin=${skin}&keys=Mod%2BEnter`);
    const button = page.getByRole("button", { name: "Suggested", exact: true });
    const field = page.getByRole("textbox", { name: "Message", exact: true });
    await button.focus();
    await page.keyboard.down("Enter");
    for (let repeat = 0; repeat < 3; repeat++)
      await page.keyboard.down("Enter");
    await expect(field).toHaveValue("Suggested");
    await expect(field).toBeFocused();
    await expect
      .poll(() => page.evaluate(() => window.suggestionFixture.state()))
      .toEqual({ draft: "Suggested", sends: 0 });
    expect(
      await field.evaluate((el: HTMLTextAreaElement) => [
        el.selectionStart,
        el.selectionEnd,
      ]),
    ).toEqual([9, 9]);
    await page.keyboard.up("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(field).toHaveValue("Suggested\n\n");
  });
  test(`leaving the composer retires a suggestion key without keyup: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`${path}?skin=${skin}&keys=Mod%2BEnter`);
    const button = page.getByRole("button", { name: "Suggested", exact: true });
    const field = page.getByRole("textbox", { name: "Message", exact: true });
    await button.focus();
    await page.keyboard.down("Enter");
    await page.getByRole("textbox", { name: "Outside", exact: true }).focus();
    await field.focus();
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(field).toHaveValue("Suggested\n");
    await expect
      .poll(() => page.evaluate(() => window.suggestionFixture.state()))
      .toEqual({ draft: "Suggested\n", sends: 0 });
  });
  test(`an available second click inserts after a refused first click: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`${path}?skin=${skin}&slow`);
    const button = page.getByRole("button", { name: "Suggested", exact: true });
    const field = page.getByRole("textbox", { name: "Message", exact: true });
    await field.fill("Captured");
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-disabled", "true");
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down({ clickCount: 1 });
    await page.mouse.up({ clickCount: 1 });
    await expect(field).toHaveValue("Captured");
    await page.evaluate(() => window.suggestionFixture.accept());
    await expect(button).not.toHaveAttribute("aria-disabled", "true");
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expect(field).toHaveValue("Suggested");
    await expect(field).toBeFocused();
    await expect
      .poll(() => page.evaluate(() => window.suggestionFixture.state()))
      .toEqual({ draft: "Suggested", sends: 1 });
    expect(
      await field.evaluate((el: HTMLTextAreaElement) => [
        el.selectionStart,
        el.selectionEnd,
      ]),
    ).toEqual([9, 9]);
  });
  test(`pointer activation hands focus from body when mousedown does not focus buttons: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`${path}?skin=${skin}`);
    await page.evaluate(() =>
      document.addEventListener(
        "mousedown",
        (event) => {
          if ((event.target as Element).closest("button")) {
            event.preventDefault();
            (document.activeElement as HTMLElement | null)?.blur();
          }
        },
        true,
      ),
    );
    const button = page.getByRole("button", { name: "Suggested", exact: true });
    const field = page.getByRole("textbox", { name: "Message", exact: true });
    await button.click();
    await expect(field).toHaveValue("Suggested");
    await expect(field).toBeFocused();
    await expect
      .poll(() => page.evaluate(() => window.suggestionFixture.state()))
      .toEqual({ draft: "Suggested", sends: 0 });
    expect(
      await field.evaluate((el: HTMLTextAreaElement) => [
        el.selectionStart,
        el.selectionEnd,
      ]),
    ).toEqual([9, 9]);
  });
}

for (const skin of ["neutral", "antd"]) {
  for (const shiftedInitially of [false, true]) {
    for (const unfocusable of [false, true]) {
      test(`suggestion Enter remains inert when Shift changes: ${skin}, initial=${shiftedInitially}, unfocusable=${unfocusable}`, async ({
        page,
      }) => {
        await page.goto(
          `${path}?skin=${skin}${unfocusable ? "&unfocusable" : ""}`,
        );
        const button = page.getByRole("button", {
          name: "Suggested",
          exact: true,
        });
        const field = page.getByRole("textbox", {
          name: "Message",
          exact: true,
        });
        await button.focus();
        if (shiftedInitially) await page.keyboard.down("Shift");
        await page.keyboard.down("Enter");
        await expect(field).toHaveValue("Suggested");
        if (!shiftedInitially) await page.keyboard.down("Shift");
        for (let repeat = 0; repeat < 3; repeat++)
          await page.keyboard.down("Enter");
        await expect(field).toHaveValue("Suggested");
        await expect
          .poll(() => page.evaluate(() => window.suggestionFixture.state()))
          .toEqual({ draft: "Suggested", sends: 0 });
        await page.keyboard.up("Enter");
        await page.keyboard.up("Shift");
        if (!unfocusable) {
          await expect(field).toBeFocused();
          await page.keyboard.down("Shift");
          for (let repeat = 0; repeat < 3; repeat++)
            await page.keyboard.down("Enter");
          await page.keyboard.up("Enter");
          await page.keyboard.up("Shift");
          await expect(field).toHaveValue("Suggested\n\n\n");
          await expect
            .poll(() => page.evaluate(() => window.suggestionFixture.state()))
            .toEqual({ draft: "Suggested\n\n\n", sends: 0 });
        }
      });
    }
  }
}

for (const skin of ["neutral", "antd"]) {
  for (const shadow of [false, true]) {
    for (const external of [false, true]) {
      test(`suggestion focus distinguishes an ancestor from an external control: ${skin}, shadow=${shadow}, external=${external}`, async ({
        page,
      }) => {
        await page.goto(`${path}?skin=${skin}${shadow ? "&shadow" : ""}`);
        await page.evaluate(
          ({ external }) => {
            document.addEventListener(
              "mousedown",
              (event) => {
                const target = event.composedPath()[0] as Element;
                if (!target.closest("button")) return;
                event.preventDefault();
                const host = document.getElementById("root")!;
                const root = host.shadowRoot ?? host;
                const destination = external
                  ? root.querySelector<HTMLInputElement>(
                      'input[aria-label="Outside"]',
                    )!
                  : host;
                destination.focus();
              },
              true,
            );
          },
          { external },
        );
        const button = page.getByRole("button", {
          name: "Suggested",
          exact: true,
        });
        const field = page.getByRole("textbox", {
          name: "Message",
          exact: true,
        });
        await button.click();
        await expect(field).toHaveValue("Suggested");
        await expect
          .poll(() => page.evaluate(() => window.suggestionFixture.state()))
          .toEqual({ draft: "Suggested", sends: 0 });
        if (external) {
          await expect(
            page.getByRole("textbox", { name: "Outside", exact: true }),
          ).toBeFocused();
        } else {
          await expect(field).toBeFocused();
          expect(
            await field.evaluate((element: HTMLTextAreaElement) => [
              element.selectionStart,
              element.selectionEnd,
            ]),
          ).toEqual([9, 9]);
        }
      });
    }
  }
}
