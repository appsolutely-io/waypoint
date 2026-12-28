import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const EXAMPLE_PROBE_SUCCESS = "Copied example launcher passed";

export async function withExampleServer(
  root,
  use,
  launcher = "getting-started/start.mjs",
) {
  const { CONVERSATION_ID } = await import(
    pathToFileURL(join(root, "getting-started/server.mjs")).href
  );
  const child = spawn(process.execPath, [join(root, launcher)], {
    cwd: root,
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  let stdout = "";
  child.stderr.setEncoding("utf8").on("data", (text) => {
    stderr += text;
  });
  const exited = new Promise((resolve) => child.once("close", resolve));
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Launcher readiness deadline")),
        3000,
      );
      const fail = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      child.once("error", fail);
      child.once("close", (code) =>
        fail(new Error(`Launcher exited before readiness: ${code}`)),
      );
      child.stdout.setEncoding("utf8").on("data", (text) => {
        stdout += text;
        const ready = /^Chat server: (http:\/\/127\.0\.0\.1:(\d+))\r?$/m.exec(
          stdout,
        );
        if (!ready || !stdout.includes("\n")) return;
        clearTimeout(timer);
        if (Number(ready[2]) <= 0 || Number(ready[2]) > 65535)
          reject(new Error("Launcher reported an invalid port"));
        else resolve(ready[1]);
      });
    });
    const response = await fetch(
      `${url}/conversations/${encodeURIComponent(CONVERSATION_ID)}`,
      { signal: AbortSignal.timeout(2000) },
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).id, CONVERSATION_ID);
    await use(url);
  } catch (error) {
    throw new Error(`Copied example failed: ${error.message}\n${stderr}`, {
      cause: error,
    });
  } finally {
    if (
      child.pid !== undefined &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      child.kill("SIGTERM");
      const kill = setTimeout(() => child.kill("SIGKILL"), 500);
      await exited;
      clearTimeout(kill);
    }
  }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  try {
    await withExampleServer(resolve(process.argv[2]), () => {
      console.log(EXAMPLE_PROBE_SUCCESS);
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
