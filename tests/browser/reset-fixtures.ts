import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const resetFixtureDirectory = fileURLToPath(
  new URL("./reset-fixtures/", import.meta.url),
);
export const hostResets = {
  none: "",
  preflight3: readFileSync(
    join(resetFixtureDirectory, "preflight-3.css"),
    "utf8",
  ),
  preflight4: readFileSync(
    join(resetFixtureDirectory, "preflight-4.css"),
    "utf8",
  ),
  reboot: readFileSync(join(resetFixtureDirectory, "reboot.css"), "utf8"),
  unset: "button { all: unset; }",
  zero: "* { margin: 0; padding: 0; }",
  focus: ":focus { outline: none; }",
  controlFocus: "button:focus, input:focus { outline: none; }",
  appFocus: ".app button { outline: none; }",
  appColors: ".app button { background: #0a5c36; color: #fff; }",
  antd: readFileSync(join(resetFixtureDirectory, "antd-reset.css"), "utf8"),
};
