import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { COMPOSITION_DOMAINS, selectCompositionFiles } from "../real-composition-registry.js";
import { runCompositionDomain, type ExecuteTests } from "../run-real-composition-tests.js";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const prefix = "apps/website/src/server/__tests__/integration/";
const suffix = ".unrun.integration.test.ts";
const registered = fs.readFileSync(path.join(repoRoot, "development/UNRUN-TESTS.md"), "utf8");
const passingTap = "TAP version 13\n1..2\n# tests 2\n# suites 0\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n";

function fixture({ t }: { t: TestContext }, _optional = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-composition-registry-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "development"));
  fs.writeFileSync(path.join(root, "development/UNRUN-TESTS.md"), registered);
  for (const file of selectCompositionFiles({ repoRoot, domain: "all" })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "// Suite placeholder; the process port is injected.\n");
  }
  return root;
}

test("composition domains partition every website registry suite exactly once", () => {
  const all = selectCompositionFiles({ repoRoot, domain: "all" });
  const partitions = COMPOSITION_DOMAINS.flatMap(domain => selectCompositionFiles({ repoRoot, domain }));
  const onDisk = fs.readdirSync(path.join(repoRoot, prefix)).filter(file => file.endsWith(suffix)).map(file => prefix + file);
  assert.equal(all.length, 26);
  assert.equal(new Set(partitions).size, partitions.length, "no suite may run in two domains");
  assert.deepEqual(partitions.sort(), all);
  assert.deepEqual(all, onDisk.sort(), "no registered or authored website suite may disappear");
  assert.deepEqual(selectCompositionFiles({ repoRoot, domain: "boot" }), ["pglite-boot-owner", "site-reboot-persistence"].map(file => prefix + file + suffix));
  assert.equal(selectCompositionFiles({ repoRoot, domain: "auth-rbac" }).length, 5);
});

test("composition selection rejects unknown domains, unclassified entries and missing suites", t => {
  const root = fixture({ t });
  assert.throws(() => selectCompositionFiles({ repoRoot: root, domain: "auth" }), /Unknown composition domain: auth/);
  fs.appendFileSync(path.join(root, "development/UNRUN-TESTS.md"), `\n- ${prefix}new-feature${suffix} | new behaviour\n`);
  assert.throws(() => selectCompositionFiles({ repoRoot: root, domain: "boot" }), /Classify website registry suite: new-feature/);
  fs.writeFileSync(path.join(root, "development/UNRUN-TESTS.md"), registered);
  fs.unlinkSync(path.join(root, prefix + "site-reboot-persistence" + suffix));
  assert.throws(() => selectCompositionFiles({ repoRoot: root, domain: "boot" }), /Registered composition suite is missing: .*site-reboot-persistence/);
});

test("composition selection refuses suites absent from the registry", t => {
  const root = fixture({ t });
  fs.writeFileSync(path.join(root, prefix + "forgotten" + suffix), "");
  assert.throws(() => selectCompositionFiles({ repoRoot: root, domain: "boot" }), /Website suite is absent from UNRUN-TESTS.md: .*forgotten/);
});

test("composition runner records fresh passing TAP, exact files and a portable serial invocation", async t => {
  const root = fixture({ t });
  const execute: ExecuteTests = async ({ command, args, cwd }) => {
    assert.equal(command, process.execPath);
    assert.equal(cwd, root);
    assert.ok(args.includes("--test-concurrency=1"));
    assert.ok(args.includes("./development/test-support/composed-bundle-env.ts"));
    const files = selectCompositionFiles({ repoRoot: root, domain: "boot" });
    assert.deepEqual(args.slice(-files.length), files);
    const destination = args.find(arg => arg.startsWith("--test-reporter-destination="))!.split("=")[1];
    const summary = JSON.parse(fs.readFileSync(path.join(path.dirname(destination), "result.json"), "utf8"));
    assert.equal(summary.status, "running", "an interrupted run must not retain an old pass");
    assert.equal(fs.existsSync(destination), false, "remove old TAP before launch");
    fs.writeFileSync(destination, passingTap);
    return { exitCode: 0, signal: null };
  };
  const result = await runCompositionDomain({ repoRoot: root, domain: "boot" }, { execute });
  assert.equal(result.status, "passed");
  assert.equal(result.tests, 2);
  assert.deepEqual(result.files, selectCompositionFiles({ repoRoot: root, domain: "boot" }));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "test-results/real-composition/boot/result.json"), "utf8")), result);
});

for (const [name, tap, exitCode, signal] of [
  ["nonzero exit", passingTap, 1, null],
  ["signal", passingTap, null, "SIGTERM"],
  ["missing TAP", undefined, 0, null],
  ["empty TAP", "TAP version 13\n", 0, null],
  ["zero tests", passingTap.replace("# tests 2", "# tests 0"), 0, null],
  ["skipped test", passingTap.replace("# skipped 0", "# skipped 1"), 0, null],
  ["failed test", passingTap.replace("# fail 0", "# fail 1"), 0, null],
  ["cancelled test", passingTap.replace("# cancelled 0", "# cancelled 1"), 0, null],
  ["todo test", passingTap.replace("# todo 0", "# todo 1"), 0, null],
] as const) {
  test(`composition runner refuses to count ${name} as exercised`, async t => {
    const root = fixture({ t });
    const dir = path.join(root, "test-results/real-composition/boot");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "tests.tap"), passingTap);
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ status: "passed" }));
    const execute: ExecuteTests = async () => {
      if (tap !== undefined) fs.writeFileSync(path.join(dir, "tests.tap"), tap);
      return { exitCode, signal };
    };
    const result = await runCompositionDomain({ repoRoot: root, domain: "boot" }, { execute });
    assert.equal(result.status, "failed");
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.signal, signal);
  });
}

test("composition runner records a launch failure without preserving a previous pass", async t => {
  const root = fixture({ t });
  const dir = path.join(root, "test-results/real-composition/boot");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ status: "passed" }));
  fs.writeFileSync(path.join(dir, "tests.tap"), passingTap);
  const result = await runCompositionDomain({ repoRoot: root, domain: "boot" }, {
    execute: async () => { throw new Error("spawn failed"); },
  });
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, null);
  assert.equal(result.error, "Website composition Node launch failed (boot): spawn failed");
  assert.equal(fs.existsSync(path.join(dir, "tests.tap")), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")), result);
});

test("composition runner replaces stale passing evidence when registry validation fails", async t => {
  const root = fixture({ t });
  const dir = path.join(root, "test-results/real-composition/boot");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ status: "passed" }));
  fs.writeFileSync(path.join(dir, "tests.tap"), passingTap);
  fs.unlinkSync(path.join(root, prefix + "site-reboot-persistence" + suffix));
  const result = await runCompositionDomain({ repoRoot: root, domain: "boot" }, {
    execute: async () => { assert.fail("invalid registry must not launch Node"); },
  });
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /registry validation failed .*Registered composition suite is missing/);
  assert.equal(fs.existsSync(path.join(dir, "tests.tap")), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")), result);
});
