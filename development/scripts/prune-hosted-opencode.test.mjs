import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

test("the hosted image prunes only the locked OpenCode runtime before copying the build tree", async () => {
  const { pruneHostedOpenCode } = await import("./prune-hosted-opencode.mjs");
  const root = new URL("../../", import.meta.url);
  const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"));
  const removed = [];
  pruneHostedOpenCode({ root: root.pathname, lock }, { remove: file => removed.push(file) });
  const modules = join(root.pathname, "node_modules");
  const names = ["opencode-ai", ...Object.keys(lock.packages["node_modules/opencode-ai"].optionalDependencies),
    "@opencode-ai/plugin", "@opencode-ai/sdk", ".bin/opencode"];
  assert.deepEqual(new Set(removed), new Set(names.map(name => join(modules, name))), "sharp and all unrelated optional packages stay installed");

  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  const build = dockerfile.indexOf("RUN npm run build\n");
  const prune = dockerfile.indexOf("RUN node development/scripts/prune-hosted-opencode.mjs");
  const runtimeCopy = dockerfile.indexOf("COPY --from=build");
  assert.ok(build >= 0 && build < prune && prune < runtimeCopy, "retain build-time types and exclude the runtime from every final image layer");
});
