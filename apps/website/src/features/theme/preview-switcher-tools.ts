import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolRegistration } from "@jini-ai/core";
import { ValueValidationFailedError, type SettingsToolDeps, type SetValueRequired, type SettingsValueWriteOptions } from "@jini-ai/core/settings";
import type { JsonValue } from "@jini-ai/core/primitives";
import { fromSettingsRevisionConflict, requireExpectedVersion, versionConflictRule } from "@jini-ai/core/optimistic-concurrency";
import { withModelFacingRegistrationErrors } from "@jini-ai/core/model-facing-tool-errors";
import type { ToolContributor } from "@jini-ai/core";
import { resolveActiveThemeId } from "@jini-ai/cms/presentation/site/active-theme-id";
import { toolMetadata } from "../../contracts/core/tool-metadata/theme.js";
import { readPreviewSwitcherWithRevision, parsePreviewSwitcher, PREVIEW_SWITCHER_NAMESPACE, PREVIEW_SWITCHER_KEY } from "./preview-switcher.js";
import type { SetActiveThemeToolDeps } from "./set-active-theme-tool.js";
import { syncThemeRoster } from "@jini-ai/cms/themes/preview/roster";
import { themeRosterPorts } from "./theme-roster-ports.js";

/** The host settings write this tool calls (`:57`), with the revision guard as its second argument. */
type PreviewSwitcherSetSetting = (
  required: SetValueRequired,
  optional: Pick<SettingsValueWriteOptions, "expectedRevisionSeq">,
) => Promise<{ value: JsonValue; revisionSeq: number }>;

export type PreviewSwitcherToolDeps = SetActiveThemeToolDeps & Pick<SettingsToolDeps, "settingsRepo" | "idGen" | "principalRepo"> & {
  set: PreviewSwitcherSetSetting; siteTitleReady?: Promise<void>;
};

export const previewSwitcherAgentToolCatalog: AgentToolDefinition[] = [
  { name: "theme_get_preview_switcher",
    description:
      "Read the site's theme preview banner configuration, its current revisionSeq, and installed theme choices.\n" +
      "Use when: checking whether the visitor theme preview switcher banner is enabled or obtaining revisionSeq before calling theme_update_preview_switcher.\n" +
      "Don't use when: changing the preview banner settings (use theme_update_preview_switcher instead) or listing all themes and validation errors (use content_read.theme or theme_list instead).\n" +
      "Arguments: Takes no arguments; pass an empty object {}.\n" +
      "Returns: Current preview switcher settings (enabled, position, themes), revisionSeq, and installed theme choices; pass revisionSeq as expectedRevisionSeq to theme_update_preview_switcher.\n" +
      "Side effects: None; read-only settings read (syncs the theme roster from disk first if themesDir is configured).\n" +
      "Fails when: caller lacks theme.read permission or unexpected arguments are supplied.\n" +
      'Keywords: preview switcher, theme banner config, theme switcher status. Example requests: "Check if the theme preview switcher banner is turned on"; "Show the themes currently listed in the preview switcher".',
    sideEffects: "none", authorization: { permission: "theme.read" }, inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "theme_update_preview_switcher",
    description:
      "Configure the built-in theme preview banner for live and static sites using optimistic concurrency.\n" +
      "Use when: enabling, disabling, or changing which installed themes appear in the visitor theme preview switcher bar.\n" +
      "Don't use when: reading current preview switcher settings (use theme_get_preview_switcher instead) or changing the live site's active theme (use theme_set_active instead).\n" +
      "Arguments: enabled — boolean; position — must be 'top'; themes — array of up to 8 { themeId, label } entries (label 1–80 chars; when enabled is true, must contain 2..8 installed themes and include the active theme); expectedRevisionSeq — required integer revisionSeq from theme_get_preview_switcher.\n" +
      "Returns: Saved preview switcher { value, revisionSeq }.\n" +
      "Side effects: Saves the workspace preview switcher setting. Does not change the active theme or edit any theme files.\n" +
      "Fails when: caller lacks theme.set permission, throws ToolInputError on invalid shape or ValueValidationFailedError (for example fewer than 2 themes or missing active theme when enabled), or throws a revision conflict error if expectedRevisionSeq is stale (nothing is saved; re-read with theme_get_preview_switcher).\n" +
      'Keywords: update preview switcher, theme switcher bar, toggle theme banner. Example requests: "Enable the theme preview switcher at the top with Studio and Starter"; "Turn off the visitor theme preview banner".',
    sideEffects: "mutates-durable-state", authorization: { permission: "theme.set" },
    inputSchema: { type: "object", additionalProperties: false, required: ["enabled", "themes", "position", "expectedRevisionSeq"], properties: {
      expectedRevisionSeq: { type: "integer", minimum: 0, description: "The revisionSeq from theme_get_preview_switcher. Required." },
      enabled: { type: "boolean" }, position: { type: "string", enum: ["top"] },
      themes: { type: "array", maxItems: 8, items: { type: "object", additionalProperties: false, required: ["themeId", "label"],
        properties: { themeId: { type: "string" }, label: { type: "string", minLength: 1, maxLength: 80 } } } },
    } } },
];
const risk: DerivedRiskByToolId = new Map([
  ["theme_get_preview_switcher", "none"], ["theme_update_preview_switcher", "mutates-durable-state"],
]);

/** Extend the theme tool surface through its standard contributor and settings write chokepoint. */
export function buildPreviewSwitcherRegistrations({ deps }: { deps: PreviewSwitcherToolDeps }, _options = {}): ToolRegistration[] {
  const ready = async () => {
    await deps.siteTitleReady;
    if (deps.themesDir) syncThemeRoster({ ...themeRosterPorts, themes: deps.themes, themesDir: deps.themesDir });
    return resolveActiveThemeId(deps);
  };
  return buildDomainRegistrations({ metadata: toolMetadata, domain: "theme-preview-switcher", catalogModule: "features/theme/preview-switcher-tools.ts",
    catalog: indexCatalogById({ catalog: previewSwitcherAgentToolCatalog }), derivedRisk: risk,
    handlers: {
      theme_get_preview_switcher: async ctx => {
        await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "theme.read" }, { entityType: "presentation" });
        return readPreviewSwitcherWithRevision({ ...deps, activeThemeId: await ready() });
      },
      theme_update_preview_switcher: async ctx => {
        await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "theme.set" }, { entityType: "presentation" });
        await ready();
        try {
          const input = requireInputRecord({ input: ctx.input });
          const expectedRevisionSeq = requireExpectedVersion({ value: input.expectedRevisionSeq, readToolId: "theme_get_preview_switcher" }, { field: "expectedRevisionSeq" });
          const { expectedRevisionSeq: _expectedRevisionSeq, ...config } = input;
          const value = parsePreviewSwitcher({ value: config });
          return await deps.set({ deps: { repo: deps.settingsRepo, clock: deps.clock, ids: deps.idGen, authorize: deps.authorize, principals: deps.principalRepo },
            input: { namespace: PREVIEW_SWITCHER_NAMESPACE, key: PREVIEW_SWITCHER_KEY, scope: "workspace", workspaceId: deps.workspaceId,
              callerPrincipalId: ctx.principal.id, value: { ...value, themes: value.themes.map(theme => ({ ...theme })) } } }, { expectedRevisionSeq });
        } catch (error) {
          if (error instanceof ValueValidationFailedError) throw new ToolInputError({ message: error.message });
          throw fromSettingsRevisionConflict({ error, setting: `${PREVIEW_SWITCHER_NAMESPACE}.${PREVIEW_SWITCHER_KEY}` });
        }
      },
    } });
}

/** Separate contributor key preserves the theme file and activation tools. */
export function contributePreviewSwitcherTools(_required = {}, _options = {}): ToolContributor<PreviewSwitcherToolDeps, unknown> {
  return { domain: "theme-preview-switcher", build: deps => withModelFacingRegistrationErrors({
    registrations: buildPreviewSwitcherRegistrations({ deps }), rules: [{ ...versionConflictRule({ readToolId: "theme_get_preview_switcher" }),
      guidance: "Your change was NOT applied and nothing was overwritten. Call theme_get_preview_switcher again, reapply the change, and use its revisionSeq as expectedRevisionSeq. Do not resend the stale call unchanged." }],
  }), risk };
}
