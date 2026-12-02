import { isolatedCatalogHome } from "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { mock } from "node:test";
import { leaveSavedKeysOut } from "@jini-ai/devops/backup/site/saved-keys";
import { importFixture, OWNER_PASSWORD } from "#src/features/site-backup/__tests__/import.fixture";
import { createSitesWorkspace } from "#src/platform/site-dir/sites-home";
import type { LocalSiteSupervisorPort } from "#src/platform/site-dir/local-site-supervisor";

const hostCalls: unknown[] = [];
let supervisor: Pick<LocalSiteSupervisorPort, "start" | "list"> | undefined;
// Replace only host discovery: the importer and its readiness adapter remain real, with no child process.
const host = await import("../../../lifecycle/local-site-host.js");
mock.module(new URL("../../../lifecycle/local-site-host.js", import.meta.url).href, { namedExports: {
  ...host,
  localSiteSupervisorForHost: (input: unknown) => { hostCalls.push(input); return supervisor; },
} });
const { configureSiteImports } = await import("../site-imports.js");

test("completing an import starts its new site through the binding's supervisor only after owner setup", async t => {
  const h = await importFixture(t);
  const names = ["TOVU_SITES_HOME", "TOVU_ENABLE_SITE_SWITCHER", "TOVU_RUNTIME_MODE", "NODE_ENV"] as const;
  const saved = names.map(name => [name, process.env[name]] as const);
  const sitesHome = fs.mkdtempSync(path.join(isolatedCatalogHome, "supervised-import-"));
  for (const name of names) delete process.env[name];
  process.env.TOVU_SITES_HOME = sitesHome;
  hostCalls.length = 0;
  t.after(() => {
    supervisor = undefined;
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const starts: unknown[] = [];
  const running = { name: "supervisor-copy", status: "running", pid: 501, port: 3207,
    daemonPort: 3208, adminUrl: "http://localhost:3207/admin/" } as const;
  supervisor = { start: async input => {
    assert.deepEqual(input, { name: "supervisor-copy" });
    starts.push(input);
    return running;
  }, list: () => [running] };
  t.mock.method(console, "info", () => {});
  const binding = { dir: path.join(sitesHome, "current"), name: "current", dirOverridden: false };
  type Required = Parameters<typeof configureSiteImports>[0];
  const routeDeps: Partial<Required["routeDeps"]> = {};
  configureSiteImports({ resolvedSiteBinding: binding, workspaceId: "supervised-workspace", observability: undefined,
    tracker: undefined, routeDeps, savedKeys: { restore: leaveSavedKeysOut } } as unknown as Required);
  const backend = routeDeps.siteImportBackend;
  assert.ok(backend, "a site in the configured sites home receives the importer");
  assert.deepEqual(hostCalls, [{ binding, workspaceId: "supervised-workspace" }]);
  const source = await backend.upload({ principalId: "owner", archive: h.archive });
  const pending = await backend.importBackup({ principalId: "owner", source, displayName: "Supervisor Copy" });
  assert.equal(pending.state, "needs-owner");
  assert.deepEqual(starts, [], "unconfigured owner credentials must never start a site");
  const ready = await backend.completeOwner({ principalId: "owner", importId: pending.importId, adminPassword: OWNER_PASSWORD });
  assert.deepEqual([ready.state, ready.newSiteName], ["ready", "supervisor-copy"]);
  assert.deepEqual(starts, [{ name: "supervisor-copy" }]);
  assert.deepEqual(createSitesWorkspace({}, {}).registry({}).list({}).map(site => site.name), ["supervisor-copy"]);
});
