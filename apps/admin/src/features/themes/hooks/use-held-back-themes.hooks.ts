import { useConfirmRequest, type ConfirmDialogProps } from "@jini-ai/admin/react";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { interpolate, type Translate } from "@jini-ai/core/text";
import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import type { ChosenThemeHeldBack, HeldBackCheckResult, HeldBackTheme } from "../api/held-back-themes-api";
import { ApiError } from "../../../lib/admin-http/request";
import { heldBackFailure, isSectionUnavailable, type HeldBackFailure } from "../held-back-themes-failure";
import { THEMES_RESOURCE } from "../rules";
import { defaultHeldBackThemesPort } from "./held-back-themes-dependencies.hooks";
import type { HeldBackThemesPort } from "./held-back-themes-port.hooks";

/**
 * @file Everything the "Held back on import" section does (A452), so `HeldBackThemes.tsx` is markup.
 *
 * The flow: load the list; per row, `check` re-runs the server's safety checks and keeps the answer
 * (with its digest and plan); `requestRestore` opens the approval card and only on accept records the
 * approval on the server (which mints a single-use token for the checked plan), then restores with
 * that token plus the check's digest — the digest is only the version check, never the approval. A restore moves the
 * theme to its live place (never activates it), so on success the list reloads and `onRestored`
 * lets the Themes screen rescan so the new card appears.
 */

/** One row's transient state, kept apart from the (server-owned) theme record. */
export interface HeldBackRowState {
  phase: "idle" | "checking" | "restoring";
  /** The last passing-or-failing check; cleared whenever a refusal makes it stale. */
  check: HeldBackCheckResult | null;
  /** Why the last check or restore did not go through, or `null`. */
  failure: HeldBackFailure | null;
}

export interface HeldBackThemesController {
  /** `hidden` = 403/404 on the list (no permission, or an older server): the section is not drawn. */
  status: "loading" | "ready" | "error" | "hidden";
  listFailure: HeldBackFailure | null;
  themes: HeldBackTheme[];
  chosenThemeHeldBack: ChosenThemeHeldBack | null;
  /** By theme id; a missing entry means {@link IDLE_ROW}. */
  rows: Record<string, HeldBackRowState>;
  /** "Restored …" after a successful restore, or `null`. */
  restoredNotice: string | null;
  /** Props for the section's one always-mounted `ConfirmDialog`. */
  dialog: ConfirmDialogProps;
  retry: () => Promise<void>;
  check: (required: { themeId: string }) => Promise<void>;
  requestRestore: (required: { themeId: string }) => Promise<void>;
  dismissRestoredNotice: () => void;
}

/** The hook as the Themes screen injects it. */
export type UseHeldBackThemesHook = (required: { t: Translate; onRestored: () => void }) => HeldBackThemesController;

export const IDLE_ROW: HeldBackRowState = { phase: "idle", check: null, failure: null };

type ListState = Pick<HeldBackThemesController, "status" | "listFailure" | "themes" | "chosenThemeHeldBack">;
const LOADING: ListState = { status: "loading", listFailure: null, themes: [], chosenThemeHeldBack: null };

/** Drops row state for themes the server no longer holds (restored, or removed some other way). */
function pruneRows({ rows, themes }: { rows: Record<string, HeldBackRowState>; themes: HeldBackTheme[] }, _optional = {}): Record<string, HeldBackRowState> {
  const held = new Set(themes.map((theme) => theme.id));
  return Object.fromEntries(Object.entries(rows).filter(([themeId]) => held.has(themeId)));
}

/** Whether a rejection says the theme has left quarantine, so the list is stale. */
function isGone({ error }: { error: unknown }, _optional = {}): boolean {
  return error instanceof ApiError && error.code === "HELD_BACK_NOT_FOUND";
}

/**
 * The list query: state plus a `load` that replaces it. Reads `t` through a ref so a translator that
 * changes identity per render cannot re-fire the load effect.
 * @complexity O(themes) per load.
 */
function useHeldBackList(
  { port, tRef, onLoaded }: { port: HeldBackThemesPort; tRef: { current: Translate }; onLoaded: (themes: HeldBackTheme[]) => void },
  _optional = {},
) {
  const [list, setList] = useState<ListState>(LOADING);
  const settlement = useSettlementGeneration();
  const activePort = useRef<HeldBackThemesPort | null>(null);
  const load = useCallback(async () => {
    // An earlier check or restore may request a reload after its port was replaced.
    if (activePort.current !== port) return;
    const generation = settlement.next();
    try {
      const { themes, chosenThemeHeldBack } = await port.list();
      if (!settlement.isCurrent({ generation })) return;
      setList({ status: "ready", listFailure: null, themes, chosenThemeHeldBack });
      onLoaded(themes);
    } catch (error) {
      if (!settlement.isCurrent({ generation })) return;
      setList(isSectionUnavailable({ error })
        ? { ...LOADING, status: "hidden" }
        : { ...LOADING, status: "error", listFailure: heldBackFailure({ error, fallbackKey: "failed to load held-back themes", t: tRef.current }) });
    }
  }, [port, tRef, onLoaded, settlement]);
  useLayoutEffect(() => {
    activePort.current = port;
    void load();
    return () => { activePort.current = null; settlement.next(); };
  }, [load, port, settlement]);
  return { list, load };
}

type SetRows = Dispatch<SetStateAction<Record<string, HeldBackRowState>>>;

/**
 * Per-row transitions (check, restore) over the shared row state. `restore` resolves `true` only when
 * the server restored the theme; a refusal is recorded on the row and resolves `false`.
 * @complexity O(1) per call, plus one list reload when a refusal says the theme is gone.
 */
function useHeldBackRowActions(
  { port, tRef, setRows, reload }: { port: HeldBackThemesPort; tRef: { current: Translate }; setRows: SetRows; reload: () => Promise<void> },
  _optional = {},
) {
  const patchRow = (themeId: string, patch: Partial<HeldBackRowState>) =>
    setRows((previous) => ({ ...previous, [themeId]: { ...(previous[themeId] ?? IDLE_ROW), ...patch } }));

  /** A refusal makes the stored check stale, so the row goes back to "Check" with the reason shown. */
  function refuse({ themeId, error, fallbackKey }: { themeId: string; error: unknown; fallbackKey: string }) {
    patchRow(themeId, { phase: "idle", check: null, failure: heldBackFailure({ error, fallbackKey, t: tRef.current }) });
    if (isGone({ error })) void reload();
  }

  async function check({ themeId }: { themeId: string }) {
    patchRow(themeId, { phase: "checking", failure: null });
    try {
      patchRow(themeId, { phase: "idle", check: await port.check({ themeId }), failure: null });
    } catch (error) {
      refuse({ themeId, error, fallbackKey: "failed to check theme" });
    }
  }

  async function restore({ themeId, approvedDigest, plan }: { themeId: string; approvedDigest: string; plan: { planId: string; planHash: string } }): Promise<boolean> {
    patchRow(themeId, { phase: "restoring", failure: null });
    try {
      const { confirmationToken } = await port.approveRestore({ themeId, ...plan });
      await port.restore({ themeId, approvedDigest, confirmationToken: confirmationToken ?? "" });
      return true;
    } catch (error) {
      refuse({ themeId, error, fallbackKey: "failed to restore theme" });
      return false;
    }
  }

  return { check, restore };
}

/**
 * @param required.port - The held-back-themes routes (see `held-back-themes-port.hooks.ts`).
 * @param required.t - Bound Themes translator.
 * @param required.onRestored - Called after a successful restore, once the list has reloaded.
 * @param optional.useConfirmation - Seam for Jini's `useConfirmRequest`; defaults to it.
 * @complexity O(themes) state; at most one approval dialog open (a second request denies the first).
 */
/** A passing, name-free check with a digest and plan to approve, or `null`. */
function restorableCheck({ check }: { check: HeldBackCheckResult | null | undefined }) {
  if (!check?.passes || !check.digest || !check.approval || check.nameTaken) return null;
  return { ...check, digest: check.digest, approval: check.approval };
}

export function useHeldBackThemes(
  required: { port: HeldBackThemesPort; t: Translate; onRestored: () => void },
  optional: { useConfirmation?: typeof useConfirmRequest } = {},
): HeldBackThemesController {
  const { port } = required;
  const tRef = useRef(required.t);
  tRef.current = required.t;
  const onRestoredRef = useRef(required.onRestored);
  onRestoredRef.current = required.onRestored;
  const approval = (optional.useConfirmation ?? useConfirmRequest)({});
  const [rows, setRows] = useState<Record<string, HeldBackRowState>>({});
  const [restoredNotice, setRestoredNotice] = useState<string | null>(null);
  const onLoaded = useCallback((themes: HeldBackTheme[]) => setRows((previous) => pruneRows({ rows: previous, themes })), []);
  const { list, load } = useHeldBackList({ port, tRef, onLoaded });
  const actions = useHeldBackRowActions({ port, tRef, setRows, reload: load });
  useContentRefreshSubscription({ resource: THEMES_RESOURCE, onRefresh: () => { void load(); } });

  async function requestRestore({ themeId }: { themeId: string }) {
    const checked = restorableCheck({ check: rows[themeId]?.check });
    // No passing, name-free check means no digest to approve: nothing to ask the owner about.
    if (!checked) return;
    const name = list.themes.find((theme) => theme.id === themeId)?.name ?? themeId;
    const t = tRef.current;
    const accepted = await approval.confirm({
      dialog: {
        title: interpolate({ template: t("Restore {name}?"), vars: { name } }),
        body: t("It becomes a normal theme and stays switched off until you activate it. Nothing is deleted."),
        confirmLabel: t("Restore"),
      },
    });
    if (!accepted || !(await actions.restore({ themeId, approvedDigest: checked.digest, plan: checked.approval }))) return;
    setRestoredNotice(interpolate({ template: tRef.current("Restored \"{name}\". It is switched off until you activate it."), vars: { name } }));
    await load();
    onRestoredRef.current();
  }

  return {
    ...list,
    rows,
    restoredNotice,
    dialog: approval.dialog,
    retry: async () => { setRestoredNotice(null); await load(); },
    check: actions.check,
    requestRestore,
    dismissRestoredNotice: () => setRestoredNotice(null),
  };
}

/** The live hook: the real port, bound to the Themes screen's translator and rescan. */
export function useWiredHeldBackThemes({ t, onRestored }: { t: Translate; onRestored: () => void }, _optional = {}): HeldBackThemesController {
  return useHeldBackThemes({ port: defaultHeldBackThemesPort, t, onRestored });
}
