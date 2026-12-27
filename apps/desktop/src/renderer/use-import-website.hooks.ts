/**
 * @file The Import page's address and archive sources: the typed address, the busy flag, and a
 * failure with the details to copy. The folder source reuses `useAddSite` (it already is "point at
 * a folder"); this hook adds only what the other sources need.
 *
 * A live website is imported by the site's own assistant plugin, which works inside a site. So the
 * address makes a NEW site first (the same call as Create website) and the page then opens that
 * site's tab on its Import tab with the address typed in. The host starts the new site.
 * An archive (share link or .tovu.zip) is finished by main with no site involved, so it just
 * resolves with the new site.
 */
import { useCallback, useRef, useState } from 'react';

import type { ImportArchiveInput, ImportedSiteRecord, SiteRecord } from '../contracts/project.js';
import { copyableDetails } from '@jini-ai/ui/app-shell';
import { isShareLink, siteNameFromAddress, websiteAddress, type SiteAdminPage } from './import-site-entry.js';
import { runnerInventoryBridge, type BridgeLookup } from './runner-api.js';
import { humanSiteError, SITE_ERROR_HAS_PATH } from './site-shell-policy.js';

export interface ImportFailure { message: string; details: string }
/** Where an archive import stands. Only a running archive import can be stopped. */
export type ArchiveRun = 'none' | 'running' | 'cancelling';

const CREATE_FAILED = "Couldn't create a website for that address.";
const CANCEL_FAILED = "Couldn't cancel the import. Try again.";
const ARCHIVE_FAILED = "Couldn't import that website. No website was created.";
const NO_ARCHIVE_BRIDGE: ImportFailure = { message: "This version of the app can't import that. Update Tovu and try again.", details: '' };
const BAD_ADDRESS: ImportFailure = {
  message: 'Type a full website address, like https://example.com.',
  details: '',
};

/** The importer's check-failed sentence for a file whose contents no longer match what was exported. */
const CHANGED_FILE = /size or SHA-256 mismatch/i;
const DAMAGED_FILE = "That file looks damaged or changed since it was exported. No website was created. Export it again and import the fresh copy.";

/** A rejection as the page shows it: the importer's sentence (plain words for a changed file), or the plain one if it names a path. The importer's own text stays in the details. */
function importFailure({ error, fallback }: { error: unknown; fallback: string }): ImportFailure {
  const message = humanSiteError({ error, fallback });
  const shown = CHANGED_FILE.test(message) ? DAMAGED_FILE : message;
  return { message: SITE_ERROR_HAS_PATH.test(shown) ? fallback : shown, details: copyableDetails({ error }) };
}

/**
 * The archive source: one import at a time, stoppable while it runs. A failure goes to
 * `reportRunFailure`, which knows whether the page is still open to show it.
 */
function useArchiveImport({ getBridge, onArchiveImported, reportRunFailure, setFailure, setImporting, setAddressState }: {
  getBridge: BridgeLookup<'importSiteArchive' | 'cancelSiteImport'>;
  onArchiveImported: (required: { site: ImportedSiteRecord }, options?: {}) => void;
  reportRunFailure: (failed: ImportFailure) => void;
  setFailure: (failure: ImportFailure | null) => void;
  setImporting: (importing: boolean) => void;
  setAddressState: (address: string) => void;
}) {
  const [archiveRun, setArchiveRun] = useState<ArchiveRun>('none');
  const activeArchive = useRef<{ cancelling: boolean } | null>(null);

  const importArchive = useCallback(async (source: ImportArchiveInput) => {
    if (activeArchive.current !== null) return;
    const bridge = getBridge();
    if (bridge?.importSiteArchive === undefined) { setFailure(NO_ARCHIVE_BRIDGE); return; }
    activeArchive.current = { cancelling: false };
    setImporting(true);
    setArchiveRun('running');
    setFailure(null);
    try {
      const imported = await bridge.importSiteArchive(source);
      if (imported === null) return;
      setAddressState('');
      onArchiveImported({ site: imported });
    } catch (error) {
      reportRunFailure(importFailure({ error, fallback: ARCHIVE_FAILED }));
    } finally {
      setImporting(false);
      activeArchive.current = null;
      setArchiveRun('none');
    }
  }, [getBridge, onArchiveImported, reportRunFailure, setFailure, setImporting, setAddressState]);

  const cancelArchive = useCallback(async () => {
    const run = activeArchive.current;
    if (run === null || run.cancelling) return;
    const stop = getBridge()?.cancelSiteImport;
    run.cancelling = true;
    setArchiveRun('cancelling');
    try {
      if (stop === undefined) throw new Error(CANCEL_FAILED);
      await stop();
    } catch (error) {
      if (activeArchive.current !== run) return;
      run.cancelling = false;
      setArchiveRun('running');
      reportRunFailure(importFailure({ error, fallback: CANCEL_FAILED }));
    }
  }, [getBridge, reportRunFailure]);

  return { archiveRun, importArchive, cancelArchive };
}

/**
 * @param required.createSite makes the site (`useProjectMutations().handleCreate`); resolves the new record.
 * @param required.openSite opens the new site's tab on the given admin page.
 * @param required.onFailureWhileClosed tells the person about a failure when the page is not open,
 *   since `failure` shows only on that page and opening it clears the old one.
 * @returns the address field state and `importLive`, which never rejects: a failure becomes `failure`.
 * @complexity O(1) per call, plus one site creation.
 */
export function useImportWebsite(
  { createSite, openSite, onArchiveImported, onFailureWhileClosed }: {
    createSite: (input: { displayName: string }) => Promise<SiteRecord | undefined>;
    openSite: (input: { site: SiteRecord; adminPage: SiteAdminPage }) => void;
    /** A .tovu.zip or share link became this site. */
    onArchiveImported: (required: { site: ImportedSiteRecord }, options?: {}) => void;
    onFailureWhileClosed: (toast: { message: string; note?: string }) => void;
  },
  { getBridge = runnerInventoryBridge }: { getBridge?: BridgeLookup<'importSiteArchive' | 'cancelSiteImport'> } = {},
): {
  address: string;
  setAddress: (address: string) => void;
  importing: boolean;
  archiveRun: ArchiveRun;
  failure: ImportFailure | null;
  importLive: () => Promise<void>;
  importArchive: (source: ImportArchiveInput) => Promise<void>;
  /** Asks main to stop a running archive import. It ends with no site, or with one that had just finished. */
  cancelArchive: () => Promise<void>;
  /** Call when the page opens; the returned function when it closes. Shaped for `useEffect`. */
  pageOpened: () => () => void;
  /** Shows a message the page itself decided, such as a wrong file type dropped. */
  refuse: (message: string) => void;
  clearFailure: () => void;
} {
  const [address, setAddressState] = useState('');
  const [importing, setImporting] = useState(false);
  const [failure, setFailure] = useState<ImportFailure | null>(null);
  // A ref, not state: the running import reads it when it fails, long after it was started.
  const pageClosed = useRef(false);

  const pageOpened = useCallback(() => {
    pageClosed.current = false;
    return () => { pageClosed.current = true; };
  }, []);
  /** A failure from a run that may have outlived the page. */
  const reportRunFailure = useCallback((failed: ImportFailure) => {
    if (!pageClosed.current) { setFailure(failed); return; }
    onFailureWhileClosed({ message: failed.message, ...(failed.details === '' ? {} : { note: failed.details }) });
  }, [onFailureWhileClosed]);

  const setAddress = useCallback((next: string) => { setAddressState(next); setFailure(null); }, []);
  const clearFailure = useCallback(() => setFailure(null), []);
  const refuse = useCallback((message: string) => setFailure({ message, details: '' }), []);

  const { archiveRun, importArchive, cancelArchive } = useArchiveImport({ getBridge, onArchiveImported, reportRunFailure,
    setFailure, setImporting, setAddressState });

  const importLive = useCallback(async () => {
    const liveAddress = websiteAddress({ text: address });
    if (liveAddress === null) { setFailure(BAD_ADDRESS); return; }
    if (isShareLink({ address: liveAddress })) { await importArchive({ url: liveAddress }); return; }
    setImporting(true);
    setFailure(null);
    try {
      const created = await createSite({ displayName: siteNameFromAddress({ address: liveAddress }) });
      if (created === undefined) return;
      setAddressState('');
      openSite({ site: created, adminPage: { page: 'import', liveAddress } });
    } catch (error) {
      reportRunFailure(importFailure({ error, fallback: CREATE_FAILED }));
    } finally {
      setImporting(false);
    }
  }, [address, createSite, openSite, importArchive, reportRunFailure]);

  return { address, setAddress, importing, archiveRun, failure, importLive, importArchive, cancelArchive, pageOpened, refuse, clearFailure };
}

/**
 * The one error the page shows: the address source's own, else the folder source's.
 * @complexity O(1).
 */
export function importPageError(
  { failure, addError, addDetails }: { failure: ImportFailure | null; addError: string | null; addDetails: string | null },
  _optional: Record<string, never> = {},
): ImportFailure | null {
  if (failure !== null) return failure;
  return addError === null ? null : { message: addError, details: addDetails ?? '' };
}

// The Import page's sources. All end the same way: the new site's tab opens and the Import tab closes.
export function createOpenImported({ openProjectTab, stopImporting }: {
  openProjectTab: import('./use-project-tabs.hooks.js').ProjectTabsState['openProjectTab']; stopImporting: () => void;
}, _options = {}) {
  return ({ id }: { id: string }, { adminPage }: { adminPage?: import('./import-site-entry.js').SiteAdminPage } = {}) => { openProjectTab({ id }, { adminPage }); stopImporting(); };
}

// The Import button, and the web admin's "Open Import in Tovu" (owner, 2026-11-10), which may
// also bring the address it had typed.
export function createOpenImportPage({ clearAddError, liveImport, startImporting }: {
  clearAddError: () => void; liveImport: Pick<ReturnType<typeof useImportWebsite>, "clearFailure">; startImporting: () => void;
}, _options = {}) {
  return () => { clearAddError(); liveImport.clearFailure(); startImporting(); };
}
