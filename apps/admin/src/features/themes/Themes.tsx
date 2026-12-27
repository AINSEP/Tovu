import { useState } from "react";
import { Icon, Toast } from "@jini-ai/ui";
import { ConfirmDialog, RowMenu } from "@jini-ai/admin/react";
import { agentHandle, buildAgentListHandles } from "@jini-ai/core/agent-handles";

import { NO_THEME_ID, type PresentationSettings, type ThemeTier } from "./api/themes-api.types";
import { siteUrl } from "../../lib/site-url";
import { navigate } from "@jini-ai/admin/shell/lib/router";

import { TabBar, type TabBarTab } from "@jini-ai/ui/tab-strip";
import { ImagePreviewModal } from "@jini-ai/ui/admin-widgets";
import { PublishSectionButton } from "../publish-content/publish-section-button-binding";

import { useThemeCardPreview } from "./hooks/use-theme-card-preview.hooks";
import { useWiredThemes, type ThemesController } from "./hooks/use-themes.hooks";
import { useThemeDeleteRequest } from "./hooks/use-theme-delete-request.hooks";
import { useWiredHeldBackThemes, type UseHeldBackThemesHook } from "./hooks/use-held-back-themes.hooks";
import { HeldBackChosenThemeNotice, HeldBackThemes } from "./HeldBackThemes";
import { buildThemeCardMenuItems, themeDeleteBlock, type ThemeDeleteBlock, type ThemeDeleteRequest } from "./theme-card-menu";
import {
  isActiveTheme,
  isStrandedActiveTheme,
  isThemeDisabled,
  groupThemesByTabGroup,
  defaultThemeTabGroup,
  themeDisplayName,
  sortThemesForDisplay,
  themeCardSwitch,
  isSoonThemeTabGroup,
  THEME_TAB_GROUPS,
  type ThemeTabGroup,
} from "./rules";

import { resolveActiveTabId, type Translate, interpolate } from '@jini-ai/core/text';
/**
 * @file The Themes screen — markup only.
 *
 * State, the fetch, and theme activation live in `hooks/use-themes.hooks.ts`. The
 * active-theme status derivation and tab grouping live in `rules.ts`. `THEME_BLURBS` is static
 * copy, not a derivation, so it stays here.
 */
const THEME_BLURBS: Record<string, string> = {
  "tovu-official": "The official explainer — a landing page that documents Tovu itself.",
  column: "A reading-first literary theme — serif type in a single column.",
  signal: "A bright product-blog — cobalt masthead and a rounded card grid.",
};

/**
 * An `aria-label` naming which card a repeated action button acts on.
 *
 * "Activate" reads identically on every card in the grid — a screen reader or a
 * generic browser agent reading the accessibility tree (roles + accessible names, not this repo's
 * own `data-agent-label` — `agentHandle()`'s `label` option is a private `data-agent-*` attribute,
 * invisible to both) has no way to tell one card's button from another's without this. Busy and
 * idle share this one derivation so the accessible name never drifts from the visible verb.
 *
 * @complexity O(1).
 */
function actionButtonAriaLabel({ idleVerb, busyVerb, busy, itemName }: { idleVerb: string; busyVerb: string; busy: boolean; itemName: string }, _optional = {}): string {
  return `${busy ? busyVerb : idleVerb} ${itemName}`;
}

/** `group` capitalized for a tab label — honest rather than inventing marketing names for tiers
 *  (`code`) that have no shipped theme and no established product name yet. Routed through `t()`
 *  so these translate instead of
 *  always rendering the raw English capitalization — the capitalized form is also the dictionary
 *  key, so an untranslated locale still falls back to the correct English label. */
function tabGroupLabel(t: Translate, group: ThemeTabGroup): string {
  return t(group.charAt(0).toUpperCase() + group.slice(1));
}

/**
 * A theme card's visual preview (2026-08-10, JPEG fallback added 2026-08-12) — `static`-tier themes
 * ship a `screenshots/index.{jpg,png}` already servable at `/theme-assets/{id}/screenshots/...` via
 * `theme-static-assets.ts`'s existing `express.static` mount. D-22 (2026-10-06): the server now
 * advertises the file that actually exists (or `null`), so the browser no longer probes `index.jpg`
 * and 404s before loading `index.png`; older servers keep the jpg→png→placeholder fallback in
 * `useThemeCardPreview`. JPEG isn't a blanket win: measured against every `static`-tier screenshot
 * on disk, only content with real photographic/gradient detail (e.g. `fuel`'s hero photo)
 * compresses meaningfully smaller as JPEG at quality 85 — flat, text-heavy UI screenshots (most of
 * this theme set) are already near-optimal as PNG and came out the same size or *larger* as JPEG,
 * so those stay PNG-only.
 *
 * Click-to-expand (2026-08-10 owner feedback: the thumbnail alone is too small to read) opens
 * `ImagePreviewModal` at a real size. Only wired for the real-screenshot branch — a placeholder
 * glyph has nothing worth expanding, so it stays a plain non-interactive `<div>`.
 *
 * The per-card state lives in its own per-card hook, deliberately not in `use-themes.hooks.ts`'s
 * screen-level controller (owner-ratified, 2026-08-14 DI migration sweep): this renders once per
 * theme inside a `.map()`, so moving `stage`/`expanded` into the single controller would mean
 * redesigning it around a themeId-keyed record.
 *
 * @complexity Time/space: O(1) — one `<img>`, one fallback stage, one modal-open boolean.
 */
function ThemeCardPreview({ themeId, previewImageUrl, agentHandleBase, t,
  useThemeCardPreviewHook = useThemeCardPreview }: { themeId: string; previewImageUrl?: string | null; agentHandleBase: string; t: Translate;
  useThemeCardPreviewHook?: typeof useThemeCardPreview; }) {
  const { failed, src, expanded, setExpanded, handleError } = useThemeCardPreviewHook({ themeId, previewImageUrl });

  return (
    <div className="theme-card-preview">
      {failed ? (
        <div className="theme-card-preview-placeholder" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <rect x="3" y="4" width="18" height="14" rx="2" />
            <path d="M3 15l5-5 4 4 3-3 6 6" />
            <circle cx="8" cy="9" r="1.4" fill="currentColor" stroke="none" />
          </svg>
        </div>
      ) : (
        <>
          <button
            type="button"
            className="theme-card-preview-trigger"
            onClick={() => setExpanded(true)}
            aria-label={interpolate({ template: t("Expand preview for {id}"), vars: { id: themeId } })}
            {...agentHandle({ handle: `${agentHandleBase}-preview` }, { role: "button", label: `Expand the "${themeId}" theme's preview image` })}
          >
            <img src={src} alt="" loading="lazy" onError={handleError} />
          </button>
          <ImagePreviewModal
            open={expanded}
            src={src}
            alt={interpolate({ template: t("{id} theme preview"), vars: { id: themeId } })}
            onClose={() => setExpanded(false)}
            closeLabel={t("Close preview")}
          />
        </>
      )}
    </div>
  );
}

interface ThemesProps {
  /**
   * Dependency injection seam for tests — the same convention `Posts.tsx`'s `usePostsHook` uses.
   * Defaulted to the real hook, so production callers pass nothing and behave exactly as before.
   */
  useThemesHook?: typeof useWiredThemes;
  /**
   * The `?tab=` query value from `panels.tsx`'s `themes`/`appearance` routes (`URLSearchParams.get`
   * returns `null` when the param is absent) — ADR-063, same `?tab=` deep-linking idiom
   * `Deployment.tsx`'s `tabId` prop already uses. `null` or an unrecognized value falls back to the
   * active theme's own tab group, same behavior this screen had before this prop existed (see
   * {@link resolveThemesActiveTabId}).
   */
  tabId?: string | null;
  /**
   * Which panel route mounted this screen — `panels.tsx` declares `Themes` at two URLs, `/themes`
   * (default) and the legacy nav-less `/appearance` alias. Threaded through so a tab click's
   * `navigate()` targets the URL the operator is actually on, instead of always jumping to
   * `/themes` regardless of which route rendered this component.
   */
  basePath?: string;
  useFirstActiveThemeHook?: typeof useFirstActiveTheme;
  /** Seam for the "Held back on import" controller (A452); defaults to the live hook. */
  useHeldBackThemesHook?: UseHeldBackThemesHook;
}


/**
 * Falls back to the active theme's own tab group for an absent or unrecognized `?tab=` value.
 * Delegates the validate-or-fallback check to the shared `../../lib/resolve-active-tab-id` guard
 * `Deployment.tsx`/`Security.tsx`/`SourceControl.tsx`/`Database.tsx` all use — this screen is the
 * one caller with a dynamic (not fixed-constant) default, computed here via
 * `defaultThemeTabGroup({ settings, themeTiers, themes })` before being handed in, so a stale link or typo
 * opens on a sensible tab instead of a blank grid (an unrecognized id would otherwise flow into
 * `grouped[activeTab]`, which is `undefined` for anything but a real {@link ThemeTabGroup}). A
 * `?tab=marketplace` link from before the theme marketplace was deleted (2026-10-04) falls back the
 * same way.
 *
 * @complexity Time/space: O(n) in `themes.length` with no theme active, O(1) otherwise.
 */
function resolveThemesActiveTabId(
  { tabId, settings, themeTiers, themes }: { tabId: string | null | undefined; settings: PresentationSettings; themeTiers: Record<string, ThemeTier>; themes: readonly string[] }, _optional = {},
): string {
  const validTabIds: readonly string[] = THEME_TAB_GROUPS;
  return resolveActiveTabId({ tabId: tabId, validIds: validTabIds, defaultId: defaultThemeTabGroup({ settings, themeTiers, themes }) });
}

/**
 * Fills in every optional {@link ThemesController} field with the same default the destructuring at
 * `Themes`'s own call site used to carry inline (complexity-ceiling pass, 2026-08-11) — split out to a
 * top-level function so these `??` fallbacks score against this function instead of `Themes`
 * itself. Existing test doubles built against the earlier, smaller controller shape
 * (`themeTiers`/`themeNames`/`rescanning`/`rescanNotice` were all added later) keep type-checking without being rewritten — see those fields' own doc on
 * `ThemesController` for why they're optional in the first place.
 */
function withThemeDefaults(controller: ThemesController) {
  return {
    ...controller,
    ...themeMetadataDefaults(controller),
    rescanning: controller.rescanning ?? false,
    rescanNotice: controller.rescanNotice ?? null,
    duplicatingTheme: controller.duplicatingTheme ?? null,
    duplicateNotice: controller.duplicateNotice ?? null,
    trashNotice: controller.trashNotice ?? null,
  };
}

/** Theme-card metadata defaults stay separate from operation-progress defaults. */
function themeMetadataDefaults(controller: ThemesController) {
  return { themeTiers: controller.themeTiers ?? {}, themeNames: controller.themeNames ?? {},
    themePreviewImages: controller.themePreviewImages ?? {}, themeBuiltIn: controller.themeBuiltIn ?? {} };
}

/** The tab list for `TabBar` — one tab per configured {@link ThemeTabGroup}, each with its theme
 *  count. (The theme Marketplace tab that used to follow these was deleted 2026-10-04 with the dead
 *  marketplace it listed.) Groups with no shipped authoring yet carry the sidebar's "Soon" pill via
 *  `TabBarTab.tag` and stay clickable ({@link isSoonThemeTabGroup}, owner 2026-10-11). */
function buildThemeTabs(t: Translate, grouped: Record<ThemeTabGroup, string[]>): TabBarTab[] {
  return THEME_TAB_GROUPS.map(
    (group): TabBarTab => ({
      id: group,
      label: tabGroupLabel(t, group),
      count: grouped[group].length,
      tag: isSoonThemeTabGroup(group) ? t("Soon") : undefined,
    }),
  );
}

/** The rescan-outcome toast. Transient, not a persistent banner: the rescan outcome confirms
 *  something the operator just did, so it clears itself rather than accumulating above the grid.
 *  Passing `onDismiss` is what makes the component render its own X — the same handler the
 *  auto-dismiss timer calls, so closing early and timing out are one code path. A duplicate-id result
 *  still gets `role="alert"` (announced immediately by a screen reader) because it means the site may
 *  be rendering a theme nobody picked. Extracted to a top-level component (complexity-ceiling pass) so
 *  its role/tone ternaries score independently of `Themes`'s own complexity. */
function RescanToast({
  rescanNotice,
  rescanHasDuplicates,
  onDismiss,
}: {
  rescanNotice: string | null;
  rescanHasDuplicates: boolean | undefined;
  onDismiss: (() => void) | undefined;
}) {
  if (!rescanNotice) return null;
  // Older injected controllers supply only English copy; the live hook supplies structured severity.
  const hasDuplicates = rescanHasDuplicates ?? rescanNotice.includes("Duplicate");
  return (
    <Toast
      message={rescanNotice}
      role={hasDuplicates ? "alert" : "status"}
      tone={hasDuplicates ? "error" : "success"}
      ttlMs={5000}
      onDismiss={onDismiss}
    />
  );
}

/** "Duplicated as …" and "Moved … to Trash" — always a success: a refused duplicate or delete
 *  reports through the error banner. */
function SuccessToast({ notice, onDismiss }: { notice: string | null; onDismiss: (() => void) | undefined }) {
  if (!notice) return null;
  return <Toast message={notice} role="status" tone="success" ttlMs={5000} onDismiss={onDismiss} />;
}

/**
 * A card's ⋮ menu (owner 2026-10-10) — Copy theme and Delete theme…, built as a list by
 * {@link buildThemeCardMenuItems} so a later action is one more entry rather than another icon. The
 * admin's shared `RowMenu` (Explore's file rows use it too): right-aligned under the trigger, Esc and
 * arrow keys built in. No ⋮ at all when the controller offers neither action (an older test double).
 */
function ThemeCardMenu({
  themeId,
  name,
  handleBase,
  block,
  duplicatingTheme,
  duplicate,
  onRequestDelete,
  t,
}: {
  themeId: string;
  name: string;
  handleBase: string;
  block: ThemeDeleteBlock;
  duplicatingTheme: string | null;
  duplicate: ThemesController["duplicate"];
  onRequestDelete: ((request: ThemeDeleteRequest) => void) | undefined;
  t: Translate;
}) {
  const items = buildThemeCardMenuItems({ themeId, name, block, duplicatingTheme, t }, { duplicate, onRequestDelete });
  if (items.length === 0) return null;
  return (
    <RowMenu
      triggerLabel={interpolate({ template: t("More actions for {name}"), vars: { name } })}
      agentHandle={`${handleBase}-menu`}
      items={items}
    />
  );
}

/**
 * A card's Activate switch (owner 2026-10-08). OFF activates this theme; the active theme's switch is
 * ON and turning it off is the toolbar's "Turn the theme off" — see {@link themeCardSwitch} for the
 * derivation. The accessible name stays "Activate {name}" in both states (a switch's name says what
 * it controls; `aria-checked` says which way it is), so the active card is still found by the same
 * name. ARIA `switch`, driver `checkbox` — the same split `AgentPluginRow.tsx` documents, because
 * `AgentElementRole` has no `switch`. Same `-activate` handle as the button it replaced.
 */
function ThemeActivateSwitch({
  themeId,
  name,
  handleBase,
  settings,
  busyTheme,
  activate,
  t,
}: {
  themeId: string;
  name: string;
  handleBase: string;
  settings: PresentationSettings;
  busyTheme: string | null;
  activate: ThemesController["activate"];
  t: Translate;
}) {
  const control = themeCardSwitch({ settings, themeId, busyTheme });
  return (
    <button
      type="button"
      role="switch"
      aria-checked={control.checked}
      aria-busy={control.busy}
      className="agent-plugin-switch theme-card-switch"
      disabled={control.disabled}
      // A double-click's second half (`detail` 2) is never a second choice: the grid can move between
      // the two (a banner above it comes or goes), putting another theme's switch under the pointer.
      onClick={(event) => {
        if (event.detail < 2) void activate({ themeId: control.target });
      }}
      aria-label={actionButtonAriaLabel({ idleVerb: t("Activate"), busyVerb: t(control.busyKey), busy: control.busy, itemName: name })}
      title={t(control.titleKey)}
      {...agentHandle({ handle: `${handleBase}-activate` }, {
        role: "checkbox",
        label: control.checked
          ? `Turn the "${themeId}" theme off and render the site unstyled`
          : `Activate the "${themeId}" theme`,
      })}
    >
      <span className="agent-plugin-switch-knob" aria-hidden="true" />
    </button>
  );
}

/** The two banners below the toolbar — a failed fetch/save, and independently, "the site's active
 *  theme no longer resolves" (`.notice.warning` — same visual language `PostEditor.tsx`'s
 *  slug-collision banner already established for "the admin needs to know this, but nothing was
 *  lost/destroyed", not `.notice.error`, which this codebase reserves for a failed fetch/save).
 *  Extracted to a top-level component (complexity-ceiling pass) so these two independent ternaries
 *  score against this function instead of `Themes`'s own complexity. */
function ThemesBanners({
  error,
  settings,
  themes,
  t,
}: {
  error: string | null;
  settings: PresentationSettings;
  themes: string[];
  t: Translate;
}) {
  return (
    <>
      {error ? <div className="notice error">{error}</div> : null}
      {isStrandedActiveTheme({ settings, themes }) ? (
        <div className="notice warning">
          {t(
            "The site's active theme (\"{id}\") is no longer available, so the public site cannot render until you activate a different one. No content was lost.",
          ).replace("{id}", () => settings.activeThemeId)}
        </div>
      ) : null}
      {/* Deliberately a plain `.notice`, NOT `.notice warning` — the operator chose this, and
          styling a choice as a fault trains them to ignore the banner. It is persistent rather than
          a toast because "no theme" is a standing state of the site, not an event: an operator
          arriving at this screen later needs to know why every card's Activate switch is off, and
          that is the same question the stranded-theme warning above answers for a different
          cause. */}
      {isThemeDisabled(settings) ? (
        <div className="notice">
          {t(
            "No theme is active. Your site renders unstyled so you can supply your own CSS; posts, pages and products still publish normally. Activate a theme below to switch back at any time — nothing was deleted.",
          )}
        </div>
      ) : null}
    </>
  );
}

type ThemeGridProps = {
  visibleThemes: string[];
  themeNames: Record<string, string>;
  themePreviewImages: Record<string, string | null | undefined>;
  themeBuiltIn: Record<string, boolean>;
  settings: PresentationSettings;
  busyTheme: string | null;
  activate: ThemesController["activate"];
  duplicatingTheme: string | null;
  duplicate: ThemesController["duplicate"];
  trash: ThemesController["trash"];
  t: Translate; useThemeDeleteRequestHook?: typeof useThemeDeleteRequest;
};

function ThemeGridCard({
  themeId, handleBase, previewImageUrl, builtIn, themeNames, settings,
  busyTheme, activate, duplicatingTheme, duplicate, onRequestDelete, t,
}: Pick<ThemeGridProps, "themeNames" | "settings" | "busyTheme" | "activate" | "duplicatingTheme" | "duplicate" | "t"> & {
  themeId: string;
  handleBase: string;
  previewImageUrl: string | null | undefined;
  builtIn: boolean;
  onRequestDelete?: (request: ThemeDeleteRequest) => void;
}) {
  const active = isActiveTheme({ settings, themeId });
  const name = themeDisplayName({ themeId, themeNames });
  return (
    <div className={`theme-card theme-${themeId}${active ? " active" : ""}`}>
      <ThemeCardPreview themeId={themeId} previewImageUrl={previewImageUrl} agentHandleBase={handleBase} t={t} />
      <h3>{name}</h3>
      <p>{t(THEME_BLURBS[themeId] ?? "")}</p>
      {/* Icons, not words (owner 2026-10-08): the Activate switch stays left, the Explore
          (compass) icon button and the ⋮ menu sit together on the right. Duplicate moved into
          that menu as "Copy theme" (owner 2026-10-10), beside Delete. */}
      <div className="theme-card-actions">
        <ThemeActivateSwitch themeId={themeId} name={name} handleBase={handleBase} settings={settings} busyTheme={busyTheme} activate={activate} t={t} />
        <span className="theme-card-icon-actions">
          <button
            type="button"
            className="theme-card-icon-btn"
            onClick={() => navigate({ routePath: `/themes/explore?theme=${encodeURIComponent(themeId)}` })}
            aria-label={`${t("Explore")} ${name}`}
            title={t("Explore")}
            {...agentHandle({ handle: `${handleBase}-explore` }, { role: "button", label: `Explore the "${themeId}" theme's files` })}
          >
            <Icon name="compass" size={18} strokeWidth={1.5} />
          </button>
          <ThemeCardMenu
            themeId={themeId}
            name={name}
            handleBase={handleBase}
            block={themeDeleteBlock({ settings, themeId, builtIn: builtIn })}
            duplicatingTheme={duplicatingTheme}
            duplicate={duplicate}
            onRequestDelete={onRequestDelete}
            t={t}
          />
        </span>
      </div>
    </div>
  );
}

/** The installed-themes tab's own content — empty state or the theme card grid. Extracted to a
 *  top-level component (complexity-ceiling pass) so this branching (including the active/inactive
 *  card-action switch) scores independently of `Themes`'s own complexity. It also owns the card
 *  menu's delete confirmation (`useThemeDeleteRequest`), for the same reason. */
function ThemeGrid({
  visibleThemes,
  themeNames,
  themePreviewImages,
  themeBuiltIn,
  settings,
  busyTheme,
  activate,
  duplicatingTheme,
  duplicate,
  trash,
  t, useThemeDeleteRequestHook = useThemeDeleteRequest,
}: ThemeGridProps) {
  // A delete can only be requested through `onRequestDelete`, which exists only when `trash` does,
  // so the hook's `trash` is only ever called with `trash` defined.
  const deletion = useThemeDeleteRequestHook({ t, trash: ({ themeId }, _optional = {}) => {
    if (!trash) throw new Error("theme delete action is unavailable");
    return trash({ themeId });
  } });
  const onRequestDelete = trash ? (request: ThemeDeleteRequest) => void deletion.requestDelete(request) : undefined;
  if (visibleThemes.length === 0) {
    return (
      <div className="card">
        <div className="empty-state">
          <p>{t("No themes in this tier yet.")}</p>
        </div>
      </div>
    );
  }
  // Theme ids are stable and unique, same per-row-handle derivation every other list on this
  // workstream uses (`buildAgentListHandles`).
  const cardHandles = buildAgentListHandles({ prefix: "themes-card", ids: visibleThemes });
  return (
    // `role="group"` + `aria-label` names the picker as a whole, matching `PageEditor.tsx`'s
    // `role="group" aria-label="Preview width"` — the codebase's existing pattern for "a set of
    // related controls with one label" rather than nothing.
    <>
      <div className="theme-grid" role="group" aria-label={t("Themes")}>
        {visibleThemes.map((themeId, index) => (
          <ThemeGridCard
            key={themeId}
            themeId={themeId}
            handleBase={cardHandles[index]}
            previewImageUrl={themePreviewImages[themeId]}
            builtIn={themeBuiltIn[themeId] === true}
            themeNames={themeNames}
            settings={settings}
            busyTheme={busyTheme}
            activate={activate}
            duplicatingTheme={duplicatingTheme}
            duplicate={duplicate}
            onRequestDelete={onRequestDelete}
            t={t}
          />
        ))}
      </div>
      {/* One dialog for the whole grid ("Delete Plannie copy? It moves to Trash."), and the toast that
          says why a refused Delete did nothing — `RowMenu` has no disabled item to explain it on. */}
      <ConfirmDialog {...deletion.dialog} agentHandle="themes-delete-theme" />
      {deletion.blockedNotice ? (
        <Toast message={deletion.blockedNotice} role="status" ttlMs={5000} onDismiss={deletion.dismissBlockedNotice} />
      ) : null}
    </>
  );
}

/** The header's right side: "View site ↗" alone in the top-right corner, then one left-aligned button
 *  row under the description — Rescan (black), Turn the theme off (white), Publish themes (orange)
 *  (owner, 2026-10-11). The server
 *  discovers themes once at boot, so anything that reaches the themes folder afterwards —
 *  a copy of an original, a `git pull`, the `npm run theme` CLI — is invisible
 *  here until someone asks it to look again. In-app actions will rescan on their own; this is the
 *  control for every change the app never saw happen. Extracted to a top-level component
 *  (complexity-ceiling pass) so its disabled/label ternaries score independently of `Themes`'s own
 *  complexity. */
function ThemesToolbar({
  settings,
  rescanning,
  rescan,
  busyTheme,
  activate,
  t,
}: {
  settings: PresentationSettings;
  rescanning: boolean;
  rescan: ThemesController["rescan"];
  busyTheme: ThemesController["busyTheme"];
  activate: ThemesController["activate"];
  t: Translate;
}) {
  return (
    <div className="themes-header-side">
      <a
        href={siteUrl({ path: "/" })}
        target="_blank"
        rel="noreferrer"
        {...agentHandle({ handle: "themes-view-site" }, { role: "link", label: "Open the public site in a new tab" })}
      >
        {t("View site ↗")}
      </a>
      <div className="page-actions">
        <button
          type="button"
          className="btn-explore"
          disabled={rescanning || rescan === undefined}
          onClick={() => void rescan?.()}
          {...agentHandle({ handle: "themes-rescan" }, { role: "button", label: "Rescan the themes folder for changes" })}
        >
          {rescanning ? t("Rescanning…") : t("Rescan themes")}
        </button>
        {/* Hidden once the theme is already off — a control whose only effect is to re-send the
            state you are already in reads as broken when nothing changes. Getting back is the
            Activate switch on any card, which is always present (the active card's switch is a second
            way off). A toolbar control rather than a card in the grid: the grid is split across tier
            tabs, so a card would be visible in only one of them and invisible in the rest. */}
        {isThemeDisabled(settings) ? null : (
          <button
            type="button"
            className="btn-secondary"
            disabled={busyTheme !== null}
            onClick={() => void activate({ themeId: NO_THEME_ID })}
            {...agentHandle({ handle: "themes-disable" }, {
              role: "button",
              label: "Turn the theme off and render the site unstyled",
            })}
          >
            {busyTheme === NO_THEME_ID ? t("Turning off…") : t("Turn the theme off")}
          </button>
        )}
        <PublishSectionButton section="themes" className="btn-primary" />
      </div>
    </div>
  );
}

/**
 * The theme that was active when this screen's settings first arrived. Cards keep that order for the
 * visit: moving a newly activated card to the front would slide another theme's switch under the
 * pointer, and the second click of a double-click would activate that theme too (owner, 2026-11-03).
 * @returns The first active theme id, or `undefined` before settings load. @complexity O(1).
 */
function useFirstActiveTheme({ settings }: { settings: PresentationSettings | null | undefined }, _optional = {}): string | undefined {
  const [first, setFirst] = useState(settings?.activeThemeId);
  if (first === undefined && settings) setFirst(settings.activeThemeId);
  return first;
}

// `tabId` deliberately has no destructured default (unlike `useThemesHook`/`basePath` below) — this
// package's ESLint `complexity` rule counts each default-parameter assignment as a branch, and this
// screen was already at its ceiling. `resolveThemesActiveTabId` already treats an omitted prop
// (`undefined`) the same as an explicit `null` (its `tabId && ...` check is falsy either way), so a
// third default here would cost a complexity point for zero behavioral benefit.
export function Themes({ useThemesHook = useWiredThemes, tabId, basePath = "/themes", useFirstActiveThemeHook = useFirstActiveTheme, useHeldBackThemesHook = useWiredHeldBackThemes }: ThemesProps) {
  const {
    settings,
    themes,
    themeTiers,
    themeNames,
    themePreviewImages,
    error,
    busyTheme,
    activate,
    rescanning,
    rescanNotice,
    rescanHasDuplicates,
    rescan,
    dismissRescanNotice,
    duplicatingTheme,
    duplicate,
    duplicateNotice,
    dismissDuplicateNotice,
    themeBuiltIn,
    trash,
    trashNotice,
    dismissTrashNotice,
    t,
  } = withThemeDefaults(useThemesHook());
  const firstActiveThemeId = useFirstActiveThemeHook({ settings: settings });
  // Called before the early return below: hooks cannot be skipped by it.
  // A restore asks the Themes controller to rescan so the restored theme's card appears.
  const heldBack = useHeldBackThemesHook({ t, onRestored: () => void rescan?.() });

  // Combines the original two guards (`error && !settings` / `!settings`) into one `if` so
  // TypeScript still narrows `settings` to non-null for everything below, while keeping only one
  // decision point in `Themes`'s own scope instead of two (complexity-ceiling pass) — equivalent
  // behavior: when `settings` hasn't loaded, an in-flight error takes priority over the loading copy.
  if (!settings) {
    return error ? <div className="notice error">{error}</div> : <div className="notice">{t("Loading themes…")}</div>;
  }

  const grouped = groupThemesByTabGroup({ themes, themeTiers });
  // The tab and card order both follow the theme the screen opened with, so activating or turning a
  // theme off never swaps or reshuffles the cards under the pointer.
  const openedWithThemeId = firstActiveThemeId ?? settings.activeThemeId;
  // Derived straight from the `?tab=` prop (ADR-063) — no local `useState` override anymore.
  // `resolveThemesActiveTabId` folds in the same "fall back to the active theme's own tab group"
  // default `manualTab ?? defaultThemeTabGroup(...)` used before this prop existed, and
  // additionally guards against an unrecognized/stale query value (see that function's own doc).
  const activeTab = resolveThemesActiveTabId({ tabId: tabId, settings: { ...settings, activeThemeId: openedWithThemeId }, themeTiers: themeTiers, themes });
  // `?? []` is a guard, not a live branch: `resolveThemesActiveTabId` only returns a real
  // `ThemeTabGroup` now that the theme Marketplace tab is gone (2026-10-04).
  // The theme active when the screen opened first, then A-Z by display name (`sortThemesForDisplay`).
  const visibleThemes = sortThemesForDisplay({
    // `groupThemesByTabGroup` seeds every tab group (empty when it has no themes) and `activeTab` is
    // always a resolved, valid group, so this lookup always hits.
    themeIds: grouped[activeTab as ThemeTabGroup],
    activeThemeId: openedWithThemeId,
    themeNames,
  });

  return (
    // `themes-page` scopes the greyed "Soon" tab labels (`styles.css`) to this screen's tab strip.
    <div className="page themes-page">
      <div className="page-header">
        <div className="page-header-text">
          <p className="page-kicker">{t("Studio")}</p>
          <h1 className="page-title">{t("Themes")}</h1>
          <p className="page-description">
            {t("The active theme controls what visitors see across the entire public site.")}
          </p>
        </div>
        <ThemesToolbar
          settings={settings}
          rescanning={rescanning}
          rescan={rescan}
          busyTheme={busyTheme}
          activate={activate}
          t={t}
        />
      </div>
      <RescanToast rescanNotice={rescanNotice} rescanHasDuplicates={rescanHasDuplicates} onDismiss={dismissRescanNotice} />
      <SuccessToast notice={duplicateNotice} onDismiss={dismissDuplicateNotice} />
      <SuccessToast notice={trashNotice} onDismiss={dismissTrashNotice} />
      {/* Stranded active theme (2026-08-10) — `settings.activeThemeId` names a theme the server no
          longer resolves, so no card below can ever show its switch on and nothing else said why —
          see `ThemesBanners`'s own doc. */}
      <ThemesBanners error={error} settings={settings} themes={themes} t={t} />
      <HeldBackChosenThemeNotice chosenThemeHeldBack={heldBack.chosenThemeHeldBack} themeNames={themeNames} t={t} />
      <TabBar
        ariaLabel={t("Themes")}
        tabs={buildThemeTabs(t, grouped)}
        activeId={activeTab}
        containerHandle="themes-tab-bar"
        onChange={(id) => {
          // Real `navigate()`, not local state (ADR-063) — same idiom Deployment/Database's tab
          // strips use: `replace: true` so switching tabs updates the deep link without growing
          // back-button history one entry per click.
          navigate({ routePath: `${basePath}?tab=${id}` }, { replace: true });
        }}
      />
      <ThemeGrid themePreviewImages={themePreviewImages} themeBuiltIn={themeBuiltIn} visibleThemes={visibleThemes} themeNames={themeNames} settings={settings} busyTheme={busyTheme} activate={activate} duplicatingTheme={duplicatingTheme} duplicate={duplicate} trash={trash} t={t} />
      <HeldBackThemes controller={heldBack} t={t} />
    </div>
  );
}
