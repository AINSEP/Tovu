/** ADR-070: executable plugins and their confirmation parks live on the same server surface.
 * The daemon keeps only the local frontend exchange store. Public callback delivery already tries
 * the server-owned store before forwarding local UI answers to the daemon.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { daemonSource, daemonManifest } from "./helpers/daemon-source.js";

const serverSurface = readFileSync(new URL("../../../../assistant/admin-command-surface.ts", import.meta.url), "utf8");
const serverModule = readFileSync(new URL("../../../runtime/composition/modules/assistant-byok.ts", import.meta.url), "utf8");

test("server executable plugin tools share the server's confirmation store", () => {
  assert.match(serverSurface, /surfaces:\s*\{\s*surfaceExchanges\s*\}/);
  assert.match(serverSurface, /composeSurfaceExecutor\(\{ registry, surfaceExchanges,/);
  assert.match(serverSurface, /executor,\s*\n\s*surfaceExchanges,\s*\n\s*ready,/);
  assert.match(serverModule, /surfaces:\s*\{\s*surfaceExchanges:\s*resolvedToolSurface\.surfaceExchanges,\s*assertAccessApprover:\s*createAccessApprover\(routeDeps\)\s*\}/);
  // The run controller is created after the surface, so the options read it through a late-bound getter.
  assert.match(serverModule, /registry\.register\(automaticPluginRuns\(\)\.loadRegistration\)/);
  assert.match(serverModule, /automaticPluginRuns: \(\) => automaticPluginRuns,/);
  const daemon = [...daemonManifest.values()].flatMap(bodies => bodies.get("<file>") ?? []).map(statement => statement.getText(statement.getSourceFile())).join("\n");
  assert.equal(daemon.includes("attachAssistantToolExtensions"), false);
  assert.match(daemon, /registerMcpUiToolCallsRoute\(\{ app, deps: \{ toolExecutor, surfaceExchanges, scheduler: nodeIntervalScheduler \}, errors: routeErrors \}\)/);
});
