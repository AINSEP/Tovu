import assert from "node:assert/strict";
import test from "node:test";

import { buildPublishBackstopPorts } from "../publish-backstop-ports.js";
import { listPublishContentContributors, registerPublishContentContributor, resetPublishContentContributorsForTests } from "#src/features/publish-content/type-registry";

/** The backstop's raw-row and audit ports exist only over a SQLite content kernel, and the site
 * file port only with a site binding; blobs and the file-blob index are always passed through. */
test("a non-SQLite kernel and no site binding get no raw row, audit or file ports", () => {
  const blobStore = {} as never;
  const fileBlobIndex = {} as never;
  const ports = buildPublishBackstopPorts({ contentKernel: { dialect: "postgres" } as never, blobStore, fileBlobIndex });
  assert.equal("rows" in ports, false);
  assert.equal("audit" in ports, false);
  assert.equal("files" in ports, false);
  assert.equal(ports.blobs, blobStore);
  assert.equal(ports.fileBlobIndex, fileBlobIndex);
  assert.deepEqual([ports.fileRollbacks, ports.inverses], [[], []]);
  assert.equal(new Set(ports.coveredTables).size, ports.coveredTables.length);
  assert.equal(new Set(ports.coveredRoots).size, ports.coveredRoots.length);
});

test("backstop coverage follows fresh contributor registrations and treats omitted claims as empty", () => {
  const saved = listPublishContentContributors();
  const blobStore = {} as never, fileBlobIndex = {} as never;
  resetPublishContentContributorsForTests();
  try {
    registerPublishContentContributor({ contributor: { entityType: "unclaimed", dependsOn: [], build: () => assert.fail("coverage metadata must not build handlers") } });
    const before = buildPublishBackstopPorts({ blobStore, fileBlobIndex });
    assert.deepEqual([before.coveredTables, before.coveredRoots], [[], []]);
    assert.equal("rows" in before, false);
    assert.equal("audit" in before, false);
    assert.equal("files" in before, false);
    registerPublishContentContributor({ contributor: { entityType: "first", dependsOn: [], coversTables: ["plugin_items"], coversRoots: ["theme-assets"], build: () => assert.fail("metadata only") } });
    registerPublishContentContributor({ contributor: { entityType: "second", dependsOn: [], coversTables: ["plugin_items", "plugin_details"], coversRoots: ["theme-assets", "public-docs"], build: () => assert.fail("metadata only") } });
    const after = buildPublishBackstopPorts({ blobStore, fileBlobIndex });
    assert.deepEqual(after.coveredTables, ["plugin_items", "plugin_details"]);
    assert.deepEqual(after.coveredRoots, ["theme-assets", "public-docs"]);
    assert.equal(after.blobs, blobStore);
    assert.equal(after.fileBlobIndex, fileBlobIndex);
    assert.deepEqual(before.coveredTables, [], "a later registration must not mutate an earlier operation's allowlist");
  } finally {
    resetPublishContentContributorsForTests();
    for (const contributor of saved) registerPublishContentContributor({ contributor });
  }
});
