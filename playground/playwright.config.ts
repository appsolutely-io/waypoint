import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";

import { playgroundServer } from "../fixtures/server-url";

// The playground takes a free port unless PLAYGROUND_PORT names one, and
// prints its URL; `wait.stdout` reads it into the environment before the
// workers start.
export default defineConfig({
  testDir: "../tests/playground",
  testMatch: "**/*.spec.ts",
  workers: 1,
  fullyParallel: false,
  use: {
    baseURL: process.env[playgroundServer.env],
    headless: true,
    viewport: { width: 1440, height: 1000 },
  },
  webServer: {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    command: "node --import tsx scripts/playground.mjs",
    env: { PLAYGROUND_PORT: process.env.PLAYGROUND_PORT ?? "0" },
    wait: { stdout: playgroundServer.pattern },
  },
  reporter: "list",
});
