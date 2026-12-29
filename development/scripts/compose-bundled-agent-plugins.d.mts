import type { renameSync } from "node:fs";
import type { stageSelectedAgentPluginAssets } from "./stage-selected-agent-plugin-assets.ts";

/** Shared staging ports used by both production and fixture composition. */
type ComposeOptions = Pick<NonNullable<Parameters<typeof stageSelectedAgentPluginAssets>[1]>, "npmCli" | "listPackageFiles"> & {
  readonly selection?: ReadonlyMap<string, string>;
};

export const DEV_COMPOSED_AGENT_PLUGINS_DIR: string;
export const skipTestFolders: (source: string) => boolean;

export function composeBundledAgentPluginRoot(
  required: { repoRoot: string; outputRoot: string },
  optional?: ComposeOptions,
): { outputRoot: string; pluginIds: string[] };

export function composeDevBundledAgentPlugins(
  required: { repoRoot: string; env: NodeJS.ProcessEnv; scratchRoot?: string },
  optional?: ComposeOptions,
): string;

export function swapInFolder(
  required: { from: string; to: string; asideRoot: string },
  optional?: { rename?: typeof renameSync; attempts?: number },
): void;

export function projectBundledAgentPluginMcp(
  required: { pluginDir: string },
  optional?: Record<string, never>,
): void;
