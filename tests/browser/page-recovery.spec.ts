// A conversation read in pages needs code of its own. When the server could
// not give it, the Retry shown asks for it again, and the messages appear.
import { expect, test } from "@playwright/test";

for (const skin of ["neutral", "antd"])
  for (const status of [404, 500])
    test(`Retry reads the conversation and hands focus to the composer after its page code gave a ${status}: ${skin}`, async ({
      page,
    }) => {
      const asked: string[] = [];
      let broken = true;
      await page.route(
        (url) => url.pathname === "/src/core/conversation-pages.ts",
        async (route) => {
          asked.push(route.request().url());
          if (broken) await route.fulfill({ status, body: "" });
          else await route.continue();
        },
      );
      await page.goto(
        `/tests/browser/transcript.html?paged=1&prose=1&skin=${skin}`,
      );
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await expect(
        page.getByText("This conversation could not be loaded."),
      ).toBeVisible();
      const messages = page.locator("[data-message-id]");
      await expect(messages).toHaveCount(0);
      const before = asked.length;
      // A Retry that fails leaves the next one working.
      await retry.press("Enter");
      await expect.poll(() => asked.length).toBe(before + 1);
      await expect(retry).toBeEnabled();
      broken = false;
      await retry.focus();
      await expect(retry).toBeFocused();
      await retry.press("Enter");
      await expect(messages.first()).toBeVisible();
      await expect(retry).toHaveCount(0);
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeFocused();
      expect(asked).toHaveLength(before + 2);
      expect(new Set(asked).size).toBe(1);
    });

declare const window: {
  fixture: {
    failRetry(status: number): void;
    failedReads(): number;
    held(): { send: boolean };
  };
};

for (const skin of ["neutral", "antd"])
  for (const layout of ["panel", "page"])
    for (const status of [500, 404])
      test(`keyboard focus after Retry returns ${status}: ${skin} / ${layout}`, async ({
        page,
      }) => {
        await page.goto(
          `/tests/browser/transcript.html?layout=${layout}&prose=1&send=1&skin=${skin}`,
        );
        const field = page.getByRole("textbox", {
          name: "Message",
          exact: true,
        });
        const draft = "Draft";
        await field.fill(draft);
        await page.evaluate((code) => window.fixture.failRetry(code), status);
        const alert = page.locator('main [role="alert"]');
        const retry = alert.getByRole("button", { name: "Retry", exact: true });
        const original = await retry.elementHandle();
        await retry.focus();
        await page.keyboard.down("Enter");
        await expect
          .poll(() => original.evaluate((button) => button.isConnected))
          .toBe(false);
        const transcript = page.getByRole("region", { name: "Messages" });
        const target = status === 404 && layout === "page" ? transcript : alert;
        if (status === 404) {
          await expect(
            alert.getByRole("button", { name: "Reload conversation" }),
          ).toBeVisible();
          await expect(transcript).toBeVisible({ visible: layout === "page" });
        }
        await expect(target).toBeFocused();
        await expect(target).toHaveCSS("outline-style", "solid");
        await expect(target).toHaveCSS("outline-width", "2px");
        await page.keyboard.down("Enter");
        await page.keyboard.up("Enter");
        await page.keyboard.press("Enter");
        await page.keyboard.down("Space");
        await page.keyboard.down("Space");
        await page.keyboard.up("Space");
        await expect(target).toBeFocused();
        await expect(field).toHaveValue(draft);
        await expect(page.locator("[data-pending-id]")).toHaveCount(0);
        expect(await page.evaluate(() => window.fixture.held().send)).toBe(
          false,
        );
        expect(await page.evaluate(() => window.fixture.failedReads())).toBe(1);
        if (status === 500) {
          await page.keyboard.press("Tab");
          await expect(retry).toBeFocused();
        }
      });
