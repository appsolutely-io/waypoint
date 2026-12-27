import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export function withConsumerRoot(output, check) {
  const automatic = output === undefined;
  const root = automatic
    ? mkdtempSync(join(tmpdir(), "packed-consumers-"))
    : resolve(output);
  mkdirSync(root, { recursive: true });
  const canonical = realpathSync(root);
  try {
    for (let folder = canonical; ; folder = dirname(folder)) {
      if (existsSync(join(folder, "node_modules")))
        throw new Error(`Consumer root inherits node_modules from ${folder}`);
      if (dirname(folder) === folder) break;
    }
    console.log(`Consumer root: ${canonical}`);
    check(canonical);
  } catch (error) {
    console.error(`Consumer files retained at ${canonical}`);
    throw error;
  }
  if (automatic) {
    rmSync(canonical, { recursive: true });
    console.log(`Removed temporary consumer root: ${canonical}`);
  }
}
