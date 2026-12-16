import { expect, test, type Page } from "@playwright/test";

const fixture = "/tests/browser/client-replacement.html?kind=outline";
const chunk = /\/src\/react\/transcript-outline\.tsx(?:\?.*)?$/;
async function outlineLayout(page: Page) {
  return page.locator("[data-outline]").evaluate((outline) => {
    const box = outline.getBoundingClientRect();
    const list = outline.querySelector("ol")?.getBoundingClientRect();
    const transcript = document.querySelector<HTMLElement>(".wp-transcript")!;
    const message = transcript
      .querySelector('[data-message-id="user"]')!
      .getBoundingClientRect();
    const control = document.getElementById(
      outline.querySelector("[aria-controls]")!.getAttribute("aria-controls")!,
    )!;
    return {
      height: box.height,
      gapAfter: transcript.getBoundingClientRect().top - box.bottom,
      listTop: list ? list.top - box.top : null,
      scrollers: [...outline.querySelectorAll("*")].filter((element) =>
        /^(auto|scroll)$/.test(getComputedStyle(element).overflowY),
      ).length,
      bodyHeight: control.getBoundingClientRect().height,
      transcriptTop: transcript.getBoundingClientRect().top,
      messageTop: message.top,
      scrollTop: transcript.scrollTop,
      bottomGap:
        transcript.scrollHeight -
        transcript.clientHeight -
        transcript.scrollTop,
    };
  });
}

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
        ) {
          const composer = page.getByRole("textbox", {
            name: "Message",
            exact: true,
          });
          await expect(composer).toBeEnabled();
          await expect(composer).toBeFocused();
        }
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
  const loading = page.locator(
    '[data-outline] > div:not([data-outline-filter]) > p[role="status"]',
  );
  await expect(loading).toBeVisible();
  await expect(button).toBeFocused();
  const pending = await outlineLayout(page);
  expect(pending.bodyHeight).toBeGreaterThan(0);
  await expect(loading).toHaveText("Loading");
  release();
  const filter = page.getByRole("searchbox", { name: "Filter messages" });
  await expect(filter).toBeVisible();
  await expect(loading).toHaveCount(0);
  await expect(button).toBeFocused();
  const ready = await outlineLayout(page);
  expect(ready.scrollers).toBe(1);
  const added =
    ready.height + ready.gapAfter - pending.height - pending.gapAfter;
  expect(added).toBeGreaterThan(0);
  expect(ready.messageTop - ready.transcriptTop).toBeCloseTo(
    pending.messageTop - pending.transcriptTop,
    0,
  );
  expect(
    Math.min(
      Math.abs(ready.messageTop - pending.messageTop),
      Math.abs(ready.messageTop - pending.messageTop - added),
    ),
  ).toBeLessThanOrEqual(1);
  await expect
    .poll(async () => (await outlineLayout(page)).bottomGap)
    .toBeLessThanOrEqual(1);
  await filter.fill("Earlier");
  await expect(page.locator("[data-outline-link]")).toHaveCount(1);
  await button.click();
  await button.click();
  await expect(filter).toHaveValue("Earlier");
  expect(requests).toBe(1);
  await page.locator("[data-outline-link]").click();
  await expect(page.locator('[data-message-id="user"]')).toBeFocused();
});

for (const width of [390, 1440])
  for (const count of [2, 40]) {
    test(`natural outline height preserves the reader at ${width} with ${count} messages`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(chunk, async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(fixture + "&messages=" + count);
      await expect(page.locator("article[data-message-id]")).toHaveCount(count);
      if (count === 40) {
        await page.locator(".wp-transcript").hover();
        await page.mouse.wheel(0, -100000);
        await expect(
          page.getByRole("button", { name: "Back to latest", exact: true }),
        ).toBeVisible();
        await expect
          .poll(() =>
            page
              .locator(".wp-transcript")
              .evaluate((element) => element.scrollTop),
          )
          .toBe(0);
      }
      const button = page.getByRole("button", {
        name: "Message outline",
        exact: true,
      });
      await button.click();
      // The waiting text comes a tick after the list opens.
      await expect(page.locator('[data-outline] p[role="status"]')).toHaveText(
        "Loading",
      );
      const pending = await outlineLayout(page);
      expect(pending.bodyHeight).toBeGreaterThan(0);
      release();
      await expect(page.locator("[data-outline-link]")).toHaveCount(count);
      const ready = await outlineLayout(page);
      expect(ready.scrollers).toBe(1);
      expect(ready.scrollTop).toBeCloseTo(pending.scrollTop, 0);
      expect(ready.messageTop - ready.transcriptTop).toBeCloseTo(
        pending.messageTop - pending.transcriptTop,
        0,
      );
      const added =
        ready.height + ready.gapAfter - pending.height - pending.gapAfter;
      expect(
        Math.min(
          Math.abs(ready.messageTop - pending.messageTop),
          Math.abs(ready.messageTop - pending.messageTop - added),
        ),
      ).toBeLessThanOrEqual(1);
      await expect(button).toBeFocused();
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      const settled = await outlineLayout(page);
      expect(settled.height).toBe(ready.height);
      expect(settled.messageTop).toBeCloseTo(ready.messageTop, 0);
      expect(settled.scrollTop).toBeCloseTo(ready.scrollTop, 0);
    });
  }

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

test("the outline status enters the accessibility tree empty, then leaves with its loaded code", async ({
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
  await page.goto(fixture);
  const outline = page.locator("[data-outline]");
  const button = outline.getByRole("button", {
    name: "Message outline",
    exact: true,
  });
  const status = outline.locator(
    ':scope > div:not([data-outline-filter]) > p[role="status"]',
  );
  try {
    await expect(status).toHaveText("");
    await expect(outline.getByRole("status")).toHaveCount(0);
    expect(
      await status.evaluate((node) => node.closest("[hidden]") !== null),
    ).toBe(true);
    await page.evaluate(() => {
      const native = window.setTimeout.bind(window);
      const clear = window.clearTimeout.bind(window);
      const timers = new Map<number, () => void>();
      window.setTimeout = ((
        fn: TimerHandler,
        delay?: number,
        ...args: unknown[]
      ) => {
        if (delay !== 0 || typeof fn !== "function")
          return native(fn, delay, ...args);
        const id = native(() => {}, 60000);
        timers.set(id, () => fn(...args));
        return id;
      }) as typeof window.setTimeout;
      window.clearTimeout = ((id?: number) => {
        if (id !== undefined) timers.delete(id);
        clear(id);
      }) as typeof window.clearTimeout;
      window.releaseOutlineTimers = () => {
        window.setTimeout = native as typeof window.setTimeout;
        window.clearTimeout = clear;
        for (const [id, run] of timers) {
          clear(id);
          run();
        }
        timers.clear();
      };
    });
    await button.click();
    await expect(status).toHaveText("");
    await expect(outline.getByRole("status")).toHaveCount(1);
    const session = await page.context().newCDPSession(page);
    try {
      const { root } = await session.send("DOM.getDocument");
      const { nodeId } = await session.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector:
          '[data-outline] > div:not([data-outline-filter]) > p[role="status"]',
      });
      const { node } = await session.send("DOM.describeNode", { nodeId });
      const { nodes } = await session.send("Accessibility.getFullAXTree");
      expect(
        nodes.some(
          (entry) =>
            entry.backendDOMNodeId === node.backendNodeId &&
            !entry.ignored &&
            entry.role?.value === "status",
        ),
      ).toBe(true);
    } finally {
      await session.detach();
    }
    await page.evaluate(() => window.releaseOutlineTimers());
    await expect(status).toHaveText("Loading");
    await expect(outline.getByText("Loading", { exact: true })).toHaveCount(1);
    await expect(button).toBeFocused();
    await button.click();
    await expect(outline.getByRole("status")).toHaveCount(0);
    await expect(status).toHaveText("");
    await button.click();
    await expect(status).toHaveText("Loading");
    release();
    await expect(outline.getByRole("searchbox")).toBeVisible();
    await expect(status).toHaveCount(0);
    await button.click();
    await button.click();
    await expect(status).toHaveCount(0);
  } finally {
    release();
  }
});
declare global {
  interface Window {
    releaseOutlineTimers(): void;
  }
}
