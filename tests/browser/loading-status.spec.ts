import { expect, test } from "@playwright/test";

for (const slow of [false, true])
  test(`initial chat code loading: ${slow ? "slow announces once" : "fast stays silent"}`, async ({
    page,
  }) => {
    const start = Date.now();
    await page.clock.install({ time: start });
    await page.clock.pauseAt(start + 1000);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/src/react/flows-panel.tsx*", async (route) => {
      await held;
      await route.continue();
    });
    await page.addInitScript(() => {
      const publications: string[] = [];
      let previous = "";
      const observer = new MutationObserver(() => {
        const status = document.querySelector("[data-loading-status]");
        if (!status) return;
        const text = status.textContent ?? "";
        if (text && previous !== text) publications.push(text);
        previous = text;
      });
      observer.observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      Object.defineProperty(window, "loadingPublications", {
        value: publications,
      });
    });
    await page.goto("/tests/browser/chunk-loading.html?part=flows", {
      waitUntil: "domcontentloaded",
    });
    const status = page.locator("[data-loading-status]");
    const paragraph = page
      .locator('nav[aria-label="Saved requests"] p')
      .filter({ hasText: /^Loading$/ });
    try {
      await expect(paragraph).toBeVisible();
      await expect(status).toHaveCount(1);
      await expect(status).toHaveText("");
      if (slow) {
        await page.clock.runFor(499);
        await expect(status).toHaveText("");
        await page.clock.runFor(1);
        await expect(status).toHaveText("Loading");
        expect(
          await page.evaluate(
            () => Reflect.get(window, "loadingPublications") as string[],
          ),
        ).toEqual(["Loading"]);
      }
      release();
      await expect(paragraph).toHaveCount(0);
      await expect(status).toHaveText("");
      await page.clock.runFor(1000);
      await expect(status).toHaveText("");
      expect(
        await page.evaluate(
          () => Reflect.get(window, "loadingPublications") as string[],
        ),
      ).toEqual(slow ? ["Loading"] : []);
      await page.screenshot({
        path: test.info().outputPath("loading-status.png"),
      });
    } finally {
      release();
    }
  });
