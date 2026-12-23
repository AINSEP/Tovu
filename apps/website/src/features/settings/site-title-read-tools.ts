import { requireInputRecord, type ToolRegistration } from "@jini-ai/core";
import { getEffective, type EffectiveSettingRow, type RawSetting } from "@jini-ai/core/settings";
import { resolveSiteTitle, SITE_TITLE_KEY, SITE_TITLE_NAMESPACE, type ResolveSiteTitleDeps } from "@jini-ai/cms/settings/site/site-title";
import { siteTitleHostBindings } from "./site-title-legacy.js";
import type { SettingsToolDeps } from "./tool-registrations.js";

/** What the site calls itself when no title is saved. Absent in hand-built deps, which keep the package's answer. */
export interface SiteTitleReadDeps {
  siteTitlePreservationStore?: ResolveSiteTitleDeps["preservationStore"];
  workspaceRepo?: ResolveSiteTitleDeps["workspaceRepo"];
  siteDisplayName?: ResolveSiteTitleDeps["siteDisplayName"];
}

const UNSAVED_TITLE_NOTE = " For core.site title, an unsaved title is reported as the name the site really shows without one. To undo a title that was not saved before, use settings_clear_value; do not save that name.";
const SAVED_TITLE_NOTE = " Saving core.site title changes the browser title, feeds and search results. A theme's own files can hold the site name as plain text, which this does not change: check them, tell the person where the old name still shows, and offer to change it.";

/** The page title with the saved value left out: the render resolver itself, so the two can never disagree. */
function unsavedSiteTitle({ deps }: { deps: SettingsToolDeps }): Promise<string> | undefined {
  const { siteTitlePreservationStore: preservationStore, workspaceRepo, siteDisplayName } = deps;
  if (!preservationStore || !workspaceRepo || !siteDisplayName) return undefined;
  return resolveSiteTitle({
    ...siteTitleHostBindings, settingsRepo: deps.settingsRepo, preservationStore, workspaceRepo, siteDisplayName,
    getEffective: async required => {
      const resolved = await getEffective(required);
      return resolved && { ...resolved, sourceLayer: "default" };
    },
  }, { workspaceId: deps.workspaceId });
}

const rawWithTitle = ({ result, title }: { result: unknown; title: string }): RawSetting => ({ ...(result as RawSetting), default: title });

const effectiveWithTitle = ({ result, title }: { result: unknown; title: string }): { data: EffectiveSettingRow[] } => ({
  data: (result as { data: EffectiveSettingRow[] }).data.map(row => row.key === SITE_TITLE_KEY && row.sourceLayer !== "workspace" ? { ...row, value: title } : row),
});

/** Site-title facts the package's generic settings tools cannot know. A write reaches the setting only,
 * not a name typed into theme files (the starter theme does this), so the write tool says so.
 * The definition's default for `core.site.title` is a legacy render fallback that a named site never
 * shows. The settings read tools reported it as the default, so "undo" saved it as the title. */
export function withSiteTitleFacts({ registration, deps }: { registration: ToolRegistration; deps: SettingsToolDeps }, _optional = {}): ToolRegistration {
  const { descriptor } = registration;
  if (descriptor.id === "settings_set_value") return { ...registration, descriptor: { ...descriptor, description: descriptor.description + SAVED_TITLE_NOTE } };
  const raw = descriptor.id === "settings_get_raw";
  if (!raw && descriptor.id !== "settings_get_effective") return registration;
  return { ...registration, descriptor: { ...descriptor, description: descriptor.description + UNSAVED_TITLE_NOTE }, handler: async (ctx, options) => {
    // The package handler first: it owns permission, readiness and "not found".
    const result = await registration.handler(ctx, options);
    const { namespace, key } = requireInputRecord({ input: ctx.input });
    if (namespace !== SITE_TITLE_NAMESPACE || (raw && key !== SITE_TITLE_KEY)) return result;
    const title = await unsavedSiteTitle({ deps });
    if (title === undefined) return result;
    return raw ? rawWithTitle({ result, title }) : effectiveWithTitle({ result, title });
  } };
}
