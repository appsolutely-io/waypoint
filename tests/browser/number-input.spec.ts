import { test, expect } from "@playwright/test";

for (const skin of ["neutral", "antd"]) {
  test(`required numbers keep Run blocked until valid and reset on reopening: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/flows.html?skin=${skin}&required=1`);
    const open = page.getByRole("button", { name: "Rename item", exact: true });
    await open.click();
    await page.getByRole("textbox", { name: "Title (required)" }).fill("New");
    const input = page.getByRole("spinbutton", {
      name: "Count (required)",
      exact: true,
    });
    const run = page.getByRole("button", { name: "Run", exact: true });
    await input.fill("");
    await input.pressSequentially("1e");
    await expect(run).toHaveAttribute("aria-disabled", "true");
    await expect(run).toHaveAttribute("aria-describedby", /.+/);
    await input.press("Enter");
    expect(
      await page.evaluate(
        () => (window as unknown as { runs: unknown[] }).runs,
      ),
    ).toEqual([]);
    await input.fill("");
    await input.pressSequentially("10.0");
    await expect(input).toHaveValue("10.0");
    await expect(run).not.toHaveAttribute("aria-disabled", "true");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await open.click();
    await expect(input).toHaveValue("2");
    await page.evaluate(() => window.flowFixture.switchConversation());
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await open.click();
    await expect(input).toHaveValue("2");
  });
  for (const place of ["flow", "form"]) {
    for (const text of [
      "1.05",
      "0.05",
      "-0.5",
      "-0.05",
      "10.0",
      "1e3",
      "9007199254740993",
      "",
    ]) {
      test(`${place} number keeps typed ${JSON.stringify(text)}: ${skin}`, async ({
        page,
      }) => {
        await page.goto(
          place === "flow"
            ? `/tests/browser/flows.html?skin=${skin}`
            : `/tests/browser/form-fill.html?skin=${skin}&fields=all`,
        );
        if (place === "flow") {
          await page
            .getByRole("button", { name: "Rename item", exact: true })
            .click();
          await page
            .getByRole("textbox", { name: "Title (required)" })
            .fill("New");
        }
        const input = page.getByRole("spinbutton", {
          name: "Count",
          exact: true,
        });
        await input.fill("");
        await input.pressSequentially(text);
        const shown = text === "9007199254740993" ? "9007199254740992" : text;
        await expect.soft(input).toHaveValue(shown, { timeout: 1000 });
        if (place === "flow") {
          await page.getByRole("button", { name: "Run", exact: true }).click();
          await expect
            .poll(() =>
              page.evaluate(
                () => (window as unknown as { runs: unknown[] }).runs,
              ),
            )
            .toEqual([
              {
                id: "flow-a",
                values: {
                  title: "New",
                  count: text ? Number(text) : 2,
                  notify: false,
                },
              },
            ]);
        } else if (text) {
          await page.getByRole("button", { name: "Submit values" }).click();
          await expect(page.getByLabel("Submitted number")).toHaveText(
            String(Number(text)),
          );
        } else {
          await expect(
            page.getByRole("button", { name: "Submit values" }),
          ).toBeDisabled();
          await expect(input).toHaveAttribute("aria-invalid", "true");
        }
      });
    }
  }
}
