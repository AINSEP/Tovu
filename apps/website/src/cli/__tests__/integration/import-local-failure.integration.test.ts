import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createComposedIncidentReporter, assertRecordedIncidentId } from "#src/server/__tests__/helpers/route-incident-reporter";
import { importFixture } from "#src/features/site-backup/__tests__/import.fixture";
import { runImportLocalCommand } from "../../commands/import-local.js";

test("an unexpected CLI staging fault returns the incident and leaves result stdout empty", async t => {
  const fixture = await importFixture(t);
  const file = path.join(fixture.root, "site.tovu.zip");
  await writeFile(file, fixture.archive);
  const directory = path.join(fixture.workspace.config({}).appData, "site-imports");
  await mkdir(directory, { recursive: true });
  // A file at the local registry folder makes backend composition fail before creating a site.
  await writeFile(path.join(directory, "local"), "staging unavailable");
  const incidents = createComposedIncidentReporter({ clock: { nowMs: () => 0 } });
  const stdout: string[] = [];
  await assert.rejects(runImportLocalCommand({}, {
    workspace: fixture.workspace, reporter: incidents.reporter,
    readRequest: async () => JSON.stringify({ file }),
    writeStdout: text => stdout.push(text),
  }), error => {
    assert.ok(error instanceof Error);
    const id = assertRecordedIncidentId({ report: incidents.reports[0] });
    assert.equal(error.message, `The archive could not be staged. No site was created. Contact support with error ID ${id}.`);
    assert.ok(!error.message.includes(fixture.root));
    return true;
  });
  assert.deepEqual(stdout, []);
  assert.equal(incidents.entries.length, 1);
  assert.equal(incidents.forwarded[0]?.context?.operation, "site.import.verify");
});
