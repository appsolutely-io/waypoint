import { expect, test } from "@playwright/test";

const fixture = "/tests/browser/client-replacement.html?kind=outline";
const chunk = /\/src\/react\/transcript-outline\.tsx(?:\?.*)?$/;

for (const state of [
  "closed",
  "opening",
  "ready",
  "failed",
  "threw",
] as const) {
  for (const event of [
    "open",
    "close",
    "retry",
    "replace",
    "switch",
    "unmount",
  ] as const) {
    test(`outline ${state} handles ${event}`, async ({ page }) => {
      let requests = 0;
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(chunk, async (route) => {
        requests++;
        if (state === "failed" && requests === 1) return route.abort();
        if (state === "opening") await held;
        await route.continue();
      });
      await page.goto(
        state === "threw"
          ? "/tests/browser/client-replacement.html?kind=outline-throws"
          : fixture,
      );
      const button = page.getByRole("button", {
        name: "Message outline",
        exact: true,
      });
      const outline = page.locator("[data-outline]");
      const retry = outline.getByRole("button", { name: "Retry", exact: true });
      const filter = outline.getByRole("searchbox", {
        name: "Filter messages",
      });
      await expect(button).toBeVisible();
      if (state !== "closed") {
        await button.click();
        if (state === "ready") await expect(filter).toBeVisible();
        else if (state === "failed" || state === "threw")
          await expect(retry).toBeVisible();
        else {
          await expect.poll(() => requests).toBe(1);
          await expect(outline.getByRole("alert")).toHaveCount(0);
        }
      } else expect(requests).toBe(0);
      if (event === "replace" || event === "switch") {
        if (state === "ready") await filter.focus();
        else if (state === "failed" || state === "threw") await retry.focus();
      }
      if (event === "open") {
        if (state !== "closed") await button.click();
        await button.click();
      } else if (event === "close") {
        if (state !== "closed") await button.click();
      } else if (event === "retry") {
        if (state === "failed" || state === "threw") {
          await page.evaluate(() => window.replacementFixture.repairOutline());
          await retry.focus();
          await retry.press("Enter");
          await expect(filter).toBeFocused();
        } else await expect(retry).toHaveCount(0);
      } else if (event === "replace")
        await page.evaluate(() => window.replacementFixture.swap("loaded"));
      else if (event === "switch")
        await page.evaluate(() =>
          window.replacementFixture.switchConversation(),
        );
      else await page.evaluate(() => window.replacementFixture.unmount());
      const arrived =
        state === "opening"
          ? page.waitForResponse((response) => chunk.test(response.url()))
          : undefined;
      release();
      if (arrived) await arrived;
      if (event === "unmount") await expect(outline).toHaveCount(0);
      else if (event === "close" || event === "replace" || event === "switch") {
        await expect(button).toHaveAttribute("aria-expanded", "false");
        await expect(filter).toHaveCount(0);
        if (
          event === "replace" &&
          (state === "ready" || state === "failed" || state === "threw")
        )
          await expect(page.locator(".wp-transcript")).toBeFocused();
      } else {
        await expect(button).toHaveAttribute(
          "aria-expanded",
          state === "closed" && event === "retry" ? "false" : "true",
        );
        if (state === "opening" || (state === "closed" && event === "open"))
          await expect(filter).toBeVisible();
      }
      if (state === "closed" && event !== "open") expect(requests).toBe(0);
      if (state === "failed" && event === "open") {
        await expect(retry).toBeVisible();
        expect(requests).toBe(1);
      }
    });
  }
}

test("an outline open on its first render loads without taking focus", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(chunk, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(
    "/tests/browser/client-replacement.html?kind=outline-initial",
  );
  const button = page.getByRole("button", {
    name: "Message outline",
    exact: true,
  });
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const outside = page.getByTestId("outside");
  await outside.focus();
  release();
  await expect(
    page.getByRole("searchbox", { name: "Filter messages" }),
  ).toBeVisible();
  await expect(outside).toBeFocused();
});

test("throwing outline content retries by keyboard without replacing the chat", async ({
  page,
}) => {
  await page.goto("/tests/browser/client-replacement.html?kind=outline-throws");
  const button = page.getByRole("button", {
    name: "Message outline",
    exact: true,
  });
  await button.click();
  const retry = page
    .locator("[data-outline]")
    .getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  await page.evaluate(() => window.replacementFixture.repairOutline());
  await retry.focus();
  await retry.press("Enter");
  await expect(
    page.getByRole("searchbox", { name: "Filter messages" }),
  ).toBeFocused();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".wp-transcript")).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeVisible();
});

test("the outline loads only on opening, retains its button, and reopens immediately", async ({
  page,
}) => {
  let requests = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(chunk, async (route) => {
    requests++;
    await held;
    await route.continue();
  });
  await page.goto(fixture);
  const button = page.getByRole("button", {
    name: "Message outline",
    exact: true,
  });
  await expect(button).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Name", exact: true }),
  ).toBeVisible();
  expect(requests).toBe(0);
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(button).toBeFocused();
  const id = await button.getAttribute("aria-controls");
  expect(await page.evaluate((id) => !!document.getElementById(id!), id)).toBe(
    true,
  );
  await expect.poll(() => requests).toBe(1);
  const pending = await page.locator(".wp-transcript").boundingBox();
  await expect(page.locator("[data-outline] [role=status]")).toHaveCount(0);
  release();
  const filter = page.getByRole("searchbox", { name: "Filter messages" });
  await expect(filter).toBeVisible();
  await expect(button).toBeFocused();
  expect(await page.locator(".wp-transcript").boundingBox()).toEqual(pending);
  await filter.fill("Earlier");
  await expect(page.locator("[data-outline-link]")).toHaveCount(1);
  await button.click();
  await button.click();
  await expect(filter).toHaveValue("Earlier");
  expect(requests).toBe(1);
  await page.locator("[data-outline-link]").click();
  await expect(page.locator('[data-message-id="user"]')).toBeFocused();
});

for (const action of ["close", "replace", "switch", "unmount"] as const) {
  test(`a late outline load stays inert after ${action}`, async ({ page }) => {
    let requested!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      requested = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(chunk, async (route) => {
      requested();
      await held;
      await route.continue();
    });
    await page.goto(fixture);
    const button = page.getByRole("button", {
      name: "Message outline",
      exact: true,
    });
    await button.click();
    await started;
    if (action === "close") await button.click();
    else if (action === "replace")
      await page.evaluate(() => window.replacementFixture.swap("loaded"));
    else if (action === "switch")
      await page.evaluate(() => window.replacementFixture.switchConversation());
    else await page.evaluate(() => window.replacementFixture.unmount());
    if (action !== "unmount") await page.getByTestId("outside").focus();
    const response = page.waitForResponse((response) =>
      chunk.test(response.url()),
    );
    release();
    await response;
    await expect(page.locator("[data-outline-filter]:visible")).toHaveCount(0);
    if (action !== "unmount") {
      await expect(button).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByTestId("outside")).toBeFocused();
    }
  });
}

test("a Retry arriving after the host closes the outline moves no focus", async ({
  page,
}) => {
  let attempts = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(chunk, async (route) => {
    if (++attempts === 1) await route.abort();
    else {
      await held;
      await route.continue();
    }
  });
  await page.goto(fixture);
  const button = page.getByRole("button", {
    name: "Message outline",
    exact: true,
  });
  await button.click();
  const retry = page
    .locator("[data-outline]")
    .getByRole("button", { name: "Retry", exact: true });
  await retry.focus();
  await retry.press("Enter");
  await expect(retry).toHaveAttribute("aria-busy", "true");
  await button.evaluate((element: HTMLButtonElement) => element.click());
  const before = await page.evaluateHandle(() => document.activeElement);
  const response = page.waitForResponse((response) =>
    chunk.test(response.url()),
  );
  release();
  await response;
  await expect(page.locator("[data-outline] ol")).toHaveCount(1);
  expect(
    await before.evaluate((element) => element === document.activeElement),
  ).toBe(true);
});

for (const width of [390, 1440])
  for (const scheme of ["light", "dark"]) {
    test(`a real failed outline request retries by keyboard at ${width} in ${scheme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.route(chunk, (route) => route.abort(), { times: 1 });
      await page.goto(fixture + "&scheme=" + scheme);
      const button = page.getByRole("button", {
        name: "Message outline",
        exact: true,
      });
      await button.click();
      const alert = page.locator("[data-outline]").getByRole("alert");
      await expect(alert).toContainText("The request could not be completed.");
      await expect(button).toBeFocused();
      const shots = process.env.WAYPOINT_SCREENSHOTS ?? test.info().outputDir;
      await page.screenshot({
        path: `${shots}/outline-failed-${width}-${scheme}.png`,
        fullPage: true,
      });
      const retry = alert.getByRole("button", { name: "Retry", exact: true });
      await retry.focus();
      await retry.press("Enter");
      const filter = page.getByRole("searchbox", { name: "Filter messages" });
      await expect(filter).toBeVisible();
      await expect(filter).toBeFocused();
      await expect(page.locator(".wp-transcript")).toBeVisible();
      await expect(
        page.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeVisible();
      await expect(button).toHaveAttribute("aria-expanded", "true");
    });
  }
