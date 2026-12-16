import { readFileSync, rmSync } from "node:fs";
import type { FullConfig } from "@playwright/test";
import journeysGlobalSetup from "../journeys/journeys.globalSetup.js";
import type { IsolatedJourneySite } from "../support/isolated-journey-site.js";
import { ERRORS_LOG } from "./savant-helpers.js";

/**
 * Logs in once (the journeys setup), then selects Local CLI, OpenCode and the Savant model through
 * the real settings route. The agent daemon starts lazily on the first chat turn.
 */
export default async function savantGlobalSetup(config: FullConfig): Promise<void> {
  rmSync(ERRORS_LOG, { force: true }); // scenario 20 sweeps only this run's errors
  await journeysGlobalSetup(config);
  const site = config.metadata.isolatedJourneySite as IsolatedJourneySite;
  const model = String(config.metadata.savantModel ?? "subq/subq-savant-1.4");
  const { cookies } = JSON.parse(readFileSync(site.storageState, "utf8")) as { cookies: Array<{ name: string; value: string }> };
  const cookie = cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
  for (const [key, valueJson] of [["mode", "local-cli"], ["localCli.agentId", "opencode"], ["localCli.model", model]] as const) {
    const saved = await fetch(`${site.apiURL}/api/admin/v1/workspaces/workspace-local/settings/value`, {
      method: "PUT", redirect: "error", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ namespace: "core.execution", key, scope: "workspace", valueJson }),
    });
    if (!saved.ok) throw new Error(`savant globalSetup: could not save core.execution ${key} (${saved.status}: ${(await saved.text()).slice(0, 300)})`);
  }
  console.log(`[savant] OpenCode Local CLI, model ${model}; admin ${site.adminURL}; site ${site.siteDir}`);
}
