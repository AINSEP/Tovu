import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireString, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext,
} from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { readThemeFileVersion } from "@jini-ai/cms/themes/files/atomic-write";
import { syncThemeRoster } from "@jini-ai/cms/themes/preview/roster";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import { themeOriginalReleaseMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import { THEME_WRITE_PERMISSION } from "./agent-tools.js";
import { findThemeOrThrow, reloadThemeInPlace, type ThemeToolDeps } from "./asset-operations.js";
import { themeFileWritePorts } from "./theme-file-write-ports.js";
import { ThemePathError } from "./theme-files.js";
import { prepareBuiltThemeRestore, restoreBuiltThemeGeneratedTree } from "./theme-generated-restore.js";
import { themeRosterPorts } from "./theme-roster-ports.js";

const RESTORE = "theme_restore_original_release";
export const themeOriginalReleaseCatalog: readonly AgentToolDefinition[] = [{
  name: RESTORE, sideEffects: "deletes-durable-state", authorization: { permission: THEME_WRITE_PERMISSION },
  description: "Restore all generated files of a built theme from its stored original. This removes generated files added since the original. Authored source files stay in place. For one editable file, use theme_reset_file.",
  inputSchema: { type: "object", additionalProperties: false, required: ["themeId"], properties: { themeId: { type: "string" } } },
  inputExample: { themeId: "compiled-theme" },
}];
const risk: DerivedRiskByToolId = new Map([[RESTORE, "deletes-durable-state"]]);

function readVersions({ themeDir, themesRoot, files }: { themeDir: string; themesRoot: string; files: string[] }) {
  return ["theme.json", ...[...files].sort()].map(relativePath =>
    [relativePath, readThemeFileVersion({ ports: themeFileWritePorts, themeDir, themesRoot, relativePath })]);
}

async function prepareRelease({ deps, ctx, themeId }: { deps: ThemeToolDeps; ctx: ToolExecutionContext; themeId: string }) {
  await requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id,
    permission: THEME_WRITE_PERMISSION,
  }, { entityType: "presentation" });
  syncThemeRoster({ ...themeRosterPorts, themes: deps.themes, themesDir: deps.themesDir });
  const theme = findThemeOrThrow({ routeDeps: deps, themeId });
  const input = { themeDir: theme.dir, themesRoot: deps.themesDir, manifest: theme.manifest };
  try {
    const { catalogDir, catalogRoot, liveGenerated, catalogGenerated } = prepareBuiltThemeRestore(input);
    // Pin both file sets and their bytes. A rebuild or changed original needs a fresh approval.
    const version = JSON.stringify([
      readVersions({ ...input, files: liveGenerated }),
      readVersions({ themeDir: catalogDir, themesRoot: catalogRoot, files: catalogGenerated }),
    ]);
    return { input, theme, themeId, liveGenerated, catalogGenerated, version };
  } catch (error) {
    if (!(error instanceof ThemePathError)) throw error;
    throw new ToolInputError({ message: "This theme has no usable stored generated release to restore." }, { cause: error });
  }
}

export function contributeThemeOriginalReleaseTools(_required = {}, _optional = {}): ToolContributor<ThemeToolDeps, AssistantSurfaceDeps> {
  return { domain: "theme-original-release", risk, build: (deps, surfaces) => buildDomainRegistrations({
    domain: "theme-original-release", catalogModule: "features/theme/restore-original-release-tool.ts",
    catalog: indexCatalogById({ catalog: themeOriginalReleaseCatalog }), derivedRisk: risk, metadata: themeOriginalReleaseMetadata,
    handlers: { [RESTORE]: approvalToolHandler({ surfaces,
      prepare: ({ ctx }) => {
        const input = requireInputRecord({ input: ctx.input });
        refuseUnexpectedKeys({ input, allowed: ["themeId"] });
        return prepareRelease({ deps, ctx, themeId: requireString({ input, key: "themeId" }) });
      },
      describe: ({ prepared }) => ({
        toolId: RESTORE, errorCode: "THEME_RESTORE_RELEASE", title: "Restore this theme's original generated files?",
        details: [{ label: "Theme", value: prepared.themeId },
          { label: "Current generated files", value: String(prepared.liveGenerated.length) },
          { label: "Files in the original", value: String(prepared.catalogGenerated.length) }],
        warning: "This replaces the generated files and removes any generated files added since the original.",
        danger: true, confirmLabel: "Restore original files",
      }),
      run: async ({ ctx, prepared }) => {
        const current = await prepareRelease({ deps, ctx, themeId: prepared.themeId });
        if (current.version !== prepared.version) {
          throw new ToolInputError({ message: "The theme changed while approval was open. Review the current theme and try again." });
        }
        ctx.signal.throwIfAborted();
        const result = restoreBuiltThemeGeneratedTree(current.input);
        reloadThemeInPlace({ routeDeps: deps, theme: current.theme, themeId: current.themeId });
        return { restored: true, themeId: current.themeId, restoredFiles: result.restoredFiles };
      },
    }, { flag: "restored" }) },
  }) };
}
