import { randomUUID } from "node:crypto";
import { ensureSharedSiteId } from "#src/platform/site-dir/shared-site-id";
import { createComposedIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { openContentDbReadOnly } from "#src/platform/db/sqlite/content-db";
import { resolveSiteDatabasePaths } from "#src/platform/site-dir/site-databases";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readSiteCopyId } from "@jini-ai/devops/backup/site/share-preparation";
import { importFixture } from "../../../features/site-backup/__tests__/import.fixture.js";
import { runImportLocalCommand } from "../../commands/import-local.js";

test("first import adopts lineage, a match waits, explicit new forks it", { timeout: 90000 }, async t => {
  const h = await importFixture(t);
  const { archive, plan } = await h.prepareProductionShare();
  const file = path.join(h.root, "shared.tovu.zip");
  fs.writeFileSync(file, archive);
  const run = async (request: object = { file }) => {
    let output = "";
    await runImportLocalCommand({}, { workspace: h.workspace, readRequest: async () => JSON.stringify(request), writeStdout: text => { output += text; } });
    return JSON.parse(output);
  };
  const first = await run();
  const id = await readSiteCopyId({ directory: first.dir });
  assert.ok(id, "The imported site must carry a shared identity");
  assert.equal(id, plan.site.copyId);
  assert.equal(JSON.parse(fs.readFileSync(path.join(first.dir, ".site-meta.json"), "utf8")).sharedSiteId, id);
  const store = openContentDbReadOnly({ filePath: resolveSiteDatabasePaths({ dir: first.dir }, { workspace: h.workspace }).contentDbPath });
  try {
    const peer = store.$client.prepare("SELECT peer_principal_id FROM publish_content_baselines WHERE entity_id = ?").pluck().get("post-0");
    assert.equal(peer, "local-archive:" + first.siteId);
    assert.notEqual(peer, id);
  } finally { store.$client.close(); }
  const pending = await run();
  assert.equal(pending.status, "choose");
  assert.deepEqual(pending.choices, ["update", "new"]);
  assert.equal(pending.matches[0].siteId, first.siteId);
  assert.equal(h.workspace.registry({}).list({}).length, 1);
  const second = path.join(h.workspace.home({}), "second");
  fs.mkdirSync(second);
  fs.copyFileSync(path.join(first.dir, "config.json"), path.join(second, "config.json"));
  const marker = JSON.parse(fs.readFileSync(path.join(first.dir, ".site-meta.json"), "utf8"));
  fs.writeFileSync(path.join(second, ".site-meta.json"), JSON.stringify({ ...marker, siteId: "second" }));
  const multiple = await run();
  assert.deepEqual(multiple.matches.map((match: { siteId: string }) => match.siteId).sort(), [first.siteId, "second"].sort());
  const next = await run({ importId: pending.importId, choice: "new" });
  assert.notEqual(await readSiteCopyId({ directory: next.dir }), id);
  assert.notEqual(next.siteId, first.siteId);
});

test("a damaged neighbor is reported during preview and creation without blocking either", { timeout: 90000 }, async t => {
  const h = await importFixture(t);
  const { archive } = await h.prepareProductionShare();
  const file = path.join(h.root, "shared.tovu.zip");
  fs.writeFileSync(file, archive);
  const incidents = createComposedIncidentReporter({ clock: { nowMs: () => 0 } });
  const run = async () => {
    let output = "";
    await runImportLocalCommand({}, { workspace: h.workspace, reporter: incidents.reporter,
      readRequest: async () => JSON.stringify({ file, choice: "new" }), writeStdout: text => { output += text; } });
    return JSON.parse(output);
  };
  const first = await run();
  const broken = path.join(h.workspace.home({}), "broken-neighbor");
  fs.mkdirSync(broken);
  fs.copyFileSync(path.join(first.dir, "config.json"), path.join(broken, "config.json"));
  const marker = JSON.parse(fs.readFileSync(path.join(first.dir, ".site-meta.json"), "utf8"));
  fs.writeFileSync(path.join(broken, ".site-meta.json"), JSON.stringify({ ...marker, siteId: "neighbor" }));
  fs.writeFileSync(path.join(broken, ".site-copy-id"), randomUUID());
  const second = await run();
  assert.notEqual(await readSiteCopyId({ directory: second.dir }), marker.sharedSiteId);
  assert.ok(incidents.forwarded.length >= 2, "Each damaged neighbor must be reported");
  for (const { error } of incidents.forwarded) assert.match(error.message, /broken-neighbor.*IDs disagree/);
  await assert.rejects(ensureSharedSiteId(broken), /IDs disagree/);
});
