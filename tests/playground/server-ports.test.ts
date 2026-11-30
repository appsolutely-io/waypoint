import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:net";
import { fileURLToPath } from "node:url";

// Fixed ports, Vite's default 5173 and its HMR port 24678 included, can
// already be held on a shared runner, so each test server must bind a port
// the system picks, print it, and serve HMR on that same port. These tests
// start each server the way its Playwright config does: two at once, with
// both defaults held.

const root = fileURLToPath(new URL("../..", import.meta.url));
// The lowest port Linux (32768), macOS and Windows (49152) hand out by
// default when asked for port 0; a port below it was not chosen by the
// system.
const SYSTEM_PORTS_FROM = 32768;
const children: ChildProcess[] = [];
const listeners: Server[] = [];

// Playwright, given no gracefulShutdown, ends a web server by SIGKILL to its
// process group; a SIGTERM during Vite's first dependency scan can leave
// close() waiting for good.
// Only a server this test started and that has not exited yet: once it has
// exited, its process group id may belong to some other process.
function stop(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid!, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

// The servers run detached in their own process groups, so ending the
// worker does not end them; take them down when it exits or is told to
// stop. A worker killed with SIGKILL runs no handler, and nothing in the
// worker can cover that: a server started without its own group would
// outlive a group kill the same way.
const stopAll = () => {
  for (const child of children) stop(child);
};
const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
const onSignal = (signal: NodeJS.Signals) => {
  stopAll();
  for (const each of signals) process.off(each, onSignal);
  process.kill(process.pid, signal);
};
process.once("exit", stopAll);
for (const signal of signals) process.on(signal, onSignal);
afterAll(() => {
  process.off("exit", stopAll);
  for (const signal of signals) process.off(signal, onSignal);
});

beforeAll(() => {
  // The playground config reads PLAYGROUND_PORT when it loads; the run under
  // test is the one with nothing set.
  delete process.env.PLAYGROUND_PORT;
});

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      stop(child);
      await exited;
    }
  }
  for (const listener of listeners.splice(0))
    await new Promise((resolve) => listener.close(resolve));
});

// Holds a port the way a stray connection would; a port that is already
// taken serves the same purpose, so a failed listen is not an error here.
async function hold(port: number): Promise<void> {
  const listener = createServer();
  await new Promise<void>((resolve) => {
    listener.once("error", () => resolve());
    listener.listen(port, "127.0.0.1", () => {
      listeners.push(listener);
      resolve();
    });
  });
}

interface WebServer {
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  wait: { stdout: RegExp };
}

// Runs the config's web server command as Playwright does (a shell, the
// config's cwd and env over the inherited environment) and resolves with
// the URL its `wait.stdout` pattern reads.
function start(server: WebServer): Promise<string> {
  const child = spawn(server.command, {
    shell: true,
    detached: true,
    cwd: server.cwd ?? root,
    env: { ...process.env, ...server.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let output = "";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${server.command} did not start:\n${output}`)),
      30_000,
    );
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const url = Object.values(
        server.wait.stdout.exec(output)?.groups ?? {},
      )[0];
      if (url) {
        clearTimeout(timer);
        resolve(url);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`${server.command} exited (${code}):\n${output}`));
    });
  });
}

// Opens the websocket Vite's client opens for HMR: the page's own origin
// and the vite-hmr subprotocol. An upgrade nobody answers never fails on
// its own, so it counts as refused after a few seconds.
function hmrConnects(url: string): Promise<boolean> {
  const socket = new WebSocket(`${url.replace(/^http/, "ws")}/`, "vite-hmr");
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.close();
      resolve(false);
    }, 5_000);
    socket.onopen = () => {
      clearTimeout(timer);
      socket.close();
      resolve(true);
    };
    socket.onerror = () => {
      clearTimeout(timer);
      resolve(false);
    };
  });
}

async function twoAtOnce(config: string, page: string): Promise<void> {
  await hold(5173);
  await hold(24678);
  const loaded = (await import(config)) as {
    default: { webServer: WebServer };
  };
  const server = loaded.default.webServer;
  const urls = await Promise.all([start(server), start(server)]);
  const ports = urls.map((url) => Number(new URL(url).port));
  expect(ports[0]).not.toBe(ports[1]);
  for (const port of ports)
    expect(port).toBeGreaterThanOrEqual(SYSTEM_PORTS_FROM);
  for (const url of urls) {
    expect((await fetch(`${url}${page}`)).status).toBe(200);
    expect(await hmrConnects(url)).toBe(true);
    // The client Vite serves connects to the port it is told, null meaning
    // the page's own; a pinned port would send it to 24678 instead.
    const client = await (await fetch(`${url}/@vite/client`)).text();
    expect(/const hmrPort = (.+);/.exec(client)?.[1]).toBe("null");
  }
}

it("starts two browser fixtures its config runs, each on a system-chosen port serving HMR", async () => {
  await twoAtOnce("../../playwright.config", "/tests/browser/index.html");
}, 60_000);

it("starts two playgrounds its config runs, each on a system-chosen port serving HMR", async () => {
  await twoAtOnce("../../playground/playwright.config", "/");
}, 60_000);
