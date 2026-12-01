/**
 * @file Public presentation surface from @jini-ai/cms/presentation.
 * Presentation owns workspace theme identity, separate from settings' definitions/value ledger.
 * Host SQLite adapters bind the site's schema; route requirements remain host documentation.
 * @jini-ai/cms/presentation/site/active-theme-id supplies one fallback answer shared by live pages, export and preview.
 * The host composition root imports SqlitePresentationSettingsRepo through this barrel;
 * the generic package barrel omits SQLite adapters.
 */
export {
  getPresentationSettings,
  PresentationSettingsValidationError,
  type PresentationSettingsRecord,
  type PresentationSettingsRepoPort,
  InMemoryPresentationSettingsRepo,
} from "@jini-ai/cms/presentation";

export { SqlitePresentationSettingsRepo } from "./repo.sqlite.js";

export { setActiveTheme } from "./set-active-theme.js";
