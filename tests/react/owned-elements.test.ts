import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const marker = "data-wp-owned";
const refusedMethods = new Set([
  "insertAdjacentHTML",
  "createElementNS",
  "createContextualFragment",
  "importNode",
  "setHTMLUnsafe",
]);
const refusedConstructors = new Set(["Image", "DOMParser"]);
const htmlProperties = new Set([
  "dangerouslySetInnerHTML",
  "innerHTML",
  "outerHTML",
]);
const staticRenderers = new Set(["message", "notification", "Modal"]);
const nonRendering = new Set(["ConfigProvider", "Form.Provider"]);
const domFactories: Record<string, readonly string[]> = {
  "src/react/navigation-position.ts": ["padding"],
  "src/testing/scope.ts": ["render"],
};
const root = join(__dirname, "../..");
function productionFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = join(directory, entry.name);
    return entry.isDirectory()
      ? productionFiles(filename)
      : /\.tsx?$/.test(filename)
        ? [filename]
        : [];
  });
}
function unmarkedElements(text: string, filename: string): string[] {
  const source = ts.createSourceFile(
    filename,
    text,
    ts.ScriptTarget.Latest,
    true,
    filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const bindings = new Map<string, (ts.Expression | undefined)[]>();
  function register(name: string, value?: ts.Expression): void {
    const previous = bindings.get(name);
    if (previous) previous.push(value);
    else bindings.set(name, [value]);
  }
  function uniqueValue(name: string): ts.Expression | undefined {
    const values = bindings.get(name);
    return values?.length === 1 ? values[0] : undefined;
  }
  const imports = new Map<string, { module: string; name: string }>();
  function index(node: ts.Node): void {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isIdentifier(node.name)
    )
      register(node.name.text, node.initializer);
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
      ts.isObjectBindingPattern(node.name)
    )
      for (const binding of node.name.elements)
        if (ts.isIdentifier(binding.name) && !binding.dotDotDotToken)
          register(
            binding.name.text,
            binding.initializer ??
              (node.initializer
                ? ts.factory.createPropertyAccessExpression(
                    node.initializer,
                    (binding.propertyName ?? binding.name).getText(source),
                  )
                : undefined),
          );
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const module = node.moduleSpecifier.text;
      const addImport = (local: string, name: string): void => {
        register(local);
        imports.set(local, { module, name });
      };
      if (node.importClause?.name)
        addImport(node.importClause.name.text, "default");
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named))
        for (const binding of named.elements)
          addImport(
            binding.name.text,
            (binding.propertyName ?? binding.name).text,
          );
      if (named && ts.isNamespaceImport(named)) addImport(named.name.text, "*");
    }
    if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.name
    )
      register(node.name.text);
    ts.forEachChild(node, index);
  }
  index(source);
  const unwrap = (node: ts.Expression): ts.Expression => {
    while (
      ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isSatisfiesExpression(node)
    )
      node = node.expression;
    return node;
  };
  function property(node: ts.Node): string | undefined {
    return ts.isIdentifier(node) || ts.isStringLiteral(node)
      ? node.text
      : undefined;
  }
  function present(node: ts.Expression): boolean {
    node = unwrap(node);
    return (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isNumericLiteral(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword
    );
  }
  function objectMarker(
    value: ts.Expression,
    inherited = false,
    seen = new Set<string>(),
  ): boolean {
    value = unwrap(value);
    if (ts.isIdentifier(value)) {
      if (seen.has(value.text)) return false;
      seen.add(value.text);
      const resolved = uniqueValue(value.text);
      return resolved ? objectMarker(resolved, inherited, seen) : false;
    }
    if (ts.isConditionalExpression(value))
      return (
        objectMarker(value.whenTrue, inherited, new Set(seen)) &&
        objectMarker(value.whenFalse, inherited, new Set(seen))
      );
    if (!ts.isObjectLiteralExpression(value)) return false;
    for (const entry of value.properties) {
      if (ts.isSpreadAssignment(entry))
        inherited = objectMarker(entry.expression, inherited, seen);
      else if (entry.name && property(entry.name) === marker)
        inherited =
          ts.isPropertyAssignment(entry) && present(entry.initializer);
    }
    return inherited;
  }
  function jsxMarker(
    node: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  ): boolean {
    let marked = false;
    for (const attr of node.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attr))
        marked = objectMarker(attr.expression, marked);
      else if (attr.name.getText(source) === marker)
        marked =
          !attr.initializer ||
          ts.isStringLiteral(attr.initializer) ||
          (ts.isJsxExpression(attr.initializer) &&
            !!attr.initializer.expression &&
            present(attr.initializer.expression));
    }
    return marked;
  }
  function native(value: ts.Expression, seen = new Set<string>()): boolean {
    value = unwrap(value);
    if (
      ts.isStringLiteral(value) ||
      ts.isNoSubstitutionTemplateLiteral(value) ||
      ts.isTemplateExpression(value)
    )
      return true;
    if (
      ts.isPropertyAccessExpression(value) &&
      ts.isIdentifier(value.expression)
    ) {
      const object = uniqueValue(value.expression.text);
      if (object && ts.isObjectLiteralExpression(unwrap(object))) return true;
    }
    if (ts.isConditionalExpression(value))
      return (
        native(value.whenTrue, new Set(seen)) ||
        native(value.whenFalse, new Set(seen))
      );
    if (
      ts.isBinaryExpression(value) &&
      [
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
      ].includes(value.operatorToken.kind)
    )
      return (
        (value.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken &&
          native(value.left, new Set(seen))) ||
        native(value.right, new Set(seen))
      );
    if (ts.isIdentifier(value) && !seen.has(value.text)) {
      seen.add(value.text);
      return (
        bindings
          .get(value.text)
          ?.some(
            (resolved) =>
              !!resolved &&
              (native(resolved, new Set(seen)) ||
                ts.isIdentifier(unwrap(resolved))),
          ) ?? false
      );
    }
    return false;
  }
  const method = (node: ts.Expression): string | undefined =>
    ts.isIdentifier(node)
      ? node.text
      : ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isElementAccessExpression(node) &&
            ts.isStringLiteral(node.argumentExpression)
          ? node.argumentExpression.text
          : undefined;
  function owner(node: ts.Node): string | undefined {
    let current: ts.Node | undefined = node.parent;
    while (current) {
      if (
        (ts.isFunctionDeclaration(current) ||
          ts.isMethodDeclaration(current)) &&
        current.name
      )
        return property(current.name);
      current = current.parent;
    }
    return undefined;
  }
  function hostFactory(node: ts.CallExpression): boolean {
    if (filename !== "src/testing/contracts.tsx") return false;
    let current: ts.Node | undefined = node.parent;
    while (current) {
      if (
        ts.isPropertyAssignment(current) &&
        ["composer", "messageActions", "extraPanels", "render"].includes(
          property(current.name) ?? "",
        )
      )
        return true;
      current = current.parent;
    }
    return false;
  }
  function antdName(
    expression: ts.Node,
    seen = new Set<string>(),
  ): string | undefined {
    if (ts.isIdentifier(expression)) {
      if (seen.has(expression.text)) return undefined;
      seen.add(expression.text);
      const imported = imports.get(expression.text);
      if (imported?.module.startsWith("antd")) return imported.name;
      const resolved = uniqueValue(expression.text);
      return resolved ? antdName(unwrap(resolved), seen) : undefined;
    }
    if (ts.isPropertyAccessExpression(expression)) {
      const parent = antdName(expression.expression, seen);
      return parent === "*"
        ? expression.name.text
        : parent
          ? `${parent}.${expression.name.text}`
          : undefined;
    }
    return undefined;
  }
  const missing: string[] = [];
  const report = (node: ts.Node, kind: string): void => {
    missing.push(
      `${filename}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} <${kind}>`,
    );
  };
  function ambiguousTag(tag: ts.Node): boolean {
    while (ts.isPropertyAccessExpression(tag)) tag = tag.expression;
    return ts.isIdentifier(tag) && (bindings.get(tag.text)?.length ?? 0) > 1;
  }
  function antdElement(tag: ts.Node): boolean {
    const component = antdName(tag);
    return component !== undefined && !nonRendering.has(component);
  }
  function visit(node: ts.Node): void {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      const marked = jsxMarker(node);
      const literalTag = ts.isIdentifier(tag) && /^[a-z]/.test(tag.text);
      const nativeTag =
        literalTag ||
        ((ts.isIdentifier(tag) || ts.isPropertyAccessExpression(tag)) &&
          native(tag));
      if (nativeTag || antdElement(tag)) {
        if (!marked || (!literalTag && ambiguousTag(tag)))
          report(node, tag.getText(source));
      } else if (
        marked ||
        node.attributes.properties.some(
          (attr) =>
            ts.isJsxAttribute(attr) && attr.name.getText(source) === marker,
        )
      )
        report(node, "ownership on a host component");
    }
    if (
      (ts.isJsxAttribute(node) &&
        htmlProperties.has(node.name.getText(source))) ||
      ((ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
        htmlProperties.has(property(node.name) ?? "")) ||
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        htmlProperties.has(method(node.left) ?? ""))
    )
      report(node, "unapproved HTML writer");
    // Aliases, reflection, insertRow, cloneNode and marker removal in refs require manual review.
    // So do host slots with a native fallback (slot ?? "button") and prop spreads after a marker spread.
    if (
      ts.isNewExpression(node) &&
      refusedConstructors.has(method(node.expression) ?? "")
    )
      report(node, "unapproved DOM constructor");
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = method(callee);
      const receiver =
        ts.isPropertyAccessExpression(callee) ||
        ts.isElementAccessExpression(callee)
          ? callee.expression
          : undefined;
      const receiverName = receiver?.getText(source);
      if (
        refusedMethods.has(name ?? "") ||
        ((name === "write" || name === "writeln") &&
          (receiverName === "document" || receiverName === "window.document"))
      )
        report(node, "unapproved DOM writer");
      if (receiver && staticRenderers.has(antdName(receiver) ?? ""))
        report(node, "unapproved static antd renderer");
      const imported = ts.isIdentifier(callee)
        ? imports.get(callee.text)
        : undefined;
      if (
        imported?.module === "react-markdown" &&
        !(
          filename === "src/react/markdown.tsx" &&
          owner(node) === "parse" &&
          node.arguments[0]
            ?.getText(source)
            .includes("rehypePlugins: [ownMarkdownElements]")
        )
      )
        report(node, "unapproved Markdown renderer");
      const factory = imported?.name ?? name;
      if (["jsx", "jsxs", "jsxDEV", "cloneElement"].includes(factory ?? ""))
        report(node, "unapproved element factory");
      if (factory === "createElement") {
        if (receiverName === "document") {
          if (!domFactories[filename]?.includes(owner(node) ?? ""))
            report(node, "unapproved Document factory");
        } else if (node.arguments[0]) {
          const tag = node.arguments[0];
          const props = node.arguments[1];
          const marked = props !== undefined && objectMarker(props);
          if ((native(tag) || antdElement(tag)) && !hostFactory(node)) {
            if (!marked || ambiguousTag(tag))
              report(node, "unmarked factory element");
          } else if (marked) report(node, "ownership on a host component");
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return missing;
}
it.each(
  productionFiles(join(root, "src")).map((filename) =>
    relative(root, filename).split(sep).join("/"),
  ),
)("checks ownership in %s", (filename) => {
  const text = readFileSync(join(root, filename), "utf8");
  expect(unmarkedElements(text, filename)).toEqual([]);
});
it.each([
  "<button />",
  "<button data-wp-owned={undefined} />",
  "<button data-wp-owned={null} />",
  '<button data-wp-owned="" {...props} />',
  'function First(){const Tag="button";return <Tag data-wp-owned=""/>;} function Second(){const Tag="div";return <Tag/>;}',
  'import {Button} from "antd"; function View(Button){return <Button data-wp-owned=""/>;}',
  'const Button=primitives.button; const node=<Button data-wp-owned=""/>;',
  'const Button=primitives.button; createElement(Button,{"data-wp-owned":""});',
  'const Tag="button"; const node=<Tag/>;',
  'const Tag=narrow?"section":"aside"; const node=<Tag/>;',
  'const Tag=as??"div"; const node=<Tag/>;',
  "const Tag=as; const node=<Tag/>;",
  'function View({as:Tag="div"}){return <Tag/>;}',
  "const Tag=`h${n}`; const node=<Tag/>;",
  'const tags={body:"p"}; const node=<tags.body/>;',
  'function First(){const props={"data-wp-owned":""};return <i {...props}/>;} function Second(props){return <div {...props}/>;}',
  'import {Button} from "antd"; const Alias=Button; const node=<Alias/>;',
  'import {Input} from "antd"; const {TextArea}=Input; const node=<TextArea/>;',
  'import * as antd from "antd"; const {Button:B}=antd; const node=<B/>;',
  'function a(){const owned={};return <button {...owned}/>;} function b(){const owned={"data-wp-owned":""};}',
  'import {Button} from "antd"; createElement(Button, {});',
  'createElement("p",{});',
  'import {createElement as h} from "react"; h("p",{});',
  'import {Button} from "antd"; const node=<Button/>;',
  "document.importNode(element,true);",
  "new Image();",
  "new window.Image();",
  "new DOMParser();",
  "element.setHTMLUnsafe(html);",
  "document.write(html);",
  "document.writeln(html);",
  'element.insertAdjacentHTML("beforeend",html);',
  'document.createElementNS("namespace","svg");',
  "range.createContextualFragment(html);",
  "const props={dangerouslySetInnerHTML};",
  "element.innerHTML=html;",
  "element.outerHTML=html;",
  'import {message} from "antd"; message.info("Text");',
  'import {notification as notices} from "antd"; notices.open({});',
  'import {Modal} from "antd"; Modal.confirm({});',
  'import ReactMarkdown from "react-markdown"; ReactMarkdown({children:"text"});',
  'import * as antd from "antd"; antd.message.info("Text");',
  'import {Input} from "antd"; const node=<Input.TextArea/>;',
])("rejects an unmarked element or unapproved renderer: %s", (text) => {
  expect(unmarkedElements(text, "fixture.tsx")).not.toEqual([]);
});
it.each([
  '<button {...props} data-wp-owned=""/>',
  'const PlanRegion=narrow?"section":"aside"; const node=<PlanRegion data-wp-owned=""/>;',
  'function A(label){return <label data-wp-owned=""/>;} function B(label){return <label data-wp-owned=""/>;}',
  'const owned={"data-wp-owned":""} as const; const node=<button {...owned}/>;',
  'const owned={"data-wp-owned":""}; createElement("p",owned);',
  'import {Form} from "antd"; const node=<Form.Provider/>;',
  'import {ConfigProvider} from "antd"; createElement(ConfigProvider,{});',
  "<button data-wp-owned={``}/>",
  '<button {...(ready ? {"data-wp-owned":""} : {"data-wp-owned":""})}/>;',
  'import {memo} from "react"; const View=memo(()=> <div data-wp-owned=""/>,compare); const node=<View/>;',
  'import {Profiler,createContext} from "react"; const Context=createContext(null); const node=<Profiler id="p" onRender={callback}><Context.Provider value={null}><p data-wp-owned=""/></Context.Provider></Profiler>;',
  'process.stdout.write("Text"); function write(){} write();',
])("accepts supported JSX, React wrappers and constant markers: %s", (text) => {
  expect(unmarkedElements(text, "fixture.tsx")).toEqual([]);
});
it("requires the Markdown ownership plugin at its production call site", () => {
  const text = readFileSync(join(root, "src/react/markdown.tsx"), "utf8");
  const changed = text.replace(
    "rehypePlugins: [ownMarkdownElements]",
    "rehypePlugins: []",
  );
  expect(changed).not.toBe(text);
  expect(unmarkedElements(changed, "src/react/markdown.tsx")).not.toEqual([]);
});
