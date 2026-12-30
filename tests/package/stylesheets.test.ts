// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import pkg from "../../package.json";

it("shipped stylesheets parse with rules and without nested style rules", () => {
  const build = ts.createSourceFile(
    "build.mjs",
    readFileSync("scripts/build.mjs", "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const styles = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "copyFile"
    ) {
      const [source, target] = node.arguments;
      if (
        source &&
        target &&
        ts.isStringLiteral(source) &&
        ts.isStringLiteral(target) &&
        target.text.endsWith(".css")
      )
        styles.set(`./${target.text}`, source.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(build);
  expect(styles.size).toBeGreaterThan(0);
  for (const target of Object.values(pkg.exports)) {
    if (typeof target === "string" && target.endsWith(".css"))
      expect(styles.has(target), target).toBe(true);
  }
  const flat = (rules: CSSRuleList, insideStyle = false): void => {
    for (const rule of Array.from(rules)) {
      expect(insideStyle, rule.cssText).toBe(false);
      if ("cssRules" in rule)
        flat(rule.cssRules as CSSRuleList, rule.type === CSSRule.STYLE_RULE);
    }
  };
  for (const source of styles.values()) {
    const style = document.createElement("style");
    try {
      style.textContent = readFileSync(source, "utf8");
      document.head.append(style);
      expect(style.sheet, source).not.toBeNull();
      expect(style.sheet!.cssRules.length, source).toBeGreaterThan(0);
      flat(style.sheet!.cssRules);
    } finally {
      style.remove();
    }
  }
});

function rules(file: string): CSSRule[] {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(readFileSync(file, "utf8"));
  return Array.from(sheet.cssRules);
}

// antd forwards attributes to inputs, not to their frames. Stop at the
// picker suffix (custom feedback) and drawer body (host children and portals).
const frames = [
  ".wp-antd-checkbox",
  ":is(.wp-antd-checkbox, .wp-antd-date-popup) *",
  ".wp-antd-picker",
  ":is(.wp-antd-picker, .wp-antd-drawer) > *",
  ".wp-antd-picker > * > span",
  ".wp-antd-date-popup",
  ".wp-antd-drawer",
  ".wp-antd-dialog",
  ".wp-antd-dialog > :first-child",
  '.wp-antd-dialog > [class*="-drawer-header"]:first-child + *',
  ':is(.wp-antd-dialog, .wp-antd-dialog > [class$="-drawer-wrapper-body"]) > [class*="-drawer-header"]:first-child *',
  '.wp-antd-dialog > [class$="-drawer-wrapper-body"] > :nth-child(-n + 2)',
  // The click effect is mounted in an imperative holder inside the button.
  'button.wp-antd-button[data-wp-owned] > div[style*="position: absolute"] > div:is([class$="-wave"], [class*="-wave "])',
];
function owned(selector: string): string {
  // The inline drawer and dialog cannot forward a marker on every peer.
  if (selector === ".waypoint .ant-drawer-inline")
    return ".waypoint .wp-antd-drawer";
  if (selector === ".waypoint .ant-drawer-content:focus-visible")
    return ".waypoint .wp-antd-dialog:focus-visible";
  if (selector === ".waypoint .ant-checkbox-wrapper")
    return selector + ":where(.wp-antd-checkbox)";
  if (selector === ".waypoint .ant-picker")
    return selector + ":where(.wp-antd-picker)";
  const subjects = ["[data-wp-owned]"];
  if (selector === ".waypoint *" || selector.startsWith(".waypoint ::"))
    subjects.push(...frames);
  // The stock calendar builds its own buttons, links and table cells.
  else if (
    /^\.waypoint (button|\.ant-btn|a$|li > a$|table t[hd]$|:focus-visible$)/.test(
      selector,
    )
  ) {
    subjects.push(".wp-antd-date-popup *");
    if (selector === ".waypoint :focus-visible")
      subjects.push(".wp-antd-dialog");
  }
  return selector.replace(/(?=::|$)/, `:where(${subjects.join(", ")})`);
}

it("ownership preserves the ordered selectors, conditions and declarations of the pinned sheet", () => {
  const expected = rules("tests/browser/natural-controls-baseline.css");
  const mark = (rule: CSSRule): void => {
    if (rule instanceof CSSStyleRule) {
      // Every subsequent top-level selector in the pinned lists starts with .waypoint.
      rule.selectorText = rule.selectorText
        .split(/, (?=\.waypoint\b)/)
        .map(owned)
        .join(", ");
    } else if ("cssRules" in rule)
      Array.from((rule as CSSGroupingRule).cssRules).forEach(mark);
  };
  expected.forEach(mark);
  const actual = rules("src/react/styles.css");
  expect(actual).toHaveLength(expected.length);
  expected.forEach((rule, index) =>
    expect(actual[index]!.cssText).toBe(rule.cssText),
  );
});
