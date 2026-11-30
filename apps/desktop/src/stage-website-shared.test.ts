import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildWebsiteRuntimeCheck } from "./website-shared-smoke.ts";

const DESKTOP = fileURLToPath(new URL("..", import.meta.url));
const REPO = path.resolve(DESKTOP, "../..");

function stagedWebsite({ scratch }: { scratch: string }, _optional = {}) {
  const checkout = path.join(scratch, "checkout");
  const desktop = path.join(checkout, "apps/desktop");
  const write = ({ file, source }: { file: string; source: string }) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  };
  write({ file: path.join(checkout, "package.json"), source: '{"type":"module"}' });
  fs.symlinkSync(path.join(REPO, "node_modules"), path.join(checkout, "node_modules"), "junction");
  write({ file: path.join(desktop, "src/consumer.ts"), source: 'export * from "../../website/src/probe.ts";' });
  fs.mkdirSync(path.join(desktop, "bin"));
  fs.mkdirSync(path.join(desktop, "scripts"));
  fs.copyFileSync(path.join(DESKTOP, "scripts/stage-website-shared.ts"), path.join(desktop, "scripts/stage-website-shared.ts"));
  const reporter = path.join(REPO, "apps/website/src/server/runtime/composition/error-reporter.ts");
  write({ file: path.join(checkout, "apps/website/src/server/runtime/composition/error-reporter.ts"), source: fs.readFileSync(reporter, "utf8") });
  write({ file: path.join(checkout, "apps/website/src/probe.ts"), source: [
    'export { ClientFacingError } from "@jini-ai/core/contracts/server";',
    'export { createTovuErrorReporter } from "./server/runtime/composition/error-reporter.ts";',
  ].join("\n") });
  write({ file: path.join(desktop, "src/reporter.ts"), source: 'export * from "../../website/src/server/runtime/composition/error-reporter.ts";' });
  const staged = spawnSync(process.execPath, [path.join(desktop, "scripts/stage-website-shared.ts")], { encoding: "utf8" });
  assert.equal(staged.status, 0, staged.stderr);
  return path.join(desktop, "staging/website-shared");
}

test("shared website staging leaves Jini and Tovu contracts external instead of inlining another runtime", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "website-externals-"));
  try {
    const staged = stagedWebsite({ scratch });
    const source = fs.readFileSync(path.join(staged, "src/probe.ts"), "utf8");
    assert.doesNotMatch(source, /node_modules\/(?:@jini-ai|@tovu)\//);
    assert.match(source, /from ["']@jini-ai\/core\/contracts\/server["']/);
    assert.match(source, /from ["']@tovu\/contracts\//);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});

test("staged website and packaged shell share ClientFacingError and preserve 403 refusals without factory overrides", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "website-refusal-"));
  try {
    const staged = stagedWebsite({ scratch });
    const resources = path.join(scratch, "installed/Resources");
    const app = path.join(resources, "app.asar");
    fs.mkdirSync(app, { recursive: true });
    fs.cpSync(staged, path.join(resources, "website"), { recursive: true });
    fs.writeFileSync(path.join(app, "package.json"), '{"type":"module"}');
    fs.mkdirSync(path.join(app, "src"));
    fs.copyFileSync(path.join(DESKTOP, "src/website-shared-runtime.ts"), path.join(app, "src/website-shared-runtime.ts"));
    fs.symlinkSync(path.join(REPO, "node_modules"), path.join(app, "node_modules"), "junction");
    const hook = pathToFileURL(path.join(DESKTOP, "src/website-shared-runtime.ts")).href;
    const child = `
      import assert from 'node:assert/strict';
      import { installWebsiteSharedRuntime } from ${JSON.stringify(hook)};
      installWebsiteSharedRuntime({ appPath: ${JSON.stringify(app)}, resourcesPath: ${JSON.stringify(resources)} });
      const { ClientFacingError: ShellError } = await import('@jini-ai/core/contracts/server');
      const website = await import('../website/src/probe.ts');
      assert.equal(website.ClientFacingError, ShellError);
    `;
    const entry = path.join(app, "probe.mjs");
    fs.writeFileSync(entry, child);
    const run = spawnSync(process.execPath, ["--preserve-symlinks", entry], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const shippedCheck = spawnSync(process.execPath, ["--preserve-symlinks", "-e",
      `(async () => { ${buildWebsiteRuntimeCheck({ resourcesDir: resources })} })().catch(error => { console.error(error); process.exitCode = 1; });`,
    ], { encoding: "utf8" });
    assert.equal(shippedCheck.status, 0, shippedCheck.stderr);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});
