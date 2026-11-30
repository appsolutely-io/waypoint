import { createFixtureServer } from "../fixtures/server/index.ts";
import { browserFixtureServer } from "../fixtures/server-url.ts";
import { listenVite } from "../fixtures/vite-listen.ts";
const fixture = await createFixtureServer({ testMode: true });
const server = await listenVite(
  {
    root: process.cwd(),
    server: {
      proxy: {
        "/api": {
          target: fixture.url,
          rewrite: (path) => path.replace(/^\/api/, ""),
        },
      },
    },
  },
  0,
);
process.stdout.write(browserFixtureServer.line(server.port));
const stop = async () => {
  await server.close();
  await fixture.close();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
