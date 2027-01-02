import { useConfirmRequest, type ConfirmDialogProps } from "@jini-ai/admin/react";
import { interpolate, type Translate } from "@jini-ai/core/text";
import { useRef, useState } from "react";

import { canApplyUpdate, mayHaveSaved, overwriteKeys, sameUpdate, updateItemName, updateRefusalKey } from "../site-update-rules";
import { importFailureMessage } from "./site-import-actions";
import { defaultSiteUpdatePort, type SiteUpdatePlan, type SiteUpdatePort, type SiteUpdatePreview, type SiteUpdateRow } from "./site-update-port.hooks";

/**
 * @file State for "Update my copy": compare, choose, apply. Nothing is written before the owner
 * accepts the dialog, a changed comparison is shown again first, and a failed write is never retried.
 */

export type SiteUpdatePhase = "idle" | "loading" | "review" | "preparing" | "applying";

interface State {
  phase: SiteUpdatePhase;
  preview: SiteUpdatePreview | null;
  /** Conflicts the owner gave to the incoming copy; everything else keeps the owner's version. */
  theirs: ReadonlySet<string>;
  trashed: ReadonlySet<string>;
  trashingKey: string | null;
  error: string | null;
  notice: string | null;
  /** Set after a finished update; `null` counts mean the report could not be read. */
  result: { changed: number | null } | null;
}

export interface SiteUpdateController extends State {
  canApply: boolean;
  review: () => Promise<void>;
  choose: (required: { key: string; side: "mine" | "theirs" }) => void;
  apply: () => Promise<void>;
  moveToTrash: (required: { row: SiteUpdateRow }) => Promise<void>;
  applyDialog: ConfirmDialogProps;
  trashDialog: ConfirmDialogProps;
}

const START: State = { phase: "idle", preview: null, theirs: new Set(), trashed: new Set(), trashingKey: null, error: null, notice: null, result: null };

interface Context {
  port: SiteUpdatePort;
  importId: string;
  t: Translate;
  state: State;
  patch: (next: Partial<State>) => void;
  ask: ReturnType<typeof useConfirmRequest>["confirm"];
}

function failureText({ error, t }: { error: unknown; t: Translate }): string {
  const known = updateRefusalKey({ error });
  return known ? t(known) : importFailureMessage({ error, fallback: t("Couldn't update your copy.") });
}

/** Compares again and shows the latest. `keep` survives the reload: the message explaining why. */
async function loadPreview({ port, importId, t, patch }: Context, keep: Partial<State> = {}) {
  patch({ phase: "loading", error: null, notice: null, result: null, ...keep });
  try {
    patch({ phase: "review", preview: await port.preview({ importId }) });
  } catch (error) {
    // The message being kept matters more than why the reload after it failed.
    patch({ phase: "review", error: keep.error ?? failureText({ error, t }) });
  }
}

function askToApply({ ask, t }: Context, { writes, replaced }: { writes: number; replaced: number }) {
  const body = replaced > 0
    ? "Items added or changed: {count}. Your versions replaced by theirs: {replaced}. A restore point is saved first."
    : "Items added or changed: {count}. A restore point is saved first.";
  return ask({ dialog: { title: t("Update your copy?"), body: interpolate({ template: t(body), vars: { count: String(writes), replaced: String(replaced) } }), confirmLabel: t("Apply updates") } });
}

/** Saves the bundle and plans it. Returns `null` after showing why the owner should look again. */
async function prepareUpdate(context: Context, shown: SiteUpdatePreview) {
  const { port, importId, t, patch, state } = context;
  const { bundleId, ...latest } = await port.stage({ importId });
  if (!sameUpdate({ shown, latest })) {
    patch({ phase: "review", preview: latest, notice: t("The differences changed. Check them again before you apply.") });
    return null;
  }
  const selection = { bundleId, overwriteEntityKeys: overwriteKeys({ rows: latest.rows, theirs: state.theirs }) };
  const plan = await port.plan(selection);
  if (plan.details.refused) {
    patch({ phase: "review", preview: latest, error: t("This update was refused and nothing was changed. Review the items again.") });
    return null;
  }
  return { selection, plan };
}

/** The number the engine says it wrote. An unreadable report must not turn a finished update into a failure. */
async function readChanged({ port }: Context, runId: string): Promise<{ changed: number | null; finished: boolean }> {
  try {
    const run = await port.readRun({ runId });
    return { changed: run.report?.rows.filter((row) => row.writes).length ?? null, finished: run.phase === "applied" };
  } catch (error) {
    console.error("The finished update's report could not be read", error);
    return { changed: null, finished: true };
  }
}

/** The confirmation token is used once. Whatever happens, the next attempt starts from a new comparison. */
async function runUpdate(context: Context, { selection, plan }: { selection: { bundleId: string; overwriteEntityKeys: string[] }; plan: SiteUpdatePlan }) {
  const { port, t, patch } = context;
  const unfinished = t("Some changes may already be saved. Review what's left before trying again.");
  patch({ phase: "applying" });
  try {
    const { confirmationToken } = await port.confirm({ planId: plan.planId, planHash: plan.planHash });
    const { runId } = await port.execute({ ...selection, confirmationToken });
    const { changed, finished } = await readChanged(context, runId);
    await loadPreview(context, finished ? { result: { changed }, theirs: new Set() } : { error: unfinished });
  } catch (error) {
    const reason = failureText({ error, t });
    await loadPreview(context, { error: mayHaveSaved({ error }) ? `${unfinished} ${reason}` : reason });
  }
}

async function applyUpdate(context: Context) {
  const { state, patch, t } = context;
  if (state.phase !== "review" || !state.preview) return;
  patch({ phase: "preparing", error: null, notice: null, result: null });
  try {
    const prepared = await prepareUpdate(context, state.preview);
    if (!prepared) return;
    const writes = prepared.plan.details.rows.filter((row) => row.writes).length;
    if (!(await askToApply(context, { writes, replaced: prepared.selection.overwriteEntityKeys.length }))) {
      patch({ phase: "review" });
      return;
    }
    await runUpdate(context, prepared);
  } catch (error) {
    patch({ phase: "review", error: failureText({ error, t }) });
  }
}

async function trashRow(context: Context, row: SiteUpdateRow) {
  const { state, patch, t, port, ask } = context;
  if (!row.trash || state.trashingKey) return;
  const name = updateItemName({ row, t });
  const accepted = await ask({ dialog: {
    title: interpolate({ template: t("Move {name} to Trash?"), vars: { name } }),
    body: t("It was removed from their copy. You can restore it from Trash."), confirmLabel: t("Move to Trash"), tone: "danger",
  } });
  if (!accepted) return;
  patch({ trashingKey: row.key, error: null });
  try {
    await port.trash(row.trash.input);
    patch({ trashingKey: null, trashed: new Set([...state.trashed, row.key]) });
  } catch (error) {
    patch({ trashingKey: null, error: failureText({ error, t }) });
  }
}

/**
 * @param required.importId - The verified upload being compared; mount one hook per import.
 * @param optional.useConfirmation - Seam for Jini's `useConfirmRequest`.
 * @complexity O(rows) per render and per action; one request at a time.
 */
export function useSiteUpdate(
  { port, importId, t }: { port: SiteUpdatePort; importId: string; t: Translate },
  { useConfirmation = useConfirmRequest }: { useConfirmation?: typeof useConfirmRequest } = {},
): SiteUpdateController {
  const [state, setState] = useState<State>(START);
  // Two presses inside one render would both read `phase: "review"`; the ref closes that gap.
  const busy = useRef(false);
  const applyApproval = useConfirmation({});
  const trashApproval = useConfirmation({});
  const patch = (next: Partial<State>) => setState((previous) => ({ ...previous, ...next }));
  const context = (ask: Context["ask"]): Context => ({ port, importId, t, state, patch, ask });
  const once = async (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try { await work(); } finally { busy.current = false; }
  };
  return {
    ...state,
    canApply: state.preview !== null && canApplyUpdate({ rows: state.preview.rows, theirs: state.theirs }),
    review: () => once(() => loadPreview(context(applyApproval.confirm))),
    apply: () => once(() => applyUpdate(context(applyApproval.confirm))),
    moveToTrash: ({ row }) => once(() => trashRow(context(trashApproval.confirm), row)),
    choose: ({ key, side }) => setState((previous) => {
      const theirs = new Set(previous.theirs);
      if (side === "theirs") theirs.add(key);
      else theirs.delete(key);
      return { ...previous, theirs };
    }),
    applyDialog: applyApproval.dialog,
    trashDialog: trashApproval.dialog,
  };
}

export function useWiredSiteUpdate({ importId, t }: { importId: string; t: Translate }): SiteUpdateController {
  return useSiteUpdate({ port: defaultSiteUpdatePort, importId, t });
}
