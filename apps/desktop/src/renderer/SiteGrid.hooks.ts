/**
 * `SiteGrid.tsx`'s derived logic.
 *
 * The first of these arrived from Tovu-Runner inside `SiteGrid.tsx` itself; the rest were pulled out
 * of that file's component bodies later. This repo keeps functions and derived logic out of `.tsx`
 * files — components render, a sibling `*.hooks.ts` owns everything they derive — which is the same
 * rule `App.tsx`/`App.hooks.ts` already follow. Moving them also makes them directly assertable
 * without mounting the grid: none touches React, `window`, or IPC, so a test can call them on a
 * plain `SiteRecord` or a plain-object event.
 */
import type { SiteCardTone } from '@jini-ai/ui/site-card';
import type { SiteRecord } from '../contracts/project.js';
import type { SiteListPrefsState } from './use-site-list-prefs.hooks.js';

/** Locate changes Tovu's folder-based record id. Carry its saved choices before replacing the
 * card, reading current preferences because the folder picker can outlive other card edits.
 * @complexity O(p + h) saved pinned and hidden ids; no filesystem or identity inference.
 */
export function locatedSiteUpdater({ readPrefs, onSiteUpdated }: {
  readPrefs: () => SiteListPrefsState;
  onSiteUpdated?: (record: SiteRecord, previousId?: string) => void;
}, _options = {}): (record: SiteRecord, previousId: string) => void {
  return (record, previousId) => {
    if (record.id !== previousId) {
      const { prefs, onPrefsChange } = readPrefs();
      onPrefsChange({ ...prefs,
        pinned: [...new Set(prefs.pinned.map(id => id === previousId ? record.id : id))],
        hidden: [...new Set(prefs.hidden.map(id => id === previousId ? record.id : id))],
      });
    }
    onSiteUpdated?.(record, previousId);
  };
}

/**
 * Whether clicking a project's card should open it.
 *
 * Nothing to open yet mid-provision — `tovu init` hasn't produced a workspace to serve. A card
 * asking whether to delete itself is not an open target either: the click that dismisses the
 * wrong answer must not also open the project. Nor is a card whose folder is gone
 * (`SiteRecord.folderMissing`): opening it could only fail, and its Locate / Remove are the way on.
 *
 * @complexity O(1) time, O(1) space.
 */
export function isCardOpenable({ project, confirming }: { project: SiteRecord; confirming: boolean }, _options = {}): boolean {
  return project.status !== 'provisioning' && project.status !== 'blocked' && !project.folderMissing && !confirming;
}

/**
 * The human-readable name for whichever database a project was provisioned against. A `custom`
 * provider carries its own operator-supplied `label`; the fallback names the category rather than
 * leaving the card's metadata row blank.
 *
 * @complexity O(1) time, O(1) space.
 */
export function databaseLabel(project: SiteRecord): string {
  if (project.database.kind === 'supabase') return 'Supabase';
  if (project.database.kind === 'custom') return project.database.label ?? 'Custom DB provider';
  return 'SQLite';
}

/** The words one project card's destructive control uses, and the class its confirm button wears. */
export interface DeleteActionCopy {
  /** The ⋮ menu's own entry text. A short verb, not the card's icon-button aria-label this field
   *  used to be (`cardButtonLabel`) — the entry is now a visible `role="menuitem"` with its own
   *  text, so it is its own accessible name, the same way "Rename…" needs none either. The ellipsis
   *  matches "Rename…"'s convention: both entries open something else (a confirm overlay, a rename
   *  form) rather than acting immediately. */
  menuItemLabel: string;
  confirmTitle: string;
  confirmBody: string;
  confirmButtonLabel: string;
  confirmButtonBusyLabel: string;
  confirmButtonClass: string;
}

/**
 * What this card's destructive control should SAY, given what main will actually do to the folder.
 *
 * Two different consequences must not hide behind one word. A project this app provisioned is
 * genuinely deleted — the folder, the database, the uploads, unrecoverably — and "Delete" in red is
 * the honest label. A project the app only adopted (the seeded `sites/tovu-dev` card, or any folder
 * that already held a site when it was picked) loses nothing but its card, so the control says
 * "Remove", explains that the files stay, and is not styled as a destructive action, because it
 * is not one. Calling both of them "Delete" would train the operator to read the scarier meaning
 * onto a harmless button — or, far worse, the harmless meaning onto the irreversible one. The same
 * split decides `card__menuitem--danger` in `SiteGrid.tsx`'s `SiteCardMenu`.
 *
 * Driven by `project.deleteErasesFiles`, which is main's own guard answer rather than anything
 * derived here, so the overlay can never promise a consequence `handleDelete` will not deliver.
 *
 * @complexity O(1) time, O(1) space.
 */
export function deleteActionCopy(project: SiteRecord): DeleteActionCopy {
  if (project.folderMissing) {
    return {
      menuItemLabel: 'Remove from Projects…',
      confirmTitle: `Remove ${project.displayName} from Projects?`,
      confirmBody: 'Removes this website from your list. Its folder is missing, so there are no files here to delete.',
      confirmButtonLabel: 'Remove',
      confirmButtonBusyLabel: 'Removing…',
      confirmButtonClass: 'button button--primary',
    };
  }
  if (project.deleteErasesFiles) {
    return {
      menuItemLabel: 'Delete…',
      confirmTitle: `Delete ${project.displayName}?`,
      confirmBody:
        'Stops its process and erases its install directory and all of its content. This cannot be undone.',
      confirmButtonLabel: 'Delete',
      confirmButtonBusyLabel: 'Deleting…',
      confirmButtonClass: 'button button--danger',
    };
  }
  return {
    menuItemLabel: 'Remove from Projects…',
    confirmTitle: `Remove ${project.displayName} from Projects?`,
    confirmBody:
      'Takes this card off the Projects screen and stops its process. Tovu did not create this folder, so nothing on disk is touched — its content stays exactly where it is.',
    confirmButtonLabel: 'Remove',
    confirmButtonBusyLabel: 'Removing…',
    // Primary, not danger and not quiet: it is still this dialog's affirmative action, so it must
    // read differently from Cancel (which is `button--quiet`), but red would restate exactly the
    // destructive meaning this whole branch exists to deny.
    confirmButtonClass: 'button button--primary',
  };
}

/**
 * Which overlay, if any, covers a card right now.
 *
 * One value rather than the two parallel booleans this started as (`confirming`, `renaming`),
 * because they were never independent: a card shows at most one overlay, and both make it inert
 * for the same reason — the click that commits or dismisses an overlay must not also open the site
 * underneath it. Two booleans let the type say "both at once", which the UI has no rendering for.
 *
 * @complexity O(1) time, O(1) space.
 */
export type CardOverlayMode = 'confirm' | 'stop' | 'rename' | null;

/**
 * The overlay mode for one card, given the grid's two single-slot ids.
 *
 * Delete wins a tie. It cannot currently happen — opening either flow does not close the other's
 * slot — but if it ever did, the destructive confirmation is the one that must not be hidden. The
 * external-Stop confirm (`stop`, see `externalStopConfirm`) comes next, for the same reason.
 *
 * @complexity O(1) time, O(1) space.
 */
export function cardOverlay({ id, pendingDeleteId, renamingId }: { id: string; pendingDeleteId: string | null; renamingId: string | null }, { confirmingStopId = null }: { confirmingStopId?: string | null } = {}
): CardOverlayMode {
  if (pendingDeleteId === id) return 'confirm';
  if (confirmingStopId === id) return 'stop';
  return renamingId === id ? 'rename' : null;
}

/**
 * The status dot's tone. Both transitions are busy, not only the boot: a stop takes as long as its
 * drain does. A failure is a warning, as it was on the card before the shared frame.
 * @returns The tone for this status. @complexity O(1) time and space.
 */
export function siteCardTone({ status }: { status: SiteRecord['status'] }, _options = {}): SiteCardTone {
  if (status === 'running') return 'running';
  if (status === 'starting' || status === 'stopping') return 'busy';
  return status === 'failed' ? 'warning' : 'neutral';
}

/** The class for the card's existing open affordance; overlays keep the card inert.
 * @param input Whether the card can currently open its site.
 * @returns The existing class token, or an empty suffix for an inert card.
 * @complexity O(1) time and space.
 */
export function cardOpenClass({ openable }: { openable: boolean }, _options = {}): string {
  return openable ? 'is-openable' : '';
}

/** Parent-folder display keeps the saved path spelling, including Windows separators. O(n). */
export function siteCardParentFolder({ installDir }: { installDir: string }, _options = {}): string {
  const separator = ({ index }: { index: number }, _options = {}) => installDir[index] === '/' || installDir[index] === "\\";
  let end = installDir.length;
  while (separator({ index: end - 1 })) end--;
  let start = end;
  while (start > 0 && !separator({ index: start - 1 })) start--;
  if (start === 0) return installDir || '/';
  while (separator({ index: start - 1 })) start--;
  return installDir.slice(0, start) || '/';
}
