// A part whose code the server could not give is asked for again by Retry,
// at the same address, in the same document.
import { expect, test, type Page } from "@playwright/test";

const RELOAD = "If it keeps failing, reload the page.";
const chunkPage = (part: string) =>
  `/tests/browser/chunk-loading.html?part=${part}`;
const outline = (page: Page) =>
  page.getByRole("button", { name: "Message outline", exact: true });
const parts: {
  name: string;
  module: string;
  url: string;
  region: string;
  open?(page: Page): Promise<void>;
  // What only the loaded part shows.
  shown: string;
}[] = [
  {
    name: "Markdown",
    module: "markdown",
    url: chunkPage("flows"),
    region: "[data-render-failure]",
    shown: ".wp-markdown:not([data-markdown-fallback])",
  },
  {
    name: "outline",
    module: "transcript-outline",
    url: chunkPage("outline"),
    region: "[data-outline]",
    open: (page) => outline(page).click(),
    shown: '[data-outline] input[type="search"]',
  },
  {
    name: "recovery panel",
    module: "recovery-panel",
    url: chunkPage("recovery"),
    region: "[data-recovery]",
    shown: "[data-recovery] h3",
  },
  {
    name: "plan steps",
    module: "blocks",
    url: chunkPage("steps"),
    region: "[data-chunk-parts]",
    shown: '[data-part="stepRow"]',
  },
  {
    name: "confirmation",
    module: "confirmation-view",
    url: chunkPage("confirmation"),
    region: '[data-part="confirmation"]',
    shown: '[data-part="confirmation"] time[data-expires]',
  },
  {
    name: "saved requests",
    module: "flows-panel",
    url: chunkPage("flows"),
    region: 'nav[aria-label="Saved requests"]',
    shown: 'nav[aria-label="Saved requests"] [data-flow]',
  },
  {
    name: "form tools",
    module: "form-extras",
    url: "/tests/browser/form-fill.html?open",
    region: '[role="dialog"]',
    shown:
      '[role="dialog"] button:text-is("Generate draft"):not([aria-disabled])',
  },
];

for (const part of parts)
  for (const status of [404, 500])
    test(`Retry asks for the ${part.name} again after a ${status}`, async ({
      page,
    }) => {
      const asked: string[] = [];
      let broken = true;
      await page.route(
        (url) => url.pathname === `/src/react/${part.module}.tsx`,
        async (route) => {
          asked.push(route.request().url());
          if (broken) await route.fulfill({ status, body: "" });
          else await route.continue();
        },
      );
      await page.goto(part.url);
      await part.open?.(page);
      const retry = page
        .locator(part.region)
        .getByRole("button", { name: "Retry", exact: true });
      await expect(retry).toBeVisible();
      await expect(page.locator(part.shown)).toHaveCount(0);
      const before = asked.length;
      const region = page.locator(part.region);
      const alert = retry.locator("xpath=ancestor::*[@role='alert']");
      const words = await alert.textContent();
      await expect(region.getByText(RELOAD)).toHaveCount(0);
      // A Retry that fails leaves the next one working.
      await retry.press("Enter");
      await expect.poll(() => asked.length).toBe(before + 1);
      await expect(retry).not.toHaveAttribute("aria-busy", "true");
      await expect(retry).toBeVisible();
      await expect(region.getByText(RELOAD)).toBeVisible();
      await expect(alert).toHaveText(words!);
      broken = false;
      await retry.press("Enter");
      await expect(page.locator(part.shown).first()).toBeVisible();
      await expect(retry).toHaveCount(0);
      expect(asked).toHaveLength(before + 2);
      expect(new Set(asked).size).toBe(1);
    });
