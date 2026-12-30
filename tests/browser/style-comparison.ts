import { readFileSync } from "node:fs";
import type { Locator } from "@playwright/test";

export const reference = readFileSync(
  new URL("./natural-controls-baseline.css", import.meta.url),
  "utf8",
);

export async function compareStyles(
  target: Locator,
  properties: readonly string[],
  baseline = reference,
) {
  // Freeze interpolation without erasing the duration being measured.
  await target.page().addStyleTag({
    content: "*, *::before, *::after { transition-property: none !important; }",
  });
  return target.evaluate(
    (node, { reference, properties }) => {
      const read = () => {
        const style = getComputedStyle(node);
        return Object.fromEntries(
          properties.map((name) => [name, style.getPropertyValue(name)]),
        );
      };
      const sheet = document.querySelector<HTMLStyleElement>(
        'style[data-vite-dev-id$="/src/react/styles.css"]',
      )!;
      const current = sheet.textContent;
      const actual = read();
      try {
        sheet.textContent = reference;
        return { actual, baseline: read() };
      } finally {
        sheet.textContent = current;
      }
    },
    { reference: baseline, properties },
  );
}
