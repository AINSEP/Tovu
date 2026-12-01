import { readFileSync } from "node:fs";
import { bundledAgentPluginsDir } from "../platform/site-dir/product-root.js";
import { loadAssistantHouseRules } from "../platform/assistant-house-rules.js";

/** owner decision 2026-11-30: one boot read per server/daemon process, shared by every site run.
 * Resolve the shipped/composed bundle exactly as the plugin loader does, never its installed copy. */
export const ASSISTANT_HOUSE_RULES = loadAssistantHouseRules({
  resolveBundledRoot: () => bundledAgentPluginsDir(),
  readText: file => readFileSync(file, "utf8"),
  warn: message => console.warn(message),
});
