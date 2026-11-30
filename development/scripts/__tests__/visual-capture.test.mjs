import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  capturePolicy, captureDockerArgs, captureEnvironment, copyCaptureSource,
  runCaptureCommands,
} from "../visual-capture.mjs";

const image = `mcr.microsoft.com/playwright:v1.61.1-noble@sha256:${"a".repeat(64)}`;
const lockfile = { packages: Object.fromEntries(["@playwright/test", "playwright", "playwright-core"]
  .map(name => [`node_modules/${name}`, { version: "1.61.1" }])) };

test("capture policy requires an immutable official Noble image matching every locked Playwright package", () => {
  assert.deepEqual(capturePolicy({ lockfile, image }), { image, version: "1.61.1", platform: "linux/amd64" });
  for (const bad of [image.split("@")[0], image.replace("1.61.1", "1.60.0"),
    image.replace("mcr.microsoft.com", "example.org"), image.replace("noble", "jammy"), image.slice(0, -1)]) {
    assert.throws(() => capturePolicy({ lockfile, image: bad }), /digest-pinned official Playwright/);
  }
  const drift = structuredClone(lockfile);
  drift.packages["node_modules/playwright-core"].version = "1.60.0";
  assert.throws(() => capturePolicy({ lockfile: drift, image }), /Playwright lockfile versions disagree/);
  assert.throws(() => capturePolicy({ lockfile: {}, image }), /Playwright lockfile versions/);
});

test("Docker capture pins amd64, mounts source read-only and forwards only explicit evidence identity", () => {
  const args = captureDockerArgs({ repoRoot: "/repo with spaces", outputDir: "/evidence dir",
    policy: capturePolicy({ lockfile, image }), source: { revision: "abc123", dirty: true } });
  assert.equal(args[0], "run");
  assert.ok(args.includes("linux/amd64"));
  assert.ok(args.includes("type=bind,source=/repo with spaces,target=/source,readonly"));
  assert.ok(args.includes("type=bind,source=/evidence dir,target=/evidence"));
  assert.ok(args.includes("TOVU_VISUAL_CAPTURE_IMAGE=" + image));
  assert.ok(args.includes('TOVU_VISUAL_CAPTURE_SOURCE={"revision":"abc123","dirty":true}'));
  assert.deepEqual(args.slice(-3), [image, "node", "/source/development/scripts/visual-capture-container.mjs"]);
  assert.ok(!args.includes("--env-file"));
  assert.ok(!args.some(arg => arg.includes("update-snapshots")));
});

test("capture refuses another OS, architecture, Node version, browser version or missing system fonts", () => {
  const input = { identity: { image }, platform: "linux", arch: "x64", node: "v24.1.0",
    expectedVersion: "1.61.1", installedVersions: ["1.61.1", "1.61.1", "1.61.1"],
    fonts: [{ file: "/fonts/B.ttf", sha256: "b" }, { file: "/fonts/A.ttf", sha256: "a" }] };
  const result = captureEnvironment(input);
  assert.equal(result.image, image);
  assert.deepEqual(result.fonts.map(font => font.file), ["/fonts/A.ttf", "/fonts/B.ttf"]);
  assert.match(result.fontsSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.fontsSha256, captureEnvironment({ ...input, fonts: [...input.fonts].reverse() }).fontsSha256);
  assert.notEqual(result.fontsSha256, captureEnvironment({ ...input, fonts: [{ file: "/fonts/A.ttf", sha256: "changed" }] }).fontsSha256);
  for (const patch of [{ platform: "darwin" }, { arch: "arm64" }, { node: "v22.0.0" },
    { installedVersions: ["1.60.0", "1.61.1", "1.61.1"] }, { fonts: [] }]) {
    assert.throws(() => captureEnvironment({ ...input, ...patch }), /Visual capture requires/);
  }
});

test("source copy keeps baselines and lockfiles but excludes host installs, secrets, sites and old artifacts", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "visual-capture-copy-"));
  const source = path.join(root, "source");
  const destination = path.join(root, "work");
  const kept = ["package-lock.json", "apps/admin/package-lock.json", "apps/admin/src/app.ts",
    "development/e2e/journeys/themes.pins.journey.ts-snapshots/home.png"];
  const excluded = ["node_modules/pkg/index.js", "apps/admin/node_modules/pkg/index.js", ".git/config",
    ".env", "apps/admin/.env.local", "sites/private/content.db", "ADS-memory/knowledge/private.md",
    "apps/admin/dist/app.js", "development/test-results/old.png", "development/playwright-report/index.html"];
  try {
    for (const file of [...kept, ...excluded]) {
      mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
      writeFileSync(path.join(source, file), file);
    }
    await copyCaptureSource({ source, destination });
    const { existsSync, readFileSync } = await import("node:fs");
    for (const file of kept) assert.equal(readFileSync(path.join(destination, file), "utf8"), file);
    for (const file of excluded) assert.equal(existsSync(path.join(destination, file)), false, file);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("capture stops after failed preparation and preserves a nonzero browser result for its caller", () => {
  const calls = [];
  const commands = [{ command: "npm", args: ["ci"] }, { command: "node", args: ["journey.js"] }];
  assert.equal(runCaptureCommands({ commands, cwd: "/work" }, {
    run: ({ command, args, cwd }) => { calls.push({ command, args, cwd }); return { status: 7 }; },
  }), 7);
  assert.deepEqual(calls, [{ ...commands[0], cwd: "/work" }]);
  assert.equal(runCaptureCommands({ commands, cwd: "/work" }, {
    run: ({ command }) => ({ status: command === "node" ? 9 : 0 }),
  }), 9);
  assert.throws(() => runCaptureCommands({ commands, cwd: "/work" }, {
    run: () => ({ error: new Error("not installed") }),
  }), /Could not start npm/);
});
