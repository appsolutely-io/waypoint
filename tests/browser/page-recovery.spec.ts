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
