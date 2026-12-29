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
