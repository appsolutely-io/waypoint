import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, type Page, type Locator } from "@playwright/test";
import {
  hostResets as resets,
  resetFixtureDirectory as directory,
} from "./reset-fixtures";
const baselineFile = join(directory, "control-baseline.json");
const baselineRevision = "e0a375a5eab60e2504507ca4c25a9aff7de0d566";
const record = process.env.RECORD_HOST_CONTROL_BASELINE === "1";
const css = record
  ? execFileSync("git", ["show", `${baselineRevision}:src/react/styles.css`], {
      encoding: "utf8",
    })
  : readFileSync("src/react/styles.css", "utf8");
const kinds = [
  "neutral",
  "primary",
  "unavailable",
  "link",
  "input",
  "textarea",
  "select",
  "checkbox",
  "drawerClose",
] as const;
type Kind = (typeof kinds)[number];
interface Measurements {
  display: string;
  background: string;
  color: string;
  border: string;
  borderColor: string;
  padding: string;
  font: string;
  fontSize: string;
  radius: string;
  margin: string;
  lineHeight: string;
  cursor: string;
  minHeight: string;
  focus: { width: string; style: string; color: string; offset: string };
}
type Table = Record<string, Record<Kind, Measurements>>;
interface Baseline {
  revision: string;
  command: string;
  controls: readonly string[];
  rows: Table;
}
interface RecordedBaseline extends Omit<Baseline, "rows"> {
  measurements: Measurements[];
  rows: Record<string, Record<Kind, number>>;
}
function loadBaseline(): Baseline {
  const saved = JSON.parse(
    readFileSync(baselineFile, "utf8"),
  ) as RecordedBaseline;
  const rows: Table = {};
  for (const [key, row] of Object.entries(saved.rows)) {
    rows[key] = Object.fromEntries(
      Object.entries(row).map(([kind, index]) => {
        const value = saved.measurements[index];
        if (!value)
          throw new Error(
            `Missing recorded control measurement: ${key}/${kind}`,
          );
        return [kind, value];
      }),
    ) as Record<Kind, Measurements>;
  }
  return { ...saved, rows };
}
const baseline: Baseline = record
  ? {
      revision: baselineRevision,
      command:
        "RECORD_HOST_CONTROL_BASELINE=1 node node_modules/@playwright/test/cli.js test tests/browser/reset-controls.spec.ts --workers=1",
      controls: kinds,
      rows: {},
    }
  : loadBaseline();
function systemFontFamily(value: string): string {
  return value.replace(
    /(^|,\s*)(?:"system-ui"|BlinkMacSystemFont)(?=\s*(?:,|$))/g,
    "$1system-ui",
  );
}
test("system font aliases compare equally without masking other families", () => {
  expect(systemFontFamily('-apple-system, "system-ui", Arial')).toBe(
    systemFontFamily("-apple-system, BlinkMacSystemFont, Arial"),
  );
  expect(systemFontFamily('Arial, "system-ui"')).not.toBe(
    systemFontFamily("Roboto, BlinkMacSystemFont"),
  );
  expect(systemFontFamily('"system-ui-extra", Arial')).not.toBe(
    systemFontFamily("BlinkMacSystemFont, Arial"),
  );
});
function expectedValues(key: string): Record<Kind, Measurements> {
  const expected = Object.fromEntries(
    kinds.map((kind) => [kind, structuredClone(baseline.rows[key]![kind])]),
  ) as Record<Kind, Measurements>;
  if (key.startsWith("antd/")) {
    // Owned antd buttons use the package focus ring rather than the vendor ring.
    for (const kind of ["neutral", "unavailable", "drawerClose"] as const) {
      expect(expected[kind].focus).toEqual({
        width: "3px",
        style: "solid",
        color: "rgb(145, 202, 255)",
        offset: "1px",
      });
      expected[kind].focus = {
        width: "2px",
        style: "solid",
        color: "rgb(22, 119, 255)",
        offset: "2px",
      };
    }
    // Fine-pointer textareas retain antd's control minimum; coarse targets have their own check.
    expect(expected.textarea.minHeight).toBe("24px");
    expected.textarea.minHeight = "32px";
  }
  if (key === "neutral/unset") {
    // Inline boxes ignore target dimensions; owned buttons now retain a dimensioned box.
    for (const kind of ["neutral", "primary", "unavailable"] as const) {
      expect(expected[kind].display).toBe("inline");
      expected[kind].display = "inline-block";
    }
  }
  if (key === "neutral/appColors") {
    // Equal-specificity host paint wins as a pair when it loads last.
    for (const kind of [
      "neutral",
      "primary",
      "unavailable",
      "drawerClose",
    ] as const) {
      expect(expected[kind].background).toBe("rgb(242, 245, 249)");
      expect(expected[kind].color).toBe(
        kind === "unavailable" ? "rgb(82, 96, 113)" : "rgb(24, 33, 47)",
      );
      expected[kind].background = "rgb(10, 92, 54)";
      expected[kind].color = "rgb(255, 255, 255)";
    }
  }
  if (key === "antd/appColors") {
    // The native submit now ties the host rule, as the other native controls do.
    expect(expected.primary.background).toBe("rgb(245, 245, 245)");
    expect(expected.primary.color).toBe("rgba(0, 0, 0, 0.88)");
    expected.primary.background = "rgb(10, 92, 54)";
    expected.primary.color = "rgb(255, 255, 255)";
    // The guarded default button keeps its muted tone on the theme's paired surface.
    expect(expected.unavailable.background).toBe("rgb(10, 92, 54)");
    expected.unavailable.background =
      baseline.rows["antd/none"]!.unavailable.background;
  }
  if (key === "antd/unset") {
    expect(expected.primary.display).toBe("inline");
    expected.primary.display = "inline-block";
  }
  for (const kind of kinds)
    expected[kind].font = systemFontFamily(expected[kind].font);
  return expected;
}

async function open(page: Page, skin: string, reset: string): Promise<void> {
  await page.goto(
    `/tests/browser/host-styles.html?layout=panel&height=auto&width=768&controls=1&skin=${skin}`,
  );
  await expect(page.locator("#gallery-button")).toBeVisible();
  await page
    .locator("body")
    .evaluate((element) => element.classList.add("app"));
  await page
    .locator('style[data-vite-dev-id$="/src/react/styles.css"]')
    .evaluate((element: HTMLStyleElement) => {
      element.sheet!.disabled = true;
    });
  await page.addStyleTag({ content: css });
  if (reset) await page.addStyleTag({ content: reset });
  // Compare settled control states rather than intermediate transition frames.
  await page.addStyleTag({
    content:
      ".waypoint, .waypoint * { transition: none !important; animation: none !important; }",
  });
}
function control(page: Page, kind: Kind): Locator {
  const gallery = page.locator("#host [data-library-controls]");
  switch (kind) {
    case "neutral":
      return page.locator("#gallery-button");
    case "primary":
      return page.locator("#gallery-primary");
    case "unavailable":
      return page.locator("#gallery-unavailable");
    case "link":
      return page.locator("#gallery-link");
    case "input":
      return gallery.getByRole("textbox", {
        name: "Gallery input",
        exact: true,
      });
    case "textarea":
      return gallery.getByRole("textbox", {
        name: "Gallery text",
        exact: true,
      });
    case "select":
      return page.locator("#gallery-select");
    case "checkbox":
      return gallery.getByRole("checkbox", {
        name: "Gallery checkbox",
        exact: true,
      });
    case "drawerClose":
      return page
        .getByRole("dialog", { name: "Style drawer" })
        .getByRole("button", { name: "Close", exact: true });
  }
}
async function measure(page: Page, kind: Kind): Promise<Measurements> {
  const target = control(page, kind);
  await expect(target).toBeVisible();
  const style = await target.evaluate((element, checkbox) => {
    const value = getComputedStyle(
      checkbox ? element.closest("label")! : element,
    );
    return {
      display: value.display,
      background: value.backgroundColor,
      color: value.color,
      border: value.borderTopWidth,
      borderColor: value.borderTopColor,
      padding: value.padding,
      font: value.fontFamily,
      fontSize: value.fontSize,
      radius: value.borderRadius,
      margin: value.margin,
      lineHeight: value.lineHeight,
      cursor: value.cursor,
      minHeight: value.minHeight,
    };
  }, kind === "checkbox");
  await page.keyboard.press("Tab");
  await target.focus();
  await expect(target).toBeFocused();
  const focus = await target.evaluate((element) => {
    const value = getComputedStyle(element);
    return {
      width: value.outlineWidth,
      style: value.outlineStyle,
      color: value.outlineColor,
      offset: value.outlineOffset,
    };
  });
  return { ...style, focus };
}

test("a native primary under antd follows the host paint at the owned control weight", async ({
  page,
}) => {
  await open(page, "antd", resets.appColors);
  await page.mouse.move(0, 0);
  const target = control(page, "primary");
  const state = await target.evaluate((element) => ({
    disabled: element.matches(":disabled"),
    guarded: element.getAttribute("aria-disabled"),
    hovered: element.matches(":hover"),
  }));
  expect(state).toEqual({ disabled: false, guarded: null, hovered: false });
  const current = await measure(page, "primary");
  const old = await page.addStyleTag({
    content: readFileSync(
      new URL("./natural-controls-baseline.css", import.meta.url),
      "utf8",
    ),
  });
  const previous = await measure(page, "primary");
  expect(previous.background).toBe("rgb(245, 245, 245)");
  expect(previous.color).toBe("rgba(0, 0, 0, 0.88)");
  await old.evaluate((element) => {
    if (!(element instanceof Element)) throw new Error("no style element");
    element.remove();
  });
  expect(current.background).toBe("rgb(10, 92, 54)");
  expect(current.color).toBe("rgb(255, 255, 255)");
});

test.afterAll(() => {
  if (!record) return;
  const measurements: Measurements[] = [];
  const ids = new Map<string, number>();
  const rows = Object.fromEntries(
    Object.entries(baseline.rows).map(([key, row]) => [
      key,
      Object.fromEntries(
        Object.entries(row).map(([kind, value]) => {
          const encoded = JSON.stringify(value);
          let id = ids.get(encoded);
          if (id === undefined) {
            id = measurements.length;
            ids.set(encoded, id);
            measurements.push(value);
          }
          return [kind, id];
        }),
      ),
    ]),
  );
  writeFileSync(
    baselineFile,
    `${JSON.stringify({ ...baseline, measurements, rows }, null, 2)}\n`,
  );
});
test("complete reset source and license bytes remain pinned", () => {
  const sources = JSON.parse(
    readFileSync(join(directory, "sources.json"), "utf8"),
  ) as Record<
    string,
    { license: string; sha256: string; licenseSha256: string }
  >;
  for (const [file, entry] of Object.entries(sources)) {
    expect(
      createHash("sha256")
        .update(readFileSync(join(directory, file)))
        .digest("hex"),
      file,
    ).toBe(entry.sha256);
    expect(
      createHash("sha256")
        .update(readFileSync(join(directory, entry.license)))
        .digest("hex"),
      entry.license,
    ).toBe(entry.licenseSha256);
  }
  expect(resets.preflight3).toContain("[type='button']");
  expect(resets.reboot).toContain("button:not(:disabled)");
});
for (const skin of ["neutral", "antd"])
  for (const [name, reset] of Object.entries(resets)) {
    test(`${skin}: complete ${name} reset matches historical values and explicit improvements`, async ({
      page,
    }) => {
      await open(page, skin, reset);
      const key = `${skin}/${name}`;
      const actual = {} as Record<Kind, Measurements>;
      for (const kind of kinds) {
        if (kind === "drawerClose") {
          await page
            .getByRole("button", { name: "Open drawer", exact: true })
            .click();
          await expect(
            page.getByRole("dialog", { name: "Style drawer" }),
          ).toBeVisible();
        }
        actual[kind] = await measure(page, kind);
        if (!record) actual[kind].font = systemFontFamily(actual[kind].font);
      }
      if (record) baseline.rows[key] = actual;
      else {
        writeFileSync(
          test.info().outputPath("control-values.json"),
          JSON.stringify({ key, actual }),
        );
        expect(baseline.revision).toBe(baselineRevision);
        expect(baseline.controls).toEqual(kinds);
        expect(Object.keys(baseline.rows).sort()).toEqual(
          ["neutral", "antd"]
            .flatMap((variant) =>
              Object.keys(resets).map((resetName) => `${variant}/${resetName}`),
            )
            .sort(),
        );
        expect(Object.keys(baseline.rows[key]!).sort()).toEqual(
          [...kinds].sort(),
        );
        expect(actual).toEqual(expectedValues(key));
      }
    });
  }

test("the matrix catches paint, cursor, focus, font size, radius and margin regressions", async ({
  page,
}) => {
  test.skip(record, "Historical recording only captures baseline rows.");
  await open(page, "neutral", resets.preflight3);
  const before = await measure(page, "neutral");
  const unavailable = await measure(page, "unavailable");
  await page.addStyleTag({
    content:
      'button[data-wp-owned][type="button"] { background: transparent !important; cursor: pointer !important; outline: none !important; font-size: 37px !important; border-radius: 19px !important; margin: 13px !important; }',
  });
  const broken = await measure(page, "neutral");
  expect(broken.background).not.toBe(before.background);
  expect(broken.fontSize).toBe("37px");
  expect(broken.fontSize).not.toBe(before.fontSize);
  expect(broken.radius).toBe("19px");
  expect(broken.radius).not.toBe(before.radius);
  expect(broken.margin).toBe("13px");
  expect(broken.margin).not.toBe(before.margin);
  expect(broken.focus.style).toBe("none");
  expect(before.focus.style).toBe("solid");
  expect((await measure(page, "unavailable")).cursor).not.toBe(
    unavailable.cursor,
  );
});
