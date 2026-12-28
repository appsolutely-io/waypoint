import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";
import {
  extractGuide,
  guideBlocks,
  guidePath,
  guideProse,
} from "../support/getting-started-guide";

const guide = (): string => readFileSync(guidePath, "utf8");
it("detects a changed health-check conversation id on a copy", () => {
  const source = guide();
  const changed = source.replace(
    /(\/conversations\/)[^>]+>/,
    "$1different-conversation>",
  );
  assert.notEqual(changed, source);
  expect(() => assertGuideConnections(changed)).toThrow(
    "Health check path agrees with page",
  );
});

it.each([
  {
    name: "extra",
    suffix: "\n```ts\nconst unchecked = true;\n```\n",
    expected: "ts",
  },
  {
    name: "nested",
    suffix: "\n- Example:\n\n  ```ts\n  const unchecked = true;\n  ```\n",
    expected: "ts",
  },
  { name: "page", suffix: "", expected: "tsx" },
])("rejects the unlabelled $name code block", ({ name, suffix, expected }) => {
  const source = guide();
  const changed =
    name === "page"
      ? source.replace("```tsx main.tsx", "```tsx")
      : source + suffix;
  expect(() => extractGuide(changed)).toThrow(
    `Unlabelled guide block: ${expected}`,
  );
});

it.each([
  {
    name: "health route prefix",
    change: (source: string): string =>
      source.replace("/conversations/", "/wrong/"),
    failure: "Health check path agrees with page",
  },
  {
    name: "JSON id in prose",
    change: (source: string): string =>
      source.replace(/id: "[^"]+"/, 'id: "different-conversation"'),
    failure: "Prose conversation id agrees with page",
  },
])("rejects changed $name on a copy", ({ change, failure }) => {
  const source = guide();
  const changed = change(source);
  expect(changed).not.toBe(source);
  expect(() => assertGuideConnections(changed)).toThrow(failure);
});

function capture(source: string, pattern: RegExp, label: string): string {
  const match = pattern.exec(source);
  assert.ok(match, label);
  return match[1]!;
}

function assertGuideConnections(source: string): void {
  const blocks = extractGuide(source);
  const config = blocks.get("vite.config.ts")!;
  const launcher = blocks.get("getting-started/start.mjs")!;
  const target = new URL(
    capture(
      config,
      /target:\s*process\.env\.CHAT_SERVER_URL\s*\?\?\s*"([^"]+)"/,
      "Proxy target",
    ),
  );
  const serverPort = capture(
    launcher,
    /process\.env\.PORT\?\.trim\(\)\s*\|\|\s*(\d+)/,
    "Replacement launcher default port",
  );
  assert.equal(target.port, serverPort, "Proxy and replacement port agree");
  const prose = guideProse(source);
  const addresses = [...prose.matchAll(/<(http:\/\/[^>]+)>/g)].map(
    (match) => new URL(match[1]!),
  );
  assert.equal(addresses.length, 2, "Server and page addresses are present");
  assert.equal(
    addresses[0]!.origin,
    target.origin,
    "Server address agrees with proxy",
  );
  const conversationId = capture(
    blocks.get("main.tsx")!,
    /conversationId:\s*"([^"]+)"/,
    "Page conversation id",
  );
  assert.equal(
    addresses[0]!.pathname,
    `/conversations/${encodeURIComponent(conversationId)}`,
    "Health check path agrees with page",
  );
  assert.equal(
    capture(prose, /JSON has `id: "([^"]+)"`/, "Prose conversation id"),
    conversationId,
    "Prose conversation id agrees with page",
  );
  assert.equal(
    capture(prose, /prints `Chat server: ([^`]+)`/, "Printed server address"),
    target.origin,
    "Printed server address agrees with proxy",
  );
  const pageHost = capture(config, /host:\s*"([^"]+)"/, "Page host");
  const pagePort = capture(config, /port:\s*(\d+)/, "Page port");
  assert.equal(
    addresses[1]!.hostname,
    pageHost,
    "Page host agrees with config",
  );
  assert.equal(addresses[1]!.port, pagePort, "Page address agrees with config");
  const scope = capture(
    blocks.get("main.tsx")!,
    /scope:\s*JSON\.stringify\(\[([^\]]*)\]\)/,
    "Storage scope",
  )
    .split(",")
    .map((name) => name.trim());
  for (const identity of ["serverId", "accountId"])
    assert.ok(scope.includes(identity), `Storage scope includes ${identity}`);
}

function changePort(source: string, pattern: RegExp): string {
  let count = 0;
  const changed = source.replace(pattern, (whole: string, port: string) => {
    count++;
    return whole.replace(port, String(Number(port) + 1));
  });
  assert.equal(count, 1, "One port mutation was applied");
  assert.notEqual(changed, source);
  return changed;
}

const connectionMutations = [
  {
    name: "replacement port",
    pattern: /process\.env\.PORT\?\.trim\(\)\s*\|\|\s*(\d+)/,
    failure: "Proxy and replacement port agree",
  },
  {
    name: "proxy target",
    pattern:
      /target:\s*process\.env\.CHAT_SERVER_URL\s*\?\?\s*"http:\/\/[^:]+:(\d+)"/,
    failure: "Proxy and replacement port agree",
  },
  {
    name: "server address",
    pattern: /<http:\/\/[^:]+:(\d+)\/conversations\/[^>]+>/,
    failure: "Server address agrees with proxy",
  },
  {
    name: "printed server address",
    pattern: /prints `Chat server: http:\/\/[^:]+:(\d+)`/,
    failure: "Printed server address agrees with proxy",
  },
  {
    name: "page address",
    pattern: /Open <http:\/\/[^:]+:(\d+)>/,
    failure: "Page address agrees with config",
  },
] as const;

it("keeps the replacement, proxy, page addresses and storage identities consistent", () => {
  assertGuideConnections(guide());
});

it.each(connectionMutations)(
  "detects a changed $name on a guide copy",
  ({ pattern, failure }) => {
    expect(() => assertGuideConnections(changePort(guide(), pattern))).toThrow(
      failure,
    );
  },
);

it.each(["serverId", "accountId"])(
  "detects a missing %s in a copied storage scope",
  (identity) => {
    const source = guide();
    const scope = "JSON.stringify([serverId, accountId])";
    const remaining = identity === "serverId" ? "accountId" : "serverId";
    assert.equal(source.split(scope).length - 1, 1);
    const changed = source.replace(scope, `JSON.stringify([${remaining}])`);
    expect(() => assertGuideConnections(changed)).toThrow(
      `Storage scope includes ${identity}`,
    );
  },
);

it("includes Vite client types in the copied page itself", () => {
  expect(extractGuide(guide()).get("main.tsx")!.split("\n")[0]).toBe(
    '/// <reference types="vite/client" />',
  );
});

it("warns reply authors about the example server capacity", () => {
  const reference = readFileSync("docs/browser-adapters.md", "utf8");
  const limits = reference.split("## Example server limits\n")[1]!;
  expect(limits).toContain(
    "limits each conversation's messages and live streams",
  );
  expect(limits).toContain("Further messages are refused");
  expect(limits).toContain("can still open, read and send");
  const retrySeconds = capture(
    readFileSync("src/browser/http.ts", "utf8"),
    /MAX_RETRY_MS = (\d+) \* SECOND_MS/,
    "Browser retry cap",
  );
  expect(limits).toContain(
    `catching up on retries up to ${retrySeconds} seconds apart`,
  );
  const reply = guide()
    .split("## Use your reply\n")[1]!
    .split("## Before production")[0]!;
  expect(reply).toContain(
    "[message and live-stream limits](browser-adapters.md#example-server-limits)",
  );
});

it("provides the complete page, server commands and browser persistence", () => {
  const source = guide();
  const blocks = extractGuide(source);
  expect([...blocks.keys()].sort()).toEqual([...guideBlocks].sort());
  expect(blocks.get("main.tsx")).toContain("createBrowserStorage");
  expect(blocks.get("setup")).toContain("@appsolutely-io/waypoint@next");
  expect(source).toContain("newer than `0.2.0-next.4`");
  expect(blocks.get("server")).toContain(
    "node_modules/@appsolutely-io/waypoint/examples/getting-started",
  );
});

it.each(guideBlocks)("rejects removal of the required %s block", (label) => {
  const source = guide();
  const opening = new RegExp(
    "```[^\\n]+ " + label.replaceAll(".", "\\.") + "\\n",
  );
  const match = opening.exec(source);
  expect(match).not.toBeNull();
  const start = match!.index;
  const end = source.indexOf("\n```", start) + "\n```".length;
  expect(end).toBeGreaterThan(start);
  const mutated = source.slice(0, start) + source.slice(end);
  expect(() => extractGuide(mutated)).toThrow(`Missing guide block: ${label}`);
});

it("rejects a broken setup command even when the package name remains", () => {
  const mutated = guide().replace("npm init -y", "npm initialise -y");
  expect(mutated).toContain("npm initialise -y");
  expect(() => extractGuide(mutated)).toThrow("Guide setup commands");
});

it("rejects a duplicate block rather than silently replacing it", () => {
  expect(() =>
    extractGuide(guide() + "\n```tsx main.tsx\nexport {};\n```\n"),
  ).toThrow("Duplicate guide block: main.tsx");
});

it("rejects the documented wrong server path before launching another server", () => {
  const source = guide();
  const correct = "node getting-started/start.mjs";
  expect(source.split(correct).length - 1).toBe(2);
  const mutated = source.replace(correct, "node getting-started/missing.mjs");
  expect(mutated).toContain("node getting-started/missing.mjs");
  expect(() => extractGuide(mutated)).toThrow("getting-started/missing.mjs");
});

it("links the short README entry and only existing guide destinations", () => {
  const readme = readFileSync("README.md", "utf8");
  const entry = readme
    .split("## Get started\n")[1]
    ?.split("## Using the package")[0];
  expect(entry).toContain("docs/getting-started.md");
  expect(entry!.trim().split("\n").length).toBeLessThanOrEqual(6);
  for (const match of guide().matchAll(/\]\(([^)]+)\)/g)) {
    const [target, anchor] = match[1]!.split("#");
    const file = resolve(dirname(guidePath), target!);
    expect(existsSync(file), target).toBe(true);
    if (!anchor) continue;
    const headings = [
      ...readFileSync(file, "utf8").matchAll(/^#+ (.+)$/gm),
    ].map((heading) =>
      heading[1]!
        .toLowerCase()
        .replace(/[^\w -]/g, "")
        .replaceAll(" ", "-"),
    );
    expect(headings, `${target}#${anchor}`).toContain(anchor);
  }
});
