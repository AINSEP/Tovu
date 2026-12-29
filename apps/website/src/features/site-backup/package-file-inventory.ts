import { readBundledPackageFiles as readFiles } from "@jini-ai/devops/backup/site/package-file-inventory";
import { createBundledSourceArchiveReader, packAgentPluginDirectory } from "../agent-plugins/lifecycle.js";
import { bundledAgentPluginsDir } from "#src/platform/site-dir/index";
import type { PackageFileInventory } from "@jini-ai/devops/backup/site/share-file-policy";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";

/**
 * @file Host binding: this build's bundled agent-plugin source folder, packer and archive reader
 * behind the generic bundled-package byte inventory (see the devops module for the rules).
 */

/**
 * Digest -> (package-relative path -> SHA-256) for every bundled source folder of this build.
 * @complexity O(bundled source bytes): one pack and one hash per file.
 */
export async function readBundledPackageFiles(_required: Record<string, never> = {}, optional: { sourceRoot?: string; reporter?: Parameters<typeof readFiles>[0]["reporter"] } = {}): Promise<PackageFileInventory> {
  return readFiles({ sourceRoot: optional.sourceRoot ?? bundledAgentPluginsDir(), packAgentPluginDirectory, createBundledSourceArchiveReader,
    reporter: optional.reporter ?? processIncidentReporter });
}
