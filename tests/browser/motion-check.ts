import type { Locator } from "@playwright/test";

export async function observeMotion(
  chat: Locator,
  options: { allowReplyFade?: boolean; ignoreOwn?: string } = {},
): Promise<() => Promise<number>> {
  const observation = await chat.evaluateHandle((root, options) => {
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
    let longest = 0;
    const fades = new WeakSet<Element>();
    const fade = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .find(
        (rule): rule is CSSKeyframesRule =>
          rule instanceof CSSKeyframesRule && rule.name === "wp-fade-in",
      );
    const opacityOnly =
      fade !== undefined &&
      [...fade.cssRules].every((frame) =>
        [...(frame as CSSKeyframeRule).style].every(
          (property) => property === "opacity",
        ),
      );
    const measure = (element: Element) => {
      for (const pseudo of [null, "::before", "::after"]) {
        if (
          pseudo === null &&
          options.ignoreOwn &&
          element.matches(options.ignoreOwn)
        )
          continue;
        const style = getComputedStyle(element, pseudo);
        const allowedFade =
          options.allowReplyFade &&
          opacityOnly &&
          pseudo === null &&
          element.matches(".wp-markdown[data-fade]") &&
          style.animationName === "wp-fade-in" &&
          style.animationIterationCount === "1" &&
          seconds(style.animationDuration) === 0.24 &&
          style.transform === "none";
        longest = Math.max(
          longest,
          seconds(style.transitionDuration),
          allowedFade ? 0 : seconds(style.animationDuration),
        );
      }
    };
    const measureTree = (element: Element) => {
      measure(element);
      element.querySelectorAll("*").forEach(measure);
    };
    const record = (records: MutationRecord[]) => {
      for (const record of records) {
        if (record.target instanceof Element) measureTree(record.target);
        for (const node of [...record.addedNodes, ...record.removedNodes])
          if (node instanceof Element) measureTree(node);
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    const started = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      if (
        options.allowReplyFade &&
        event instanceof AnimationEvent &&
        event.animationName === "wp-fade-in" &&
        event.pseudoElement === "" &&
        event.target.matches(".wp-markdown[data-fade]")
      ) {
        if (fades.has(event.target)) {
          longest = Math.max(
            longest,
            seconds(getComputedStyle(event.target).animationDuration),
          );
        }
        fades.add(event.target);
      }
      measureTree(event.target);
    };
    root.addEventListener("animationstart", started, true);
    root.addEventListener("transitionrun", started, true);
    let frame = 0;
    const sample = () => {
      measureTree(root);
      frame = requestAnimationFrame(sample);
    };
    sample();
    return () => {
      record(observer.takeRecords());
      measureTree(root);
      observer.disconnect();
      cancelAnimationFrame(frame);
      root.removeEventListener("animationstart", started, true);
      root.removeEventListener("transitionrun", started, true);
      return longest;
    };
  }, options);
  return async () => {
    try {
      return await observation.evaluate(async (stop) => {
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        return stop();
      });
    } finally {
      await observation.dispose();
    }
  };
}
