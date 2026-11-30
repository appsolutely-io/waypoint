import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer, type InlineConfig } from "vite";

// Vite's own listen treats port 0 as unset and falls back to its default
// port, so the dev server runs as middleware behind an http server that
// binds the port asked for, 0 meaning one the system picks. HMR's
// websocket attaches to that same server, not to Vite's default HMR port.
export async function listenVite(
  config: InlineConfig,
  port: number,
): Promise<{ port: number; close: () => Promise<void> }> {
  const http = createHttpServer();
  const vite = await createServer({
    ...config,
    server: {
      ...config.server,
      middlewareMode: { server: http },
      hmr: { server: http },
    },
  });
  http.on("request", vite.middlewares);
  try {
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(port, "127.0.0.1", () => {
        http.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await vite.close();
    throw error;
  }
  return {
    port: (http.address() as AddressInfo).port,
    close: async () => {
      await vite.close();
      // Idle keep-alive connections would hold close() open.
      const closed = new Promise<void>((resolve) =>
        http.close(() => resolve()),
      );
      http.closeAllConnections();
      await closed;
    },
  };
}
