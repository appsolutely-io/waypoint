// The sentences for each problem are code of their own. When the server
// could not give it, a problem says the general sentence, and the next one
// asks again.
import { expect, test } from "@playwright/test";

declare const window: {
  fixture: {
    held(): { send: boolean };
    releaseSend(problem: unknown): void;
  };
};
const GENERAL = "The request could not be completed.";
const RETRYABLE = "Something went wrong for a moment. Try again.";

test("the next failed send brings the sentence that could not be loaded", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const asked: string[] = [];
  let broken = true;
  await page.route(
    (url) => url.pathname === "/src/react/problem-messages.ts",
    async (route) => {
      asked.push(route.request().url());
      if (broken) await route.fulfill({ status: 404, body: "" });
      else await route.continue();
    },
  );
  await page.goto("/tests/browser/transcript.html?send=1&prose=1");
  const row = page.locator("[data-pending-id]");
  // The host refuses the send it holds.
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
  await expect(row).toContainText(GENERAL);
  // With the chat, then with this problem.
  await expect.poll(() => asked.length).toBe(2);
  expect(errors).toEqual([]);
  broken = false;
  await row.getByRole("button", { name: "Retry", exact: true }).press("Enter");
  await fail();
  await expect(row).toContainText(RETRYABLE);
  await expect(row).not.toContainText(GENERAL);
  expect(asked).toHaveLength(3);
  expect(errors).toEqual([]);
});
