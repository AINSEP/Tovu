import { themeRequestError } from "../theme-request-error";
import { useFetchQuery, useFetchMutation, useCachedLoader, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { PresentationSettings, ThemeTier } from "@/features/themes/api/themes-api.types";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { useSerialWrites, useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { THEMES_RESOURCE, themeCopyName, themeNamesById } from "../rules";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { t as translateThemes } from "../themes-i18n";
import { themeActivationFailure } from "../theme-activation-failure";
import { defaultThemesPort } from "./themes-dependencies.hooks";
import type { ThemesPort } from "./themes-port.hooks";
import { subscribeThemePreviewRefresh } from "../theme-preview-refresh";
import { tPlugins } from "@/lib/i18n-common";
import { translateThemeBundle } from "../theme-bundle-i18n";
import { defaultThemeBundlePort } from "./theme-bundle-dependencies.hooks";
import { useThemeBundle, type ThemeBundleController } from "./use-theme-bundle.hooks";

import { interpolate, type Translate } from '@jini-ai/core/text';
/**
 * @file Everything the Themes screen does, so `Themes.tsx` is only markup.
 *
 * Extracted verbatim — same state, same effect, same error strings. Naming follows
 * `hooks/use-settings-slice.hooks.ts`: `use-<thing>.hooks.ts`. Feature-local because nothing
 * outside `features/themes` needs it.
 *
 * `deps.port` is injected (see `themes-port.hooks.ts`) rather than reaching for `lib/api`'s `api`
 * directly.
 *
 * `deps.t` (standing i18n rule, 2026-08-11 — a component with a hook gets a BOUND `t` from that
 * hook, not its own `useAdminLocale()`/dictionary import, same shape `use-pages.hooks.ts`
 * established): injected so `Themes.tsx` sources its UI copy from this hook instead of building
 * its own `(key) => translateThemes(locale, key)` closure. Fallback errors and rescan copy use
 * that same translator; locale resolution stays inside {@link useWiredThemes}.
 */

interface ThemesDependencies {
  port: ThemesPort;
  t: Translate;
}

/** One `getPresentation()` answer, as the server returns it. */
type Presentation = Awaited<ReturnType<ThemesPort["getPresentation"]>>;

export interface ThemesController {
  /** `null` until the initial load settles — the caller renders a loading state. */
  settings: PresentationSettings | null;
  themes: string[];
  /**
   * Themes screen tab grouping (2026-08-10) — theme id -> ADR-020 capability tier, sourced from
   * `getPresentation()`'s `availableThemes`. Optional (defaults to `{}` at the call site) so a
   * pre-existing test double that only supplies `themes` still type-checks; a theme id absent from
   * this map is treated the same way `theme.ts`'s own `loadTheme` treats an absent `tier` in
   * `theme.json` — falls back to `"declarative"`.
   */
  themeTiers?: Record<string, ThemeTier>;
  /** Theme id -> `theme.json` display name, from the same `availableThemes` list. Optional for the
   *  same reason `themeTiers` is; an id absent here shows as itself (`themeDisplayName`). */
  themeNames?: Record<string, string>;
  /** Theme id -> the server-advertised preview URL (D-22): a string names a file that exists, `null`
   *  means none, `undefined` (an older server) keeps the card's jpg→png probing fallback. */
  themePreviewImages?: Record<string, string | null | undefined>;
  error: string | null;
  /** The theme id currently being activated, or `null` when no activation is in flight. */
  busyTheme: string | null;
  activate: (required: { themeId: string }) => Promise<void>;
  /**
   * True while a rescan round trip is in flight.
   *
   * This and the two fields below are optional for the same reason `themeTiers` is: a test double
   * written against the earlier controller shape supplies neither, and should keep type-checking
   * rather than being rewritten to satisfy a field its test does not exercise.
   */
  rescanning?: boolean;
  /**
   * Outcome of the last rescan, or `null` if none has run this session.
   *
   * Held as a message rather than a boolean because "nothing changed" and "didn't run" look identical
   * to someone who just pressed the button, and that ambiguity is the entire reason the control
   * exists — a rescan that finds nothing has to say so out loud.
   */
  rescanNotice?: string | null;
  /** Duplicate-id severity comes from the response, never from translated copy or theme names. */
  rescanHasDuplicates?: boolean;
  rescan?: () => Promise<void>;
  /** Clears `rescanNotice`. The toast auto-dismisses on a timer and calls this when it does. */
  dismissRescanNotice?: () => void;
  /** The theme id currently being duplicated, or `null`. Optional for the same reason `rescanning` is. */
  duplicatingTheme?: string | null;
  /**
   * Copy a theme into a new one named "<name> copy" — no name prompt, by design: the copy is cheap,
   * appears as its own card at once, and can be renamed in Explore (`theme.json`), so asking first
   * would only add a step. The server picks a free id.
   */
  duplicate?: (required: { themeId: string }) => Promise<void>;
  /** "Duplicated as …" after a successful copy, or `null`. Its own field, not `rescanNotice`:
   *  `RescanToast` styles a rescan notice reporting duplicate ids as an error. */
  duplicateNotice?: string | null;
  dismissDuplicateNotice?: () => void;
  /** Theme id -> ships with the package (`builtIn` from `getPresentation`); the card menu won't
   *  offer to delete those. Optional for the same reason `themeTiers` is; absent means `false`. */
  themeBuiltIn?: Record<string, boolean>;
  /** The theme id currently moving to the Trash, or `null`. */
  trashingTheme?: string | null;
  /** Move a theme to the Trash (owner 2026-10-10: "Delete = Trash"), then reload the list. The
   *  confirmation is the caller's (`useThemeDeleteRequest`); this is the round trip only. */
  trash?: (required: { themeId: string }) => Promise<void>;
  /** "Moved … to Trash" after a successful delete, or `null`. */
  trashNotice?: string | null;
  dismissTrashNotice?: () => void;
  /** The review a theme that needs plugins opens before it is switched on. Optional for the same
   *  reason `rescanning` is; without it `activate` is the ordinary switch. */
  bundle?: ThemeBundleController;
  /** Bound translator — `Themes.tsx`'s only source of UI copy; see this file's own header. */
  t: Translate;
}

type ThemesLoader = ReturnType<typeof useCachedLoader<Presentation>>;
/** What the write hooks below share: the port, the translator, the invalidating write lane and the error setter. */
type ThemeWriteContext = { port: ThemesDependencies["port"]; t: Translate; write: { mutate: (required: { input: () => Promise<unknown> }) => Promise<unknown> }; loader: ThemesLoader; setError: (error: string | null) => void };

/** The presentation query's key; also what a failed activation re-reads (see `useThemeActivation`). */
const PRESENTATION_KEY = ["themes", "presentation"] as const;

/** The presentation query, its loader, and the refresh subscriptions that keep the grid current. */
function useThemesPresentation({ port, t }: { port: ThemesDependencies["port"]; t: Translate }) {
  const key = useMemo(() => PRESENTATION_KEY, []);
  const fetchPresentation = useCallback(async () => {
    try { return await port.getPresentation(); }
    catch (error) {
      if (error instanceof Error) throw error;
      throw new Error(themeRequestError({ error, key: "failed to load themes", t }), { cause: error });
    }
  }, [port, t]);
  const query = useFetchQuery({ key, fetch: fetchPresentation }, { staleTime: 0 });
  const loader = useCachedLoader({ key, fetch: fetchPresentation }, { staleTime: 0 });
  const invalidate = useInvalidate();
  // The server rescans before publishing this existing SSE event. Share the normal query reload
  // so externally added/removed themes reach the grid without invoking the manual Rescan mutation.
  useEffect(() => subscribeThemePreviewRefresh({ listener: () => invalidate({ key }) }), [invalidate, key]);
  // A chat run's theme_set_active changes the active theme without touching theme files, so the
  // file feed above never fires for it; the finished run's content refresh does (owner 11-02).
  const reload = useCallback(() => invalidate({ key }), [invalidate, key]);
  useContentRefreshSubscription({ resource: THEMES_RESOURCE, onRefresh: reload });
  return { query, loader, invalidate, view: presentationView({ data: query.data }) };
}

function useThemeRescan({ port, t, write, loader, setError }: ThemeWriteContext) {
  const [rescanning, setRescanning] = useState(false);
  const [rescanNotice, setRescanNotice] = useState<string | null>(null);
  const [rescanHasDuplicates, setRescanHasDuplicates] = useState(false);

  /**
   * Ask the server to re-read the themes directory, then reload this screen's data from it.
   *
   * Two round trips on purpose: the rescan route reports what changed (which is what the notice is
   * built from) but the screen also needs tiers and settings, which only `getPresentation` returns.
   * Re-fetching rather than patching state from the rescan response keeps one source of truth for
   * what this screen shows.
   */
  async function rescan() {
    setRescanning(true);
    setError(null);
    setRescanNotice(null);
    setRescanHasDuplicates(false);
    try {
      const r = await write.mutate({ input: () => port.rescanThemes() }) as Awaited<ReturnType<typeof port.rescanThemes>>;
      loader.replace({ value: await loader.load() });
      setRescanNotice(describeRescan(r, { t }));
      setRescanHasDuplicates(r.duplicateIds.length > 0);
    } catch (e) {
      setError(themeRequestError({ error: e, key: "failed to rescan themes", t: t }));
    } finally {
      setRescanning(false);
    }
  }

  return { rescanning, rescanNotice, rescanHasDuplicates, rescan, dismissRescanNotice: () => setRescanNotice(null) };
}

function useThemeDuplicate({ port, t, write, loader, setError, themeNames }: ThemeWriteContext & { themeNames: Record<string, string> }) {
  const duplicatingRef = useRef(false);
  const [duplicatingTheme, setDuplicatingTheme] = useState<string | null>(null);
  const [duplicateNotice, setDuplicateNotice] = useState<string | null>(null);

  /**
   * Duplicate `themeId` server-side, then reload the screen's data so the copy's card appears. The
   * server already rescanned; re-fetching (rather than splicing the response into state) keeps
   * `getPresentation` the one source of truth, same as {@link rescan}.
   */
  async function duplicate({ themeId }: { themeId: string }, _options = {}) {
    if (duplicatingRef.current) return;
    duplicatingRef.current = true;
    setDuplicatingTheme(themeId);
    setError(null);
    setDuplicateNotice(null);
    try {
      const sourceName = themeNames[themeId] ?? themeId;
      const r = await write.mutate({ input: () => port.duplicateTheme({ themeId: themeId, newName: themeCopyName({ name: sourceName, takenNames: Object.values(themeNames), t }) }) }) as Awaited<ReturnType<typeof port.duplicateTheme>>;
      loader.replace({ value: await loader.load() });
      setDuplicateNotice(interpolate({ template: t("Duplicated as \"{name}\""), vars: { name: r.theme.name } }));
    } catch (e) {
      setError(themeRequestError({ error: e, key: "failed to duplicate theme", t: t }));
    } finally {
      duplicatingRef.current = false;
      setDuplicatingTheme(null);
    }
  }

  return { duplicatingTheme, duplicate, duplicateNotice, dismissDuplicateNotice: () => setDuplicateNotice(null) };
}

function useThemeTrash({ port, t, write, loader, setError, themeNames }: ThemeWriteContext & { themeNames: Record<string, string> }) {
  const [trashingTheme, setTrashingTheme] = useState<string | null>(null);
  const [trashNotice, setTrashNotice] = useState<string | null>(null);

  /**
   * Move `themeId` to the Trash through the generic Trash route, then reload the list so its card
   * goes away. `write` invalidates `["themes"]`, so other screens reading the theme list refresh too.
   * A refusal (the active theme, already in the Trash) lands in the error banner.
   */
  async function trash({ themeId }: { themeId: string }, _options = {}) {
    setTrashingTheme(themeId);
    setError(null);
    setTrashNotice(null);
    try {
      const name = themeNames[themeId] ?? themeId;
      await write.mutate({ input: () => port.trashTheme({ themeId }) });
      loader.replace({ value: await loader.load() });
      setTrashNotice(interpolate({ template: t("Moved \"{name}\" to Trash"), vars: { name } }));
    } catch (e) {
      setError(themeRequestError({ error: e, key: "failed to delete theme", t: t }));
    } finally {
      setTrashingTheme(null);
    }
  }

  return { trashingTheme, trash, trashNotice, dismissTrashNotice: () => setTrashNotice(null) };
}

/** Switching the active theme: serialized writes, with stale settlements dropped. */
function useThemeActivation({ port, t, loader, invalidate, setError }: Pick<ThemeWriteContext, "port" | "t" | "loader" | "setError"> & { invalidate: ReturnType<typeof useInvalidate> }) {
  const activation = useFetchMutation({ run: ({ input }: { input: string }) => port.setActiveTheme({ activeThemeId: input }) });
  const [busyTheme, setBusyTheme] = useState<string | null>(null);

  // Monotonic per-call ids (extracted into `useSettlementGeneration` 2026-09-06, same shape as
  // `use-sites.hooks.ts`'s own `activateSettlement`): `activate` takes a theme id and races an
  // independent request per call, and network completion order does not have to match click order.
  // A stale settlement (checked before every state write below, not just the success path, since an
  // out-of-order FAILURE would otherwise resurrect a stale error over a newer call's real outcome) is
  // dropped instead of overwriting whatever the latest call already produced.
  const activateSettlement = useSettlementGeneration();

  // Serializes `activate` calls onto one lane (2026-09-20, same shape `use-sites.hooks.ts`'s
  // `activate` adopted first): the server persists whichever activation it processes LAST, so two
  // activations in flight at once could leave the server on an earlier choice than the one this
  // screen reports.
  const activateWrites = useSerialWrites();

  function activate({ themeId }: { themeId: string }, _options = {}) {
    // Minted BEFORE `run`, synchronously, so a second same-tick click observes this claim before
    // its own task ever starts — see `useSerialWrites`' own doc for why minting inside the queued
    // task would make every queued call read as "current".
    const generation = activateSettlement.next();
    setBusyTheme(themeId);
    setError(null);
    return activateWrites.run({ task: async () => {
      try {
        const r = await activation.mutate({ input: themeId });
        // Superseded by a newer activate call started after this one — that later call owns
        // `settings`/`busyTheme` now, and applying this stale result would let whichever request
        // happens to settle LAST win regardless of which theme was actually clicked last.
        if (!activateSettlement.isCurrent({ generation })) return;
        const current = loader.peek();
        if (current) loader.replace({ value: { ...current, settings: r.settings } });
        // Only the latest activation refreshes dependents; an earlier accepted write
        // would otherwise paint its theme through getPresentation while the last is queued.
        invalidate({ key: ["themes"] });
      } catch (e) {
        if (!activateSettlement.isCurrent({ generation })) return;
        setError(themeActivationFailure({ error: e, fallbackKey: "failed to switch theme", t }));
        // A failed write is not proof nothing was stored: the reply can be lost after the server
        // commits. Re-read the presentation instead of trusting the pre-click copy, so the Activate
        // switch can never keep showing a theme the server refused OR hide one it actually saved.
        invalidate({ key: PRESENTATION_KEY });
      } finally {
        if (!activateSettlement.isCurrent({ generation })) return;
        setBusyTheme(null);
      }
    } });
  }

  return { busyTheme, activate };
}

/**
 * @complexity Time/space: O(1) per call — one settings round trip on mount, one per `activate`.
 */
export function useThemes({ port, t }: ThemesDependencies): ThemesController {
  const { query, loader, invalidate, view } = useThemesPresentation({ port, t });
  const { settings, themes, themeTiers, themeNames, themePreviewImages, themeBuiltIn } = view;
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? query.error?.message ?? null;
  const write = useFetchMutation({ run: ({ input }: { input: () => Promise<unknown> }) => input() }, { invalidates: [["themes"]] });
  const context: ThemeWriteContext = { port, t, write, loader, setError };
  const activation = useThemeActivation({ port, t, loader, invalidate, setError });
  const rescan = useThemeRescan(context);
  const duplicate = useThemeDuplicate({ ...context, themeNames });
  const trash = useThemeTrash({ ...context, themeNames });

  return {
    settings,
    themes,
    themeTiers,
    themeNames,
    themePreviewImages,
    error,
    ...activation,
    ...rescan,
    ...duplicate,
    themeBuiltIn,
    ...trash,
    t,
  };
}

/**
 * Every screen field derived from one `getPresentation()` answer, or its empty form while that
 * answer is still pending (or failed): `settings` stays `null` so the caller renders a loading state.
 *
 * @complexity Time/space: O(n) in the available theme count.
 */
function presentationView({ data }: { data: Presentation | undefined }, _options = {}) {
  const available = data?.availableThemes ?? [];
  return {
    settings: data?.settings ?? null,
    themes: data?.availableThemeIds ?? [],
    themeTiers: Object.fromEntries(available.map(theme => [theme.id, theme.tier])),
    themeNames: themeNamesById({ themes: available }),
    themePreviewImages: Object.fromEntries(available.map(theme => [theme.id, theme.previewImageUrl])),
    themeBuiltIn: Object.fromEntries(available.map(theme => [theme.id, theme.builtIn === true])),
  };
}

/**
 * Binds the real `/api/.../presentation` client and a `themes-i18n.ts`-bound
 * translator — see `themes-dependencies.hooks.ts`.
 *
 * The zero-argument half of the `useX(dependencies)` / `useWiredX()` pair, so `Themes.tsx` composes
 * this and a test composes {@link useThemes} with `createFakeThemesPort`.
 */
export function useWiredThemes(): ThemesController {
  const locale = useAdminLocale();
  const t = (key: string): string => translateThemes({ locale: locale, key: key });
  const controller = useThemes({ port: defaultThemesPort, t });
  const invalidate = useInvalidate();
  const [checkError, setCheckError] = useState<string | null>(null);
  const bundle = useThemeBundle({
    port: defaultThemeBundlePort,
    t: (key) => translateThemeBundle({ locale, key }),
    tPlugins: (key) => tPlugins({ locale, key }),
    activate: controller.activate,
    onActivated: () => invalidate({ key: ["themes"] }),
    onCheckFailed: ({ message }) => setCheckError(message),
  });
  // Every Activate goes through the plugin check; the grid's own busy state covers it.
  return { ...controller, error: controller.error ?? checkError, busyTheme: bundle.busyTheme ?? controller.busyTheme, activate: bundle.requestActivate, bundle };
}

/**
 * Turn a rescan result into one sentence.
 *
 * Duplicates lead when present: two themes claiming one id means the site renders whichever sorts
 * first with no error anywhere, so it outranks the added/removed counts an operator was actually
 * looking at. "No changes" is stated explicitly rather than left blank — silence after pressing a
 * button reads as a broken button. Interpolate ids after translation to preserve user data verbatim.
 * @complexity Time/space: O(n) in the combined lengths of the reported theme ids and output.
 */
function describeRescan(result: {
  added: string[];
  removed: string[];
  total: number;
  duplicateIds: string[];
}, { t }: { t: Translate }): string {
  const parts: string[] = [];
  if (result.added.length > 0) parts.push(interpolate({ template: t("added {themes}"), vars: { themes: result.added.join(", ") } }));
  if (result.removed.length > 0) parts.push(interpolate({ template: t("removed {themes}"), vars: { themes: result.removed.join(", ") } }));
  const summary = parts.length > 0 ? parts.join(" · ") : interpolate({ template: t("no changes — {total} themes"), vars: { total: result.total } });
  return result.duplicateIds.length > 0
    ? interpolate({ template: t("{summary}. Duplicate theme ids: {ids} — only one of each will ever load."), vars: { summary, ids: result.duplicateIds.join(", ") } })
    : summary;
}
