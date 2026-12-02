import assert from "node:assert/strict";
import test from "node:test";
import type { DeployTargetRegistry, LoadedDeployTarget } from "@jini-ai/devops/deploy/site/deploy-targets/types";
import { missingRequiredFieldMessage, planStaticPublish, readStaticPublishConfig, unknownTargetMessage } from "@jini-ai/devops/deploy/site/static-publish/adapter";
import type { StaticPublishConfig } from "@jini-ai/devops/deploy/site/static-publish/types";

/** The pure planning helpers every publish path shares: field presence, module validation, base path and config reading. */
function host(module: Partial<LoadedDeployTarget["module"]> = {}): LoadedDeployTarget {
  return {
    pluginId: "fixture",
    descriptor: { id: "fixture-host", label: "Fixture", module: "targets/fixture.mjs", configFields: [
      { name: "bucket", label: "Bucket", required: true },
      { name: "prefix", label: "Prefix", required: false },
    ] },
    module: { create: () => assert.fail("planning never builds a target"), ...module },
  };
}
const registryOf = (...targets: LoadedDeployTarget[]): DeployTargetRegistry => ({ get: id => targets.find(t => t.descriptor.id === id), list: () => targets, refusals: [] });
const config = (fields: Record<string, string>) => ({ target: "fixture-host", ...fields }) as StaticPublishConfig;

test("planStaticPublish refuses unavailable hosts and missing fields, and honors module validation", () => {
  assert.deepEqual(planStaticPublish({ registry: registryOf(), config: config({ bucket: "b" }) }), { ok: false, message: "publish target 'fixture-host' is not available: no publish targets are installed (turn on a hosting plugin under Agent Plugins)" });
  assert.deepEqual(planStaticPublish({ registry: registryOf(host()), config: { target: "elsewhere" } as StaticPublishConfig }), { ok: false, message: "publish target 'elsewhere' is not available; choose one of: fixture-host" });
  for (const fields of [{}, { bucket: "   " }] as Record<string, string>[]) {
    assert.deepEqual(planStaticPublish({ registry: registryOf(host()), config: config(fields) }), { ok: false, message: "'bucket' (non-empty string) is required for target 'fixture-host'" });
  }
  const validating = host({ validateConfig: cfg => (cfg.bucket === "Bad" ? "bucket must be lowercase" : null) });
  assert.deepEqual(planStaticPublish({ registry: registryOf(validating), config: config({ bucket: "Bad" }) }), { ok: false, message: "bucket must be lowercase" });
  assert.deepEqual(planStaticPublish({ registry: registryOf(validating), config: config({ bucket: "good" }) }), { ok: true, target: validating });
});

test("planStaticPublish returns the target and only a base path the module supplies", () => {
  const plain = host();
  assert.deepEqual(planStaticPublish({ registry: registryOf(plain), config: config({ bucket: "b" }) }), { ok: true, target: plain });
  const pathed = host({ basePath: cfg => `/${String(cfg.prefix ?? "")}` });
  assert.deepEqual(planStaticPublish({ registry: registryOf(pathed), config: config({ bucket: "b", prefix: "docs" }) }), { ok: true, target: pathed, basePath: "/docs" });
  assert.deepEqual(planStaticPublish({ registry: registryOf(pathed), config: config({ bucket: "b" }) }), { ok: true, target: pathed, basePath: "/" });
  assert.equal(missingRequiredFieldMessage({ target: plain, config: config({ bucket: "b" }) }), null);
});

test("readStaticPublishConfig keeps declared string fields, refuses non-strings in JSON mode, and drops unknown keys", () => {
  const target = host();
  assert.deepEqual(readStaticPublishConfig({ target, raw: { bucket: "b", prefix: "", extra: "dropped" }, options: { blankAsAbsent: false } }), { ok: true, config: { target: "fixture-host", bucket: "b", prefix: "" } });
  assert.deepEqual(readStaticPublishConfig({ target, raw: { bucket: "b", prefix: "" }, options: { blankAsAbsent: true } }), { ok: true, config: { target: "fixture-host", bucket: "b" } });
  assert.deepEqual(readStaticPublishConfig({ target, raw: { bucket: 7 }, options: { blankAsAbsent: false } }), { ok: false, message: "'bucket' must be a string" });
  assert.equal(unknownTargetMessage({ registry: registryOf(target), targetId: "x".repeat(80) }), `publish target '${"x".repeat(64)}' is not available; choose one of: fixture-host`);
});

test("T24: blankAsAbsent refuses non-string declared fields instead of silently dropping them", () => {
  const target = host();
  for (const field of ["bucket", "prefix"]) {
    assert.deepEqual(
      readStaticPublishConfig({ target, raw: { bucket: "b", [field]: 7 }, options: { blankAsAbsent: true } }),
      { ok: false, message: `'${field}' must be a string` },
    );
  }
});
