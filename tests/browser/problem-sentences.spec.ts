import { expect, test } from "@playwright/test";

declare const window: {
  fixture: {
    held(): { send: boolean };
    failedRenewals(): number;
    expireAgreement(): void;
    signedIn(): void;
    releaseSend(problem: unknown): void;
  };
};
const GENERAL = "The request could not be completed.";
const RETRYABLE = "Something went wrong for a moment. Try again.";

test("each refused send immediately shows its specific problem sentence", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/browser/transcript.html?send=1&prose=1");
  const row = page.locator("[data-pending-id]");
  const fail = async () => {
    await expect
      .poll(() => page.evaluate(() => window.fixture.held().send))
      .toBe(true);
    await page.evaluate(() =>
      window.fixture.releaseSend({ code: "retryable" }),
    );
  };
  const field = page.getByRole("textbox", { name: "Message", exact: true });
  await field.fill("Hello");
  await field.press("Enter");
  await fail();
  await expect(row).toContainText(RETRYABLE);
  await expect(row).not.toContainText(GENERAL);
  await row.getByRole("button", { name: "Retry", exact: true }).press("Enter");
  await fail();
  await expect(row).toContainText(RETRYABLE);
  await expect(row).not.toContainText(GENERAL);
  expect(errors).toEqual([]);
});

test("live updates Retry in an empty chat keeps sign-in separate and returns focus to Message", async ({
  page,
}) => {
  for (const width of [1400, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/tests/browser/transcript.html?rows=0&bound=1");
    const composer = page.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    await composer.focus();
    await page.evaluate(() => window.fixture.expireAgreement());
    const alert = page.locator('main [role="alert"]');
    await expect(alert).toContainText("Sign in again to continue.");
    await expect(composer).toBeFocused();
    const notice = page.getByText(
      "Live updates have stopped. Retry to reconnect.",
    );
    await expect(notice).toBeVisible();
    await expect(alert).not.toContainText("Live updates");
    const button = page.getByRole("button", { name: "Retry", exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.press("Enter");
    await expect
      .poll(() => page.evaluate(() => window.fixture.failedRenewals()))
      .toBe(2);
    await expect(button).toBeFocused();
    await expect(alert).toContainText("Sign in again to continue.");
    await page.evaluate(() => window.fixture.signedIn());
    await page.keyboard.press("Enter");
    await expect(notice).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(alert).toBeEmpty();
  }
});
