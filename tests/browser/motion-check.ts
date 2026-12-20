import { expect, type Locator } from "@playwright/test";

export async function expectNoMotion(chat: Locator): Promise<void> {
  const moving = await chat.evaluate((root) =>
    [root, ...root.querySelectorAll("*")]
      .filter((element) => {
        const style = getComputedStyle(element);
        return [style.animationDuration, style.transitionDuration].some(
          (value) =>
            value.split(",").some((duration) => parseFloat(duration) > 0),
        );
      })
      .map((element) => element.tagName),
  );
  expect(moving).toEqual([]);
}
