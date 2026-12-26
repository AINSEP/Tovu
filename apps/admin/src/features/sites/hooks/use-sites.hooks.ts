import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { useLocalSites, type LocalSitesController } from "@jini-ai/admin/screens/sites/use-local-sites.hooks";
import { useSiteConfirm, type SiteConfirmController } from "@jini-ai/admin/screens/sites/use-site-confirm.hooks";
import { useCallback, useRef, useState } from "react";

import type { AdminSiteListEntry, AdminSitesSnapshot } from "@jini-ai/core/contracts/site/admin-sites";
import { describeApiError } from "@/lib/admin-http/request";
import { useFetchMutation } from "@jini-ai/ui/fetch-query";
import type { QueryStatus } from "@jini-ai/core/fetch";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { useSitesSnapshot } from "@jini-ai/admin/screens/sites/use-sites-snapshot.hooks";
import { useSerialWrites, useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { t as defaultT } from "../sites-i18n";
import { KEYS, createdTokensNoteKey, readSnapshot, siteNameErrorKey, siteWriteErrorKey, type ActivationOutlook } from "../rules";
import { LOCAL_SITE_CONFIRM_PRESENTATION, SITES_LISTING, defaultSitesPort, localSitesDeps, type LOCAL_SITE_CONFIRM_KEYS } from "./sites-dependencies.hooks";
import type { SitesPort } from "@jini-ai/admin/screens/sites/sites-port.hooks";
import { useCreateSitePluginTokens, type CreateSitePluginTokensController } from "./use-create-site-plugin-tokens.hooks";
import { resolveCreatedAdminLogin, resolveShownStarterPassword } from "../Sites.hooks";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file Everything the Sites screen does, so `Sites.tsx` is only markup.
 *
 * One list read plus two writes, in the `useX(port, t)` / `useWiredX()` shape
 * `Jini redirects/react/hooks/use-redirects.hooks.ts` establishes. `port` is injected (`@jini-ai/admin/screens/sites/sites-port.hooks`) so a test
 * describes outcomes against `createFakeSitesPort` rather than stubbing global `fetch`.
 *
 * ## The one behavior worth stating up front: Activate does not switch anything
 *
 * `activate` persists a choice and returns. The live process keeps serving whatever it booted
 * with — `siteDir()` resolved once, at boot, and `content.db`/uploads/themes all bind off that.
 * So this hook deliberately does NOT optimistically move the "serving" marker: it invalidates the
 * list, the server re-derives `currentSite` from its own live binding, and the row the operator
 * just activated comes back as `pending-restart`, not `serving`. The view reads that refreshed list.
 *
 * The daemon rides the same restart. `daemon-supervisor.ts` threads `TOVU_SITE_DIR` from the
 * parent's own resolved `siteDir()` into every daemon spawn, so until that restart BOTH the API
 * server and the daemon it supervises are still on the old site — there is no window where the two
 * disagree, and the copy this hook's view renders says exactly that rather than implying a
 * half-applied switch.
 *
 * `t` follows the standing i18n rule: the component gets a BOUND `t` from this hook, never its own
 * `useAdminLocale()`/dictionary import (see `use-recovery.hooks.ts`'s header for the original
 * statement). No raw `locale` is threaded alongside — nothing in this feature's `rules.ts` or
 * `sites-i18n.ts` takes a `(locale, ...)` argument.
 *
 * `useContentRefreshSubscription`: `sites/` is filesystem state a terminal `tovu init` (or an
 * assistant run that shells out) can change with this screen open, which is exactly the staleness
 * that bus exists for. The create form is a one-shot submit, not a live diff baseline, so a
 * background invalidate here carries none of the lost-update risk `use-comment-settings.hooks.ts`
 * documents.
 */
export interface SitesController {
  localSites?: LocalSitesController;
  /** The modal that answers {@link SitesController.localSites}' Trash/Delete/Switch confirmations. */
  siteConfirm?: SiteConfirmController<keyof typeof LOCAL_SITE_CONFIRM_KEYS>;
  /** `undefined` until the first successful load — the view renders its loading state. */
  snapshot: AdminSitesSnapshot | undefined;
  /** {@link SitesController.snapshot}'s rows in render order (serving first, then by name), or an
   *  empty array before the first load — see `sitesInDisplayOrder`. */
  sites: AdminSiteListEntry[];
  /** Mirrors `useFetchQuery`'s own status, for the caller's first-load guard. */
  listStatus: QueryStatus;
  /** Raw list-read failure, for the full-screen guard (`listStatus === "error" && !snapshot`). */
  listError: Error | null;
  /** The most recent write failure, already translated — `null` when there is none. */
  writeError: string | null;
  /** The deployment capability flag. `false` means Create and Activate would both be refused, so
   *  the view disables them and says why rather than offering a button that 403s. */
  switchingEnabled: boolean;
  /** Whether a previous Activate is still waiting on a restart, and whether it will be honored. */
  outlook: ActivationOutlook;

  createName: string;
  adminPassword: string;
  setAdminPassword: (value: string) => void;
  /** The starter password to show beside the blank password field — see {@link resolveShownStarterPassword}. */
  shownStarterPassword: string | null;
  createdAdminLogin: string | null;
  /** Also clears {@link SitesController.createdName} — a still-showing "Created." banner must not
   *  survive the operator changing what's in the field (finding 25, 2026-09-05 admin-tooling audit). */
  setCreateName: (value: string) => void;
  /** Client-side name check, already translated — `null` while the field is acceptable. */
  createNameError: string | null;
  /** Submits the create form. A no-op while the name is invalid or a write is already in flight. */
  createSite: () => void;
  creating: boolean;
  /** The site name the last successful Create made — drives the success line. Cleared at the start
   *  of the next Create attempt, and also the moment the operator edits {@link
   *  SitesController.createName} again (via {@link SitesController.setCreateName}), so the banner
   *  can never sit next to an unrelated name. */
  createdName: string | null;
  /** The optional access-token fields on the create form — see `use-create-site-plugin-tokens.hooks.ts`. */
  pluginTokens: CreateSitePluginTokensController;
  /** What happened to tokens given with the last successful create: the services' display names and
   *  the translated line to show after them, or `null` when none were given. Cleared with
   *  {@link SitesController.createdName}. */
  createdTokens: { names: string[]; note: string } | null;

  /** Persists `name` as the next boot's site. Never switches anything — see this file's header. */
  activate: (name: string) => void;
  /** The row currently mid-activate, so exactly one button shows a pending label. */
  activatingName: string | null;
  /** Bound translator — see this file's header. */
  t: Translate;
}

type SitesWrites = { createMutation: ReturnType<typeof useCreateSiteMutation>; activateMutation: ReturnType<typeof useActivateSiteMutation> };

/** The two site writes; each refreshes the list on success. */
function useCreateSiteMutation({ port }: { port: SitesPort }, _optional = {}) {
  return useFetchMutation({
    run: ({ input }: { input: { name: string; adminPassword?: string; agentPluginTokens?: Record<string, string> } }) => port.createSite(input),
  }, {
    invalidates: [KEYS.list],
  });
}
function useActivateSiteMutation({ port }: { port: SitesPort }) {
  return useFetchMutation({
    run: ({ input: name }: { input: string }) => port.activateSite({ name }),
  }, {
    invalidates: [KEYS.list],
  });
}

/** What the create form last produced, shown as banners until the next edit clears them. */
function useCreatedBanners(_required = {}, _optional = {}) {
  const [createdAdminLogin, setCreatedAdminLogin] = useState<string | null>(null);
  const [createdName, setCreatedName] = useState<string | null>(null);
  const [createdTokens, setCreatedTokens] = useState<{ names: string[]; note: string } | null>(null);
  const clearCreated = useCallback(() => {
    setCreatedName(null);
    setCreatedTokens(null);
    setCreatedAdminLogin(null);
  }, []);
  return { createdAdminLogin, setCreatedAdminLogin, createdName, setCreatedName, createdTokens, setCreatedTokens, clearCreated };
}

function useSiteCreateFields({ port, offerPluginTokens }: { port: SitesPort; offerPluginTokens: boolean }, _optional = {}) {
  const banners = useCreatedBanners();
  const { clearCreated } = banners;
  const [createName, setCreateNameRaw] = useState("");
  const [adminPassword, setAdminPasswordRaw] = useState("");
  const pluginTokens = useCreateSitePluginTokens({ port }, { enabled: offerPluginTokens });

  // The view's own `setCreateName` — every edit to the field also clears a still-showing "Created."
  // banner, so it can never sit next to a name the operator has since changed their mind about
  // (finding 25, 2026-09-05 admin-tooling audit). Kept separate from `setCreateNameRaw`, which
  // `createSite`'s own success handler below uses directly: that reset must NOT clear `createdName`
  // — it runs right after `setCreatedName(result.site.name)` sets the very name the banner reports.
  const setCreateName = useCallback((value: string) => {
    setCreateNameRaw(value);
    clearCreated();
  }, [clearCreated]);

  const setAdminPassword = useCallback((value: string) => {
    setAdminPasswordRaw(value);
    clearCreated();
  }, [clearCreated]);

  return { ...banners, createName, setCreateName, setCreateNameRaw, adminPassword, setAdminPassword, setAdminPasswordRaw, pluginTokens };
}

// Check-then-set in-flight guard for Create — same shape and same reason
// `use-static-publish.hooks.ts`'s `publishingRef` documents: this is a plain `useRef`, not
// `createMutation.status`, because the read-then-write has to be synchronous to be safe against a
// second click landing in the SAME tick, before React has re-rendered with `creating` reflecting
// the first click yet. Cleared in `finally` so a later attempt (after this one settles, success or
// failure) is never refused.
function useSiteCreateSubmission(
  { state, t, snapshot, writes }: { state: ReturnType<typeof useSiteCreateFields>; t: Translate; snapshot: AdminSitesSnapshot | undefined; writes: SitesWrites }, _optional = {},
) {
  const { createMutation, activateMutation } = writes;
  const { createName, adminPassword, pluginTokens, clearCreated, setCreatedName, setCreatedAdminLogin, setCreatedTokens, setAdminPasswordRaw, setCreateNameRaw } = state;
  const creatingRef = useRef(false);

  return useCallback(() => {
    const name = createName.trim();
    if (siteNameErrorKey({ raw: name }) !== null) return;
    if (creatingRef.current) return;
    creatingRef.current = true;
    // Clears a stale Activate failure so it cannot mask THIS write's own outcome below — mirrors
    // `Jini redirects/SOURCE-RATIONALE.md`'s `clearOtherWriteErrors`; `mutate` already clears `createMutation`'s
    // own prior error, so only the sibling mutation needs the explicit reset. Only a settled failure is
    // reset: resetting an in-flight write detaches it, and its failure would then never be shown.
    if (activateMutation.error) activateMutation.reset();
    clearCreated();
    const agentPluginTokens = pluginTokens.tokensForCreate();
    // An omitted password uses the server-owned default; never ship that credential in the bundle.
    const passwordInput = adminPassword === "" ? {} : { adminPassword };
    const customPassword = adminPassword !== "";
    // `mutate` reports its own rejection through `createMutation.error`, but `.then` creates a new
    // promise that also needs a handler; errors in its success callback need their own diagnostic.
    createMutation
      .mutate({ input: agentPluginTokens ? { name, ...passwordInput, agentPluginTokens } : { name, ...passwordInput } })
      .then((result) => {
        setCreatedName(result.site.name);
        setCreatedAdminLogin(resolveCreatedAdminLogin({ customPassword, starterAdminPassword: snapshot?.starterAdminPassword, t }));
        setAdminPasswordRaw("");
        setCreatedTokens(resolveCreatedTokens({ result: result.agentPluginTokens, displayNames: pluginTokens.displayNames, t: t }));
        pluginTokens.clear();
        // Raw, not the wrapped `setCreateName` — that also clears `createdName`, which would erase
        // the very name just set on the line above before the banner ever renders it.
        setCreateNameRaw("");
      }, () => { /* createMutation.error reports a failed write. */ })
      .catch((error: unknown) => console.error("[sites] Could not finish handling the created site", describeErrorForLog({ err: error })))
      .finally(() => {
        creatingRef.current = false;
      });
  }, [activateMutation, createMutation, createName, adminPassword, pluginTokens, snapshot, t, clearCreated, setCreatedName, setCreatedAdminLogin, setCreatedTokens]);
}

/** The create form: field state, validation, synchronous submit guard and result notices. */
function useSiteCreate({ port, t, snapshot, writes, offerPluginTokens }: { port: SitesPort; t: Translate; snapshot: AdminSitesSnapshot | undefined; writes: SitesWrites; offerPluginTokens: boolean }, _optional = {}) {
  const state = useSiteCreateFields({ port, offerPluginTokens });
  const createSite = useSiteCreateSubmission({ state, t, snapshot, writes });
  const nameErrorKey = siteNameErrorKey({ raw: state.createName });
  return {
    createName: state.createName, adminPassword: state.adminPassword, setAdminPassword: state.setAdminPassword,
    createdAdminLogin: state.createdAdminLogin, setCreateName: state.setCreateName, createSite,
    createdName: state.createdName, pluginTokens: state.pluginTokens, createdTokens: state.createdTokens,
    createNameError: resolveCreateNameError({ raw: state.createName, key: nameErrorKey, t }),
    shownStarterPassword: resolveShownStarterPassword({ adminPassword: state.adminPassword, starterAdminPassword: snapshot?.starterAdminPassword }),
  };
}

/** Activating a site: serialized writes with stale navigation and busy-state settlements dropped. */
function useSiteActivation({ port, writes: sitesWrites }: { port: SitesPort; writes: SitesWrites }) {
  const { createMutation, activateMutation } = sitesWrites;
  const [activatingName, setActivatingName] = useState<string | null>(null);

  // Monotonic per-call id (extracted into `useSettlementGeneration` 2026-09-06, same shape as
  // `use-access-tokens.hooks.ts`'s own `settlement`): two rapid Activate clicks on different rows
  // race two independent requests, and network completion order does not have to match click order.
  const activateSettlement = useSettlementGeneration();

  // Activations reach the server one at a time, in call order. The server persists whichever request
  // it processes LAST (the activate route awaits its permission check before writing), so two in
  // flight at once could leave it on the earlier choice while `activateSettlement` shows the later
  // one. The row buttons already disable while one is pending; this closes the same-tick second call
  // the hook itself would otherwise accept. Tab-local — two tabs still race; that needs a server check.
  const writes = useSerialWrites();

  const activate = useCallback(
    (name: string) => {
      const generation = activateSettlement.next();
      // Clears a stale Create failure so it cannot mask THIS write's own outcome below — see
      // `createSite`'s identical reset of `activateMutation` above.
      if (createMutation.error) createMutation.reset();
      setActivatingName(name);
      // Never rejects (`.catch` below), so one failed activation cannot wedge the lane.
      void writes.run({ task: () =>
        activateMutation
          .mutate({ input: name })
          .then((result) => {
            // Superseded by a newer activate call started after this one — that later call owns
            // `activatingName` and navigation now, and applying this stale result would let whichever
            // request happens to settle LAST win regardless of which row was actually clicked last.
            if (!activateSettlement.isCurrent({ generation })) return;
            if (result.url) port.openSite?.({ url: result.url });
          }, () => { /* activateMutation.error reports a failed write. */ })
          .catch((error: unknown) => console.error("[sites] Could not finish handling site activation", describeErrorForLog({ err: error })))
          .finally(() => {
            if (!activateSettlement.isCurrent({ generation })) return;
            setActivatingName(null);
          }) },
      );
    },
    [activateMutation, createMutation, activateSettlement, writes, port],
  );

  return { activate, activatingName };
}

export function useSites(port: SitesPort, t: Translate, { offerPluginTokens = true }: { offerPluginTokens?: boolean } = {}): SitesController {
  const list = useSitesSnapshot({ port, listing: SITES_LISTING });
  const siteConfirm = useSiteConfirm({ t, presentation: LOCAL_SITE_CONFIRM_PRESENTATION });
  const localSites = useLocalSites({ port, snapshot: list.data, t, deps: localSitesDeps }, { confirm: siteConfirm.confirm });
  const writes: SitesWrites = { createMutation: useCreateSiteMutation({ port }), activateMutation: useActivateSiteMutation({ port }) };
  const create = useSiteCreate({ port, t, snapshot: list.data, writes, offerPluginTokens });
  const { activate, activatingName } = useSiteActivation({ port, writes });
  const view = readSnapshot({ snapshot: list.data });

  return {
    localSites,
    siteConfirm,
    snapshot: list.data,
    sites: view.sites,
    listStatus: list.status,
    listError: list.error,
    writeError: resolveWriteError({ error: writes.createMutation.error ?? writes.activateMutation.error, t: t }),
    switchingEnabled: view.switchingEnabled,
    outlook: view.outlook,
    ...create,
    creating: writes.createMutation.status === "pending",
    activate,
    activatingName,
    t,
  };
}

/**
 * The banner copy for a write failure: this feature's own per-code translation when it has one
 * (`siteWriteErrorKey`), otherwise `lib/api.ts`'s shared fallback, which already carries the
 * server's own message — the "check my own codes first, fall through for the rest" precedence
 * `describeApiError`'s own doc prescribes.
 *
 * Extracted rather than inlined into the returned object so the precedence is directly testable and
 * so `useSites` does not carry its branches.
 *
 * @complexity Time/space: O(1).
 */
function resolveWriteError({ error, t }: { error: Error | null; t: Translate }, _optional = {}): string | null {
  if (error === null) return null;
  const key = siteWriteErrorKey({ e: error });
  return key === null ? describeApiError({ e: error, fallback: t("That request failed.") }) : t(key);
}

/** {@link SitesController.createdTokens} from a create response.
 *  @complexity O(n) in the plugin ids returned. */
function resolveCreatedTokens(
  { result, displayNames, t }: { result: { status: "none" | "saved" | "failed"; pluginIds: string[] } | undefined; displayNames: CreateSitePluginTokensController["displayNames"]; t: Translate }, _optional = {},
): { names: string[]; note: string } | null {
  const key = createdTokensNoteKey({ status: result?.status });
  return key === null || !result ? null : { names: displayNames({ pluginIds: result.pluginIds }), note: t(key) };
}

/**
 * The create field's inline error, or `null` when there is nothing to say.
 *
 * An EMPTY field reports nothing rather than "Enter a folder name." — that is the field's initial
 * state, and greeting an operator with a validation error on a form they have not touched is noise,
 * not help. The submit button is disabled in that state instead.
 *
 * @complexity Time/space: O(1).
 */
function resolveCreateNameError({ raw, key, t }: { raw: string; key: string | null; t: Translate }, _optional = {}): string | null {
  if (key === null || raw.length === 0) return null;
  return t(key);
}

/**
 * Binds the real `/api/.../system/sites` client and a `t` bound to the resolved locale
 * (`useAdminLocale()`, called here and ONLY here — see this file's header).
 *
 * The zero-argument half of the `useX(dependencies)` / `useWiredX()` pair, so `Sites.tsx` composes
 * this and a test composes {@link useSites} with `createFakeSitesPort` and a fake `t`.
 */
export function useWiredSites(): SitesController {
  const locale = useAdminLocale();
  const t = useCallback((key: string): string => defaultT({ locale: locale, key: key }), [locale]);
  // SQLite is the only available database choice here, so no service token field can open.
  return useSites(defaultSitesPort, t, { offerPluginTokens: false });
}
