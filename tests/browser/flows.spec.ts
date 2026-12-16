import { test, expect } from "@playwright/test";
for (const skin of ["neutral", "antd"]) {
  test(`a saved request enters its drawer under StrictMode: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/flows.html?skin=${skin}&strict=1`);
    const row = page.getByRole("button", { name: "Rename item", exact: true });
    await row.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Rename item" });
    await expect(
      dialog.getByRole("textbox", { name: "Title (required)" }),
    ).toBeVisible();
    await expect(dialog).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeFocused();
  });
  test(`a removed flow drawer hands focus to its chat composer: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/flows.html?skin=${skin}`);
    const row = page.getByRole("button", { name: "Rename item", exact: true });
    await row.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Rename item" });
    await dialog.getByRole("textbox", { name: "Title (required)" }).focus();
    await page.evaluate(() => window.flowFixture.switchConversation());
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeFocused();
  });
  test(`the parameter drawer is named, and Run sends typed values: ${skin}`, async ({
    page,
  }) => {
    await page.goto(`/tests/browser/flows.html?skin=${skin}`);
    await page
      .getByRole("button", { name: "Rename item", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Rename item" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox", { name: "Title (required)" }).fill("New");
    await dialog.getByRole("button", { name: "Run" }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { runs: unknown[] }).runs),
      )
      .toEqual([
        { id: "flow-a", values: { title: "New", count: 2, notify: false } },
      ]);
  });
}
test("an antd double-click opens the drawer once; a later mask click closes it", async ({
  page,
}) => {
  await page.goto(`/tests/browser/flows.html?skin=antd`);
  await page
    .getByRole("button", { name: "Rename item", exact: true })
    .dblclick();
  const dialog = page.getByRole("dialog", { name: "Rename item" });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(700);
  await expect(dialog).toBeVisible();
  // One drawer, one load.
  await expect(page.getByRole("dialog")).toHaveCount(1);
  expect(
    await page.evaluate(() => (window as unknown as { loads: number }).loads),
  ).toBe(1);
  await page.locator(".ant-drawer-mask").click({ position: { x: 5, y: 5 } });
  await expect(dialog).toBeHidden();
});
test("arrow keys follow a direction set only by the host's stylesheet", async ({
  page,
}) => {
  await page.goto(`/tests/browser/flows.html?rtl=css`);
  const presets = page.getByRole("tab", { name: "Presets" });
  await presets.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Favourites" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(presets).toBeFocused();
});
