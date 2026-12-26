import { expect, test } from "@playwright/test";

for (const slow of [false, true])
  test(`initial chat code loading: ${slow ? "slow announces once" : "fast stays silent"}`, async ({
    page,
  }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/src/react/flows-panel.tsx*", async (route) => {
      await held;
      await route.continue();
    });
    await page.addInitScript(() => {
      const publications: { text: string; elapsed: number }[] = [];
      let mounted: number | undefined;
      let previous = "";
      const observer = new MutationObserver(() => {
        const status = document.querySelector("[data-loading-status]");
        if (!status) return;
        mounted ??= performance.now();
        const text = status.textContent ?? "";
        if (text && previous !== text)
          publications.push({ text, elapsed: performance.now() - mounted });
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
    try {
      await expect(status).toHaveCount(1);
      await expect(status).toHaveText("");
      if (slow) {
        await expect(status).toHaveText("Loading");
        const publications = await page.evaluate(
          () =>
            Reflect.get(window, "loadingPublications") as {
              text: string;
              elapsed: number;
            }[],
        );
        expect(publications).toHaveLength(1);
        expect(publications[0]!.elapsed).toBeGreaterThanOrEqual(450);
      }
      release();
      await expect(
        page
          .locator('nav[aria-label="Saved requests"] > div')
          .filter({ hasText: "Loading" }),
      ).toHaveCount(0);
      await expect(status).toHaveText("");
      await page.waitForTimeout(650);
      const publications = await page.evaluate(
        () =>
          Reflect.get(window, "loadingPublications") as {
            text: string;
            elapsed: number;
          }[],
      );
      expect(publications.map((entry) => entry.text)).toEqual(
        slow ? ["Loading"] : [],
      );
      await page.screenshot({
        path: test.info().outputPath("loading-status.png"),
      });
    } finally {
      release();
    }
  });
