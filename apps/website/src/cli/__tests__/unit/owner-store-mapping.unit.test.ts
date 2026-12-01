import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { mapOwnerApiKey } from "../../commands/owner-store-mapping.js";

test("a legacy GitHub key cannot import when the bundled provider is absent", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "owner-store-mapping-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const old = process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR;
  process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR = root;
  t.after(() => {
    if (old === undefined) delete process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR;
    else process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR = old;
  });
  await assert.rejects(mapOwnerApiKey({
    row: { kind: "source-control", provider: "github", label: "Old GitHub", meta: {} },
    payload: { token: "fixture-key-not-for-output" },
  }), {
    name: "ToolInputError",
    message: "This older source-control key cannot be imported. Save a replacement in Shared Keys. Details: P25_IMPORT_SOURCE_CONTROL_PAYLOAD; secret values omitted.",
  });
});

test("legacy GitHub mapping uses the bundled provider origin and rejects malformed payloads", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "owner-store-mapping-provider-"));
  const old = process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR;
  t.after(async () => {
    if (old === undefined) delete process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR;
    else process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR = old;
    await rm(root, { recursive: true, force: true });
  });
  const plugin = path.join(root, "example-git");
  await mkdir(plugin);
  await writeFile(path.join(plugin, "plugin.json"), "{}");
  await writeFile(path.join(plugin, "jini-source-control.json"), JSON.stringify({ schemaVersion: 1,
    providers: [{ id: "github", label: "Fixture Git", apiOrigin: "https://git.fixture.test", module: "provider.mjs" }],
  }));
  await writeFile(path.join(plugin, "provider.mjs"), "export default { create() { return {}; } };\n");
  process.env.TOVU_BUNDLED_AGENT_PLUGINS_DIR = root;
  const row = { kind: "source-control" as const, provider: "github", label: "Old GitHub", meta: { legacy: true } };
  const payload = { token: "fixture-private-key", legacyExtra: "discard-me" };
  assert.deepEqual(await mapOwnerApiKey({ row, payload }), {
    kind: "vendor", provider: null, label: "github",
    meta: { credentialType: "custom", worksFor: ["github"], category: "source-control",
      baseUrl: "https://git.fixture.test", additionalHosts: [], username: null },
    payload: { token: "fixture-private-key" },
  });
  assert.deepEqual(row.meta, { legacy: true });
  assert.deepEqual(payload, { token: "fixture-private-key", legacyExtra: "discard-me" });
  for (const invalid of [null, {}, { token: 7 }]) {
    await assert.rejects(mapOwnerApiKey({ row, payload: invalid }), {
      name: "ToolInputError",
      message: "This older source-control key cannot be imported. Save a replacement in Shared Keys. Details: P25_IMPORT_SOURCE_CONTROL_PAYLOAD; secret values omitted.",
    });
  }
});

test("unmapped source-control and ordinary vendor keys preserve their metadata and payload", async () => {
  for (const row of [
    { kind: "vendor" as const, provider: "github", label: "Vendor key", meta: { custom: true } },
    { kind: "source-control" as const, provider: null, label: "Unknown provider", meta: { custom: false } },
    { kind: "source-control" as const, provider: "fixture-git", label: "Other host", meta: {} },
  ]) {
    const payload = { token: "fixture-token", companion: "kept" };
    assert.deepEqual(await mapOwnerApiKey({ row, payload }), { ...row, payload });
  }
});
