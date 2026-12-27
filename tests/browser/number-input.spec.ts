import { test, expect } from "@playwright/test";

for (const skin of ["neutral", "antd"]) {
  test(`composition Escape preserves drawer values and focus: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/flows.html?skin=${skin}`);
    const open = page.getByRole("button", { name: "Rename item", exact: true });
    await open.click();
    const input = page.getByRole("textbox", { name: "Title (required)" });
    await input.fill("Kept input");
    await input.dispatchEvent("compositionstart");
    for (const event of [
      { key: "Escape", keyCode: 27, isComposing: true },
      { key: "Escape", keyCode: 229 },
    ]) {
      await input.dispatchEvent("keydown", event);
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(input).toHaveValue("Kept input");
      await expect(input).toBeFocused();
    }
    await input.dispatchEvent("compositionend");
    await input.evaluate((element) =>
      element.addEventListener("keydown", (event) => event.preventDefault(), {
        once: true,
      }),
    );
    await input.press("Escape");
    await expect(page.getByRole("dialog")).toBeVisible();
    await input.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(open).toBeFocused();
    await open.click();
    await input.fill("Cancel intentionally");
    await input.dispatchEvent("compositionstart");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(open).toBeFocused();
  });
  for (const text of ["1e", "-"])
    for (const noDefault of [false, true]) {
      test(`optional invalid ${text} blocks Run; empty uses its default=${!noDefault}: ${skin}`, async ({
        page,
      }, testInfo) => {
        await page.goto(
          `/tests/browser/flows.html?skin=${skin}${noDefault ? "&no-default=1" : ""}`,
        );
        await page
          .getByRole("button", { name: "Rename item", exact: true })
          .click();
        await page
          .getByRole("textbox", { name: "Title (required)" })
          .fill("New");
        const input = page.getByRole("spinbutton", {
          name: "Count",
          exact: true,
        });
        await input.fill("");
        await input.pressSequentially(text);
        await expect
          .poll(() =>
            input.evaluate(
              (element: HTMLInputElement) => element.validity.badInput,
            ),
          )
          .toBe(true);
        await expect(input).toHaveAttribute("aria-invalid", "true");
        const reason = await input.getAttribute("aria-describedby");
        expect(reason).toBeTruthy();
        await expect(page.locator(`[id="${reason}"]`)).toHaveText(
          /Invalid\s*Enter a number\./,
        );
        await expect(page.locator(`[id="${reason}"]`)).toBeVisible();
        const run = page.getByRole("button", { name: "Run", exact: true });
        await expect(run).toHaveAttribute("aria-disabled", "true");
        await input.press("Enter");
        expect(
          await page.evaluate(
            () => (window as unknown as { runs: unknown[] }).runs,
          ),
        ).toEqual([]);
        if (text === "1e" && !noDefault)
          await page.screenshot({
            path: testInfo.outputPath("invalid-number.png"),
          });
        await input.fill("");
        await expect(input).not.toHaveAttribute("aria-invalid", "true");
        await run.click();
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
                notify: false,
                ...(!noDefault && { count: 2 }),
              },
            },
          ]);
      });
    }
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
