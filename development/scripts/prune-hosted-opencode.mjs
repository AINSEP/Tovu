import { readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Strip the local harness runtime from the build tree before Docker copies it. */
export function pruneHostedOpenCode({ root, lock }, { remove = file => rmSync(file, { recursive: true, force: true }) } = {}) {
  const platformPackages = Object.keys(lock.packages["node_modules/opencode-ai"].optionalDependencies);
  const excluded = new Set(["opencode-ai", "@opencode-ai/plugin", "@opencode-ai/sdk", ...platformPackages]);
  for (const location of Object.keys(lock.packages)) {
    const split = location.split(/(?:^|\/)node_modules\//u);
    if (split.length > 1 && excluded.has(split.at(-1))) remove(join(root, location));
  }
  remove(join(root, "node_modules", ".bin", "opencode"));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  pruneHostedOpenCode({ root, lock });
}
