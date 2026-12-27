import { expect, test } from "@playwright/test";

const path = "/tests/browser/suggestions.html";
for (const skin of ["neutral", "antd"]) {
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
