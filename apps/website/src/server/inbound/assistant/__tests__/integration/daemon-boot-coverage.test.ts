import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { preserveDaemonBootCoverage } from "./daemon-boot-coverage.js";

function fixture({ t }: { t: TestContext }, _optional = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "tovu-daemon-coverage-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const coverageDir = path.join(root, "child");
  mkdirSync(coverageDir);
  return {
    root,
    input: {
      coverageDir, scenario: "stdin-eof" as const, pid: 321,
      entryPath: path.join(root, "agent-daemon-server.ts"), exitCode: 0, signalCode: null,
    },
    options: { artifactRoot: path.join(root, "artifacts"), parentCoverageDir: path.join(root, "parent") },
  };
}

function writeProfile({ input, name = "coverage-321-100-0.json", entry = true }: {
  input: ReturnType<typeof fixture>["input"]; name?: string; entry?: boolean;
}, _optional = {}) {
  const image = JSON.stringify({
    result: [{
      scriptId: "7", url: entry ? pathToFileURL(input.entryPath).href : "node:events",
      functions: [{ functionName: "exitDaemon", isBlockCoverage: true,
        ranges: [{ startOffset: 0, endOffset: 20, count: 1 }] }],
    }],
    "source-map-cache": { [pathToFileURL(input.entryPath).href]: { data: { version: 3, mappings: "AAAA" } } },
  });
  writeFileSync(path.join(input.coverageDir, name), image);
  return image;
}

test("daemon coverage capture is opt-in and does not read a missing worker directory", (t) => {
  const { input, options } = fixture({ t });
  rmSync(input.coverageDir, { recursive: true });
  assert.equal(preserveDaemonBootCoverage(input, { ...options, artifactRoot: "" }), undefined);
  assert.deepEqual(readdirSync(path.dirname(options.artifactRoot)), []);
});

test("daemon capture preserves only its PID images, source maps and scenario attribution before cleanup", (t) => {
  const { input, options } = fixture({ t });
  const first = writeProfile({ input });
  const second = writeProfile({ input, name: "coverage-321-101-1.json", entry: false });
  writeProfile({ input, name: "coverage-3210-102-0.json" });
  writeFileSync(path.join(input.coverageDir, "coverage-999-103-0.json"), "not this daemon's JSON");
  writeFileSync(path.join(input.coverageDir, "unrelated.json"), "do not copy");
  mkdirSync(options.parentCoverageDir);
  writeFileSync(path.join(options.parentCoverageDir, "coverage-parent.json"), "parent image");

  const destination = preserveDaemonBootCoverage(input, options);
  assert.ok(destination, "opted-in capture returns its persistent artifact directory");
  rmSync(input.coverageDir, { recursive: true });
  assert.deepEqual(readdirSync(destination).sort(), ["coverage-321-100-0.json", "coverage-321-101-1.json", "manifest.json"]);
  assert.equal(readFileSync(path.join(destination, "coverage-321-100-0.json"), "utf8"), first);
  assert.equal(readFileSync(path.join(destination, "coverage-321-101-1.json"), "utf8"), second);
  assert.deepEqual(JSON.parse(readFileSync(path.join(destination, "manifest.json"), "utf8")), {
    version: 1, scenario: "stdin-eof", pid: 321, entryUrl: pathToFileURL(input.entryPath).href,
    exitCode: 0, signalCode: null,
    profiles: ["coverage-321-100-0.json", "coverage-321-101-1.json"],
    entryProfiles: ["coverage-321-100-0.json"],
  });
  assert.deepEqual(readdirSync(options.parentCoverageDir), ["coverage-parent.json"]);
  assert.equal(readFileSync(path.join(options.parentCoverageDir, "coverage-parent.json"), "utf8"), "parent image");
});

test("repeated daemon scenarios keep separate artifacts and preserve nonzero shutdown attribution", (t) => {
  const { input, options } = fixture({ t });
  writeProfile({ input });
  const failed = { ...input, scenario: "invalid-port" as const, exitCode: 1 };
  const first = preserveDaemonBootCoverage(failed, options);
  const second = preserveDaemonBootCoverage(failed, options);
  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first, second, "rerunning a scenario must not overwrite its first evidence");
  for (const destination of [first, second]) {
    const manifest = JSON.parse(readFileSync(path.join(destination, "manifest.json"), "utf8"));
    assert.equal(manifest.scenario, "invalid-port");
    assert.equal(manifest.exitCode, 1);
  }
});

for (const relation of ["same", "descendant", "ancestor", "symlink"] as const) {
  test(`daemon capture refuses an artifact root that is a ${relation} of parent aggregation`, (t) => {
    const { root, input, options: baseOptions } = fixture({ t });
    const options = { ...baseOptions, parentCoverageDir: path.join(root, "aggregate", "parent") };
    writeProfile({ input });
    mkdirSync(options.parentCoverageDir, { recursive: true });
    const roots = {
      same: options.parentCoverageDir,
      descendant: path.join(options.parentCoverageDir, "not-created", "daemon"),
      ancestor: path.dirname(options.parentCoverageDir),
      symlink: path.join(root, "alias"),
    };
    if (relation === "symlink") symlinkSync(options.parentCoverageDir, roots.symlink, "dir");
    assert.throws(() => preserveDaemonBootCoverage(input, { ...options, artifactRoot: roots[relation] }),
      /Daemon boot artifacts must be separate from parent coverage/);
    assert.deepEqual(readdirSync(options.parentCoverageDir), [], "refusal must not place child images in parent coverage");
    assert.deepEqual(readdirSync(input.coverageDir), ["coverage-321-100-0.json"]);
  });
}

for (const relation of ["same", "descendant", "ancestor"] as const) {
  test(`daemon capture refuses an artifact root that is a ${relation} of its temporary source`, (t) => {
    const { root, input, options } = fixture({ t });
    writeProfile({ input });
    const roots = { same: input.coverageDir, descendant: path.join(input.coverageDir, "saved"), ancestor: root };
    assert.throws(() => preserveDaemonBootCoverage(input, { ...options, artifactRoot: roots[relation] }),
      /Daemon boot artifacts must be separate from temporary child coverage/);
    assert.deepEqual(readdirSync(input.coverageDir), ["coverage-321-100-0.json"]);
  });
}

test("daemon capture rejects another PID's evidence even when it contains the correct entry", (t) => {
  const { input, options } = fixture({ t });
  writeProfile({ input, name: "coverage-999-100-0.json" });
  assert.throws(() => preserveDaemonBootCoverage(input, options), /No V8 coverage images for daemon PID 321/);
  assert.deepEqual(readdirSync(path.dirname(options.artifactRoot)), ["child"]);
});

test("daemon capture refuses an unattributed child without creating artifacts", (t) => {
  const { input, options } = fixture({ t });
  writeProfile({ input });
  assert.throws(() => preserveDaemonBootCoverage({ ...input, pid: undefined }, options),
    /Daemon boot coverage cannot attribute a child without a PID/);
  assert.deepEqual(readdirSync(path.dirname(options.artifactRoot)), ["child"]);
});

test("daemon capture rejects images without the daemon entry instead of claiming startup coverage", (t) => {
  const { input, options } = fixture({ t });
  writeProfile({ input, entry: false });
  assert.throws(() => preserveDaemonBootCoverage(input, options), /No daemon entry point in V8 coverage for PID 321/);
  assert.deepEqual(readdirSync(path.dirname(options.artifactRoot)), ["child"]);
});

for (const content of ["{truncated", '{"result":null}', '{"result":[null]}']) {
  test(`daemon capture reports unreadable V8 evidence: ${content}`, (t) => {
    const { input, options } = fixture({ t });
    writeFileSync(path.join(input.coverageDir, "coverage-321-100-0.json"), content);
    assert.throws(() => preserveDaemonBootCoverage(input, options),
      /Unreadable daemon V8 image coverage-321-100-0.json/);
    assert.deepEqual(readdirSync(path.dirname(options.artifactRoot)), ["child"]);
  });
}
