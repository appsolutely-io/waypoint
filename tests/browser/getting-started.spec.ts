import { test, expect, type Page } from "@playwright/test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer, loadConfigFromFile } from "vite";
import { listenVite } from "../../fixtures/vite-listen";
import { withExampleServer } from "../../scripts/consumer-example-probe.mjs";
import {
  extractGuide,
  guideLauncher,
  guidePath,
  guideTexts,
  prepareGuide,
  typecheckGuide,
} from "../support/getting-started-guide";

type GuideServer = Awaited<ReturnType<typeof listenVite>>;

async function serve(root: string, target: string): Promise<GuideServer> {
  const previous = process.env.CHAT_SERVER_URL;
  process.env.CHAT_SERVER_URL = target;
  try {
    return await listenVite(
      {
        root,
        configFile: join(root, "vite.config.ts"),
        envFile: false,
        logLevel: "silent",
      },
      0,
    );
  } finally {
    if (previous === undefined) delete process.env.CHAT_SERVER_URL;
    else process.env.CHAT_SERVER_URL = previous;
  }
}

function address(vite: GuideServer): string {
  return `http://127.0.0.1:${vite.port}/`;
}

async function send(page: Page, url: string, reply: string): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect(page.getByText(guideTexts.empty, { exact: true })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill(guideTexts.message);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const articles = page.locator("article[data-message-id]");
  await expect(articles.filter({ hasText: reply })).toHaveCount(1);
  await expect(
    articles
      .filter({ hasText: reply })
      .getByRole("button", { name: "Copy", exact: true }),
  ).toBeVisible();
  await expect(
    articles.filter({
      has: page.getByText(guideTexts.message, { exact: true }),
    }),
  ).toHaveCount(1);
}

const markdown = readFileSync(guidePath, "utf8");
const blocks = extractGuide(markdown);
let root: string;
let started: number;
test.beforeAll(() => {
  started = performance.now();
  ({ root } = prepareGuide(blocks));
});
test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test("checks the page's packed public declarations and rejects a renamed import", async () => {
  const pageFile = join(root, "main.tsx");
  const configFile = join(root, "vite.config.ts");
  const originalPage = readFileSync(pageFile, "utf8");
  try {
    const good = typecheckGuide(root);
    expect(good.status, good.output).toBe(0);
    expect(originalPage.split("createBrowserPlatform,").length - 1).toBe(1);
    writeFileSync(
      pageFile,
      originalPage.replace("createBrowserPlatform,", "createMissingPlatform,"),
    );
    const mutated = typecheckGuide(root, good.program);
    expect(mutated.status).not.toBe(0);
    expect(mutated.output).toContain("has no exported member");
    expect(mutated.output).toContain("createMissingPlatform");
    writeFileSync(pageFile, originalPage);

    const previous = process.env.CHAT_SERVER_URL;
    delete process.env.CHAT_SERVER_URL;
    try {
      const loaded = await loadConfigFromFile(
        { command: "serve", mode: "test" },
        configFile,
      );
      expect(loaded?.config.server?.port).toBe(5173);
      const proxy = loaded?.config.server?.proxy?.["/api"];
      if (!proxy || typeof proxy === "string")
        throw new Error("Guide needs an object proxy");
      expect(proxy.target).toBe("http://127.0.0.1:3001");
      expect(proxy.changeOrigin).toBeUndefined();
      expect(proxy.rewrite?.("/api/negotiate")).toBe("/negotiate");
    } finally {
      if (previous !== undefined) process.env.CHAT_SERVER_URL = previous;
    }
  } finally {
    writeFileSync(pageFile, originalPage);
  }
});

test("rejects an optional peer absent from the reader's installation", () => {
  const pageFile = join(root, "main.tsx");
  const original = readFileSync(pageFile, "utf8");
  try {
    expect(existsSync(join(root, "node_modules/antd"))).toBe(false);
    writeFileSync(
      pageFile,
      `${original}\nimport type { ButtonProps } from "antd";\n`,
    );
    const mutated = typecheckGuide(root);
    expect(mutated.status).not.toBe(0);
    expect(mutated.output).toContain("Cannot find module 'antd'");
  } finally {
    writeFileSync(pageFile, original);
  }
});

test("the guide's packed page, server and replacement reply work together", async ({
  page,
}, info) => {
  const pageFile = join(root, "main.tsx");
  const configFile = join(root, "vite.config.ts");
  const originalPage = readFileSync(pageFile, "utf8");
  try {
    await withExampleServer(
      root,
      async (target) => {
        const vite = await serve(root, target);
        try {
          await send(page, address(vite), guideTexts.echo);
          await page.screenshot({ path: info.outputPath("guide.png") });
          await page.goto("about:blank");
        } finally {
          await page.goto("about:blank");
          await vite.close();
        }
        expect(
          originalPage.split("@appsolutely-io/waypoint/styles.css").length - 1,
        ).toBe(1);
        writeFileSync(
          pageFile,
          originalPage.replace(
            "@appsolutely-io/waypoint/styles.css",
            "@appsolutely-io/waypoint/missing-guide.css",
          ),
        );
        const broken = await createServer({
          root,
          configFile,
          envFile: false,
          logLevel: "silent",
          server: { middlewareMode: true, hmr: false },
        });
        try {
          expect(broken.config.server.hmr).toBe(false);
          await expect(broken.transformRequest("/main.tsx")).rejects.toThrow(
            "missing-guide.css",
          );
        } finally {
          await broken.close();
          writeFileSync(pageFile, originalPage);
        }
      },
      guideLauncher,
    );

    writeFileSync(
      join(root, guideLauncher),
      blocks.get("getting-started/start.mjs")! + "\n",
    );
    await withExampleServer(
      root,
      async (target) => {
        const vite = await serve(root, target);
        try {
          await send(page, address(vite), guideTexts.reply);
        } finally {
          await page.goto("about:blank");
          await vite.close();
        }
      },
      guideLauncher,
    );

    const config = readFileSync(configFile, "utf8");
    expect(config.split("target:").length - 1).toBe(1);
    writeFileSync(
      configFile,
      config.replace("target:", "changeOrigin: true, target:"),
    );
    const unavailable = "The site is unavailable right now. Try again.";
    expect(markdown).toContain(unavailable);
    await withExampleServer(
      root,
      async (target) => {
        const vite = await serve(root, target);
        try {
          const refused = page.waitForResponse(
            (response) =>
              response.url().endsWith("/api/negotiate") &&
              response.status() === 403,
          );
          await page.goto(address(vite), { waitUntil: "domcontentloaded" });
          expect((await refused).status()).toBe(403);
          await expect(page.getByRole("alert")).not.toBeEmpty();
          await info.attach("wrong-origin-screen", {
            body: await page.locator("body").innerText(),
            contentType: "text/plain",
          });
          await expect(page.getByRole("alert")).toContainText(unavailable);
        } finally {
          await page.goto("about:blank");
          await vite.close();
        }
      },
      guideLauncher,
    );
    writeFileSync(configFile, config);

    let stoppedTarget = "";
    await withExampleServer(
      root,
      (target) => {
        stoppedTarget = target;
      },
      guideLauncher,
    );
    const offline = await serve(root, stoppedTarget);
    try {
      await page.goto(address(offline), { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("alert")).toContainText(unavailable);
    } finally {
      await page.goto("about:blank");
      await offline.close();
    }
  } finally {
    const elapsed = Math.round(performance.now() - started);
    console.log(`Getting-started guide spec: ${elapsed} ms`);
    await info.attach("guide-runtime", {
      body: `${elapsed} ms`,
      contentType: "text/plain",
    });
  }
});
