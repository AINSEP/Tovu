import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { bundledAgentPluginsDir } from "../../website/src/platform/site-dir/product-root.ts";
import { loadAssistantHouseRules } from "../../website/src/platform/assistant-house-rules.ts";

/** owner decision 2026-11-30: desktop reads the same shipped file at host boot.
 * Packaged roots mirror desktop-host-signals; development uses the plugin loader's resolver. */
export function loadDesktopHouseRules(
  { env }: { env: Readonly<Record<string, string | undefined>> },
  { resourcesPath = process.resourcesPath, pathExists = existsSync, readText = (file: string) => readFileSync(file, "utf8"), warn = (message: string) => console.warn(message) }: {
    resourcesPath?: string; pathExists?: (file: string) => boolean; readText?: (file: string) => string; warn?: (message: string) => void;
  } = {},
): string {
  return loadAssistantHouseRules({ readText, warn, resolveBundledRoot: () => {
    const payload = resourcesPath ? path.join(resourcesPath, "tovu", "dist", "content", "agent-plugins") : undefined;
    const bundledEnv = payload && pathExists(payload) ? { ...env, TOVU_BUNDLED_AGENT_PLUGINS_DIR: payload } : env;
    return bundledAgentPluginsDir({}, { env: bundledEnv });
  } });
}
