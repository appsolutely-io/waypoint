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
  const requested = resolve(automatic ? tmpdir() : output);
  let parent = requested;
  while (!existsSync(parent) && dirname(parent) !== parent)
    parent = dirname(parent);
  for (let folder = realpathSync(parent); ; folder = dirname(folder)) {
    if (existsSync(join(folder, "node_modules")))
      throw new Error(`Consumer root inherits node_modules from ${folder}`);
    if (dirname(folder) === folder) break;
  }
  const root = automatic
    ? mkdtempSync(join(tmpdir(), "packed-consumers-"))
    : resolve(output);
  mkdirSync(root, { recursive: true });
  const canonical = realpathSync(root);
  try {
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
