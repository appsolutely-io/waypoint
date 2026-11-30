import { defineConfig } from "@playwright/test";

import { browserFixtureServer } from "./fixtures/server-url";

// The fixture server binds a port the system picks and prints its URL;
// `wait.stdout` reads it into the environment before the workers start.
export default defineConfig({
  testDir: "tests/browser",
  workers: 1,
  fullyParallel: false,
  use: {
    baseURL: process.env[browserFixtureServer.env],
    headless: true,
    viewport: { width: 1400, height: 900 },
  },
  webServer: {
    command: "node --import tsx scripts/browser-fixture.mjs",
    wait: { stdout: browserFixtureServer.pattern },
  },
  reporter: "list",
});
