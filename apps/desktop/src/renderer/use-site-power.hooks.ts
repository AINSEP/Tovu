/**
 * @file The site card's Start/Stop control: what it should say right now, and what a click does.
 *
 * **Why the app needed this at all.** Nothing in this shell could stop ONE site. Quitting stopped
 * every open site (`before-quit`), deleting one stopped it on the way to erasing it, and that was
 * the list — an operator who wanted a single site down had to find its `tovu serve` in a terminal
 * and kill it, which is exactly the move that costs unsaved work.
 *
 * **The label is derived from status, never from what was clicked.** A button that remembers its
 * own press is the one that lies: a start that fails, a site that dies during a stop, a second
 * window acting on the same site, and the button still says what the click implied. `powerControl`
 * below is a pure function of the status, so the only way to make it say "Stopping…" is for the
 * site to actually be stopping.
 *
 * **Two sources of that status, and the local one is the smaller.** Main owns it — `handleStart`
 * and `handleStop` mark the site `starting`/`stopping` for as long as their work runs
 * (`@jini-ai/sidecar/supervisor`), and every reader of the polled record sees it. But the poll is every 4 s,
 * so between the click and the next poll the card would still be showing the pre-click status. The
 * `pending` map here closes exactly that gap, and it is dropped the moment the call settles; it is
 * never an answer of its own about a site.
 */
import { useCallback, useState } from 'react';
import { reportShellTelemetry } from './product-telemetry.js';

import { readDesktopIpcFailure } from '../contracts/desktop-ipc-failure.js';
import { runnerInventoryBridge } from './runner-api.js';
import { shellIncidentReporter } from './shell-incident-reporter.js';
import type { SiteLifecycleStatus, SitePowerInput, SitePowerReply, SiteRecord } from '../contracts/project.js';
import { desktopCopy, runtimeLocale } from '../desktop-i18n.js';
import { omitKeys } from '@jini-ai/core/records';
import { performSiteStart, type SiteStartResult } from './use-site-start.hooks.js';

/** Which way a click moves a site. */
type SitePowerAction = 'start' | 'stop';
type SitePowerOperation = SitePowerAction | 'restart';
type PowerBridge = {
  startSite: (required: { id: string }, options?: {}) => Promise<SiteRecord>;
  stopSite: (required: { id: string }, options?: {}) => Promise<SiteRecord>;
  powerSite?: (required: SitePowerInput, options?: {}) => Promise<SitePowerReply>;
};

/** Await a graceful stop before starting; never start if stopping failed. */
export async function performSiteRestart({ id, bridge }: {
  id: string;
  bridge: Parameters<typeof performPowerAction>[0]['bridge'];
}, { onStopped }: { onStopped?: (record: SiteRecord) => void } = {}): Promise<SiteStartResult> {
  const stopped = await performPowerAction({ action: 'stop', id, bridge });
  if (stopped.error !== undefined) return stopped;
  onStopped?.(stopped.record);
  return performPowerAction({ action: 'start', id, bridge });
}

export function restartControl({ project, status, restarting }: {
  project: SiteRecord;
  status: SiteLifecycleStatus;
  restarting: boolean;
}, { locale = runtimeLocale() }: { locale?: string } = {}) {
  const copy = desktopCopy({ locale });
  const label = restarting ? copy.restarting : copy.restart;
  const disabled = status !== 'running' || Boolean(project.folderMissing) || Boolean(project.externalUrl);
  return { label, ariaLabel: `${label} ${project.displayName}`, disabled, busy: restarting, tooltip: restartTooltip({ label, status, restarting, disabled }) };
}

/** The Restart glyph's tooltip: why it is greyed when it is, otherwise what it does. */
function restartTooltip({ label, status, restarting, disabled }: { label: string; status: SiteLifecycleStatus; restarting: boolean; disabled: boolean }) {
  if (restarting) return label;
  if (status !== 'running') return 'Start the site first';
  return disabled ? 'Restart is not available for this site' : 'Restart site';
}

/**
 * The confirm a Stop needs before stopping a site another process serves, or `null` when Stop needs
 * none. Owner 2026-10-13: Stop on an `npm run dev` site tears down that whole dev stack, so it asks
 * first and says so; any other external owner gets a generic line naming its app.
 *
 * @returns the overlay copy, shaped like the delete confirm's so one overlay renders both.
 * Pure: no effects or errors.
 * @complexity O(1).
 */
export function externalStopConfirm(
  { project }: { project: Pick<SiteRecord, 'displayName' | 'externalUrl' | 'externalLauncher' | 'runningApp'> },
  { locale = runtimeLocale() }: { locale?: string } = {},
) {
  if (!project.externalUrl || !project.externalLauncher) return null;
  const copy = desktopCopy({ locale }).stopConfirm;
  const body = project.externalLauncher === 'npm-run-dev' ? copy.devBody : copy.otherBody.replace('{app}', () => project.runningApp ?? 'Tovu');
  return {
    confirmTitle: copy.title.replace('{name}', () => project.displayName),
    confirmBody: body,
    confirmButtonLabel: copy.confirm,
    confirmButtonBusyLabel: copy.confirming,
    // Disruptive, not destructive: nothing is erased, and Start brings the site back in this app.
    confirmButtonClass: 'button button--primary',
  };
}

/**
 * `text` split on backtick pairs, so a confirm body can show `npm run dev` as code without the
 * renderer parsing markup. Odd indexes are the code spans.
 * Pure: no effects or errors.
 * @complexity O(n) in text length.
 */
export function codeSpans({ text }: { text: string }, _options: Record<string, never> = {}): { text: string; code: boolean }[] {
  return text.split('`').map((part, index) => ({ text: part, code: index % 2 === 1 })).filter((part) => part.text !== '');
}

/** What the card should render for a site's power control. */
interface SitePowerControl {
  /** What a click does — `null` while a transition is in flight, which renders the button disabled
   *  rather than hiding it, so the row does not reflow under the pointer mid-press. */
  action: SitePowerAction | null;
  /** The accessible name's verb ("Start", "Stopping…"); the button itself is a ⏻ glyph. */
  label: string;
  /** The sentence the glyph's tooltip shows. */
  tooltip: string;
  busy: boolean;
  /** Running or on its way down: the ⏻ is drawn filled, as "on". */
  on: boolean;
}

const STARTABLE_STATUSES: readonly SiteLifecycleStatus[] = ['stopped', 'failed', 'sleeping'];

/**
 * The card's power button for a site in `status`, or `null` when there is no honest button to draw.
 *
 * `provisioning` and `blocked` get `null` rather than a disabled Start: there is nothing to start
 * yet for the first, and never will be for the second, and a control that is permanently inert
 * teaches an operator that this card's buttons sometimes do nothing.
 *
 * `failed` gets Start, not a disabled button — a site whose last boot failed is precisely one an
 * operator wants to try again, and `handleStart` is what they would be reaching for.
 * Sleeping keeps its own label and neutral styling; its power action uses the normal Start path.
 *
 * `external` means another process serves the site AND main cannot stop it (no `externalLauncher`):
 * no button. One main can stop gets the ordinary Stop, gated by {@link externalStopConfirm}.
 *
 * @complexity O(1).
 */
export function powerControl({ status }: { status: SiteLifecycleStatus }, { external = false }: { external?: boolean } = {}): SitePowerControl | null {
  if (external) return null;
  if (status === 'running') return { action: 'stop', label: 'Stop', tooltip: 'Stop site', busy: false, on: true };
  if (STARTABLE_STATUSES.includes(status)) return { action: 'start', label: 'Start', tooltip: 'Start site', busy: false, on: false };
  if (status === 'starting') return { action: null, label: 'Starting…', tooltip: 'Starting…', busy: true, on: false };
  if (status === 'stopping') return { action: null, label: 'Stopping…', tooltip: 'Stopping…', busy: true, on: true };
  return null;
}

/** What {@link useSitePower} returns. */
export interface SitePower {
  /** The status the card should render for this project — its polled one, or the transition this
   *  window started and is still waiting on. */
  statusOf: (project: SiteRecord) => SiteLifecycleStatus;
  /** Why this site's last start or stop failed, or `null`. Main's own sentence, verbatim. */
  errorOf: (required: { id: string }, options?: {}) => string | null;
  /** Start a stopped site or stop a running one. A no-op while one is already in flight. A Stop of a
   *  site another process serves only opens the confirm unless `confirmed`. */
  toggle: (project: SiteRecord, options?: { confirmed?: boolean }) => Promise<void>;
  restart: (project: SiteRecord) => Promise<void>;
  restartControlOf: (project: SiteRecord) => ReturnType<typeof restartControl>;
  /** The site whose Stop is waiting on {@link externalStopConfirm}'s confirm, or `null`. Optional
   *  (with the two below) so card fixtures that never stop an external site need not stub it. */
  confirmingStopId?: string | null;
  confirmStop?: (project: SiteRecord) => Promise<void>;
  cancelStop?: () => void;
}

/** The status a click's own transition reads as while it is in flight. */
export const IN_FLIGHT_STATUS: Record<SitePowerAction, SiteLifecycleStatus> = {
  start: 'starting',
  stop: 'stopping',
};

/**
 * Run one start or stop against the desktop bridge and report the outcome.
 *
 * Separated from the hook below so the whole decision — which bridge call, what a rejection turns
 * into, what "no bridge at all" means — is directly testable: this package has no React renderer,
 * so anything left inside a `useCallback` can only be asserted against source text. Same split
 * `use-site-rename.hooks.ts` makes, for the same reason.
 *
 * A missing bridge is reported exactly like a rejection rather than thrown: a renderer with no
 * `window.tovuRunner` is a shell that failed to wire its preload, and the card's own error line is
 * where an operator can see that.
 *
 * @returns `{record}` on success — main's, never one composed here from what was clicked.
 * @complexity O(1) beyond the IPC round trip, which for a stop includes the child's own drain.
 */
export async function performPowerAction(
  { action, id, bridge }: { action: SitePowerAction; id: string; bridge: PowerBridge | undefined }, _options: Record<string, never> = {},
): Promise<SiteStartResult> {
  if (bridge === undefined) return { error: 'The desktop bridge is unavailable.' };
  if (action === 'start') return performSiteStart({ id, bridge });
  try {
    return { record: await bridge.stopSite({ id }) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** What a power press may do once main answers, beyond the card's own state. */
interface SitePowerCallbacks {
  /** Applies main's refreshed record — see {@link useSitePower}. */
  onSiteUpdated?: (record: SiteRecord) => void;
  /** Opens the site that was just started. The caller passes the card's own open callback, so a
   *  Start lands in exactly the tab a click on the card would have opened — one open path, not two. */
  onStarted?: (id: string) => void;
}

function applyCardPowerRecord({ action, id, record }: { action: SitePowerOperation; id: string; record: SiteRecord },
  { onSiteUpdated, onStarted }: SitePowerCallbacks = {},
): void {
  onSiteUpdated?.(record);
  if (action === 'start' && record.status === 'running') onStarted?.(id);
}

/**
 * One Start/Stop press, end to end: the bridge call, then what its outcome means for the window.
 *
 * **A Start that comes back running opens the site.** Starting a site and then clicking its card to
 * go in was one click too many — nobody presses Start on a site they do not mean to use. It waits
 * for main's record to SAY `running` (main resolves `startSite` only after `tovu serve` is ready),
 * never for the press itself, so a start that fails or settles any other way stays on the card with
 * its error showing exactly as before.
 *
 * Separate from the hook for the same reason {@link performPowerAction} is: this package has no
 * React renderer, so this is the seam a test can call.
 *
 * @returns the operator-facing failure, or `null` on success.
 * @complexity O(1) beyond the IPC round trip.
 */
export async function runPowerToggle(
  { action, id, bridge }: { action: SitePowerAction; id: string; bridge: Parameters<typeof performPowerAction>[0]['bridge'] },
  { onSiteUpdated, onStarted }: SitePowerCallbacks = {},
): Promise<string | null> {
  reportShellTelemetry({ payload: { kind: 'action', id: action === 'start' ? 'start_site' : 'stop_site' } });
  const result = await performPowerAction({ action, id, bridge });
  if (result.error !== undefined) return result.error;
  applyCardPowerRecord({ action, id, record: result.record }, { onSiteUpdated, onStarted });
  return null;
}

/** Decide whether this press is inert, asks permission, or performs the existing power action.
 * Pure: reads the synchronous lock without changing it; no effects or errors.
 * @complexity O(1) time and space.
 */
export function powerToggleIntent({ action, project, inFlight, confirmed }: {
  action: SitePowerAction | null | undefined;
  project: SiteRecord;
  inFlight: ReadonlySet<string>;
  confirmed: boolean;
}, _options = {}): SitePowerAction | 'confirm-stop' | null {
  // `null` covers both "nothing to do for this status" and "a transition is already running",
  // so a second click during a stop cannot queue a second one behind it.
  if (action === undefined || action === null || inFlight.has(project.id)) return null;
  // Another process serves this site, so Stop ends THAT process: ask first. See `externalStopConfirm`.
  if (action === 'stop' && project.externalUrl && !confirmed) return 'confirm-stop';
  return action;
}

async function runLegacyCardPower({ action, id, bridge }: { action: SitePowerOperation; id: string; bridge: PowerBridge | undefined },
  { onSiteUpdated, onStarted }: SitePowerCallbacks = {},
): Promise<string | null> {
  if (action !== 'restart') return runPowerToggle({ action, id, bridge }, { onSiteUpdated, onStarted });
  const result = await performSiteRestart({ id, bridge }, { onStopped: onSiteUpdated });
  if (result.error !== undefined) return result.error;
  onSiteUpdated?.(result.record);
  return null;
}

function describePowerReply({ reply }: { reply: Exclude<SitePowerReply, SiteRecord> }, _optional = {}): string {
  if (reply.kind === "site-power-refusal") return reply.guidance;
  const failure = readDesktopIpcFailure({ value: reply });
  return "Check the site's running state in Projects before issuing another power action."
    + (failure ? " Reference " + failure.errorId + "." : "");
}

async function runCardPower({ input, bridge }: { input: SitePowerInput; bridge: PowerBridge | undefined },
  { onSiteUpdated, onStarted }: SitePowerCallbacks = {},
): Promise<string | null> {
  const { action, id } = input;
  if (!bridge?.powerSite) return runLegacyCardPower({ action, id, bridge }, { onSiteUpdated, onStarted });
  if (action !== 'restart') reportShellTelemetry({ payload: { kind: 'action', id: action === 'start' ? 'start_site' : 'stop_site' } });
  try {
    const reply = await bridge.powerSite(input);
    if ("kind" in reply) return describePowerReply({ reply });
    applyCardPowerRecord({ action, id, record: reply }, { onSiteUpdated, onStarted });
    return null;
  } catch (error) {
    const { errorId } = shellIncidentReporter.record({ error, step: 'Power the site from its card', operation: 'desktop.site-power' });
    return 'The desktop bridge disconnected. Reopen Projects to check whether the site changed state. Reference ' + errorId + '.';
  }
}

/**
 * @param options.onSiteUpdated applies the refreshed record main resolves with. Optional, and the card is
 *   still correct without it — the 4 s poll would catch up — but up to four seconds of showing a
 *   stopped site as running is exactly the lie this control exists not to tell, so `App.tsx` wires
 *   it. The record is main's, never one composed here from what was clicked.
 * @param options.onStarted the card's open callback; a Start that comes back running calls it with the
 *   site's id. See {@link runPowerToggle}.
 * @returns the three things a card needs: the status to render, the failure to show, the click.
 * @complexity O(1) per call; the two maps hold one entry per site with an unsettled action.
 */
export function useSitePower(
  _required: Record<string, never>,
  { onSiteUpdated, onStarted, getBridge = runnerInventoryBridge }: SitePowerCallbacks & {
    /** The bridge port, read at press time; defaults to the preload's `window.tovuRunner`. */
    getBridge?: () => Parameters<typeof performPowerAction>[0]['bridge'];
  } = {},
): SitePower {
  const [pending, setPending] = useState<Readonly<Record<string, SitePowerOperation>>>({});
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  // A stable lock independent of React's batched render: a fast second click uses the old closure.
  // useState's lazy initializer preserves the Set for this hook's lifetime without scheduling it.
  const [inFlight] = useState(() => new Set<string>());
  const [confirmingStopId, setConfirmingStopId] = useState<string | null>(null);

  const statusOf = useCallback(
    (project: SiteRecord) => {
      const action = pending[project.id];
      if (action === undefined) return project.status;
      return action === 'restart' ? 'starting' : IN_FLIGHT_STATUS[action];
    },
    [pending],
  );

  const errorOf = useCallback(({ id }: { id: string }, _options = {}) => errors[id] ?? null, [errors]);

  // Hold the site lock through callbacks; release it with the final pending update.
  const runOperation = useCallback(async (input: SitePowerInput, _options = {}) => {
    const { id, action } = input;
    inFlight.add(id);
    setPending(current => ({ ...current, [id]: action }));
    setErrors(current => omitKeys({ source: current, keys: [id] }));
    try {
      const message = await runCardPower({ input, bridge: getBridge() }, { onSiteUpdated, onStarted });
      if (message !== null) setErrors(current => ({ ...current, [id]: message }));
    } finally {
      inFlight.delete(id);
      setPending(current => omitKeys({ source: current, keys: [id] }));
    }
  }, [inFlight, onSiteUpdated, onStarted, getBridge]);

  const toggle = useCallback(async (project: SiteRecord, { confirmed = false }: { confirmed?: boolean } = {}) => {
    const action = powerControl({ status: statusOf(project) }, { external: Boolean(project.externalUrl) && !project.externalLauncher })?.action;
    const intent = powerToggleIntent({ action, project, inFlight, confirmed });
    if (intent === null) return;
    if (intent === 'confirm-stop') { setConfirmingStopId(project.id); return; }
    await runOperation({ id: project.id, action: intent, expectedState: project.status,
      confirmedExternalUrl: confirmed ? project.externalUrl : undefined });
  }, [statusOf, inFlight, runOperation]);

  const restartControlOf = useCallback((project: SiteRecord) => restartControl({
    project, status: statusOf(project), restarting: pending[project.id] === 'restart',
  }), [pending, statusOf]);

  const restart = useCallback(async (project: SiteRecord) => {
    if (restartControlOf(project).disabled || inFlight.has(project.id)) return;
    await runOperation({ id: project.id, action: 'restart', expectedState: project.status });
  }, [inFlight, restartControlOf, runOperation]);

  const cancelStop = useCallback(() => setConfirmingStopId(null), []);
  const confirmStop = useCallback(async (project: SiteRecord) => {
    setConfirmingStopId(null);
    await toggle(project, { confirmed: true });
  }, [toggle]);

  return { statusOf, errorOf, toggle, restart, restartControlOf, confirmingStopId, confirmStop, cancelStop };
}
