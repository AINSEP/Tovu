import { themeSaveOriginalMetadata as metadata } from "#src/contracts/core/tool-metadata/index";
import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireString, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolRegistration,
} from "@jini-ai/core";
import { THEME_WRITE_PERMISSION } from "./agent-tools.js";
import { findThemeOrThrow, type ThemeToolDeps } from "./asset-operations.js";
import { saveThemeAsOriginal } from "./save-theme-original.js";

/**
 * @file The chat form of Explore's "Save as original". It only ever adds a stored original: one that
 * already exists is never replaced, so there is nothing to confirm.
 */

const SAVE = "theme_save_original";

export const themeSaveOriginalCatalog: readonly AgentToolDefinition[] = [
  { name: SAVE, sideEffects: "mutates-durable-state", authorization: { permission: THEME_WRITE_PERMISSION },
    description: "Keep a theme's current files as its stored original, so theme_reset_file can restore them later. Refused when the theme already has an original.",
    inputExample: { themeId: "my-theme" },
    inputSchema: { type: "object", additionalProperties: false, required: ["themeId"], properties: { themeId: { type: "string", minLength: 1, maxLength: 200 } } } },
];
export const themeSaveOriginalRisk: DerivedRiskByToolId = new Map([[SAVE, "mutates-durable-state"]]);

export function buildThemeSaveOriginalRegistrations(deps: ThemeToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "theme-save-original", catalogModule: "features/theme/save-original-tool.ts", metadata,
    catalog: indexCatalogById({ catalog: themeSaveOriginalCatalog }), derivedRisk: themeSaveOriginalRisk,
    handlers: {
      [SAVE]: async ctx => {
        const input = requireInputRecord({ input: ctx.input });
        refuseUnexpectedKeys({ input, allowed: ["themeId"] });
        const themeId = requireString({ input, key: "themeId" });
        await requireToolPermission(
          { authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: THEME_WRITE_PERMISSION },
          { entityType: "presentation" },
        );
        const theme = findThemeOrThrow({ routeDeps: deps, themeId });
        const saved = saveThemeAsOriginal({ theme, themesRoot: deps.themesDir, packageThemesRoot: deps.packageThemesDir });
        if (!saved.ok) throw new ToolInputError({ message: saved.message });
        return { themeId, saved: true };
      },
    },
  });
}

export function contributeThemeSaveOriginalTools(_required: Record<string, never> = {}, _optional = {}): ToolContributor<ThemeToolDeps, unknown> {
  return { domain: "theme-save-original", build: deps => buildThemeSaveOriginalRegistrations(deps), risk: themeSaveOriginalRisk };
}
