import assert from "node:assert/strict";
import path from "node:path";
import { leaveSavedKeysOut } from "@jini-ai/devops/backup/site/saved-keys";
import { createSitesWorkspace } from "#src/platform/site-dir/index";
import { composeSiteImportBackend } from "#src/server/runtime/composition/site-import-backend";
import { runImportLocalCommand } from "../../commands/import-local.js";

const home = process.argv[2];
assert.ok(home);
const workspace = createSitesWorkspace({}, { homeDir: home, cwd: home, appDataDir: path.join(home, "profile"), env: {}, sourceRoots: [] });
const real = composeSiteImportBackend({ workspaceId: "local", workspace, savedKeys: { restore: leaveSavedKeysOut },
  startSite: async () => ({ adminUrl: null, status: "stopped" }),
});
let observed: AbortSignal | undefined;
const backend: typeof real = { ...real,
  importBackup: async (required, optional = {}) => {
    assert.deepEqual(required, { principalId: "local-operator", source: { url: "https://share.fixture.test/site.tovu.zip" } });
    const signal = optional.signal;
    assert.ok(signal);
    observed = signal;
    return new Promise<never>((_resolve, reject) => {
      // The real importer has active I/O; this waiting port needs a handle after stdin is unref'ed.
      const keepAlive = setInterval(() => {}, 60_000);
      signal.addEventListener("abort", () => { clearInterval(keepAlive); reject(signal.reason); }, { once: true });
      process.stderr.write("import-started\n");
    });
  },
  completeOwner: async () => assert.fail("a stopped import must not create its owner"),
};

try {
  await runImportLocalCommand({}, { workspace, backend });
  assert.fail("the signalled import must reject");
} catch (error) {
  assert.ok(error instanceof Error);
  process.stderr.write(`result:${JSON.stringify({ name: error.name, message: error.message, aborted: observed?.aborted,
    sites: workspace.registry({}).list({}) })}\n`);
}
