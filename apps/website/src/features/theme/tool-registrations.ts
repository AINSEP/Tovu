import { refuseUnexpectedKeys, requireInputRecord, requireString, ToolInputError, type AgentToolDefinition, type ToolExecutionContext, buildDomainRegistrations, indexCatalogById, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration, type ToolContributor } from "@jini-ai/core";
import { humanConfirmedToolHandler } from "../../contracts/core/human-confirm.js";
import { HELD_BACK_READ_PERMISSION, HELD_BACK_RESTORE_PERMISSION, type HeldBackOperations } from "./held-back-gated-hooks.js";
import { HeldBackThemeError } from "./held-back-choice.js";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
/**
 * @file Themes' half of ADR-049 Decision 4: maps every one of `agent-tools.ts`'s catalog entries
 * onto real filesystem reads/writes inside one theme's own folder, as `ToolRegistration`s
 * (`theme_list`/`theme_list_files`/`theme_read_file`/`theme_write_file`/`theme_edit_file`/
 * `theme_reset_file`/`theme_rename_file`/`theme_copy_file`/`theme_trash_file`/
 * `theme_restore_trashed_file` as of 2026-09-12, when `theme_reset_file`/`theme_copy_file` closed
 * the last two gaps a read-only survey found against the human Explore screen's own file
 * operations — see `ADS-memory/reports/2026-09-12-theme-agent-tools-survey.md`). The catalog is
 * wired in full — there is no `unwiredToolIds` set here, which means the kit treats ANY future
 * catalog entry added without a handler as a build failure. See `agent-tools.ts`'s own file header
 * for the operations deliberately never put in the catalog at all (hard file-delete,
 * rename/create/delete a whole theme's folder) and why.
 *
 * Authorization shape: nothing in `theme.ts`/`theme-files.ts` accepts an `authorize` dependency —
 * they are pure discovery/filesystem functions with no notion of a principal, exactly like
 * `redirects.ts`'s write chokepoint. The admin routes over this surface
 * (`apps/website/src/server/inbound/admin-http/routes/presentation/patch-active-theme.ts`, `apps/website/src/server/inbound/admin-http/routes/themes/list.ts`)
 * therefore call `authorize()` inline as their own first line, and every handler below does the same
 * via the kit's `requireToolPermission` — ADR-021 §2's single evaluator, located at the handler
 * rather than inside the domain function.
 *
 * Live-state coupling, stated explicitly because it is the one thing here that is not a pure
 * function: a successful `theme_write_file` re-runs `loadTheme()` and REPLACES that theme's entry in
 * `routeDeps.themes` — the same array `routes/site/pages.ts` resolves the active theme out of. That
 * is deliberate and is what makes this domain a usable edit loop rather than a write-and-wait-for-
 * restart one: an agent writes a template, the next page view renders it. It is also why the write
 * tool returns `status`/`errors` in its response — if the edit did not validate, the agent has to
 * learn that in the same turn, because the live site has already started serving the fallback body
 * for that theme.
 */
import { type ThemeToolDeps } from "./asset-operations.js";
import { toolMetadata } from "../../contracts/core/tool-metadata/theme.js";
import { syncThemeRoster } from "@jini-ai/cms/themes/preview/roster";
import { themeRosterPorts } from "./theme-roster-ports.js";
import { normalizeThemeReadInput } from "./theme-read-content.js";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { protectThemeFileTools } from "./file-mutation-tools.js";
import { preview_reload, theme_rescan, theme_list, theme_list_page_publications, theme_list_files, theme_read_file } from "./theme-read-tools.js";
import { theme_write_file, theme_edit_file } from "./theme-write-tools.js";
import { theme_reset_file } from "./theme-reset-file-tool.js";
import { theme_rename_file, theme_copy_file } from "./theme-file-identity-tools.js";
import { theme_trash_file, theme_restore_trashed_file } from "./theme-file-trash-tools.js";
import { CATALOG_BY_ID } from "./theme-tool-catalog.js";


const MUTATES_DURABLE_STATE = "mutates-durable-state";


/**
 * This wiring layer's OWN risk classification, authored from what each handler below actually does.
 * See `DerivedRiskByToolId` in the kit for why it is independent of the catalog's own `sideEffects`
 * declaration.
 */
export const themesDerivedRisk: DerivedRiskByToolId = new Map<string, AgentToolSideEffect>([
  ["preview_reload", MUTATES_DURABLE_STATE],
  // -> rescanThemes(): replaces the live discovered-theme registry in place.
  ["theme_rescan", MUTATES_DURABLE_STATE],
  // -> routeDeps.themes.map(): reads already-discovered in-memory state, no I/O at all.
  ["theme_list", "none"],
  // Reload and shared publication predicates: files read, no state changes.
  ["theme_list_page_publications", "none"],
  // -> listThemeFiles(): readdir under one theme folder, no writes.
  ["theme_list_files", "none"],
  // -> readThemeFile(): one readFileSync under one theme folder, plus a stat for selection metadata; no writes.
  ["theme_read_file", "none"],
  // -> writeThemeFile(): mkdir + writeFileSync on disk, then loadTheme() + in-place replacement of
  //    the live routeDeps.themes entry. Durable on both counts.
  ["theme_write_file", MUTATES_DURABLE_STATE],
  // -> readThemeFile() + writeThemeFile(): same durable write as theme_write_file, just computed
  //    from a read instead of taking the whole content as input.
  ["theme_edit_file", MUTATES_DURABLE_STATE],
  // -> resetThemeFileToOriginal(): a byte compare against the catalog copy, then copyFileSync to a
  //    temp file renamed over the live file when the bytes differ, then loadTheme() + in-place
  //    replacement. Same durable write as theme_write_file, just sourced from the theme's own stored
  //    original instead of caller-supplied content. An already-pristine file is not written.
  ["theme_reset_file", MUTATES_DURABLE_STATE],
  // -> renameThemeFile(): renameSync on disk, then loadTheme() + in-place replacement. Durable.
  ["theme_rename_file", MUTATES_DURABLE_STATE],
  // -> copyThemeFile(): copyFileSync creating a NEW file on disk, then loadTheme() + in-place
  //    replacement. Durable, same class as theme_write_file's own create-or-overwrite.
  ["theme_copy_file", MUTATES_DURABLE_STATE],
  // -> renameThemeFile() into .trash/: same durable move as theme_rename_file, just to a
  //    system-computed destination. Reversible (theme_restore_trashed_file), but still a disk write.
  ["theme_trash_file", MUTATES_DURABLE_STATE],
  // -> renameThemeFile() out of .trash/: the mirror-image move. Durable.
  ["theme_restore_trashed_file", MUTATES_DURABLE_STATE],
]);

export function buildThemesRegistrations(
  routeDeps: ThemeToolDeps,
  surfaces?: AssistantSurfaceDeps,
): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    preview_reload: preview_reload.bind(undefined, routeDeps),
    theme_rescan: theme_rescan.bind(undefined, routeDeps),
    theme_list: theme_list.bind(undefined, routeDeps),
    theme_list_page_publications: theme_list_page_publications.bind(undefined, routeDeps),
    theme_list_files: theme_list_files.bind(undefined, routeDeps),
    theme_read_file: theme_read_file.bind(undefined, routeDeps),
    theme_write_file: theme_write_file.bind(undefined, routeDeps),
    theme_edit_file: (ctx, options) => theme_edit_file(routeDeps, ctx, options, surfaces),
    theme_reset_file: (ctx, options) => theme_reset_file(routeDeps, ctx, options, surfaces),
    theme_rename_file: (ctx, options) => theme_rename_file(routeDeps, ctx, options, surfaces),
    theme_copy_file: (ctx, options) => theme_copy_file(routeDeps, ctx, options, surfaces),
    theme_trash_file: theme_trash_file.bind(undefined, routeDeps),
    theme_restore_trashed_file: (ctx, options) => theme_restore_trashed_file(routeDeps, ctx, options, surfaces),
  };

  // Every handler here reads the roster, and another process (the web server's admin Duplicate or
  // Trash, a second daemon, a CLI) may have changed the themes folder since this one last looked —
  // so each call syncs first: an id created elsewhere is found, an id trashed elsewhere is not.
  // No-op when nothing changed. See `@jini-ai/cms/themes/preview/roster`.
  const syncedHandlers = Object.fromEntries(Object.entries(handlers).map(([id, handler]): [string, ToolHandler] => [id, (ctx, options) => {
    syncThemeRoster({ ...themeRosterPorts, themes: routeDeps.themes, themesDir: routeDeps.themesDir });
    return handler(ctx, options);
  }]));

  return protectThemeFileTools({ deps: routeDeps, surfaces, catalog: CATALOG_BY_ID, registrations: buildDomainRegistrations({ metadata: toolMetadata,
    domain: "themes",
    catalogModule: "features/theme/agent-tools.ts",
    catalog: CATALOG_BY_ID,
    handlers: syncedHandlers,
    derivedRisk: themesDerivedRisk,
    inputNormalizers: { theme_read_file: normalizeThemeReadInput },
  }) });
}

/**
 * Contributes Themes's AI tools; called once by the composition root's
 * `installFirstPartyToolContributors()`, never as an import side effect.
 * Registration is a composition-root effect; feature imports must not reach back into the assistant.
 */
export function contributeThemesTools(): ToolContributor<ThemeToolDeps, AssistantSurfaceDeps> {
  return { domain: "themes", build: buildThemesRegistrations, risk: themesDerivedRisk };
}

export interface HeldBackToolDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  operations: HeldBackOperations;
}

const HELD_BACK_RESTORE_ID = "theme_restore_held_back";
const THEME_ID = { type: "string", minLength: 1, maxLength: 160 } as const;
export const heldBackCatalog: readonly AgentToolDefinition[] = [
  { name: "theme_list_held_back", description: "List quarantined themes and the held-back theme the imported site had selected.",
    sideEffects: "none", authorization: { permission: HELD_BACK_READ_PERMISSION },
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "theme_check_held_back", description: "Check one quarantined theme and return its problems, or the digest theme_restore_held_back needs if it passes.",
    sideEffects: "none", authorization: { permission: HELD_BACK_READ_PERMISSION },
    inputExample: { themeId: "studio-old" }, inputSchema: { type: "object", additionalProperties: false, required: ["themeId"], properties: { themeId: THEME_ID } } },
  { name: HELD_BACK_RESTORE_ID, description: "Restore one quarantined theme after the human approves the exact digest returned by theme_check_held_back.",
    sideEffects: "mutates-durable-state", authorization: { permission: HELD_BACK_RESTORE_PERMISSION },
    actorClassRule: "confirmer-must-equal-own-delegatedBy",
    inputExample: { themeId: "studio-old", digest: "38cab28a0b92b963bed8838290e07716fe2f016021c706c7541db6ba2480e80d" }, inputSchema: { type: "object", additionalProperties: false, required: ["themeId", "digest"],
      properties: { themeId: THEME_ID, digest: { type: "string", pattern: "^[a-f0-9]{64}$" } } } },
];
export const heldBackDerivedRisk: DerivedRiskByToolId = new Map([
  ["theme_list_held_back", "none"], ["theme_check_held_back", "none"], [HELD_BACK_RESTORE_ID, "mutates-durable-state"],
]);

function authorizeHeldBack({ deps, ctx, permission }: { deps: HeldBackToolDeps; ctx: ToolExecutionContext; permission: string }, _optional = {}): Promise<void> {
  return requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
    principalId: ctx.principal.id, permission }, { entityType: "theme" });
}

/**
 * The check both held-back tools start from. A name that is not a held-back theme, or one that is no
 * longer there, is the caller's wrong id: a refusal it fixes by listing again, not a server fault, so
 * it leaves here as a `ToolInputError` (the original rides along as the cause). The refusals after a
 * human approves keep their own class and `code`; the checks below only ever look the theme up.
 */
function checkHeldBack({ deps, themeId }: { deps: HeldBackToolDeps; themeId: string }, _optional = {}): ReturnType<HeldBackOperations["check"]> {
  try {
    return deps.operations.check({ themeId });
  } catch (error) {
    if (!(error instanceof HeldBackThemeError)) throw error;
    throw new ToolInputError({ message: error.message }, { cause: error });
  }
}

function heldBackRestoreHandler({ deps, surfaces }: { deps: HeldBackToolDeps; surfaces: AssistantSurfaceDeps }, _optional = {}): ToolHandler {
  return humanConfirmedToolHandler(surfaces, {
    flag: "restored",
    prepare: async ({ ctx }) => {
      const input = requireInputRecord({ input: ctx.input });
      refuseUnexpectedKeys({ input, allowed: ["themeId", "digest"] });
      const themeId = requireString({ input, key: "themeId" });
      const digest = requireString({ input, key: "digest" });
      await authorizeHeldBack({ deps, ctx, permission: HELD_BACK_RESTORE_PERMISSION });
      await authorizeHeldBack({ deps, ctx, permission: HELD_BACK_READ_PERMISSION });
      const checked = checkHeldBack({ deps, themeId });
      if (!checked.passes || checked.digest !== digest) {
        throw new ToolInputError({ message: "The theme no longer matches the passing check. Check the held-back theme again." });
      }
      const plan = await deps.operations.plan({ actor: { principalId: ctx.principal.id, principalKind: "agent" }, themeId, digest });
      return { themeId, digest, plan };
    },
    dialog: ({ themeId, digest }) => ({ toolId: HELD_BACK_RESTORE_ID, errorCode: "THEME_RESTORE_HELD_BACK",
      title: "Restore this held-back theme?", details: [{ label: "Theme", value: themeId }, { label: "Digest", value: digest }],
      description: "Move this checked version to the installed themes folder.", confirmLabel: "Restore theme" }),
    run: async ({ ctx, prepared, confirmer }) => {
      const { themeId, digest, plan: { planId, planHash } } = prepared;
      const options = { signal: ctx.signal };
      const token = await deps.operations.confirm({ actor: { principalId: confirmer.id, principalKind: confirmer.kind }, planId, planHash }, options);
      const restored = await deps.operations.execute({ actor: { principalId: ctx.principal.id, principalKind: "agent" },
        themeId, digest, confirmationToken: token.confirmationToken }, options);
      deps.operations.refreshPreviews({});
      return { restored: true, ...restored };
    },
  });
}

export function buildHeldBackRegistrations(
  { deps, surfaces }: { deps: HeldBackToolDeps; surfaces: AssistantSurfaceDeps },
  _optional = {},
): ToolRegistration[] {
  return buildDomainRegistrations({ domain: "theme-held-back", catalogModule: "features/theme/tool-registrations.ts",
    catalog: indexCatalogById({ catalog: heldBackCatalog }), derivedRisk: heldBackDerivedRisk, metadata: toolMetadata,
    handlers: {
      theme_list_held_back: async ctx => {
        refuseUnexpectedKeys({ input: requireInputRecord({ input: ctx.input ?? {} }), allowed: [] });
        await authorizeHeldBack({ deps, ctx, permission: HELD_BACK_READ_PERMISSION });
        return deps.operations.list({});
      },
      theme_check_held_back: async ctx => {
        const input = requireInputRecord({ input: ctx.input });
        refuseUnexpectedKeys({ input, allowed: ["themeId"] });
        await authorizeHeldBack({ deps, ctx, permission: HELD_BACK_READ_PERMISSION });
        // No approval plan here: theme_restore_held_back takes the digest and opens its own.
        return checkHeldBack({ deps, themeId: requireString({ input, key: "themeId" }) });
      },
      [HELD_BACK_RESTORE_ID]: heldBackRestoreHandler({ deps, surfaces }),
    },
  });
}

export { contributeThemeSaveOriginalTools } from "./save-original-tool.js";
export { contributeThemeOriginalReleaseTools } from "./restore-original-release-tool.js";
