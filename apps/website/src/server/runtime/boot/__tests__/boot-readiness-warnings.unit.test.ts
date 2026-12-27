import assert from "node:assert/strict";
import test from "node:test";

import { collectBootReadinessWarnings, detectDeploymentSignals, warnOnBootReadinessGaps } from "../boot-readiness-warnings.js";
import { evaluateHostSignals } from "@tovu/contracts/host-signals";
import { resolveAgentPermissionMode } from "#src/contracts/core/agent-permission-mode";

/**
 * @file Boot-readiness WARNINGS (2026-10-08 hardwiring audit #4/#5). Pure collectors plus the
 * never-throwing emitter, all over injected env / file-probe / log ports — no real filesystem,
 * console or process env is read, except by the single "default wiring" test, which pins the
 * process env to a combination whose output no container marker on the machine can change.
 */

const DEPLOYED_LOCAL =
  '[boot-readiness] WARNING: this server looks deployed (NODE_ENV=production, container (/.dockerenv)) but TOVU_RUNTIME_MODE is not "production": ' +
  'production boot checks are off and the assistant agent runs with permission mode "bypass". Set TOVU_RUNTIME_MODE=production (example.conf and docker-compose.yml already do).';
const SALT_UNSET =
  "[boot-readiness] WARNING: COMMENTS_IP_SALT is not set: comment IP hashes are salted with a value derived from the site key, " +
  "so rotating the site key changes them. Set COMMENTS_IP_SALT to a long random value to pin it.";

const noFiles = () => false;
const declaration = { deploymentAdvice: "Set TOVU_RUNTIME_MODE=production (example.conf and docker-compose.yml already do).", signals: [
  { env: "EXAMPLE_APP", facts: { hosted: true, nativeToolsRestricted: true }, label: "Example host" },
] };
const noHostSignals = evaluateHostSignals({ env: {}, declaration });
const hostSignals = evaluateHostSignals({ env: { EXAMPLE_APP: "site" }, declaration });

test("detectDeploymentSignals: a plain dev shell and a desktop-spawned site report nothing", () => {
  assert.deepEqual(detectDeploymentSignals({ env: {} }, { hostSignals: noHostSignals, pathExists: noFiles }), []);
  assert.deepEqual(detectDeploymentSignals({ env: { NODE_ENV: "development" } }, { hostSignals: noHostSignals, pathExists: noFiles }), []);
});

test("detectDeploymentSignals: names every deployment fact it found, in a fixed order", () => {
  const probed: string[] = [];
  const signals = detectDeploymentSignals(
    { env: { NODE_ENV: "production", KUBERNETES_SERVICE_HOST: "10.0.0.1", EXAMPLE_APP: "tovu" } },
    { hostSignals, pathExists: (path) => { probed.push(path); return true; } }
  );
  assert.deepEqual(signals, ["NODE_ENV=production", "container (/.dockerenv)", "container (/run/.containerenv)", "Kubernetes (KUBERNETES_SERVICE_HOST)", "Example host"]);
  assert.deepEqual(probed, ["/.dockerenv", "/run/.containerenv"]);
});

for (const scenario of [
  { name: "Docker marker", marker: "/.dockerenv", env: {}, expected: "container (/.dockerenv)" },
  { name: "Podman marker", marker: "/run/.containerenv", env: {}, expected: "container (/run/.containerenv)" },
  { name: "Kubernetes environment", marker: undefined, env: { KUBERNETES_SERVICE_HOST: "10.0.0.1" }, expected: "Kubernetes (KUBERNETES_SERVICE_HOST)" },
] as const) {
  test(`detectDeploymentSignals: ${scenario.name} alone identifies a deployment without NODE_ENV`, () => {
    const probed: string[] = [];
    assert.deepEqual(detectDeploymentSignals({ env: scenario.env }, {
      hostSignals: noHostSignals,
      pathExists: (marker) => { probed.push(marker); return marker === scenario.marker; },
    }), [scenario.expected]);
    assert.deepEqual(probed, ["/.dockerenv", "/run/.containerenv"]);
  });
}

test("collectBootReadinessWarnings: deployed + local mode warns, naming the bypass agent mode", () => {
  assert.deepEqual(
    collectBootReadinessWarnings({ env: {}, mode: "local", deploymentSignals: ["NODE_ENV=production", "container (/.dockerenv)"], agentPermissionMode: "bypass" }, { hostSignals: noHostSignals }),
    [DEPLOYED_LOCAL]
  );
});

test("collectBootReadinessWarnings: an explicitly restricted agent drops only the bypass clause", () => {
  assert.deepEqual(
    collectBootReadinessWarnings({ env: {}, mode: "local", deploymentSignals: ["Example host"], agentPermissionMode: "restricted" }, { hostSignals: noHostSignals }),
    ['[boot-readiness] WARNING: this server looks deployed (Example host) but TOVU_RUNTIME_MODE is not "production": production boot checks are off. Set TOVU_RUNTIME_MODE=production (example.conf and docker-compose.yml already do).']
  );
});

test("collectBootReadinessWarnings: local dev (no signals) is silent, whatever COMMENTS_IP_SALT is", () => {
  assert.deepEqual(collectBootReadinessWarnings({ env: {}, mode: "local", deploymentSignals: [], agentPermissionMode: "bypass" }, { hostSignals: noHostSignals }), []);
});

test("missing host advice retains the complete legacy warning independently of plugin discovery", () => {
  const empty = evaluateHostSignals({ env: {}, declaration: { signals: [] } });
  assert.deepEqual(collectBootReadinessWarnings({ env: {}, mode: "local", deploymentSignals: ["container (/.dockerenv)"], agentPermissionMode: "restricted" }, { hostSignals: empty }), [
    '[boot-readiness] WARNING: this server looks deployed (container (/.dockerenv)) but TOVU_RUNTIME_MODE is not "production": production boot checks are off. Set TOVU_RUNTIME_MODE=production (fly.toml and docker-compose.yml already do).',
  ]);
  const lines: string[] = [];
  warnOnBootReadinessGaps({ env: { TOVU_RUNTIME_MODE: "production", COMMENTS_IP_SALT: "pinned" }, hostSignals: empty, pathExists: noFiles, log: line => lines.push(line) });
  assert.deepEqual(lines, []);
});

test("collectBootReadinessWarnings: production without COMMENTS_IP_SALT warns once; a pinned salt or deploy signals in production add nothing", () => {
  assert.deepEqual(collectBootReadinessWarnings({ env: {}, mode: "production", deploymentSignals: ["NODE_ENV=production"], agentPermissionMode: "restricted" }, { hostSignals: noHostSignals }), [SALT_UNSET]);
  assert.deepEqual(collectBootReadinessWarnings({ env: { COMMENTS_IP_SALT: "   " }, mode: "production", deploymentSignals: [], agentPermissionMode: "restricted" }, { hostSignals: noHostSignals }), [SALT_UNSET]);
  assert.deepEqual(collectBootReadinessWarnings({ env: { COMMENTS_IP_SALT: "pinned-salt-fixture" }, mode: "production", deploymentSignals: ["NODE_ENV=production"], agentPermissionMode: "restricted" }, { hostSignals: noHostSignals }), []);
});

test("warnOnBootReadinessGaps: wires the real mode and agent resolvers over the injected env", () => {
  const lines: string[] = [];
  warnOnBootReadinessGaps({ hostSignals: noHostSignals, env: { NODE_ENV: "production" }, pathExists: (path) => path === "/.dockerenv", log: (line) => lines.push(line) });
  assert.deepEqual(lines, [DEPLOYED_LOCAL]);

  const production: string[] = [];
  warnOnBootReadinessGaps({ hostSignals: noHostSignals, env: { NODE_ENV: "production", TOVU_RUNTIME_MODE: "production" }, pathExists: noFiles, log: (line) => production.push(line) });
  assert.deepEqual(production, [SALT_UNSET]);
});

test("warnOnBootReadinessGaps: never throws, even when the probe and the log sink both throw", () => {
  assert.doesNotThrow(() => warnOnBootReadinessGaps({ hostSignals: noHostSignals,
    env: { NODE_ENV: "production" },
    pathExists: () => { throw new Error("probe failed"); },
    log: () => { throw new Error("stderr closed"); },
  }));
  assert.doesNotThrow(() => warnOnBootReadinessGaps({ hostSignals: noHostSignals, env: { NODE_ENV: "production" }, pathExists: noFiles, log: () => { throw new Error("stderr closed"); } }));
});

test("resolveAgentPermissionMode: local overrides win; production always stays restricted", () => {
  assert.equal(resolveAgentPermissionMode({ env: {} }), "bypass");
  assert.equal(resolveAgentPermissionMode({ env: { NODE_ENV: "production" } }), "bypass", "NODE_ENV never changes the mode (INV-02)");
  assert.equal(resolveAgentPermissionMode({ env: { TOVU_RUNTIME_MODE: "production" } }), "restricted");
  assert.equal(resolveAgentPermissionMode({ env: { TOVU_RUNTIME_MODE: "production", TOVU_AGENT_PERMISSION_MODE: "bypass" } }), "restricted");
  assert.equal(resolveAgentPermissionMode({ env: { TOVU_AGENT_PERMISSION_MODE: "restricted" } }), "restricted");
});

test("resolveAgentPermissionMode: an unrecognized permission override follows the runtime's safe default", () => {
  for (const override of ["", "BYPASS", "restrictedd"]) {
    assert.equal(resolveAgentPermissionMode({ env: { TOVU_AGENT_PERMISSION_MODE: override } }, {}), "bypass");
    assert.equal(resolveAgentPermissionMode({ env: { TOVU_AGENT_PERMISSION_MODE: override, TOVU_RUNTIME_MODE: "production" } }, {}), "restricted");
  }
});

test("warnOnBootReadinessGaps: with no injected ports it reads process.env, probes the real filesystem and writes to console.warn", (t) => {
  const saved = { mode: process.env.TOVU_RUNTIME_MODE, salt: process.env.COMMENTS_IP_SALT };
  t.after(() => {
    for (const [key, value] of [["TOVU_RUNTIME_MODE", saved.mode], ["COMMENTS_IP_SALT", saved.salt]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  // Production mode silences the deploy-signal warning whatever the real marker files say, and an
  // unset salt always warns — so the expected output is the same on any machine.
  process.env.TOVU_RUNTIME_MODE = "production";
  delete process.env.COMMENTS_IP_SALT;
  const warn = t.mock.method(console, "warn", () => {});
  warnOnBootReadinessGaps();
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [[SALT_UNSET]]);
});

test("detectDeploymentSignals: with no injected host signals the bundled host manifests label the env they own", () => {
  assert.deepEqual(detectDeploymentSignals({ env: { FLY_APP_NAME: "site", NODE_ENV: "production" } }, { pathExists: noFiles }), ["NODE_ENV=production", "Fly.io (FLY_APP_NAME)"]);
  assert.deepEqual(detectDeploymentSignals({ env: {} }, { pathExists: noFiles }), []);
});

test("collectBootReadinessWarnings: with no injected host signals the deployed warning carries the bundled deployment advice", () => {
  assert.deepEqual(collectBootReadinessWarnings({ env: { FLY_APP_NAME: "site" }, mode: "local", deploymentSignals: ["Fly.io (FLY_APP_NAME)"], agentPermissionMode: "restricted" }), [
    '[boot-readiness] WARNING: this server looks deployed (Fly.io (FLY_APP_NAME)) but TOVU_RUNTIME_MODE is not "production": production boot checks are off. Set TOVU_RUNTIME_MODE=production (fly.toml and docker-compose.yml already do).',
  ]);
});

test("warnOnBootReadinessGaps: a check that cannot finish is logged instead of passing silently", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  warnOnBootReadinessGaps({ env: {}, hostSignals: noHostSignals, pathExists: () => { throw new Error("probe failed"); } });
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(String(warn.mock.calls[0]!.arguments[0])), {
    level: "warn", event: "server.readiness", errorCode: null, message: "The readiness check did not finish", error: "Error",
  });
});
