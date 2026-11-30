import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { capturePolicy, captureDockerArgs } from "./visual-capture.mjs";

function main(_required = {}, _optional = {}) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const [image, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error("Pass exactly one digest-pinned image reference; baseline update arguments are not supported");
  const lockfile = JSON.parse(readFileSync(path.join(repoRoot, "package-lock.json"), "utf8"));
  const policy = capturePolicy({ lockfile, image });
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: repoRoot, encoding: "utf8" }).trim().length > 0;
  const parent = path.join(repoRoot, "development/test-results");
  mkdirSync(parent, { recursive: true });
  const outputDir = mkdtempSync(path.join(parent, "visual-capture-"));
  console.log(`Visual capture evidence: ${outputDir}`);
  const result = spawnSync("docker", captureDockerArgs({ repoRoot, outputDir, policy, source: { revision, dirty } }), { stdio: "inherit" });
  if (result.error) throw new Error("Could not start Docker; install/start Docker on the cloud capture host");
  process.exitCode = result.status ?? 1;
}

try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
