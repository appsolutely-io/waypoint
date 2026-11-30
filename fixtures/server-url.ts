// The line each local test server prints once it listens, and the pattern
// that reads its URL back. Playwright's `webServer.wait` stores the named
// group in the environment variable of that name, upper-cased, before the
// test workers start (https://playwright.dev/docs/test-webserver).
function localServer(label: string, env: string) {
  const group = env.toLowerCase();
  const pattern = new RegExp(
    `${label}: (?<${group}>http://127\\.0\\.0\\.1:\\d+)/`,
  );
  return {
    env,
    pattern,
    line: (port: number) => `${label}: http://127.0.0.1:${port}/\n`,
    url: (output: string): string | undefined =>
      pattern.exec(output)?.groups?.[group],
  };
}

export const playgroundServer = localServer(
  "Playground",
  "WAYPOINT_PLAYGROUND_URL",
);
export const browserFixtureServer = localServer(
  "Browser fixture",
  "WAYPOINT_BROWSER_URL",
);
