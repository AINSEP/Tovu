import { isReservedThemePreviewPath } from "./preview-policy.js";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { toolMetadata } from '../../contracts/core/tool-metadata/theme.js';
import { type Clock } from "@jini-ai/core/primitives";
import { adaptLegacyAuthorize } from "@jini-ai/cms/core";
import { ToolInputError } from "@jini-ai/core";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration, type AgentToolDefinition } from "@jini-ai/core";
import { requireToolPermission } from "@jini-ai/cms/core";
import { type AuthorizeFn } from "@jini-ai/core/contracts/events";

import type { ToolContributor } from "@jini-ai/core";
import {
  setActiveTheme,
  PresentationSettingsValidationError,
  type PresentationSettingsRepoPort,
} from "#src/features/presentation/index";
import { resolveActiveThemeId } from "@jini-ai/cms/presentation/site/active-theme-id";

import { writableThemeIds, ThemeStylingRequiredError } from "./active-theme.js";
import { requestThemePreviewRefresh } from "@jini-ai/cms/themes/preview/refresh";
import type { DiscoveredTheme } from "./theme.js";
import { syncThemeRoster } from "@jini-ai/cms/themes/preview/roster";
import { themeRosterPorts } from "./theme-roster-ports.js";
import { verifyActiveThemeResolves } from "./verify-active-theme.js";

/**
 * @file `theme_set_active` (F7a, 2026-09-24) — the agent-callable half of "which theme does the
 * live site use", wired directly onto Jini's `setActiveTheme`/`resolveActiveThemeId` the same way
 * `server/inbound/admin-http/routes/presentation/patch-active-theme.ts`'s human route already is.
 *
 * Deliberately its OWN file, not an entry in `features/theme/agent-tools.ts` /
 * `tool-registrations.ts` (that domain's file-level catalog): this tool shares no validator with
 * `theme_read_file`/`theme_write_file` and the rest — it never touches a theme's files at all, only
 * `presentation_settings.active_theme_id` — so folding it into that 1000+-line file would mix two
 * unrelated write surfaces for no shared code. See `agent-tools.ts`'s own header, "Nothing here
 * touches the ACTIVE theme selection", for the boundary this keeps.
 *
 * Reversible (switching back is calling this again with the id this call returns as
 * `previousThemeId`), which under the owner's standing rule once meant no confirm — the posture
 * `patch-active-theme.ts`'s own PATCH route still has for a human. Superseded for the AGENT by the
 * owner decision of 2026-11-02: a demo chat switched the live site to a theme it had just rebuilt
 * without asking, so the tool's approval metadata (`contracts/core/tool-metadata/theme.ts`) is now
 * `publish`/`policy` and the shared approval wrapper shows the confirmation card first.
 *
 * `writableThemeIds` (moved to `features/theme/active-theme.ts` this same slice) is the ONE
 * allowlist this tool and the admin PATCH route both validate against — see that function's own doc
 * for why a second, private copy would have been the real risk here.
 */

/** The narrow slice this tool needs off the full assistant deps bag. */
export interface SetActiveThemeToolDeps {
  tracker?: Tracker;
  authorize: AuthorizeFn;
  workspaceId: string;
  clock: Clock;
  /** Boot-discovered themes — the same mutable array `ThemeToolDeps.themes` reads, only ever read
   *  here (never mutated) to compute {@link writableThemeIds}. */
  themes: DiscoveredTheme[];
  presentationRepo: PresentationSettingsRepoPort;
  /** Production site directory; optional for contributors used without an open preview host. */
  themesDir?: string;
}

const SET_ACTIVE_THEME_CATALOG: AgentToolDefinition = {
  name: "theme_set_active",
  description:
    "Switch which installed theme the live site serves, or pass 'none' to disable the theme, after human confirmation.\n" +
    "Use when: the site owner wants to activate a validated theme on the live site or revert to a previousThemeId.\n" +
    "Don't use when: previewing an unactivated theme visually (use web_screenshot_page with themeId instead), configuring the visitor preview switcher banner (use theme_update_preview_switcher instead), or duplicating a theme to edit (use theme_duplicate instead).\n" +
    "Arguments: themeId — required non-empty discovered theme id from content_read.theme/theme_list, or 'none' to turn the theme off. Send only themeId (id and activeThemeId are legacy aliases; conflicting values are refused).\n" +
    "Returns: { previousThemeId, activeThemeId }; pass previousThemeId back to theme_set_active to undo the switch.\n" +
    "Side effects: Prompts for human confirmation on a card, then updates presentation_settings.active_theme_id, refreshes theme previews, and verifies the live render resolves (restoring previousThemeId if verification fails). Never modifies theme files.\n" +
    "Fails when: caller lacks theme.set permission, or throws ToolInputError if themeId is missing/not writable (PresentationSettingsValidationError, with valid ids listed), if an unstyled structure-only theme requires styling (ThemeStylingRequiredError), or if the activated theme fails public render verification.\n" +
    'Keywords: switch theme, activate theme, change site theme. Example requests: "Switch the live site to the studio theme"; "Turn off the active theme on my site".',
  sideEffects: "mutates-durable-state",
  authorization: { permission: "theme.set" },
  inputExample: { themeId: "studio" },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["themeId"],
    properties: {
      themeId: {
        type: "string",
        aliases: ["id", "activeThemeId"],
        minLength: 1,
        description: "A discovered theme's id to activate, or 'none' to turn the theme off.",
      },
    },
  },
};

/** This domain's full catalog — read by `tool-registrations.contracts.test.ts`'s `CATALOGS_BY_DOMAIN`. */
export const setActiveThemeAgentToolCatalog: AgentToolDefinition[] = [SET_ACTIVE_THEME_CATALOG];

const CATALOG_BY_ID = indexCatalogById({ catalog: setActiveThemeAgentToolCatalog });

/** This wiring layer's own risk classification — `setActiveTheme` writes
 *  `presentation_settings.active_theme_id`, a real, disk-affecting durable-state mutation. */
export const setActiveThemeDerivedRisk: DerivedRiskByToolId = new Map([["theme_set_active", "mutates-durable-state"]]);

/** Keep readiness and validation refusals actionable at the tool boundary; other failures propagate. */
function activationInputError(required: { error: unknown; routeDeps: SetActiveThemeToolDeps }): unknown {
  const { error, routeDeps } = required;
  if (error instanceof ThemeStylingRequiredError) return new ToolInputError({ message: error.message });
  // Re-thrown as a `ToolInputError` (a DIFFERENT themeId would fix this) with the valid ids
  // appended to the SAME message `setActiveTheme` raised — see this file's own header.
  if (error instanceof PresentationSettingsValidationError) {
    return new ToolInputError({ message: `${error.message} (valid ids: ${writableThemeIds(routeDeps).join(", ")})` });
  }
  return error;
}

/**
 * Switch the active theme and report the previous one — `theme_set_active`'s body after its
 * permission check, exported so `theme_duplicate`'s `activate: true` (`duplicate-theme-tool.ts`)
 * switches through the exact same validation, preview refresh, and error shape instead of a copy.
 * Callers check `theme.set` first; this function performs no authorization.
 *
 * With `themesDir` (the real site), the roster is synced with the folder first — a theme another
 * process created since boot is activatable — and the switch is verified afterwards
 * (`verifyActiveThemeResolves`): success is reported only when the public render will resolve the
 * theme itself rather than fall back.
 * @throws {ToolInputError} When `themeId` is not a writable theme id (valid ids appended), or when
 *   the saved id would not resolve on the public render (the previous theme is restored first).
 * @complexity O(t) in the discovered theme count (the writable-id allowlist), plus one settings write
 *   and up to two roster syncs.
 */
export async function applyActiveTheme(
  required: { routeDeps: SetActiveThemeToolDeps; themeId: string; actorId?: string },
  _optional: Record<string, never> = {}
): Promise<{ previousThemeId: string; activeThemeId: string }> {
  const { routeDeps, themeId } = required;
  if (routeDeps.themesDir) syncThemeRoster({ ...themeRosterPorts, themes: routeDeps.themes, themesDir: routeDeps.themesDir });
  const previousThemeId = await resolveActiveThemeId(routeDeps);

  let activeThemeId: string;
  try {
    const result = await setActiveTheme({
      deps: {
        repo: routeDeps.presentationRepo,
        tracker: routeDeps.tracker,
        clock: routeDeps.clock,
        availableThemeIds: writableThemeIds(routeDeps, { requestedThemeId: themeId }),
      },
      input: { workspaceId: routeDeps.workspaceId, activeThemeId: themeId },
    }, { actorId: required.actorId, source: "assistant", capture: false });
    activeThemeId = result.settings.activeThemeId;
  } catch (err) {
    throw activationInputError({ error: err, routeDeps });
  }
  if (routeDeps.themesDir) {
    requestThemePreviewRefresh({ themesDir: routeDeps.themesDir, isReservedPath: isReservedThemePreviewPath });
    await verifyActiveThemeResolves({ deps: { ...routeDeps, themesDir: routeDeps.themesDir }, activeThemeId, previousThemeId });
  }
  if (previousThemeId !== activeThemeId) {
    try { void routeDeps.tracker?.capture({ name: "theme_changed", userId: required.actorId ?? `system:${routeDeps.workspaceId}` }, { properties: { themeId: activeThemeId, source: "assistant" } }); }
    catch { /* Capture follows verification and cannot fail the active-theme operation. */ }
  }
  return { previousThemeId, activeThemeId };
}

export function buildSetActiveThemeRegistrations(routeDeps: SetActiveThemeToolDeps, _optional: Record<string, never> = {}): ToolRegistration[] {
  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "theme-set-active",
    catalogModule: "features/theme/set-active-theme-tool.ts",
    catalog: CATALOG_BY_ID,
    handlers: {
      theme_set_active: async (ctx) => {
        const input = requireInputRecord({ input: ctx.input });
        const themeId = requireString({ input: input, key: "themeId" });

        await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "theme.set" }, { entityType: "presentation" });

        return applyActiveTheme({ routeDeps, themeId, actorId: ctx.principal.id });
      },
    } satisfies Record<string, ToolHandler>,
    derivedRisk: setActiveThemeDerivedRisk,
  });
}

/**
 * Contributes `theme_set_active` to the assistant's catalog — called once by
 * `server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`.
 * Domain key `"theme-set-active"`, deliberately distinct from `"theme"`
 * (`contributeThemesTools()`) — the tool-contribution registry replaces a domain's ENTIRE
 * contribution on re-registration by that key, so sharing the theme domain's own key here would
 * make one of the two contributors silently vanish rather than adding a fifth tool alongside it.
 */
export function contributeSetActiveThemeTools(): ToolContributor<SetActiveThemeToolDeps, unknown> {
  return {
    domain: "theme-set-active",
    // The registry passes its surfaces second; this builder takes none, so it must not receive them as its options bag.
    build: (deps) => buildSetActiveThemeRegistrations(deps),
    risk: setActiveThemeDerivedRisk,
  };
}
