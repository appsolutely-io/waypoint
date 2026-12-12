import { expect, test } from "@playwright/test";

for (const skin of ["default", "antd"])
  for (const open of [false, true])
    test(`long work-step names wrap: ${skin}-${open ? "opened" : "closed"}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto(`/tests/browser/work-steps.html?skin=${skin}&long`);
      await page.getByRole("button", { name: "Add step", exact: true }).click();
      await page.getByRole("button", { name: "running", exact: true }).click();
      const steps = page.locator("[data-tool-steps]");
      if (open) await steps.getByRole("button").click();
      const line = steps.locator(open ? "li" : "p").last();
      await expect(line).toHaveText(`${"x".repeat(120)} · Running`);
      await page.evaluate(() => document.fonts.ready);
      const widths = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(widths.scroll).toBe(widths.client);
      await expect(line.locator("span").last()).toBeVisible();
      await page.screenshot({ path: info.outputPath("long-name.png") });
    });

for (const width of [390, 1440])
  for (const scheme of ["light", "dark"])
    for (const lang of ["en", "zh-CN"]) {
      test(`collapsed work-step statuses: ${width}-${scheme}-${lang}`, async ({
        page,
      }, info) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(
          `/tests/browser/work-steps.html?scheme=${scheme}&lang=${lang}`,
        );
        const steps = page.locator("[data-tool-steps]");
        const line = steps.locator("p");
        const chinese = lang === "zh-CN";
        for (const [status, text] of [
          ["running", chinese ? "进行中" : "Running"],
          ["done", chinese ? "已完成" : "Done"],
          ["failed", chinese ? "失败" : "Failed"],
        ]) {
          await page.getByRole("button", { name: status, exact: true }).click();
          await expect(line).toHaveText(
            `${chinese ? "查询库存" : "Checking stock"} · ${text}`,
          );
          await expect(steps.getByRole("button")).toHaveCount(0);
          expect(
            await line.evaluate((element) => {
              const rect = element.getBoundingClientRect();
              return rect.left >= 0 && rect.right <= window.innerWidth;
            }),
          ).toBe(true);
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path: info.outputPath(`${status}.png`) });
        }
        await page
          .getByRole("button", { name: "Add step", exact: true })
          .click();
        await expect(line).toHaveText(
          chinese ? "读取订单 · 进行中" : "Reading orders · Running",
        );
        await expect(steps.getByRole("button")).toHaveAttribute(
          "aria-expanded",
          "false",
        );
        await page.screenshot({ path: info.outputPath("several.png") });
        await steps.getByRole("button").click();
        await expect(steps.getByRole("listitem")).toHaveText(
          chinese
            ? ["查询库存 · 失败", "读取订单 · 进行中"]
            : ["Checking stock · Failed", "Reading orders · Running"],
        );
        await page.screenshot({ path: info.outputPath("opened.png") });
      });
    }
