/** Child-only fixture: seed the daemon half of the accepted site run without launching a CLI.
 * The real scope, credential registry, site RPC reads and HTTP route mounts still own discovery. */
import assert from "node:assert/strict";
import { mock } from "node:test";
import * as http from "../../agent-daemon-scope-http.js";

type ScopePorts = Parameters<typeof http.createScopeApp>[0];

async function prepareRun({ ports }: { ports: ScopePorts }, _optional = {}): Promise<void> {
  const runId = process.env.CATALOG_FIXTURE_RUN_ID;
  const principalId = process.env.CATALOG_FIXTURE_PRINCIPAL_ID;
  assert.ok(runId && principalId, "the parent must accept a site-owned run first");
  ports.principalByRunId.set(runId, { id: principalId });
  await ports.siteTools.start({ runId, principalId });
  const token = ports.runCredentials.mint({ runId }, {});
  process.stdout.write(`catalog-run-credential=${token}\n`);
}

mock.module(new URL("../../agent-daemon-scope-http.js", import.meta.url).href, {
  namedExports: { ...http, createScopeApp: (required: ScopePorts, optional = {}) => {
    const scope = http.createScopeApp(required, optional);
    void prepareRun({ ports: required }).catch(error => {
      console.error("catalog live-run fixture failed", error);
      process.exitCode = 1;
    });
    return scope;
  } },
});
