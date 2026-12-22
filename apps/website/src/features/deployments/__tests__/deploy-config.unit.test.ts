import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ValidationError } from "#src/platform/site-dir/index";

import { assertNoConfigInjection } from "@jini-ai/devops/deploy";
import { buildDeploymentDescriptor } from "../deploy-config.js";

const fail = ({ message }: { message: string }) => new ValidationError({ message });

/**
 * @file `buildDeploymentDescriptor`'s own derivation logic. Pins the values it derives from THIS
 * repo's real `Dockerfile`/`package.json`/`health.ts` today — same discipline `dockerfile.unit.test.ts`
 * already uses reading the repo-root Dockerfile directly rather than a fixture: if any of those
 * three files' relevant fields ever change shape, this test SHOULD fail loudly, forcing either the
 * extraction pattern or this pin to be updated deliberately, rather than silently drifting.
 */

test("buildDeploymentDescriptor: derives every field from the repo's own Dockerfile/package.json/health.ts", () => {
  const descriptor = buildDeploymentDescriptor();

  assert.equal(descriptor.appName, "tovu", "derived from package.json's name");
  assert.equal(descriptor.port, 3000, "derived from Dockerfile's `EXPOSE 3000`");
  assert.equal(descriptor.dockerfilePath, "Dockerfile", "same root Dockerfile the deployment editor owns");
  assert.equal(descriptor.volumeMountPath, "/workspace/Tovu/sites", "derived from Dockerfile's VOLUME");
  assert.equal(descriptor.volumeName, "tovu_sites", "default name derived from package.json");
  assert.equal(descriptor.healthCheckPath, "/readyz", "derived from the real registerReadyzRoute registration");
});

test("buildDeploymentDescriptor: secrets are declared by name only, with the boot-blocking/recommended split the boot gate code actually enforces", () => {
  const descriptor = buildDeploymentDescriptor();

  // 2026-09-09 site-key fix: TOVU_SITE_KEY moved from "recommended" to
  // "boot-blocking" — `production-readiness-gate.ts`'s `hasMissingIntegrationsSiteKey` now refuses
  // production boot when it is unset, closing the silent-rekey gap this test used to describe as
  // acceptable (an unset var used to boot fine and silently mint a fresh site key on every
  // container redeploy).
  assert.deepEqual(descriptor.secrets, [
    { name: "TOVU_ADMIN_PASSWORD", requirement: "boot-blocking" },
    { name: "ANALYTICS_ROOT_KEY_SEED", requirement: "boot-blocking" },
    { name: "TOVU_SITE_KEY", requirement: "boot-blocking" },
    // 2026-10-08 hardwiring audit #4: declared, but only a boot WARNING (site-key-derived fallback).
    { name: "COMMENTS_IP_SALT", requirement: "recommended" },
  ]);
  // Deliberately excluded — see deploy-config.ts's own REQUIRED_SECRETS doc for why.
  const names = descriptor.secrets.map((s) => s.name);
  assert.ok(!names.includes("TOVU_ADMIN_USER"));
  assert.ok(!names.includes("JINI_AGENT_DAEMON_PORT"));
});

test("buildDeploymentDescriptor: each boot-blocking env secret is one a real boot reads by that exact name", () => {
  // A rename once declared `ANALYTICS_ANALYTICS_SEED` while the gate still read
  // `ANALYTICS_ROOT_KEY_SEED`: an operator setting every declared secret got `dev-secret-placeholder`
  // and a refused boot. `TOVU_SITE_KEY` is resolved through `siteKeySources`, not a direct read.
  const source = (file: string) => readFileSync(path.join(process.cwd(), "apps/website/src", file), "utf8");
  const gate = source("server/runtime/boot/boot-readiness-gate.ts");
  // The owner password only seeds a first boot, so the first-owner seeder is its reader.
  const readers = gate + source("features/identity/first-owner-password.ts");
  const direct = buildDeploymentDescriptor().secrets.filter((s) => s.requirement === "boot-blocking" && s.name !== "TOVU_SITE_KEY");
  // Launch credentials are consumed from process.env; the gate must read its private startup snapshot.
  assert.ok(gate.includes("const env = startupSecretEnvironment({ env: process.env });"));
  assert.deepEqual(direct.filter((s) => !new RegExp(`(?<![\\w.])env\\.${s.name}(?!\\w)`).test(readers)).map((s) => s.name), []);
});

test("buildDeploymentDescriptor: called twice returns the same values (no hidden mutable state)", () => {
  const first = buildDeploymentDescriptor();
  const second = buildDeploymentDescriptor();
  assert.deepEqual(first, second);
});

test("buildDeploymentDescriptor refuses source format drift instead of guessing a missing port", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "tovu-deploy-descriptor-"));
  t.mock.method(process, "cwd", () => root);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "Dockerfile"), "FROM node:22\n# EXPOSE removed\n");
  writeFileSync(path.join(root, "package.json"), '{"name":"fixture"}\n');
  const routePath = path.join(root, "apps/website/src/server/inbound/public-http/routes/ops/health.ts");
  mkdirSync(path.dirname(routePath), { recursive: true });
  writeFileSync(routePath, 'export const registerReadyzRoute = () => app.get("/readyz", handler);');
  assert.throws(() => buildDeploymentDescriptor(), { message: "tovu deploy config: could not derive the container port from Dockerfile (EXPOSE line) — its format changed since deploy-config.ts's extraction pattern was written. Update the pattern in deploy-config.ts to match the new format, or hardcode the value there instead with a comment explaining why it can no longer be derived." });
});

/**
 * `assertNoConfigInjection` is a guard: it must actually be able to fail. Direct coverage of the
 * guard itself, in addition to the exact-string regressions already exercised end-to-end through
 * `agent-plugins/__tests__/unit/bundled-deploy-config-{render,fly}.unit.test.ts` — each of this function's
 * three checks proven to throw, plus the happy path proven NOT to throw.
 */
test("assertNoConfigInjection: a safe value never throws", () => {
  assert.doesNotThrow(() => assertNoConfigInjection({ fieldLabel: "field", value: "acme-app_1", fail }));
});

test("assertNoConfigInjection: a quote/newline/CR throws with exact text", () => {
  assert.throws(
    () => assertNoConfigInjection({ fieldLabel: "field", value: 'evil"value', fail }),
    (err: unknown) =>
      err instanceof ValidationError &&
      err.message === 'field ("evil\\"value") contains a quote or newline character, which would corrupt the generated config file',
  );
});

test("assertNoConfigInjection: a YAML-significant character throws with exact text", () => {
  assert.throws(
    () => assertNoConfigInjection({ fieldLabel: "field", value: "evil:value", fail }),
    (err: unknown) =>
      err instanceof ValidationError &&
      err.message ===
        'field ("evil:value") contains a YAML-significant character (one of : # { [ & *), which would corrupt an unquoted YAML scalar in the generated config file',
  );
});

test("assertNoConfigInjection: a leading hyphen or surrounding whitespace throws with exact text", () => {
  assert.throws(
    () => assertNoConfigInjection({ fieldLabel: "field", value: "-evil", fail }),
    (err: unknown) =>
      err instanceof ValidationError &&
      err.message ===
        'field ("-evil") starts with "-" or has leading/trailing whitespace, which would corrupt an unquoted YAML scalar in the generated config file',
  );
  assert.throws(
    () => assertNoConfigInjection({ fieldLabel: "field", value: " evil ", fail }),
    (err: unknown) =>
      err instanceof ValidationError &&
      err.message ===
        'field (" evil ") starts with "-" or has leading/trailing whitespace, which would corrupt an unquoted YAML scalar in the generated config file',
  );
});

test("assertNoConfigInjection rejects every quoted-sink and YAML indicator character independently", () => {
  for (const character of ['"', "\n", "\r"]) {
    const value = `before${character}after`;
    assert.throws(() => assertNoConfigInjection({ fieldLabel: "field", value, fail }), error => error instanceof ValidationError && error.message === `field (${JSON.stringify(value)}) contains a quote or newline character, which would corrupt the generated config file`);
  }
  for (const character of [":", "#", "{", "[", "&", "*"]) {
    const value = `before${character}after`;
    assert.throws(() => assertNoConfigInjection({ fieldLabel: "field", value, fail }), error => error instanceof ValidationError && error.message === `field (${JSON.stringify(value)}) contains a YAML-significant character (one of : # { [ & *), which would corrupt an unquoted YAML scalar in the generated config file`);
  }
});


test("buildDeploymentDescriptor needs no generated config and derives volume/name changes from source", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "tovu-deploy-no-config-"));
  t.mock.method(process, "cwd", () => root);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "Dockerfile"), 'FROM node:24\nVOLUME ["/data/sites"]\nEXPOSE 4321\n');
  writeFileSync(path.join(root, "package.json"), '{\n  "name": "fixture"\n}\n');
  const routePath = path.join(root, "apps/website/src/server/inbound/public-http/routes/ops/health.ts");
  mkdirSync(path.dirname(routePath), { recursive: true });
  writeFileSync(routePath, 'export const registerReadyzRoute = () => app.get("/is-ready", handler);');
  assert.deepEqual(buildDeploymentDescriptor(), {
    appName: "fixture", port: 4321, dockerfilePath: "Dockerfile",
    volumeMountPath: "/data/sites", volumeName: "fixture_sites", healthCheckPath: "/is-ready",
    secrets: [
      { name: "TOVU_ADMIN_PASSWORD", requirement: "boot-blocking" },
      { name: "ANALYTICS_ROOT_KEY_SEED", requirement: "boot-blocking" },
      { name: "TOVU_SITE_KEY", requirement: "boot-blocking" },
      { name: "COMMENTS_IP_SALT", requirement: "recommended" },
    ],
  });
});
