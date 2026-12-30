import { expect, test, type Locator, type Page } from "@playwright/test";
import { observeMotion } from "./motion-check";

const path = "/tests/browser/client-replacement.html";
for (const skin of ["neutral", "antd"]) {
  for (const composer of ["usable", "absent"]) {
    test(`Stop through failure to completion leaves the empty recovery group: ${skin}, ${composer}`, async ({
      page,
    }) => {
      const left = await open(page, "recovery-sequence", skin, composer);
      const group = left.getByRole("group", {
        name: "Reply recovery",
        exact: true,
      });
      await group.getByRole("button", { name: "Stop", exact: true }).focus();
      await page.evaluate(() => window.replacementFixture.recovery("failed"));
      await expect(group).toBeFocused();
      await expect(
        group.getByRole("button", { name: "Regenerate", exact: true }),
      ).toBeVisible();
      await page.evaluate(() =>
        window.replacementFixture.recovery("completed"),
      );
      await expect(group.getByRole("button")).toHaveCount(0);
      if (composer === "usable")
        await expect(
          left.getByRole("textbox", { name: "Message", exact: true }),
        ).toBeFocused();
      else
        await expectVisibleFocus(
          left.getByRole("region", { name: "Messages" }),
        );
    });
  }
  test(`Stop hands focus to a visible composer: ${skin}`, async ({ page }) => {
    const left = await open(page, "reply-focus", skin);
    const field = left.getByRole("textbox", { name: "Message", exact: true });
    await field.fill("Hello");
    await left.getByRole("button", { name: "Send", exact: true }).click();
    await expect(field).toHaveValue("");
    await page.evaluate(() => window.replacementFixture.startReply());
    const stop = left.getByRole("button", { name: "Stop", exact: true });
    await stop.focus();
    await page.keyboard.press("Enter");
    await expect(stop).toHaveCount(0);
    await expect(field).toBeFocused();
  });
  for (const target of ["composer", "outside"] as const) {
    test(`terminal replacement read preserves ${target} keyboard position: ${skin}`, async ({
      page,
    }) => {
      const left = await open(page, "", skin);
      const field = left.getByRole("textbox", { name: "Message", exact: true });
      await field.focus();
      await page.evaluate(() => window.replacementFixture.swap("failed"));
      await expect(field).toBeFocused();
      const outside = page.getByTestId("outside");
      if (target === "outside") await outside.focus();
      await page.evaluate(() => window.replacementFixture.release());
      await expect(field).toBeDisabled();
      const destination =
        target === "outside" ? outside : left.getByRole("alert");
      await expectVisibleFocus(destination);
      if (target === "composer") {
        await expect(destination).toContainText(
          "This conversation is unavailable.",
        );
        await expect(
          destination.getByRole("button", { name: "Reload conversation" }),
        ).toBeVisible();
      }
    });
  }
  for (const composer of ["usable", "absent", "disabled", "hidden"]) {
    test(`an empty loaded replacement prefers its ${composer} composer before transcript: ${skin}`, async ({
      page,
    }) => {
      const left = await open(page, "empty-replacement", skin, composer);
      await left
        .getByRole("button", { name: "Copy", exact: true })
        .first()
        .focus();
      await page.evaluate(() => window.replacementFixture.swap("loaded"));
      if (composer === "usable") {
        const field = left.getByRole("textbox", {
          name: "Message",
          exact: true,
        });
        await expect(field).toBeFocused();
        await expect(field).toBeVisible();
      } else {
        const transcript = left.getByRole("region", { name: "Messages" });
        await expectVisibleFocus(transcript);
        await expect(transcript).toContainText("Start a conversation");
      }
    });
  }
  test(`an immediately accepted form card hands focus to the composer: ${skin}`, async ({
    page,
  }) => {
    const left = await open(page, "card-focus", skin);
    await left
      .getByRole("textbox", { name: "Name", exact: true })
      .fill("A note");
    const submit = left.getByRole("button", { name: "Submit", exact: true });
    await submit.focus();
    await page.keyboard.press("Enter");
    await expect(submit).toBeDisabled();
    await expect(
      left.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeFocused();
  });
  for (const composer of ["absent", "disabled", "hidden"]) {
    test(`an accepted form card falls back past a ${composer} composer: ${skin}`, async ({
      page,
    }) => {
      const left = await open(page, "card-focus", skin, composer);
      await left
        .getByRole("textbox", { name: "Name", exact: true })
        .fill("A note");
      const submit = left.getByRole("button", { name: "Submit", exact: true });
      await submit.focus();
      await page.keyboard.press("Enter");
      await expect(submit).toBeDisabled();
      await expectVisibleFocus(left.getByRole("region", { name: "Messages" }));
    });
  }
  for (const control of ["editor", "Copy", "outline", "drawer"] as const) {
    test(`host navigation hands on removed ${control} focus: ${skin}`, async ({
      page,
    }) => {
      const left = await open(
        page,
        control === "drawer" ? "drawer" : "navigation",
        skin,
      );
      if (control === "editor") {
        await left
          .locator('[data-message-id="user"]')
          .getByRole("button", { name: "Edit", exact: true })
          .click();
        await left.getByRole("textbox", { name: "Edit message" }).focus();
      } else if (control === "outline") {
        await left.getByRole("button", { name: "Message outline" }).click();
        await left.getByRole("searchbox", { name: "Filter messages" }).focus();
      } else if (control === "drawer") {
        await left
          .getByRole("button", { name: "Conversations", exact: true })
          .click();
        await left
          .getByRole("dialog")
          .getByRole("button", { name: "Earlier second", exact: true })
          .focus();
      } else
        await left
          .locator('[data-message-id="user"]')
          .getByRole("button", { name: "Copy", exact: true })
          .focus();
      await page.evaluate(() => window.replacementFixture.switchConversation());
      await expect(
        left.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeFocused();
    });
  }
  test(`an old conversation choice cannot reclaim focus after client return: ${skin}`, async ({
    page,
  }) => {
    const left = await open(page, "stale-navigation", skin);
    const choice = left.getByRole("button", {
      name: "Earlier second",
      exact: true,
    });
    await choice.focus();
    await page.keyboard.press("Enter");
    await page.evaluate(() => window.replacementFixture.swap("loaded"));
    await page.evaluate(() => window.replacementFixture.restore());
    const transcript = left.locator(".wp-transcript");
    await transcript.focus();
    await page.evaluate(() => window.replacementFixture.releaseNavigation());
    await expect(
      left.getByText("Earlier message", { exact: true }),
    ).toBeVisible();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    await expect(transcript).toBeFocused();
  });
}

for (const navigation of ["another conversation", "reselection"] as const) {
  test(`Stop keeps composer focus through ${navigation} with the same client`, async ({
    page,
  }) => {
    const left = await open(page, "reply-focus");
    await left
      .getByRole("textbox", { name: "Message", exact: true })
      .fill("Hello");
    await left.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      left.getByRole("textbox", { name: "Message", exact: true }),
    ).toHaveValue("");
    await page.evaluate(() => window.replacementFixture.startReply());
    await left.getByRole("button", { name: "Stop", exact: true }).click();
    const recovery = left.getByRole("textbox", {
      name: "Message",
      exact: true,
    });
    await expect(recovery).toBeFocused();
    const anchor = await recovery.elementHandle();
    await page.evaluate(
      (navigation) =>
        navigation === "reselection"
          ? window.replacementFixture.revisit()
          : window.replacementFixture.switchConversation(),
      navigation,
    );
    await expect(recovery).toBeFocused();
    expect(await anchor!.evaluate((element) => element.isConnected)).toBe(true);
  });
}
async function expectVisibleFocus(target: Locator): Promise<void> {
  await expect(target).toBeFocused();
  await expect(target).toBeVisible();
  await expect(target).toContainText(/\S/);
  const size = await target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { width: box.width, height: box.height };
  });
  expect(size.width).toBeGreaterThan(0);
  expect(size.height).toBeGreaterThan(0);
}
async function open(
  page: Page,
  kind = "",
  skin = "neutral",
  composer = "usable",
  send = "Enter",
) {
  const params = new URLSearchParams({ kind, skin, composer });
  if (send === "Mod+Enter") params.set("modSend", "");
  await page.goto(path + "?" + params);
  const left = page.getByTestId("left");
  await expect(
    kind === "drawer"
      ? left.getByRole("button", { name: "Conversations", exact: true })
      : left.getByRole("combobox"),
  ).toBeVisible();
  return left;
}
async function swap(page: Page, state: "loaded" | "loading" | "failed") {
  return page.evaluate((state) => {
    window.replacementFixture.swap(state);
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement)
      active = active.shadowRoot.activeElement;
    return active?.tagName;
  }, state);
}
for (const state of ["loaded", "loading", "failed"] as const) {
  test(`a replacement sends removed editor focus to the composer while ${state}`, async ({
    page,
  }) => {
    const left = await open(page);
    await left
      .locator('[data-message-id="user"]')
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await left
      .getByRole("textbox", { name: "Edit message" })
      .fill("Discarded note");
    expect(await swap(page, state)).toBe("TEXTAREA");
    await expect(
      left.getByRole("textbox", { name: "Edit message" }),
    ).toHaveCount(0);
    await expect(left).not.toContainText("Discarded note");
    await expect(
      left.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeFocused();
    await page.evaluate(() => window.replacementFixture.release());
    if (state === "failed") await expectVisibleFocus(left.getByRole("alert"));
    else
      await expect(
        left.getByRole("textbox", { name: "Message", exact: true }),
      ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("outside")).not.toBeFocused();
    expect(
      await left.evaluate((element) =>
        element.contains(element.ownerDocument.activeElement),
      ),
    ).toBe(true);
  });
  test(`a replacement filter starts empty and keeps the keyboard place while ${state}`, async ({
    page,
  }) => {
    const left = await open(page);
    const filter = left.getByRole("combobox");
    await filter.selectOption("Earlier");
    await filter.focus();
    const focused = await page.evaluate((state) => {
      window.replacementFixture.swap(state);
      return document.activeElement?.tagName;
    }, state);
    expect(focused).toBe("SELECT");
    await expect(left.getByRole("combobox")).toHaveValue("");
    await expect(left.getByRole("combobox")).not.toContainText("Earlier topic");
    await page.keyboard.press("Tab");
    await expect(
      left.getByRole("button", { name: "Current first", exact: true }),
    ).toBeFocused();
    await page.evaluate(() => window.replacementFixture.release());
    await expect(
      left.getByRole("button", { name: "Current first", exact: true }),
    ).toBeFocused();
  });
}
for (const kind of ["shadow", "nested", "dual"] as const) {
  test(`replacement focus stays inside its own ${kind} chat`, async ({
    page,
  }) => {
    const left = await open(page, kind);
    await left
      .locator('[data-message-id="user"]')
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await left
      .getByRole("textbox", { name: "Edit message" })
      .fill("Discarded note");
    expect(await swap(page, "loaded")).toBe("TEXTAREA");
    await expect(
      left.getByRole("textbox", { name: "Message", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(left.getByTestId("after-list")).toBeFocused();
  });
}
for (const target of ["outside", "composer", "other chat"] as const) {
  test(`client replacement preserves focus on ${target}`, async ({ page }) => {
    const left = await open(page, "dual");
    const field =
      target === "outside"
        ? page.getByTestId("outside")
        : target === "composer"
          ? left.getByRole("textbox", { name: "Message", exact: true })
          : page
              .getByTestId("right")
              .getByRole("textbox", { name: "Message", exact: true });
    await field.focus();
    await page.evaluate(() => window.replacementFixture.swap("loaded"));
    await expect(field).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("body")).not.toBeFocused();
  });
}
for (const control of ["Name", "reference", "Attach files"] as const) {
  test(`replacement hands on removed ${control} focus without restoring old material`, async ({
    page,
  }) => {
    const left = await open(page);
    const item =
      control === "Name"
        ? left.getByRole("textbox", { name: "Name", exact: true })
        : control === "reference"
          ? left.getByRole("link", { name: "reference", exact: true })
          : left.getByRole("button", { name: "Attach files", exact: true });
    await expect(item).toBeVisible();
    await item.focus();
    expect(await swap(page, "loaded")).toBe("TEXTAREA");
    await page.keyboard.press("Tab");
    await expect(left.getByTestId("after-list")).toBeFocused();
  });
}
for (const state of ["loaded", "loading", "failed"] as const) {
  test(`a standalone source replacement has a focus destination while ${state}`, async ({
    page,
  }) => {
    const left = await open(page, "standalone");
    await left.getByRole("combobox").focus();
    const active = await page.evaluate((state) => {
      window.replacementFixture.source(state);
      return document.activeElement?.tagName;
    }, state);
    expect(active).toBe("NAV");
    const next =
      state === "loaded"
        ? left.getByRole("combobox")
        : state === "failed"
          ? left.getByRole("button", { name: "Retry", exact: true })
          : page.getByTestId("after-list");
    await expect(next).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
    await page.evaluate(() => window.replacementFixture.release());
    await expect(next).toBeFocused();
  });
}
test("a retired drawer cannot restore focus to its previous opening after replacement", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto(path + "?kind=drawer");
  const left = page.getByTestId("left");
  await left
    .getByRole("button", { name: "Conversations", exact: true })
    .click();
  const dialog = left.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox").focus();
  expect(await swap(page, "loaded")).toBe("TEXTAREA");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(left.getByTestId("after-list")).toBeFocused();
});
test("a removed dialog and opener cannot reclaim replacement focus", async ({
  page,
}) => {
  const left = await open(page, "dialog");
  const opener = left.getByRole("button", {
    name: "Open details",
    exact: true,
  });
  const previous = await opener.elementHandle();
  await opener.click();
  await left
    .getByRole("button", { name: "Dialog action", exact: true })
    .focus();
  expect(await swap(page, "loaded")).toBe("TEXTAREA");
  expect(await previous!.evaluate((element) => element.isConnected)).toBe(
    false,
  );
  await expect(left.getByRole("dialog")).toHaveCount(0);
  await expect(
    left.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(left.getByTestId("after-list")).toBeFocused();
});
test("a removed portaled dialog hands focus back after its opener disappears", async ({
  page,
}) => {
  const left = await open(page, "portal");
  await left.getByRole("button", { name: "Open details", exact: true }).click();
  await page
    .getByRole("button", { name: "Dialog action", exact: true })
    .focus();
  expect(await swap(page, "loaded")).toBe("TEXTAREA");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    left.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(left.getByTestId("after-list")).toBeFocused();
});
test("focus moved outside an open editor stays where the host left it", async ({
  page,
}) => {
  const left = await open(page);
  await left
    .locator('[data-message-id="user"]')
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  const outside = page.getByTestId("outside");
  await outside.focus();
  await page.evaluate(() => window.replacementFixture.swap("loaded"));
  await expect(outside).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(left.getByRole("combobox")).toBeFocused();
});
test("a replacement without a composer uses the existing transcript destination", async ({
  page,
}) => {
  const left = await open(page, "no-composer");
  await left
    .locator('[data-message-id="user"]')
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  expect(await swap(page, "loaded")).toBe("DIV");
  await expect(
    left.getByRole("textbox", { name: "Message", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(
    left
      .locator('article[data-message-id="user"]')
      .getByRole("button", { name: "Copy", exact: true }),
  ).toBeFocused();
});
test("a replacement list keeps the nearest entry when its focused topic link disappears", async ({
  page,
}) => {
  const left = await open(page, "nearest");
  await left
    .getByRole("link", { name: "Back to form or record", exact: true })
    .focus();
  await page.evaluate(() => window.replacementFixture.swap("loaded"));
  await expect(
    left.getByRole("button", { name: "Current second", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("body")).not.toBeFocused();
});
test("a reordered replacement list keeps focus on the same conversation's control", async ({
  page,
}) => {
  const left = await open(page, "reordered");
  await left
    .getByRole("button", { name: "Earlier first", exact: true })
    .focus();
  await page.evaluate(() => window.replacementFixture.swap("loaded"));
  await expect(
    left.getByRole("button", { name: "Current first", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    left.getByRole("link", { name: "Back to form or record", exact: true }),
  ).toBeFocused();
});
test("an old edit completion cannot move focus from the replacement's form", async ({
  page,
}) => {
  const left = await open(page, "late");
  await left
    .locator('[data-message-id="user"]')
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await left
    .getByRole("textbox", { name: "Edit message" })
    .fill("Earlier edit");
  await left
    .locator('[data-message-id="user"]')
    .getByRole("button", { name: "Send", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.replacementFixture.editPending()))
    .toBe(true);
  await swap(page, "loaded");
  const field = left.getByRole("textbox", { name: "Name", exact: true });
  await field.focus();
  await page.evaluate(() => window.replacementFixture.finishEdit());
  await expect
    .poll(() => page.evaluate(() => window.replacementFixture.readCount()))
    .toBe(2);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Current");
});
test("a removed outline filter uses the composer handoff", async ({ page }) => {
  const left = await open(page);
  await left
    .getByRole("button", { name: "Message outline", exact: true })
    .click();
  await left
    .getByRole("searchbox", { name: "Filter messages", exact: true })
    .fill("Earlier");
  expect(await swap(page, "loaded")).toBe("TEXTAREA");
  await expect(
    left.getByRole("searchbox", { name: "Filter messages", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(left.getByTestId("after-list")).toBeFocused();
});
test("a latest control removed after the replacement commit hands focus to the composer", async ({
  page,
}) => {
  const left = await open(page, "backlog");
  await left.locator(".wp-transcript").hover();
  await page.mouse.wheel(0, -10000);
  const latest = left.getByRole("button", {
    name: "Back to latest",
    exact: true,
  });
  await expect(latest).toBeVisible();
  await latest.focus();
  await page.evaluate(() => window.replacementFixture.swap("loaded"));
  await expect(latest).toHaveCount(0);
  await expect(
    left.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(left.getByTestId("after-list")).toBeFocused();
});
test("a same-client host revisit retains edit text without moving focus", async ({
  page,
}) => {
  const left = await open(page);
  await left
    .locator('[data-message-id="user"]')
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await left
    .getByRole("textbox", { name: "Edit message" })
    .fill("Revisited note");
  await expect(
    left.getByRole("textbox", { name: "Edit message" }),
  ).toBeFocused();
  await page.evaluate(() => window.replacementFixture.revisit());
  await expect(left.getByRole("textbox", { name: "Edit message" })).toHaveValue(
    "Revisited note",
  );
  await expect(
    left.getByRole("textbox", { name: "Edit message" }),
  ).not.toBeFocused();
  await expect(page.locator("body")).toBeFocused();
});
test("filtering away a focused row leaves focus in the conversation list", async ({
  page,
}) => {
  const left = await open(page);
  const row = left.getByRole("button", { name: "Earlier second", exact: true });
  await row.focus();
  await left.getByRole("combobox").focus();
  await left.getByRole("combobox").selectOption("Earlier");
  await expect(row).toHaveCount(0);
  expect(
    await left
      .getByRole("navigation", { name: "Conversations", exact: true })
      .evaluate((nav) => nav.contains(document.activeElement)),
  ).toBe(true);
});
test("an ordinary editor close returns focus to Edit", async ({ page }) => {
  const left = await open(page);
  const row = left.locator('[data-message-id="user"]');
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await left
    .getByRole("textbox", { name: "Edit message" })
    .fill("Discarded note");
  await row.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    row.getByRole("button", { name: "Edit", exact: true }),
  ).toBeFocused();
});
for (const kind of ["dialog", "portal", "drawer"]) {
  test(`an ordinary ${kind} close preserves its established destination`, async ({
    page,
  }) => {
    const left = await open(page, kind);
    const opener = left.getByRole("button", {
      name: kind === "drawer" ? "Conversations" : "Open details",
      exact: true,
    });
    await opener.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      kind === "portal" ? page.locator("body") : opener,
    ).toBeFocused();
  });
}
test("a plan replacement skips a zero-height transcript", async ({ page }) => {
  const left = await open(page, "confirmation");
  const messages = left.getByRole("region", { name: "Messages", exact: true });
  await messages.evaluate((element) => {
    element.style.cssText =
      "height: 0 !important; min-height: 0; max-height: 0; padding: 0; border: 0; overflow: hidden";
  });
  const apply = left.getByRole("button", {
    name: "Apply updates",
    exact: true,
  });
  await apply.focus();
  await expect(apply).toBeFocused();
  expect(
    await messages.evaluate(
      (element) => element.getBoundingClientRect().height,
    ),
  ).toBe(0);
  await page.evaluate(() => window.replacementFixture.replacePlan());
  await expect(
    left.getByRole("button", { name: "Apply replacement" }),
  ).toBeEnabled();
  await expect(page.locator("body")).toBeFocused();
});

for (const send of ["Enter", "Mod+Enter"]) {
  for (const held of [false, true]) {
    test(`${held ? "held" : "repeated"} Enter across a plan replacement preserves the draft with ${send} to send`, async ({
      page,
    }) => {
      const left = await open(page, "confirmation", "neutral", "usable", send);
      const input = left.getByRole("textbox", { name: "Message", exact: true });
      const draft = "Keep my draft";
      await input.fill(draft);
      const state = () =>
        page.evaluate(() => window.replacementFixture.planKeys());
      const accepted = { draft, intents: ["open-record"] };
      await left
        .getByRole("button", { name: "Apply updates", exact: true })
        .focus();
      await page.keyboard.down("Enter");
      if (!held) await page.keyboard.up("Enter");
      await expect.poll(state).toEqual(accepted);
      await page.evaluate(() => window.replacementFixture.replacePlan());
      await expect(
        left.getByRole("button", { name: "Apply replacement" }),
      ).toBeEnabled();
      await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await expect(
        left.getByRole("region", { name: "Messages", exact: true }),
      ).toBeFocused();
      await expect(input).toHaveValue(draft);
      expect(await state()).toEqual(accepted);
    });
  }
}

test("ordinary confirmation removal keeps its heading handoff", async ({
  page,
}) => {
  const left = await open(page, "confirmation");
  const apply = left.getByRole("button", {
    name: "Apply updates",
    exact: true,
  });
  await expect(apply).toBeVisible();
  await apply.focus();
  await page.evaluate(() => window.replacementFixture.removeConfirmation());
  await expect(apply).toHaveCount(0);
  await expect(left.locator("[data-confirmation] h3")).toBeFocused();
});
test("a removal handoff ends when focus moves outside without another render", async ({
  page,
}) => {
  await open(page, "waiting");
  await page
    .getByRole("button", { name: "Temporary control", exact: true })
    .focus();
  await page.evaluate(() => window.replacementFixture.handoff("removed"));
  expect(await page.evaluate(() => window.replacementFixture.pending())).toBe(
    1,
  );
  const outside = page.getByTestId("outside");
  await outside.focus();
  expect(await page.evaluate(() => window.replacementFixture.pending())).toBe(
    0,
  );
  await page.evaluate(() => window.replacementFixture.handoff("target"));
  await expect(outside).toBeFocused();
});
test("a waiting removal handoff ends when its region unmounts", async ({
  page,
}) => {
  await open(page, "waiting");
  await page
    .getByRole("button", { name: "Temporary control", exact: true })
    .focus();
  await page.evaluate(() => window.replacementFixture.handoff("removed"));
  expect(await page.evaluate(() => window.replacementFixture.pending())).toBe(
    1,
  );
  await page.evaluate(() => window.replacementFixture.handoff("unmounted"));
  expect(await page.evaluate(() => window.replacementFixture.pending())).toBe(
    0,
  );
});
test("ordinary conversation selection keeps its established composer handoff", async ({
  page,
}) => {
  const left = await open(page);
  await left
    .getByRole("button", { name: "Earlier second", exact: true })
    .click();
  await expect(
    left.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeFocused();
});

const controlWalkGroups = 4;
for (const surface of ["messages", "plan"] as const)
  for (const transition of ["reselection", "atomic", "client"] as const)
    for (let group = 0; group < controlWalkGroups; group++)
      test(`every surviving ${surface} control keeps its keyboard place through ${transition} (group ${group + 1} of ${controlWalkGroups})`, async ({
        page,
      }) => {
        const load = async () => {
          await page.goto(path + "?kind=visit-walk&surface=" + surface);
          const left = page.getByTestId("left");
          await expect(
            left.getByRole("button", { name: "Previous version" }),
          ).toBeVisible();
          await expect(
            left.getByRole("button", { name: "Retry", exact: true }),
          ).toBeVisible();
          if (surface === "plan")
            await expect(left.locator("[data-plan] h3").first()).toBeVisible();
          await expect(
            left.getByRole("textbox", { name: "Message", exact: true }),
          ).toBeVisible();
          await expect(
            left.getByRole("link", { name: "reference", exact: true }),
          ).toBeVisible();
          await expect(
            left.getByRole("button", { name: "Submit", exact: true }),
          ).toBeVisible();
          await expect(
            left.getByRole("button", { name: "Attach files", exact: true }),
          ).toBeVisible();
          return left
            .locator(
              "button, input, textarea, select, a[href], summary, [tabindex]",
            )
            .filter({ visible: true });
        };
        const controls = await load();
        const count = await controls.count();
        expect(count).toBeGreaterThan(10);
        const results = [];
        for (let index = group; index < count; index += controlWalkGroups) {
          const current = index === group ? controls : await load();
          await expect(current).toHaveCount(count);
          const control = current.nth(index);
          if (
            !(await control.evaluate(
              (element) =>
                (element as HTMLElement).tabIndex >= 0 &&
                !element.matches(":disabled"),
            ))
          )
            continue;
          // A real library read clears message content before reading it again.
          const readContent = await control.evaluate((element) =>
            Boolean(
              element.closest(
                "article[data-message-id], nav[data-outline], [data-plan]",
              ),
            ),
          );
          const name = await control.evaluate(
            (element) =>
              element.getAttribute("aria-label") ??
              (element.textContent || element.tagName),
          );
          await control.focus();
          await expect(control, name).toBeFocused();
          const element = await control.elementHandle();
          await page.evaluate(async (transition) => {
            if (transition === "reselection")
              await window.replacementFixture.revisit();
            else if (transition === "atomic")
              window.replacementFixture.atomicVisit();
            else window.replacementFixture.swap("loaded");
          }, transition);
          const survived = await element!.evaluate(
            (element) => element.isConnected,
          );
          const sameFocus = await element!.evaluate(
            (element) => element.ownerDocument.activeElement === element,
          );
          const active = await page.evaluate(() => ({
            tag: document.activeElement?.tagName,
            name:
              document.activeElement?.getAttribute("aria-label") ??
              document.activeElement?.textContent,
          }));
          results.push({ name, readContent, survived, sameFocus, active });
          if (transition === "reselection" && readContent) {
            if (survived) expect.soft(sameFocus, name).toBe(true);
          } else if (transition === "client") {
            expect.soft(active.tag, name).not.toBe("BODY");
            if (survived) expect.soft(sameFocus, name).toBe(true);
          } else {
            expect.soft(survived, name).toBe(true);
            expect.soft(sameFocus, name).toBe(true);
          }
        }
        await test.info().attach("control-walk", {
          body: JSON.stringify(results),
          contentType: "application/json",
        });
      });

for (const skin of ["neutral", "antd"])
  for (const key of ["Enter", "Space"])
    for (const reduced of [false, true])
      test(`a card answer uses Tab then ${key}, reduced motion ${reduced}: ${skin}`, async ({
        page,
      }) => {
        await page.emulateMedia({
          reducedMotion: reduced ? "reduce" : "no-preference",
        });
        const left = await open(page, "card-focus", skin);
        const name = left.getByRole("textbox", { name: "Name", exact: true });
        await name.fill("Keyboard answer");
        await name.focus();
        await page.keyboard.press("Tab");
        const submit = left.getByRole("button", {
          name: "Submit",
          exact: true,
        });
        await expect(submit).toBeFocused();
        const stop = await observeMotion(left.locator(".waypoint"), {
          allowReplyFade: true,
        });
        let longest = 0;
        try {
          await page.keyboard.press(key);
          await expect
            .poll(() =>
              page.evaluate(() => window.replacementFixture.cardAnswers()),
            )
            .toBe(1);
          await expect(
            left.getByText("Answered", { exact: true }),
          ).toBeVisible();
          await expect(submit).toBeDisabled();
          await expect(
            left.getByRole("textbox", { name: "Message", exact: true }),
          ).toBeFocused();
        } finally {
          longest = await stop();
        }
        if (reduced) expect(longest).toBe(0);
      });

for (const skin of ["neutral", "antd"])
  for (const key of ["Enter", "Space"])
    test(`version endpoints remain in the Tab order and ignore ${key}: ${skin}`, async ({
      page,
    }) => {
      const left = await open(page, "version-endpoints", skin);
      const previous = left.getByRole("button", {
        name: "Previous version",
        exact: true,
      });
      const next = left.getByRole("button", {
        name: "Next version",
        exact: true,
      });
      await expect(left.getByText("2/3", { exact: true })).toBeVisible();
      await previous.click();
      await expect(left.getByText("1/3", { exact: true })).toBeVisible();
      await expect(previous).toHaveAttribute("aria-disabled", "true");
      await previous.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(previous).toBeFocused();
      await page.keyboard.press(key);
      expect(
        await page.evaluate(() =>
          window.replacementFixture.versionSelections(),
        ),
      ).toEqual([1]);
      await next.click();
      await expect(left.getByText("2/3", { exact: true })).toBeVisible();
      await next.click();
      await expect(left.getByText("3/3", { exact: true })).toBeVisible();
      await expect(next).toHaveAttribute("aria-disabled", "true");
      await next.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(next).toBeFocused();
      await page.keyboard.press(key);
      expect(
        await page.evaluate(() =>
          window.replacementFixture.versionSelections(),
        ),
      ).toEqual([1, 2, 3]);
      await expect(left.getByText("3/3", { exact: true })).toBeVisible();
    });
