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
  assert.ok(id);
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
