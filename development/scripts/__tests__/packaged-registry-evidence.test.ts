import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { capturePackagedBundleIdentity, recordPackagedBundleEvidence } from "../../e2e/support/packaged-desktop-evidence.js";

function bundleFixture({ t }: { t: { after: (cleanup: () => void) => void } }, _optional = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "tovu-packaged-registry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundlePath = path.join(root, "Tovu.app");
  const executablePath = path.join(bundlePath, "Contents/MacOS/Tovu");
  const payloadRoot = path.join(bundlePath, "Contents/Resources/tovu");
  mkdirSync(path.dirname(executablePath), { recursive: true });
  mkdirSync(payloadRoot, { recursive: true });
  writeFileSync(executablePath, "fixture executable", { mode: 0o755 });
  writeFileSync(path.join(bundlePath, "Contents/Info.plist"), "fixture plist");
  writeFileSync(path.join(payloadRoot, "server.js"), "fixture server");
  return { root, app: { inputPath: bundlePath, bundlePath, executablePath, payloadRoot, version: "0.1.13" } };
}

test("packaged identity covers the shipped shell, server payload and permissions without recording local paths", (t) => {
  const { root, app } = bundleFixture({ t });
  const before = capturePackagedBundleIdentity({ app });
  assert.equal(before.version, "0.1.13");
  assert.equal(before.bundleName, "Tovu.app");
  assert.equal(before.executable, "Contents/MacOS/Tovu");
  assert.equal(before.files, 3);
  assert.match(before.bundleSha256, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(before).includes(root), false);
  assert.deepEqual(capturePackagedBundleIdentity({ app }), before);
  writeFileSync(path.join(app.payloadRoot, "server.js"), "different server");
  const changedPayload = capturePackagedBundleIdentity({ app });
  assert.notEqual(changedPayload.bundleSha256, before.bundleSha256);
  writeFileSync(app.executablePath, "different executable");
  const changedShell = capturePackagedBundleIdentity({ app });
  assert.notEqual(changedShell.bundleSha256, changedPayload.bundleSha256);
  chmodSync(app.executablePath, 0o700);
  assert.notEqual(capturePackagedBundleIdentity({ app }).bundleSha256, changedShell.bundleSha256);
});

test("packaged identity records symlink targets without following framework cycles", (t) => {
  const { app } = bundleFixture({ t });
  const plain = capturePackagedBundleIdentity({ app });
  symlinkSync("..", path.join(app.payloadRoot, "cycle"));
  const linked = capturePackagedBundleIdentity({ app });
  assert.notEqual(linked.bundleSha256, plain.bundleSha256);
  assert.equal(linked.files, plain.files);
  assert.deepEqual(capturePackagedBundleIdentity({ app }), linked);
});

test("only strict packaged global setup records bundle identity and requires an evidence path", (t) => {
  const { root, app } = bundleFixture({ t });
  const output = path.join(root, "packaged-desktop.json");
  assert.equal(recordPackagedBundleEvidence({ app, env: {} }), undefined);
  assert.throws(() => recordPackagedBundleEvidence({ app, env: { TOVU_E2E_REGISTRY_STAGE: "packaged-desktop" } }),
    /packaged registry.*evidence/i);
  const env = { TOVU_E2E_REGISTRY_STAGE: "packaged-desktop", TOVU_E2E_REGISTRY_EVIDENCE: output };
  recordPackagedBundleEvidence({ app, env });
  const identity = JSON.parse(readFileSync(path.join(root, "packaged-bundle.json"), "utf8"));
  assert.deepEqual(identity, capturePackagedBundleIdentity({ app }));
});
