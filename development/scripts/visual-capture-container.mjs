import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { captureEnvironment, copyCaptureSource, runCaptureCommands } from "./visual-capture.mjs";

const work = "/tmp/tovu-visual-work";
const manifest = "/evidence/capture.json";
const json = ({ file }, _optional = {}) => JSON.parse(readFileSync(file, "utf8"));
const hash = ({ file }, _optional = {}) => createHash("sha256").update(readFileSync(file)).digest("hex");

function fontInventory(_required = {}, _optional = {}) {
  const system = execFileSync("fc-list", ["--format=%{file}\\n"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  if (!system.length) throw new Error("Visual capture fontconfig found no system fonts");
  const vendored = ["geist-var.woff2", "geist-mono-var.woff2"]
    .map(name => path.join(work, "content/themes/static/tovu-theme/assets/fonts", name));
  return [...new Set([...system, ...vendored])].map(file => ({ file, sha256: hash({ file }) }));
}

function preparationCommands(_required = {}, _optional = {}) {
  return [
    { command: "npm", args: ["ci"] },
    { command: "npm", args: ["ci", "--prefix", "apps/admin"] },
    { command: "npm", args: ["ci", "--prefix", "apps/site-chat"] },
    { command: "npm", args: ["--prefix", "packages/contracts", "run", "build"] },
  ];
}

async function capture(_required = {}, _optional = {}) {
  const identity = { image: process.env.TOVU_VISUAL_CAPTURE_IMAGE,
    source: JSON.parse(process.env.TOVU_VISUAL_CAPTURE_SOURCE), osRelease: readFileSync("/etc/os-release", "utf8") };
  writeFileSync(manifest, JSON.stringify({ ...identity, phase: "preparation" }, null, 2));
  if (process.platform !== "linux" || process.arch !== "x64" || Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error("Visual capture requires Linux amd64 and Node >=24 before installing dependencies");
  }
  if (!identity.osRelease.includes("VERSION_CODENAME=noble")) throw new Error("Visual capture requires Ubuntu Noble from the pinned official image");
  await copyCaptureSource({ source: "/source", destination: work });
  const prepared = runCaptureCommands({ commands: preparationCommands(), cwd: work });
  if (prepared !== 0) return prepared;
  const installedVersions = ["@playwright/test", "playwright", "playwright-core"]
    .map(name => json({ file: path.join(work, "node_modules", name, "package.json") }).version);
  const environment = captureEnvironment({ identity, platform: process.platform, arch: process.arch, node: process.version,
    expectedVersion: process.env.TOVU_VISUAL_CAPTURE_VERSION, installedVersions, fonts: fontInventory() });
  environment.browsers = json({ file: path.join(work, "node_modules/playwright-core/browsers.json") }).browsers;
  environment.lockfiles = ["package-lock.json", "apps/admin/package-lock.json", "apps/site-chat/package-lock.json"]
    .map(file => ({ file, sha256: hash({ file: path.join(work, file) }) }));
  writeFileSync(manifest, JSON.stringify({ ...environment, phase: "browser" }, null, 2));
  process.env.TOVU_VISUAL_CAPTURE_MANIFEST = manifest;
  return runCaptureCommands({ cwd: work, commands: [{ command: "node", args: ["node_modules/@playwright/test/cli.js", "test",
    "--config=development/playwright.journeys.config.ts", "--project=chromium", "--update-snapshots=none",
    "themes.pins.journey.ts", "visual-preview-evidence.pins.journey.ts",
    "--grep", "Bug pin: theme-visual|T30 attachment preview browser evidence"] }] });
}

function preserveEvidence(_required = {}, _optional = {}) {
  for (const directory of ["test-results", "playwright-report"]) {
    const source = path.join(work, "development", directory);
    if (existsSync(source)) cpSync(source, path.join("/evidence", directory), { recursive: true });
  }
}

// These affect browser/server startup too; do not inherit a host's locale, home fonts or browser downloads.
Object.assign(process.env, { CI: "1", TZ: "UTC", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8",
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1", PLAYWRIGHT_BROWSERS_PATH: "/ms-playwright" });
try { process.exitCode = await capture(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
finally { preserveEvidence(); }
