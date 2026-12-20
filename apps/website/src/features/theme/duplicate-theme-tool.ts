import { isReservedThemePreviewPath } from "./preview-policy.js";
import { toolMetadata } from '../../contracts/core/tool-metadata/theme.js';
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { buildDomainRegistrations, indexCatalogById, optionalString, requireInputRecord, requireString, withSchemaOnRejection, type AgentToolDefinition, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import type { ToolContributor } from "@jini-ai/core";

import { THEME_WRITE_PERMISSION } from "./agent-tools.js";
import { DuplicateThemeError, duplicateDiscoveredTheme } from "./duplicate-theme.js";
import { requestThemePreviewRefresh } from "@jini-ai/cms/themes/preview/refresh";
import { applyActiveTheme, type SetActiveThemeToolDeps } from "./set-active-theme-tool.js";
import { THEME_STYLING_REQUIRED_MESSAGE } from "./active-theme.js";

/**
 * @file `theme_duplicate` (owner-approved 2026-10-08) — the only agent tool that creates a theme.
 * Before it, `theme_write_file` could only edit a theme that already existed, so "make a new theme
 * from X" had no tool at all.
 *
 * Calls {@link duplicateDiscoveredTheme}, the same service the admin Themes screen's Duplicate action
 * calls (`server/inbound/admin-http/routes/themes/duplicate.ts`). Own file and own contributor domain
 * (`"theme-duplicate"`), like `set-active-theme-tool.ts`: `activate: true` needs the presentation
 * repo that `ThemeToolDeps` (`tool-registrations.ts`) deliberately does not carry, and re-registering
 * under the `"themes"` key would replace that domain's tools instead of adding one.
 *
 * Why this does not reopen `agent-tools.ts`'s "no `theme_create`" exclusion: that exclusion is about
 * renaming or removing a folder the live site may resolve its active theme from. A duplicate only
 * ever ADDS a fresh folder under an id nothing references yet; the source is read, never written, and
 * the live site is untouched unless the caller also passes `activate: true` — which is then checked
 * against `theme.set`, the same permission `theme_set_active` requires.
 */

/** The deps slice: the theme registry plus what activation needs. Satisfied structurally by the
 *  assistant deps bag, which already carries both `ThemeToolDeps` and `SetActiveThemeToolDeps`. */
export type DuplicateThemeToolDeps = SetActiveThemeToolDeps & { themesDir: string };

const DUPLICATE_THEME_CATALOG: AgentToolDefinition = {
  name: "theme_duplicate",
  description:
    "Create a new theme by copying an existing discovered or bundled theme into a fresh folder with its own identity.\n" +
    "Use when: starting a new theme or redesign from an existing theme (full copy, or mode 'structure-only' from an authored v2 static theme like Tovu Starter to strip appearance CSS into an unstyled draft).\n" +
    "Don't use when: copying a single file inside one theme (use theme_copy_file instead), switching the live site to an already-existing theme (use theme_set_active instead), or duplicating a post, page, form, or media asset (use content_duplicate instead).\n" +
    "Arguments: sourceThemeId — required discovered theme id from content_read.theme/theme_list (sourceId alias accepted); newName — required 1–120 char display name; newId — optional 1–64 char lowercase alphanumeric/hyphen folder id (omitted derives from newName and suffixes -1, -2, …; an explicit taken id is refused); mode — optional 'full' (default) or 'structure-only' (requires authored v2 static source and activate: false); activate — optional boolean (default false; requires theme.set).\n" +
    "Returns: { themeId, name, tier, sourceThemeId, files, bytes, status, errors, activated, stylingStatus?, warning?, previousThemeId? }; use themeId with theme_write_file/theme_edit_file or theme_set_active.\n" +
    "Side effects: Copies files into a new theme folder with rewritten theme.json (version 1.0.0 and lineage), snapshots its stored original, refreshes theme previews, and rescans themes; if activate is true, also switches the active theme. Never modifies the source theme.\n" +
    "Fails when: caller lacks theme.edit (or theme.set when activate is true), or throws DuplicateThemeError with code SOURCE_NOT_FOUND, INVALID_NAME, INVALID_ID, ID_TAKEN, SOURCE_NOT_COPYABLE, SYMLINK, TOO_LARGE, or BAD_MANIFEST (or ToolInputError if activation fails).\n" +
    'Keywords: duplicate theme, copy theme, create new theme. Example requests: "Duplicate the studio theme so I can redesign it"; "Create a new theme starting from Tovu Starter".',
  sideEffects: "mutates-durable-state",
  authorization: { permission: THEME_WRITE_PERMISSION },
  inputExample: { sourceThemeId: "studio", newName: "Studio Preview" },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["sourceThemeId", "newName"],
    properties: {
      sourceThemeId: {
        type: "string",
        minLength: 1,
        // The audit's `sourceId`: the near-miss rule cannot bridge it, so it is declared (the run says `sourceId→sourceThemeId`).
        aliases: ["sourceId"],
        description: "Id of the theme to copy, exactly as returned by theme_list (e.g. the active theme's id).",
      },
      newName: {
        type: "string",
        minLength: 1,
        maxLength: 120,
        description: "Display name for the new theme, e.g. 'Roastery'.",
      },
      newId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        pattern: "^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$",
        description:
          "Optional folder id for the new theme (lowercase letters, digits, hyphens). Omit it to derive one from newName, suffixed -1, -2, … until free. A given id that is already taken is refused, not suffixed.",
      },
      activate: {
        type: "boolean",
        default: false,
        description: "Also make the copy the live site's active theme. Default false — leave it false until the owner has approved the new design.",
      },
      mode: {
        type: "string",
        enum: ["full", "structure-only"],
        default: "full",
        description: "Use structure-only for new designs from Tovu Starter. Write fresh CSS and review screenshots before activation; activate must be false.",
      },
    },
  },
};

/** This domain's full catalog — read by `tool-registrations.contracts.test.ts`'s `CATALOGS_BY_DOMAIN`. */
export const duplicateThemeAgentToolCatalog: AgentToolDefinition[] = [DUPLICATE_THEME_CATALOG];

const CATALOG_BY_ID = indexCatalogById({ catalog: duplicateThemeAgentToolCatalog });

/** Validate mode/activation together before copying; omitted mode keeps legacy full-copy behavior. */
function duplicationMode(input: Record<string, unknown>): "full" | "structure-only" {
  const mode = input.mode ?? "full";
  if (mode !== "full" && mode !== "structure-only") {
    throw new DuplicateThemeError({ code: "SOURCE_NOT_COPYABLE", message: "mode must be 'full' or 'structure-only'. Choose structure-only for a new design." });
  }
  if (mode === "structure-only" && input.activate === true) {
    throw new DuplicateThemeError({ code: "SOURCE_NOT_COPYABLE", message: THEME_STYLING_REQUIRED_MESSAGE });
  }
  return mode;
}

/** Writes a new folder under the site's themes directory (and, with `activate`, the active-theme setting). */
export const duplicateThemeDerivedRisk: DerivedRiskByToolId = new Map([["theme_duplicate", "mutates-durable-state"]]);

function buildDuplicateThemeHandlers(routeDeps: DuplicateThemeToolDeps): Record<string, ToolHandler> {
  return {
    /**
     * @returns The new theme's id/name/tier, its load `status`/`errors`, how much was copied, and —
     * when `activate` was set — the previous active theme id, so the switch can be undone.
     * @throws Decorated input error for every {@link DuplicateThemeError}; permission failures propagate.
     * @complexity O(n + b) in the source's file count and bytes, plus one theme rediscovery.
     */
    theme_duplicate: async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      const sourceThemeId = requireString({ input, key: "sourceThemeId" });
      const newName = requireString({ input, key: "newName" });
      const newId = optionalString({ input, key: "newId" });
      const activate = input.activate === true;
      const authorize = adaptLegacyAuthorize({ authorize: routeDeps.authorize });
      const principalId = ctx.principal.id;

      await requireToolPermission({ authorize, workspaceId: routeDeps.workspaceId, principalId, permission: THEME_WRITE_PERMISSION }, { entityType: "theme", entityId: sourceThemeId });
      // Checked BEFORE copying, so a caller who may not switch the live theme gets nothing half-done.
      if (activate) {
        await requireToolPermission({ authorize, workspaceId: routeDeps.workspaceId, principalId, permission: "theme.set" }, { entityType: "presentation" });
      }

      const { result, theme } = await withSchemaOnRejection({
        toolId: "theme_duplicate",
        catalog: CATALOG_BY_ID,
        isShapeRejection: ({ error }) => error instanceof DuplicateThemeError,
        fn: async () => duplicateDiscoveredTheme({ themes: routeDeps.themes, themesDir: routeDeps.themesDir, sourceThemeId, newName }, { newId, mode: duplicationMode(input) }),
      });
      requestThemePreviewRefresh({ themesDir: routeDeps.themesDir, isReservedPath: isReservedThemePreviewPath });

      const activation = activate ? await applyActiveTheme({ routeDeps, themeId: result.id, actorId: ctx.principal.id }) : undefined;
      return {
        themeId: result.id,
        name: result.name,
        tier: result.tier,
        sourceThemeId: result.sourceThemeId,
        files: result.files,
        bytes: result.bytes,
        status: theme?.status ?? "invalid",
        errors: theme?.errors ?? [`the copy was written but not discovered as '${result.id}'`],
        activated: activation !== undefined,
        ...(result.stylingStatus ? { stylingStatus: result.stylingStatus, warning: THEME_STYLING_REQUIRED_MESSAGE } : {}),
        ...(activation ? { previousThemeId: activation.previousThemeId } : {}),
      };
    },
  };
}

export function buildDuplicateThemeRegistrations(routeDeps: DuplicateThemeToolDeps): ToolRegistration[] {
  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "theme-duplicate",
    catalogModule: "features/theme/duplicate-theme-tool.ts",
    catalog: CATALOG_BY_ID,
    handlers: buildDuplicateThemeHandlers(routeDeps),
    derivedRisk: duplicateThemeDerivedRisk,
  });
}

/**
 * Contributes `theme_duplicate` — called once by
 * `server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`.
 * Own domain key for the same reason `contributeSetActiveThemeTools()` has one (see this file's header).
 */
export function contributeDuplicateThemeTools(): ToolContributor<DuplicateThemeToolDeps, unknown> {
  return {
    domain: "theme-duplicate",
    build: buildDuplicateThemeRegistrations,
    risk: duplicateThemeDerivedRisk,
  };
}
