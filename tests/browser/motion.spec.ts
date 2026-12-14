// Reduced motion (Table M) in a real browser: nothing inside the chat
// animates, antd's click wave included, except a reply being written, which
// fades in once by opacity, whole and still; whether the preference was set
// before mount or turned on while mounted; scrolls the chat starts land at
// once even on a host page that asks for smooth scrolling.
import { test, expect, type Page } from "@playwright/test";

// After a real press, the longest transition or animation of any element
// in the chat, including nodes added during the press.
const longestMotion = (page: Page) =>
  page.evaluate(async () => {
    const seconds = (value: string) =>
      Math.max(
        0,
        ...value.split(",").map((part) => {
          const text = part.trim();
          return text.endsWith("ms")
            ? parseFloat(text) / 1000
            : parseFloat(text) || 0;
        }),
      );
    const chat = document.querySelector(".waypoint")!;
    let longest = 0;
    const measure = (element: Element) => {
      const style = getComputedStyle(element);
      longest = Math.max(
        longest,
        seconds(style.transitionDuration),
        seconds(style.animationDuration),
      );
    };
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof Element) {
            measure(node);
            node.querySelectorAll("*").forEach(measure);
          }
    });
    observer.observe(chat, { childList: true, subtree: true });
    const button = [...chat.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === "Message outline",
    )!;
    const rect = button.getBoundingClientRect();
    const at = { clientX: rect.x + 5, clientY: rect.y + 5, bubbles: true };
    button.dispatchEvent(new PointerEvent("pointerdown", at));
    button.dispatchEvent(new MouseEvent("mousedown", at));
    button.dispatchEvent(new PointerEvent("pointerup", at));
    button.dispatchEvent(new MouseEvent("mouseup", at));
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    observer.disconnect();
    chat.querySelectorAll("*").forEach(measure);
    return longest;
  });
for (const skin of ["neutral", "antd"])
  for (const when of ["before mount", "while mounted"])
    test(`reduced motion ${when}: nothing in the chat animates after a press: ${skin}`, async ({
      page,
    }) => {
      if (when === "before mount")
        await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`/tests/browser/transcript.html?skin=${skin}`, {
        waitUntil: "domcontentloaded",
      });
      await expect(
        page.getByRole("button", { name: "Message outline" }),
      ).toBeVisible();
      if (when === "while mounted")
        await page.emulateMedia({ reducedMotion: "reduce" });
      expect(await longestMotion(page)).toBe(0);
    });
test("checker: without the preference, antd's wave does animate", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/tests/browser/transcript.html?skin=antd", {
    waitUntil: "domcontentloaded",
  });
  await expect(
    page.getByRole("button", { name: "Message outline" }),
  ).toBeVisible();
  expect(await longestMotion(page)).toBeGreaterThan(0);
});
// A reply arriving under reduced motion. The page holds ten finished
// replies ("100" each, as prose) and the last one is being written, so a
// shown list of those ten plus one text adds a new reply being written, m11.
const ten = Array.from({ length: 10 }, () => "100");
const words = (count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => `word${from + i}`).join(" ");
const show = (page: Page, contents: string[]) =>
  page.evaluate(
    (next) =>
      (
        window as unknown as {
          fixture: { show(c: string[]): Promise<void> };
        }
      ).fixture.show(next),
    contents,
  );
const NEW = 'article[data-message-id="m11"] .wp-markdown';
// Records every text the new reply shows, and every start of its fade,
// from now on, whether or not the reply is there yet.
const watchReply = (page: Page) =>
  page.evaluate((selector) => {
    const seen = { texts: [] as string[], fades: 0 };
    const chat = document.querySelector<HTMLElement>(".waypoint")!;
    const record = () => {
      const text = chat.querySelector(selector)?.textContent;
      if (text !== undefined && text !== seen.texts.at(-1))
        seen.texts.push(text);
    };
    record();
    new MutationObserver(record).observe(chat, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    chat.addEventListener("animationstart", (event) => {
      if (
        event.animationName === "wp-fade-in" &&
        (event.target as Element).matches(selector)
      )
        seen.fades += 1;
    });
    Object.assign(window, { seen });
  }, NEW);
const seen = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { seen: { texts: string[]; fades: number } }).seen,
  );
// An animation starts, and says so, on a frame after the style that runs it
// applies; two frames later any start is recorded.
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
// The reply's own motion, and the longest motion of anything else in the
// chat, its ::before and ::after included.
const replyMotion = (page: Page) =>
  page.evaluate((selector) => {
    const seconds = (value: string) =>
      Math.max(0, ...value.split(",").map((part) => parseFloat(part) || 0));
    const chat = document.querySelector(".waypoint")!;
    const reply = chat.querySelector(selector)!;
    const own = getComputedStyle(reply);
    let still = true;
    for (let at: Element | null = reply; at && at !== chat.parentElement;) {
      const style = getComputedStyle(at);
      if (style.transform !== "none" || seconds(style.transitionDuration) > 0)
        still = false;
      at = at.parentElement;
    }
    let others = 0;
    for (const element of [chat, ...chat.querySelectorAll("*")])
      for (const pseudo of [null, "::before", "::after"]) {
        if (element === reply && pseudo === null) continue;
        const style = getComputedStyle(element, pseudo);
        others = Math.max(
          others,
          seconds(style.animationDuration),
          seconds(style.transitionDuration),
        );
      }
    const fade = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .find(
        (rule): rule is CSSKeyframesRule =>
          rule instanceof CSSKeyframesRule && rule.name === "wp-fade-in",
      )!;
    const fadeProperties = [
      ...new Set(
        [...fade.cssRules].flatMap((frame) => [
          ...(frame as CSSKeyframeRule).style,
        ]),
      ),
    ];
    return {
      fadeMark: reply.hasAttribute("data-fade"),
      name: own.animationName,
      duration: own.animationDuration,
      still,
      others,
      fadeProperties,
    };
  }, NEW);
// prose=1: without it the fixture draws each message as a sized box
// instead of markdown, so a reply has no .wp-markdown to look at.
const openReplies = async (page: Page, skin: string) => {
  await page.goto(
    `/tests/browser/transcript.html?skin=${skin}&prose=1&last=writing`,
    { waitUntil: "domcontentloaded" },
  );
  await expect(page.locator('article[data-message-id="m10"]')).toBeVisible();
};
for (const skin of ["neutral", "antd"]) {
  for (const when of ["before mount", "while mounted"])
    test(`reduced motion ${when}: a reply arriving fades in by opacity only, whole and still: ${skin}`, async ({
      page,
    }) => {
      if (when === "before mount")
        await page.emulateMedia({ reducedMotion: "reduce" });
      await openReplies(page, skin);
      if (when === "while mounted")
        await page.emulateMedia({ reducedMotion: "reduce" });
      await watchReply(page);
      const text = words(40);
      await show(page, [...ten, text]);
      await expect(page.locator(NEW)).toHaveText(text);
      expect((await seen(page)).texts).toEqual([text]);
      expect(await replyMotion(page)).toEqual({
        fadeMark: true,
        name: "wp-fade-in",
        duration: "0.24s",
        still: true,
        others: 0,
        fadeProperties: ["opacity"],
      });
    });
  test(`reduced motion turned on while a reply is being written: more text shows whole, with one fade: ${skin}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openReplies(page, skin);
    const first = words(40);
    await show(page, [...ten, first]);
    await expect(page.locator(NEW)).toHaveText(first);
    await watchReply(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // The preference is read when the reply renders: nothing changes until
    // the reply's next update.
    await settle(page);
    await expect(page.locator(NEW)).not.toHaveAttribute("data-fade");
    const second = `${first} ${words(40, 40)}`;
    await show(page, [...ten, second]);
    await expect(page.locator(NEW)).toHaveText(second);
    await expect(page.locator(NEW)).toHaveAttribute("data-fade", "");
    await expect.poll(async () => (await seen(page)).fades).toBe(1);
    expect((await seen(page)).texts).toEqual([first, second]);
    const third = `${second} ${words(40, 80)}`;
    await show(page, [...ten, third]);
    await expect(page.locator(NEW)).toHaveText(third);
    await settle(page);
    expect(await seen(page)).toEqual({
      texts: [first, second, third],
      fades: 1,
    });
  });
  test(`reduced motion: a reply that has finished has no fade: ${skin}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openReplies(page, skin);
    const text = words(40);
    await show(page, [...ten, text]);
    await expect(page.locator(NEW)).toHaveAttribute("data-fade", "");
    // A newer reply makes m11 an earlier, finished one.
    await show(page, [...ten, text, words(5, 40)]);
    await expect(
      page.locator('article[data-message-id="m12"] .wp-markdown'),
    ).toBeVisible();
    await expect(page.locator(NEW)).toHaveText(text);
    await expect(page.locator(NEW)).not.toHaveAttribute("data-fade");
    expect(
      await page
        .locator(NEW)
        .evaluate((element) => getComputedStyle(element).animationName),
    ).toBe("none");
  });
  test(`reduced motion: the writing dot does not pulse: ${skin}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openReplies(page, skin);
    await show(page, [...ten, words(5)]);
    const dot = page.locator('article[data-message-id="m11"] [data-writing]');
    await expect(dot).toBeVisible();
    expect(
      await dot.evaluate(
        (element) => getComputedStyle(element, "::before").animationDuration,
      ),
    ).toBe("0s");
  });
  test(`checker: without the preference an arriving reply has no fade mark: ${skin}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openReplies(page, skin);
    await watchReply(page);
    const text = words(40);
    await show(page, [...ten, text]);
    await expect(page.locator(NEW)).toHaveText(text);
    await expect(page.locator(NEW)).not.toHaveAttribute("data-fade");
    expect((await seen(page)).texts.length).toBeGreaterThan(1);
  });
}
test("a host asking for smooth scrolling: the chat's scrolls land at once", async ({
  page,
}) => {
  await page.goto("/tests/browser/transcript.html?skin=neutral", {
    waitUntil: "domcontentloaded",
  });
  await page.addStyleTag({
    content: "html, .wp-transcript { scroll-behavior: smooth !important; }",
  });
  await page.getByRole("button", { name: "Message outline" }).click();
  await expect(page.locator('[data-outline-link="m3"]')).toBeVisible();
  const offset = await page.evaluate(() => {
    document.querySelector<HTMLElement>('[data-outline-link="m3"]')!.click();
    const row = document.querySelector('article[data-message-id="m3"]')!;
    const box = row.closest(".wp-transcript")!;
    return Math.round(
      row.getBoundingClientRect().top - box.getBoundingClientRect().top,
    );
  });
  expect(offset).toBe(0);
});
