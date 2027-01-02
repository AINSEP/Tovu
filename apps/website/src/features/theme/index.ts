export { discoverAllBuiltInThemes, findTheme, findStoredTheme, validThemeIds, rescanThemes, duplicateThemeIds } from "./theme-discovery.js";
export { loadTheme, type DiscoveredTheme } from "./theme.js";
export { type TemplateNode } from "./render-contract.js";
export { isStandaloneThemePage, isPublishableThemePageCandidate } from "./theme-page-eligibility.js";

// 2026-10-08 — the one "make a new theme" service: the admin Themes screen's Duplicate route and the
// `theme_duplicate` agent tool both call `duplicateDiscoveredTheme`, so neither can drift.
export { duplicateDiscoveredTheme, DuplicateThemeError } from "./duplicate-theme.js";

// Milestone 2 (2026-08-18) — the theme v2 package validator's public entry point, re-exported so
// `cli/commands/theme/validate.ts` (and any future caller) reaches it through this barrel rather than
// a deep import into `features/theme/validation/`'s internals.
export { validateThemePackage, type ThemeValidationProfile, type ThemeValidationFinding, type ValidateThemePackageResult } from "./validation/validate-theme-package.js";

// Milestone 3 (2026-08-18) — the theme v2 migration orchestrator's public entry point, same
// deep-import-avoidance reasoning as Milestone 2's validator export just above.
export { migrateThemeToV2, type MigrateThemeResult } from "./migration/migrate-theme.js";

// Milestone 5 (2026-08-18) — the generated root `index.html` portability snapshot for a `static`-tier
// theme, same deep-import-avoidance reasoning as Milestones 2/3's exports just above.
export { generateStaticPortabilityIndex, type GenerateStaticPortabilityIndexResult } from "./static-portability-index.js";

// Milestone 4 (2026-08-18) — the code-tier build-output normalizer's public entry point (Angular
// `ng build` → Tovu static-asset-contract shape), same deep-import-avoidance reasoning as Milestones
// 2/3/5's exports just above.
export { normalizeBuildOutputDirectory, type NormalizeBuildOutputResult } from "./code-tier-asset-normalizer.js";

export { renderStaticPage, renderStaticPartial } from "./static-render.js";
export { injectPostAuthor, type StaticFeaturedImage } from "./static-render-content.js";
export { resolveTemplate } from "./static-template-resolution.js";
export { isBarePageChoice, resolveTemplateBranchChoice } from "./static-template-choice.js";
export { resolveStaticTierPageShellFallback } from "./static-page-shell.js";
export { type StaticMenuItem } from "./static-render-menus.js";

// 2026-08-16 (export<->server decoupling follow-up) — "given discovered themes + a candidate id,
// which theme renders" query, moved here from `server/routes/site/pages.ts` so `export/
// route-manifest.ts` (and `server/routes/site/products.ts`, which used to keep its own private
// duplicate) can reuse it without a runtime edge into the composition-root module. Its sibling
// query, `resolveActiveThemeId`, deliberately lives in `#src/features/presentation/index` instead,
// NOT here — see `active-theme.ts`'s own file header for why splitting them avoids a real SCC
// regression a combined home would have caused.
// `DEFAULT_THEME_ID` (2026-09-12) rides along: it is the one name `seed.ts` and `resolveActiveTheme`
// must agree on, and the barrel is how `server/runtime/configuration/seed.ts` reaches it without a
// deep import, same as every other export here.
export { resolveActiveTheme, writableThemeIds, ThemeStylingRequiredError, DEFAULT_THEME_ID, type ActiveThemeResolutionDeps } from "./active-theme.js";

// The Explore screen's file read/write surface (`apps/website/src/server/inbound/admin-http/routes/themes/explore.ts`) —
// genuinely public, backing an admin route, no single-caller boot-sequence caveat like site-dir's.
export { isGeneratedThemePath, resolveThemeFileWriteScope, type ThemeFileWriteScope } from "./theme-file-policy.js";
export { listThemeFiles, listThemeFilesWithStatus } from "./theme-file-listing.js";
export { MAX_THEME_FILE_BYTES, readThemeFile, ThemePathError } from "./theme-files.js";
export { themeFileMovePorts, themeOriginalFilePorts } from "./theme-file-write-ports.js";
export { ORIGINAL_LAYOUT_MISMATCH_REFUSAL } from "./theme-file-errors.js";
export { restoreBuiltThemeGeneratedTree } from "./theme-generated-restore.js";
export { writeThemeFile } from "./theme-file-writing.js";

// 2026-08-19 architecture audit findings 1 & 2 — the one apiVersion-aware theme-layout resolver,
// shared by `apps/website/src/server/inbound/admin-http/routes/themes/explore.ts` and the admin SPA,
// is imported directly from `@jini-ai/cms/themes/layout` so both runtimes use the same path facts.

// 2026-08-30 — the shared "can this file's identity (name/existence) change" gate, extracted from
// `server/inbound/admin-http/routes/themes/explore.ts` so `tool-registrations.ts`'s
// `theme_rename_file`/`theme_delete_file` can call the SAME decision `explore.ts`'s own rename/delete
// routes call, rather than a second copy that could drift — see `file-identity-lock.ts`'s own header
// for why a deep import from either side was not an option.
export { fileGroup, fileExtension, isInsideCompiledSourceDir, isSourceDirWritableExtension, isTrashedThemePath, validateFileIdentityChange, IDENTITY_LOCKED_GROUPS, type ThemeFileGroup } from "./file-identity-lock.js";

// 2026-09-16 (w4 lifecycle design "D") — generates `__original-themes__` from the shipped tree it
// mirrors instead of hand-maintaining it. Re-exported so `cli/commands/theme/sync-originals.ts` and
// the drift canary (`__tests__/shipped-theme-original-drift.canary.test.ts`) both reach it through
// this barrel, same reasoning as every export above.
export { syncThemeOriginals, type SyncThemeOriginalsResult } from "./sync-originals.js";
// Explore's "Save as original" (2026-10-08): a theme's current files become its stored original.
export { saveThemeAsOriginal } from "./save-theme-original.js";

// Shared admin and assistant page-publication service.
export { setThemePagePublished, ThemePagePublicationError } from "./page-publication.js";
export { buildRegistrations as buildThemePagePublishedRegistrations, contributeThemeSetPagePublishedTools } from "./page-publish-tool.js";

// 2026-10-08 — a theme another process created, edited or trashed reaches this process's roster.
export { themeRosterPorts } from "./theme-roster-ports.js";

// Page authoring reads the active theme's tokens through this reader, which composition hands to the page tools.
export { readPageTheme, type PageThemeDeps } from "./page-theme.js";

// Both deletion surfaces share the assistant's restorable file lifecycle.
export { trashThemeFile, ThemeFileReadOnlyError } from "./asset-operations.js";

export { refreshWatchedThemes, reportThemeWatchError } from "./theme-watch-bindings.js";

export { originalSourceFor } from "./theme-original-source.js";

// The public page handlers fill in the breadcrumb marker a theme may place in its templates.
export { renderBreadcrumbs } from "./breadcrumbs.js";
