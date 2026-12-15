import { it, expect } from "vitest";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import pkg from "../../package.json";
import {
  CHILD_TIMEOUT_SIGNAL,
  childProcessDiagnostics,
} from "../support/child-process";

const SMOKE_TIMEOUT_MS = 10000;
const TYPECHECK_TIMEOUT_MS = 20000;

it("the hooks entry is a public export with types, ESM and CommonJS", () => {
  expect(pkg.exports).toHaveProperty("./hooks", {
    types: "./dist/hooks/index.d.ts",
    import: "./dist/hooks/index.js",
    require: "./dist/hooks/index.cjs",
  });
  expect(existsSync("etc/hooks.api.md")).toBe(true);
});

// Allow both child budgets plus setup while other suites share the CPU.
it("the hooks entry's graph holds React and nothing that needs a DOM or a skin", () => {
  const smoke = spawnSync(
    process.execPath,
    ["scripts/native-smoke.mjs", "src/hooks/index.ts", "--allow-react"],
    {
      encoding: "utf8",
      timeout: SMOKE_TIMEOUT_MS,
      killSignal: CHILD_TIMEOUT_SIGNAL,
    },
  );
  const smokeDiagnostics = childProcessDiagnostics(smoke, SMOKE_TIMEOUT_MS);
  expect(smoke.stderr, smokeDiagnostics).toBe("");
  expect(smoke.status, smokeDiagnostics).toBe(0);
  expect(smoke.stdout, smokeDiagnostics).not.toMatch(
    /src\/react\/ui\.tsx|\.css/,
  );
  expect(smoke.stdout, smokeDiagnostics).not.toContain("src/core/client.ts");
  // Typed against the ES library only: a DOM type in its graph fails here.
  const typecheck = spawnSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "--noEmit",
      "-p",
      "tsconfig.hooks.json",
    ],
    {
      encoding: "utf8",
      timeout: TYPECHECK_TIMEOUT_MS,
      killSignal: CHILD_TIMEOUT_SIGNAL,
    },
  );
  const typecheckDiagnostics = childProcessDiagnostics(
    typecheck,
    TYPECHECK_TIMEOUT_MS,
  );
  expect(typecheck.stdout + typecheck.stderr, typecheckDiagnostics).toBe("");
  expect(typecheck.status, typecheckDiagnostics).toBe(0);
}, 45000);
