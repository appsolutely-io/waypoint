import { expect, test } from "@playwright/test";

for (const stopped of [false, true]) {
  test(`replaced writing text becomes visible with motion on, stopped ${stopped}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/tests/browser/version-reveal.html");
    const body = page.locator('[data-message-id="reply"] .wp-markdown');
    await expect(body).toHaveText("Partial");
    if (stopped) {
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await page
        .getByRole("button", { name: "Previous version", exact: true })
        .click();
    } else {
      await page
        .getByRole("button", { name: "Read earlier", exact: true })
        .click();
    }
    await expect(body).toHaveText("Version 1", { timeout: 2000 });
    await page
      .getByRole("button", { name: "Read replacement", exact: true })
      .click();
    await expect(body).toHaveText("Changed 1", { timeout: 2000 });
  });
}
