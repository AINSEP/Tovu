import { createHash } from "node:crypto";
import { cp } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

export function capturePolicy({ lockfile, image }, _optional = {}) {
  const versions = ["@playwright/test", "playwright", "playwright-core"]
    .map(name => lockfile.packages?.[`node_modules/${name}`]?.version);
  const version = versions[0];
  if (!version || versions.some(value => value !== version)) {
    throw new Error("Playwright lockfile versions disagree or are missing; align the three locked packages before capture");
  }
  const prefix = `mcr.microsoft.com/playwright:v${version}-noble@sha256:`;
  if (typeof image !== "string" || !image.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(image.slice(prefix.length))) {
    throw new Error(`Visual capture needs a digest-pinned official Playwright v${version}-noble image`);
  }
  return { image, version, platform: "linux/amd64" };
}

export function captureDockerArgs({ repoRoot, outputDir, policy, source }, _optional = {}) {
  for (const value of [repoRoot, outputDir]) {
    if (value.includes(",")) throw new Error("Visual capture bind paths cannot contain commas; use another checkout or output path");
  }
  return ["run", "--rm", "--init", "--platform", policy.platform, "--shm-size=1gb",
    "--mount", `type=bind,source=${repoRoot},target=/source,readonly`,
    "--mount", `type=bind,source=${outputDir},target=/evidence`,
    "--env", `TOVU_VISUAL_CAPTURE_IMAGE=${policy.image}`,
    "--env", `TOVU_VISUAL_CAPTURE_VERSION=${policy.version}`,
    "--env", `TOVU_VISUAL_CAPTURE_SOURCE=${JSON.stringify(source)}`,
    policy.image, "node", "/source/development/scripts/visual-capture-container.mjs"];
}

export function captureEnvironment({ identity, platform, arch, node, expectedVersion, installedVersions, fonts }, _optional = {}) {
  if (platform !== "linux" || arch !== "x64" || Number(node.replace(/^v/, "").split(".")[0]) < 24) {
    throw new Error("Visual capture requires Linux amd64 and Node >=24; use the documented official image");
  }
  if (installedVersions.length !== 3 || installedVersions.some(version => version !== expectedVersion)) {
    throw new Error("Visual capture requires all installed Playwright packages to match the root lockfile");
  }
  if (fonts.length === 0) throw new Error("Visual capture requires system font files; fontconfig returned no fonts");
  const sortedFonts = [...fonts].sort((left, right) => left.file < right.file ? -1 : left.file > right.file ? 1 : 0);
  const fontsSha256 = createHash("sha256").update(JSON.stringify(sortedFonts)).digest("hex");
  return { ...identity, platform, arch, node, playwright: expectedVersion, fonts: sortedFonts, fontsSha256 };
}

/** Host dependencies and prior results would make the supposedly fixed Linux capture host-dependent. */
export async function copyCaptureSource({ source, destination }, _optional = {}) {
  const excluded = new Set(["node_modules", ".git", ".agents", ".codex", ".claude", ".aws",
    "ADS-memory", "sites", "dist", "test-results", "playwright-report"]);
  await cp(source, destination, { recursive: true, filter: file => {
    const parts = path.relative(source, file).split(path.sep);
    return !parts.some(part => excluded.has(part) || part === ".env" || part.startsWith(".env."));
  } });
}

/** A failed install is an environment failure, never a reason to continue into misleading browser failures. */
export function runCaptureCommands({ commands, cwd }, {
  run = ({ command, args, cwd: directory }) => spawnSync(command, args, { cwd: directory, env: process.env, stdio: "inherit" }),
} = {}) {
  for (const { command, args } of commands) {
    const result = run({ command, args, cwd });
    if (result.error) throw new Error(`Could not start ${command}; check that the capture image provides the required executable`);
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}
