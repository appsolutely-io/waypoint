import { expect, test } from "@playwright/test";

declare const window: {
  fixture: {
    held(): { send: boolean };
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
