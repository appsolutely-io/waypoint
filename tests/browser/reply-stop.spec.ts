import { expect, test } from "@playwright/test";
import { observeMotion } from "./motion-check";

for (const skin of ["neutral", "antd"])
  test(`a second click where Stop was does not regenerate an overdue reply: ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    // The press waits for this code, so the Stop is still to be handed off.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/src/core/on-demand.ts*", async (route) => {
      await held;
      await route.continue();
    });
    try {
      await page.goto(`/tests/browser/reply-stop.html?skin=${skin}`);
      const row = page.getByRole("group", { name: "Reply recovery" });
      const button = (name: string) => row.getByRole("button", { name });
      const places = async () => [
        await button("Regenerate").boundingBox(),
        await button("Keep waiting").boundingBox(),
      ];
      await expect(button("Stop")).toBeVisible();
      // The reply's text arrives after the row and moves it once.
      await expect(page.getByText("Partial", { exact: true })).toBeVisible();
      const before = await places();
      await button("Stop").click();
      const stopping = button("Stopping…");
      await expect(stopping).toHaveAttribute("aria-busy", "true");
      expect.soft(await places()).toEqual(before);
      const box = (await stopping.boundingBox())!;
      // Near its upper edge, where the row above is closest.
      await page.mouse.move(box.x + 20, box.y + 4);
      await page.evaluate(() => window.replyStopFixture.refuse());
      await expect(stopping).toHaveCount(0);
      expect.soft(await places()).toEqual(before);
      await page.mouse.down();
      await page.mouse.up();
      release();
      expect(
        await page.evaluate(() => window.replyStopFixture.settled()),
      ).toEqual({ regenerated: 0, sent: 0 });
    } finally {
      release();
    }
  });

for (const skin of ["neutral", "antd"])
  for (const kind of ["resend", "regenerate"] as const)
    for (const key of ["Enter", "Space"])
      for (const reduced of [false, true])
        test(`keyboard ${key} activates ${kind}, reduced motion ${reduced}: ${skin}`, async ({
          page,
        }) => {
          await page.emulateMedia({
            reducedMotion: reduced ? "reduce" : "no-preference",
          });
          const query = new URLSearchParams({ skin, recovery: kind });
          await page.goto(`/tests/browser/reply-stop.html?${query}`, {
            waitUntil: "domcontentloaded",
          });
          const row = page.getByRole("group", { name: "Reply recovery" });
          const action = row.getByRole("button", {
            name: kind === "resend" ? "Resend" : "Regenerate",
            exact: true,
          });
          await expect(action).toBeVisible();
          await page.locator("#keyboard-start").focus();
          for (let tabs = 0; tabs < 30; tabs++) {
            await page.keyboard.press("Tab");
            if (
              await action.evaluate(
                (element) => element === document.activeElement,
              )
            )
              break;
          }
          await expect(action).toBeFocused();
          const stop = await observeMotion(page.locator(".waypoint"), {
            allowReplyFade: true,
          });
          let longest = 0;
          try {
            await page.keyboard.press(key);
            await expect
              .poll(() =>
                page.evaluate(() => window.replyStopFixture.recoveries()),
              )
              .toEqual([
                { kind, messageId: kind === "resend" ? "user" : "reply" },
              ]);
            await expect(
              page.locator('article[data-message-id="reply"]'),
            ).toContainText("Recovered reply");
            await expect(action).toHaveCount(0);
            const users = page.locator('article[data-message-id="user"]');
            await expect(users).toHaveCount(1);
            expect(
              (await page.evaluate(() => window.replyStopFixture.settled()))
                .sent,
            ).toBe(0);
          } finally {
            longest = await stop();
          }
          if (reduced) expect(longest).toBe(0);
        });
