import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const marker = "data-wp-owned";
const reactFactories = new Set([
  "createElement",
  "cloneElement",
  "jsx",
  "jsxs",
  "jsxDEV",
]);
const reactWrappers = new Set(["memo", "forwardRef", "lazy"]);
const domFactoryBoundaries: Record<string, readonly string[]> = {
  "src/react/navigation-position.ts": ["padding"],
  "src/testing/scope.ts": ["render"],
};
const htmlWriterFiles = new Set<string>();
const htmlAssignments = new Set(["innerHTML", "outerHTML"]);
const htmlWriterProperties = new Set([
  "dangerouslySetInnerHTML",
  ...htmlAssignments,
]);
const refusedDomMethods = new Set([
  "insertAdjacentHTML",
  "createElementNS",
  "createContextualFragment",
  "importNode",
  "setHTMLUnsafe",
]);
const refusedDomConstructors = new Set(["Image", "DOMParser"]);
interface HostComponentBoundary {
  owner: string;
  name: string;
  initializer?: string;
  contract?: string;
  parameter?: string;
}
// Only bindings populated by host renderer or primitive contracts are opaque.
const componentBoundaries: Record<string, readonly HostComponentBoundary[]> = {
  "src/react/ui.tsx": [
    {
      owner: "ThemedProvider",
      name: "Wrapper",
      initializer: "props.wrapper",
      contract: "WaypointProviderProps",
    },
    {
      owner: "Markdown",
      name: "Renderer",
      initializer: "useProvider().renderers?.markdown",
      contract: "WaypointProviderProps",
    },
    {
      owner: "Widget",
      name: "Renderer",
      initializer: "registration.render",
      contract: "WidgetRegistration",
    },
  ],
  "src/react/ui-parts.tsx": [
    {
      owner: "Part",
      name: "Replacement",
      initializer: "provider?.parts?.[name]",
      contract: "WaypointProviderProps",
    },
  ],
  "src/react/form-extras.tsx": [
    {
      owner: "Suggestion",
      name: "B",
      initializer: "primitives.button",
      contract: "PrimitiveComponents",
    },
    {
      owner: "PopupExtras",
      name: "B",
      initializer: "primitives.button",
      contract: "PrimitiveComponents",
    },
    { owner: "Guarded", name: "B", parameter: "B" },
  ],
  "src/react/number-input.tsx": [
    { owner: "NumberInput", name: "Input", parameter: "as" },
  ],
  "src/react/chat-focus.tsx": [
    { owner: "ModalDrawer", name: "Drawer", parameter: "as" },
  ],
};

function sourcePath(filename: string): string {
  return relative(join(__dirname, "../.."), filename).split(sep).join("/");
}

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

function unmarkedElements(
  text: string,
  filename: string,
  checker?: ts.TypeChecker,
  parsed?: ts.SourceFile,
): string[] {
  const source =
    parsed ??
    ts.createSourceFile(
      filename,
      text,
      ts.ScriptTarget.Latest,
      true,
      filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
  const bindings = new Map<ts.Node, Map<string, ts.Node>>();
  const scope = (node: ts.Node): ts.Node => {
    let parent = node.parent;
    while (
      parent &&
      !ts.isBlock(parent) &&
      !ts.isSourceFile(parent) &&
      !ts.isFunctionLike(parent)
    )
      parent = parent.parent;
    return parent ?? source;
  };
  const index = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isBindingElement(node) ||
        ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node) ||
        ts.isImportClause(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      const owner = scope(node);
      const names = bindings.get(owner) ?? new Map<string, ts.Node>();
      names.set(node.name.text, node);
      bindings.set(owner, names);
    }
    ts.forEachChild(node, index);
  };
  index(source);
  const lookup = (node: ts.Identifier): ts.Node | undefined => {
    const symbol = checker?.getSymbolAtLocation(node);
    if (symbol?.declarations?.[0]) return symbol.declarations[0];
    let parent: ts.Node | undefined = node;
    while (parent) {
      const value = bindings.get(parent)?.get(node.text);
      if (value) return value;
      parent = parent.parent;
    }
    return undefined;
  };
  const declaration = (node: ts.Identifier): ts.Node | undefined => {
    const symbol = checker?.getSymbolAtLocation(node);
    if (!symbol) return lookup(node);
    const target =
      symbol.flags & ts.SymbolFlags.Alias
        ? checker!.getAliasedSymbol(symbol)
        : symbol;
    return target.valueDeclaration ?? target.declarations?.[0];
  };
  const importedFrom = (node: ts.Node | undefined): string | undefined => {
    let parent = node;
    while (parent && !ts.isImportDeclaration(parent)) parent = parent.parent;
    return parent && ts.isStringLiteral(parent.moduleSpecifier)
      ? parent.moduleSpecifier.text
      : undefined;
  };
  const importedName = (node: ts.Node | undefined): string | undefined =>
    node && ts.isImportSpecifier(node)
      ? (node.propertyName ?? node.name).text
      : undefined;
  const propertyName = (node: ts.PropertyName): string | undefined =>
    ts.isIdentifier(node) ||
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node)
      ? node.text
      : undefined;
  const presentValue = (node: ts.Node): boolean =>
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword;
  const objectMarker = (node: ts.Node, current = false): boolean => {
    if (!ts.isObjectLiteralExpression(node)) return false;
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property))
        current = objectMarker(property.expression, current);
      else if (property.name) {
        const name = propertyName(property.name);
        if (name === marker)
          current =
            ts.isPropertyAssignment(property) &&
            presentValue(property.initializer);
        else if (name === undefined) current = false;
      }
    }
    return current;
  };
  const jsxMarker = (node: ts.JsxOpeningLikeElement): boolean => {
    let present = false;
    for (const attribute of node.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attribute))
        present = objectMarker(attribute.expression, present);
      else if (attribute.name.getText(source) === marker) {
        const value = attribute.initializer;
        present =
          !value ||
          ts.isStringLiteral(value) ||
          (ts.isJsxExpression(value) &&
            !!value.expression &&
            presentValue(value.expression));
      }
    }
    return present;
  };
  const reactCall = (node: ts.CallExpression, name: string): boolean => {
    const callee = node.expression;
    if (ts.isIdentifier(callee))
      return callee.text === name && importedFrom(lookup(callee)) === "react";
    return (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === name &&
      ts.isIdentifier(callee.expression) &&
      importedFrom(lookup(callee.expression)) === "react"
    );
  };
  const wrapperFunction = (node: ts.CallExpression): boolean => {
    if (
      node.arguments.length !== 1 ||
      !(reactCall(node, "memo") || reactCall(node, "forwardRef"))
    )
      return false;
    const argument = node.arguments[0];
    if (!argument) return false;
    if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))
      return true;
    if (!ts.isIdentifier(argument)) return false;
    const binding = declaration(argument);
    if (!binding || binding.getSourceFile() !== source) return false;
    if (ts.isFunctionDeclaration(binding)) return !!binding.body;
    return (
      ts.isVariableDeclaration(binding) &&
      !!binding.initializer &&
      (ts.isArrowFunction(binding.initializer) ||
        ts.isFunctionExpression(binding.initializer))
    );
  };
  const primitiveBoundary = (node: ts.Node): boolean => {
    const binding = checker?.getSymbolAtLocation(node)?.declarations?.[0];
    return (
      !!binding &&
      ts.isPropertySignature(binding) &&
      ts.isInterfaceDeclaration(binding.parent) &&
      binding.parent.name.text === "PrimitiveComponents" &&
      sourcePath(binding.getSourceFile().fileName) === "src/react/ui.tsx"
    );
  };
  const componentBoundary = (node: ts.Node): boolean => {
    if (!ts.isIdentifier(node)) return false;
    const binding = lookup(node);
    if (!binding) return false;
    let owner = binding.parent;
    while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
    if (!owner || !ts.isFunctionDeclaration(owner)) return false;
    const ownerName = owner.name?.text;
    const boundary = componentBoundaries[filename]?.find(
      (entry) => entry.name === node.text && entry.owner === ownerName,
    );
    if (!boundary) return false;
    if (!checker) return false;
    if (ts.isVariableDeclaration(binding) && binding.initializer) {
      let initializer = binding.initializer;
      while (ts.isAsExpression(initializer))
        initializer = initializer.expression;
      if (initializer.getText(source) !== boundary.initializer) return false;
      const access = ts.isElementAccessExpression(initializer)
        ? initializer.expression
        : initializer;
      if (!ts.isPropertyAccessExpression(access)) return false;
      return !!checker
        .getSymbolAtLocation(access.name)
        ?.declarations?.some((property) => {
          if (!ts.isPropertySignature(property)) return false;
          let contract: ts.Node | undefined = property.parent;
          while (contract && !ts.isInterfaceDeclaration(contract))
            contract = contract.parent;
          return (
            !!contract &&
            contract.name.text === boundary.contract &&
            sourcePath(contract.getSourceFile().fileName) === "src/react/ui.tsx"
          );
        });
    }
    if (
      !ts.isBindingElement(binding) ||
      !ts.isIdentifier(binding.name) ||
      binding.initializer ||
      !ts.isObjectBindingPattern(binding.parent) ||
      !ts.isParameter(binding.parent.parent) ||
      propertyName(binding.propertyName ?? binding.name) !== boundary.parameter
    )
      return false;
    const parameter = binding.parent.parent;
    if (!parameter.type || !boundary.parameter) return false;
    return !!checker
      .getPropertyOfType(
        checker.getTypeAtLocation(parameter),
        boundary.parameter,
      )
      ?.declarations?.some((property) => {
        if (!ts.isPropertySignature(property) || !property.type) return false;
        let parent: ts.Node | undefined = property.parent;
        while (parent && !ts.isParameter(parent)) parent = parent.parent;
        return (
          parent === parameter &&
          ts.isTypeReferenceNode(property.type) &&
          ts.isIdentifier(property.type.typeName) &&
          importedFrom(lookup(property.type.typeName)) === "react" &&
          importedName(lookup(property.type.typeName)) === "ComponentType"
        );
      });
  };
  const browserFactory = (node: ts.CallExpression): boolean =>
    !!checker
      ?.getTypeAtLocation(node.expression)
      .getCallSignatures()
      .some((signature) => {
        const binding = signature.declaration;
        return (
          !!binding &&
          ts.isMethodSignature(binding) &&
          propertyName(binding.name) === "createElement" &&
          ts.isInterfaceDeclaration(binding.parent) &&
          binding.parent.name.text === "Document" &&
          binding.getSourceFile().fileName.endsWith("/lib.dom.d.ts")
        );
      });
  const allowedDomFactory = (node: ts.CallExpression): boolean => {
    if (
      !browserFactory(node) ||
      !ts.isPropertyAccessExpression(node.expression) ||
      node.expression.expression.getText(source) !== "document" ||
      node.arguments.length !== 1 ||
      !node.arguments[0] ||
      !ts.isStringLiteral(node.arguments[0]) ||
      node.arguments[0].text !== "div"
    )
      return false;
    let owner: ts.Node | undefined = node.parent;
    while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
    return (
      !!owner &&
      (ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner)) &&
      !!owner.name &&
      !!domFactoryBoundaries[filename]?.includes(propertyName(owner.name) ?? "")
    );
  };
  const knownComponent = (node: ts.Node): boolean => {
    if (componentBoundary(node) || primitiveBoundary(node)) return true;
    if (ts.isPropertyAccessExpression(node)) {
      if (!ts.isIdentifier(node.expression)) {
        return !!checker
          ?.getTypeAtLocation(node)
          .getCallSignatures()
          .some((signature) => {
            const binding = signature.declaration;
            return (
              !!binding &&
              (ts.isFunctionDeclaration(binding) ||
                ts.isArrowFunction(binding) ||
                ts.isFunctionExpression(binding)) &&
              sourcePath(binding.getSourceFile().fileName).startsWith("src/")
            );
          });
      }
      const binding = declaration(node.expression);
      if (
        node.name.text === "Provider" &&
        binding &&
        ts.isVariableDeclaration(binding) &&
        binding.initializer &&
        ts.isCallExpression(binding.initializer)
      )
        return reactCall(binding.initializer, "createContext");
    }
    if (
      checker
        ?.getTypeAtLocation(node)
        .getCallSignatures()
        .some((signature) => {
          const binding = signature.declaration;
          return (
            !!binding &&
            (ts.isFunctionDeclaration(binding) ||
              ts.isArrowFunction(binding) ||
              ts.isFunctionExpression(binding)) &&
            sourcePath(binding.getSourceFile().fileName).startsWith("src/")
          );
        })
    )
      return true;
    if (!ts.isIdentifier(node)) return false;
    const local = lookup(node);
    const module = importedFrom(local);
    if (module && !module.startsWith(".") && module !== "react") return false;
    if (module === "react")
      return new Set(["Fragment", "Suspense", "StrictMode"]).has(
        importedName(local) ?? "",
      );
    const binding = declaration(node);
    if (!binding) return false;
    if (ts.isFunctionDeclaration(binding) || ts.isClassDeclaration(binding))
      return true;
    if (!ts.isVariableDeclaration(binding) || !binding.initializer)
      return false;
    const value = ts.isNonNullExpression(binding.initializer)
      ? binding.initializer.expression
      : binding.initializer;
    if (primitiveBoundary(value)) return true;
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
      return true;
    return ts.isCallExpression(value) && wrapperFunction(value);
  };
  const nativeAlias = (node: ts.Node): boolean => {
    if (!ts.isIdentifier(node)) return false;
    const binding = declaration(node);
    if (!binding || !ts.isVariableDeclaration(binding) || !binding.initializer)
      return false;
    const value = binding.initializer;
    return (
      ts.isStringLiteral(value) ||
      (ts.isConditionalExpression(value) &&
        ts.isStringLiteral(value.whenTrue) &&
        ts.isStringLiteral(value.whenFalse))
    );
  };
  const tagKind = (
    node: ts.Node,
    jsx: boolean,
  ): "owned" | "component" | "unknown" => {
    if (
      jsx &&
      ((ts.isIdentifier(node) && /^[a-z]/.test(node.text)) ||
        ts.isJsxNamespacedName(node))
    )
      return "owned";
    if ((!jsx && ts.isStringLiteral(node)) || nativeAlias(node)) return "owned";
    const root = ts.isPropertyAccessExpression(node) ? node.expression : node;
    if (ts.isIdentifier(root)) {
      const binding = lookup(root);
      if (
        importedFrom(binding) === "antd" &&
        binding &&
        ts.isImportSpecifier(binding)
      )
        return importedName(binding) === "ConfigProvider" && root === node
          ? "component"
          : "owned";
    }
    return knownComponent(node) ? "component" : "unknown";
  };
  const hostContract = (node: ts.CallExpression): boolean => {
    if (
      filename !== "src/testing/contracts.tsx" ||
      !ts.isArrowFunction(node.parent) ||
      node.parent.body !== node ||
      !ts.isPropertyAssignment(node.parent.parent)
    )
      return false;
    const property = node.parent.parent;
    const name = propertyName(property.name);
    const object = property.parent;
    if (!ts.isObjectLiteralExpression(object)) return false;
    if (ts.isPropertyAssignment(object.parent))
      return (
        new Set(["slots", "parts"]).has(
          propertyName(object.parent.name) ?? "",
        ) &&
        new Set(["composer", "messageActions", "extraPanels"]).has(name ?? "")
      );
    return (
      name === "render" &&
      ts.isArrayLiteralExpression(object.parent) &&
      ts.isPropertyAssignment(object.parent.parent) &&
      propertyName(object.parent.parent.name) === "widgets"
    );
  };
  const missing: string[] = [];
  const report = (node: ts.Node, tag: string): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    missing.push(`${filename}:${line} <${tag}>`);
  };
  const visit = (node: ts.Node): void => {
    if (
      !htmlWriterFiles.has(filename) &&
      ((ts.isJsxAttribute(node) &&
        htmlWriterProperties.has(node.name.getText(source))) ||
        ((ts.isPropertyAssignment(node) ||
          ts.isShorthandPropertyAssignment(node)) &&
          htmlWriterProperties.has(propertyName(node.name) ?? "")) ||
        (ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          ((ts.isPropertyAccessExpression(node.left) &&
            htmlAssignments.has(node.left.name.text)) ||
            (ts.isElementAccessExpression(node.left) &&
              ts.isStringLiteral(node.left.argumentExpression) &&
              htmlAssignments.has(node.left.argumentExpression.text)))))
    )
      report(node, "unapproved HTML writer");
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const kind = tagKind(node.tagName, true);
      if (kind === "unknown" || (kind === "owned" && !jsxMarker(node)))
        report(node, node.tagName.getText(source));
    }
    if (
      ts.isIdentifier(node) &&
      reactFactories.has(importedName(lookup(node)) ?? node.text) &&
      !ts.isImportSpecifier(node.parent) &&
      !(
        ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
      ) &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node)
    )
      report(node, `unsupported factory reference ${node.text}`);
    if (
      ts.isPropertyAccessExpression(node) &&
      reactFactories.has(node.name.text) &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node)
    )
      report(node, `unsupported factory reference ${node.getText(source)}`);
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      importedFrom(lookup(node.expression)) === "react"
    )
      report(node, "unsupported computed React factory");
    // DOM aliases, bound/destructured methods, computed keys and reflection need separate review.
    // cloneNode, insertRow and removing the marker in a ref require manual review.
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "document" &&
      ts.isStringLiteral(node.argumentExpression) &&
      node.argumentExpression.text === "createElement"
    )
      report(node, "unsupported computed Document factory");
    if (ts.isNewExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : undefined;
      if (name && refusedDomConstructors.has(name))
        report(node, `unapproved DOM constructor ${callee.getText(source)}`);
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? (importedName(lookup(callee)) ?? callee.text)
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : undefined;
      if (
        (name && refusedDomMethods.has(name)) ||
        ((name === "write" || name === "writeln") &&
          ts.isPropertyAccessExpression(callee) &&
          ["document", "window.document"].includes(
            callee.expression.getText(source),
          ))
      )
        report(node, `unapproved DOM writer ${callee.getText(source)}`);
      if (name && reactWrappers.has(name) && !wrapperFunction(node))
        report(node, `unresolved wrapper ${callee.getText(source)}`);
      if (name && reactFactories.has(name) && !allowedDomFactory(node)) {
        const direct =
          (ts.isIdentifier(callee) && callee.text === "createElement") ||
          (ts.isPropertyAccessExpression(callee) &&
            callee.name.text === "createElement" &&
            ts.isIdentifier(callee.expression) &&
            importedFrom(lookup(callee.expression)) === "react");
        if (!direct || !node.arguments[0])
          report(node, `unsupported factory ${callee.getText(source)}`);
        else if (!hostContract(node)) {
          const kind = tagKind(node.arguments[0], false);
          if (
            kind === "unknown" ||
            (kind === "owned" &&
              (!node.arguments[1] || !objectMarker(node.arguments[1])))
          )
            report(node, node.arguments[0].getText(source));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return missing;
}

const root = join(__dirname, "../..");
const files = productionFiles(join(root, "src"));
const program = ts.createProgram(files, {
  jsx: ts.JsxEmit.ReactJSX,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  skipLibCheck: true,
  target: ts.ScriptTarget.ESNext,
});
const checker = program.getTypeChecker();
const productionMissing = files.flatMap((filename) =>
  unmarkedElements(
    readFileSync(filename, "utf8"),
    sourcePath(filename),
    checker,
    program.getSourceFile(filename),
  ),
);

it("marks intrinsic and adapted elements across production TypeScript recursively", () => {
  expect(productionMissing).toEqual([]);
});

it.each([
  "<button data-wp-owned={undefined} />",
  "<button data-wp-owned={null} />",
  '<button data-wp-owned="" {...props} />',
  '<button data-wp-owned="" {...{ [key]: undefined }} />',
  '<button {...{ "data-wp-owned": undefined }} />',
  'const Tag = "button"; const node = <Tag />;',
  'const UI = { Row: "div" }; const node = <UI.Row />;',
  'createElement("p", {});',
  'import * as React from "react"; React.createElement("p", {});',
  'import { Button } from "antd"; const node = <Button />;',
  'import { Input as Field } from "antd"; const node = <Field.TextArea />;',
  'import * as Antd from "antd"; const node = <Antd.Button />;',
  'import { createElement as h } from "react"; h("p", { "data-wp-owned": "", ...props });',
  '<button data-wp-owned="" data-wp-owned={undefined} />',
])("rejects an ineffective ownership boundary: %s", (text) => {
  expect(unmarkedElements(text, "fixture.tsx")).not.toEqual([]);
});

it.each([
  "const Tag = `div`; const node = <Tag />;",
  'const Tag = props.as ?? "div"; const node = <Tag />;',
  'const { as: Tag = "div" } = props; const node = <Tag />;',
  'import { cloneElement } from "react"; cloneElement(<p data-wp-owned="" />, { "data-wp-owned": undefined });',
  'import { jsx } from "react/jsx-runtime"; jsx("p", {});',
  'const make = createElement; make("p", {});',
  'import * as React from "react"; const make = React.createElement; make("p", {});',
  'import { createElement as h } from "react"; const make = h; make("p", {});',
  'import * as React from "react"; React["createElement"]("p", {});',
  'import * as React from "react"; const make = React["createElement"]; make("p", {});',
  'import * as UI from "antd"; const { Row } = UI; const node = <Row />;',
  'import Row from "antd/es/row"; const node = <Row />;',
  'const UI = { Row: "div" }; createElement(UI["Row"], {});',
  '<Unknown data-wp-owned="" />',
])("rejects an unsupported ownership construction: %s", (text) => {
  expect(unmarkedElements(text, "fixture.tsx")).not.toEqual([]);
});

it.each([
  '<button {...props} data-wp-owned="" />',
  '<button data-wp-owned="" {...{ disabled: true }} />',
  'const node = <p {...{ "data-wp-owned": "" }} />;',
  'function Tag() { return <button data-wp-owned="" />; } const node = <Tag />;',
  'import { Button } from "antd"; const node = <Button data-wp-owned="" />;',
  'createElement("p", { ...props, "data-wp-owned": "" });',
  'import { Button } from "antd"; const node = <Button {...props} data-wp-owned="" />;',
  'import { ConfigProvider } from "antd"; function Host() { return null; } const node = <ConfigProvider><Host /></ConfigProvider>;',
  "const Tag = () => null; const node = <Tag />;",
  'function Host() { return null; } const node = <Host><td data-wp-owned="">text</td></Host>',
  'process.stdout.write("text"); process.stderr.write("text");',
  "function write() {} write();",
])("accepts an effective marker or opaque host boundary: %s", (text) => {
  expect(unmarkedElements(text, "fixture.tsx")).toEqual([]);
});

it("rejects an unmarked native element even beside a marked sibling", () => {
  expect(
    unmarkedElements(
      '<><button data-wp-owned="" /><p>text</p></>',
      "fixture.tsx",
    ),
  ).toEqual(["fixture.tsx:1 <p>"]);
});

it.each([
  ["src/react/ui.tsx", "const Wrapper = `div`; const node = <Wrapper />;"],
  ["src/react/ui.tsx", "const Renderer = `div`; const node = <Renderer />;"],
  [
    "src/react/ui.tsx",
    "function ThemedProvider(props) { const Wrapper = props.wrapper; { const Wrapper = `div`; return <Wrapper />; } }",
  ],
  [
    "src/react/ui.tsx",
    "function Markdown(props) { const Renderer = `div`; return <Renderer />; }",
  ],
  [
    "src/react/ui-parts.tsx",
    "const Replacement = `div`; const node = <Replacement />;",
  ],
  ["src/react/form-extras.tsx", "const B = `div`; const node = <B />;"],
  [
    "src/react/number-input.tsx",
    "const Input = `div`; const node = <Input />;",
  ],
  [
    "src/react/chat-focus.tsx",
    "const Drawer = `div`; const node = <Drawer />;",
  ],
  [
    "src/react/number-input.tsx",
    'function NumberInput({ as: Input = "div" }) { return <Input />; }',
  ],
  [
    "src/react/form-extras.tsx",
    'function Guarded({ B = "div" }) { return <B />; }',
  ],
])("rejects a native shadow of a host boundary in %s: %s", (filename, text) => {
  expect(unmarkedElements(text, filename)).not.toEqual([]);
});

it("requires host input provenance beside an unrelated native shadow", () => {
  const text =
    "function ThemedProvider(props) { const Wrapper = props.wrapper; const host = <Wrapper />; { const Wrapper = `div`; const native = <Wrapper />; } return host; }";
  expect(unmarkedElements(text, "src/react/ui.tsx")).toEqual([
    "src/react/ui.tsx:1 <Wrapper>",
    "src/react/ui.tsx:1 <Wrapper>",
  ]);
});

it("keeps typed host inputs opaque but rejects shadow receivers and providers", () => {
  const text = `
    import type { WaypointProviderProps } from "./ui";
    function ThemedProvider(props: WaypointProviderProps) {
      const Wrapper = props.wrapper;
      const host = Wrapper ? <Wrapper /> : null;
      {
        const props = { wrapper: "div" as const };
        const Wrapper = props.wrapper;
        const native = <Wrapper />;
      }
      return host;
    }
    function Markdown() {
      const useProvider = () => ({ renderers: { markdown: "div" as const } });
      const Renderer = useProvider().renderers?.markdown;
      return <Renderer />;
    }
    function Widget() {
      const registration = { render: "div" as const };
      const Renderer = registration.render;
      return <Renderer />;
    }
    function Part() {
      const provider = { parts: { bubble: "div" as const } };
      const name = "bubble";
      const Replacement = provider?.parts?.[name];
      return <Replacement />;
    }
    function Suggestion() {
      const primitives = { button: "button" as const };
      const B = primitives.button;
      return <B />;
    }
    function PopupExtras() {
      const primitives = { button: "button" as const };
      const B = primitives.button;
      return <B />;
    }
  `;
  const filename = join(root, "src/react/ownership-calibration.tsx");
  const options = program.getCompilerOptions();
  const compilerHost = ts.createCompilerHost(options);
  const parsed = ts.createSourceFile(
    filename,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const fixture = ts.createProgram([filename], options, {
    ...compilerHost,
    getSourceFile: (name, ...args) =>
      name === filename
        ? parsed
        : (program.getSourceFile(name) ??
          compilerHost.getSourceFile(name, ...args)),
  });
  expect(fixture.getSyntacticDiagnostics(parsed)).toEqual([]);
  expect
    .soft(
      unmarkedElements(
        text,
        "src/react/ui-parts.tsx",
        fixture.getTypeChecker(),
        parsed,
      ).filter((failure) => failure.endsWith("<Replacement>")),
    )
    .toHaveLength(1);
  expect
    .soft(
      unmarkedElements(
        text,
        "src/react/form-extras.tsx",
        fixture.getTypeChecker(),
        parsed,
      ).filter((failure) => failure.endsWith("<B>")),
    )
    .toHaveLength(2);
  expect(
    unmarkedElements(
      text,
      "src/react/ui.tsx",
      fixture.getTypeChecker(),
      parsed,
    ).map((failure) => failure.slice(failure.indexOf("<"))),
  ).toEqual([
    "<Wrapper>",
    "<Renderer>",
    "<Renderer>",
    "<Replacement>",
    "<B>",
    "<B>",
  ]);
});

it("includes TypeScript factory sources in recursive production discovery", () => {
  expect(files).toContain(join(root, "src/react/navigation-position.ts"));
  expect(files).toContain(join(root, "src/protocol/generated.ts"));
  expect(
    unmarkedElements(
      'import { createElement } from "react"; export const node = createElement("div", {});',
      "fixture.ts",
    ),
  ).toEqual(['fixture.ts:1 <"div">']);
});

it("distinguishes the browser Document factory from unknown factories", () => {
  const filename = join(root, "src/react/navigation-position.ts");
  expect(
    unmarkedElements(
      readFileSync(filename, "utf8"),
      sourcePath(filename),
      checker,
      program.getSourceFile(filename),
    ),
  ).toEqual([]);
  expect(
    unmarkedElements(
      'const document = host; document.createElement("div");',
      "fixture.ts",
    ),
  ).not.toEqual([]);
});

it.each([
  'import { memo } from "react"; const View = memo("div"); const node = <View />;',
  'import { memo } from "react"; const Native = "div"; const View = memo(Native); const node = <View />;',
  'import { memo } from "react"; const View = memo(host.component); const node = <View />;',
  'import { forwardRef } from "react"; const View = forwardRef(host.component); const node = <View />;',
  'import { lazy } from "react"; const View = lazy(host.loader); const node = <View />;',
  'import { lazy } from "react"; const View = lazy(() => import("./host")); const node = <View />;',
  'const node = <div data-wp-owned="" dangerouslySetInnerHTML={{ __html: html }} />;',
  "const props = { dangerouslySetInnerHTML: { __html: html } };",
  "element.innerHTML = html;",
  'element["innerHTML"] = html;',
  'element.insertAdjacentHTML("beforeend", html);',
  "element.outerHTML = html;",
  'document.createElementNS("http://www.w3.org/2000/svg", "svg");',
  "range.createContextualFragment(html);",
])("rejects an unresolved wrapper or unapproved HTML writer: %s", (text) => {
  expect(unmarkedElements(text, "fixture.tsx")).not.toEqual([]);
});

it.each([
  "const props = { dangerouslySetInnerHTML };",
  'document["createElement"]("div");',
])(
  "rejects shorthand HTML props or a computed Document factory: %s",
  (text) => {
    expect(unmarkedElements(text, "fixture.tsx")).not.toEqual([]);
  },
);

it.each([
  'import { memo } from "react"; const View = memo(function View() { return <div data-wp-owned="" />; }); const node = <View />;',
  'import { memo } from "react"; function Inner() { return <div data-wp-owned="" />; } const View = memo(Inner); const node = <View />;',
  'import { forwardRef } from "react"; const View = forwardRef(() => <div data-wp-owned="" />); const node = <View />;',
])("accepts a directly resolved local wrapper function: %s", (text) => {
  expect(unmarkedElements(text, "fixture.tsx")).toEqual([]);
});

it.each([
  "document.importNode(element, true);",
  "new Image();",
  "new window.Image();",
  "element.setHTMLUnsafe(html);",
  'new DOMParser().parseFromString(html, "text/html");',
  "new window.DOMParser();",
  "document.write(html);",
  "document.writeln(html);",
])("rejects unapproved DOM construction and document writes: %s", (text) => {
  expect(unmarkedElements(text, "fixture.tsx")).not.toEqual([]);
});

it("limits genuine Document factories to their declared file and function", () => {
  for (const path of [
    "src/react/navigation-position.ts",
    "src/testing/scope.ts",
  ]) {
    const filename = join(root, path);
    const text = readFileSync(filename, "utf8");
    const parsed = program.getSourceFile(filename)!;
    expect(unmarkedElements(text, path, checker, parsed)).toEqual([]);
    expect(unmarkedElements(text, "fixture.ts", checker, parsed)).not.toEqual(
      [],
    );
    const renamed = text.replace(
      path.includes("navigation") ? "function padding(" : "render(element)",
      path.includes("navigation")
        ? "function arbitrary("
        : "arbitrary(element)",
    );
    expect(renamed).not.toBe(text);
    const options = program.getCompilerOptions();
    const compilerHost = ts.createCompilerHost(options);
    const changed = ts.createSourceFile(
      filename,
      renamed,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const fixture = ts.createProgram([filename], options, {
      ...compilerHost,
      // Unchanged compiler inputs need no reparsing for the renamed-source probe.
      getSourceFile: (name, ...args) =>
        name === filename
          ? changed
          : (program.getSourceFile(name) ??
            compilerHost.getSourceFile(name, ...args)),
    });
    expect(
      unmarkedElements(renamed, path, fixture.getTypeChecker(), changed),
    ).not.toEqual([]);
    expect(unmarkedElements(text, path, checker, parsed)).toEqual([]);
  }
});
