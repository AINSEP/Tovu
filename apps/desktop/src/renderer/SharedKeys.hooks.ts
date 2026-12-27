/** Metadata-only Shared Keys state. Secrets are passed through once and never enter React state. */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { legacyImportRefusalLines, type LegacyImportReport, type OwnerStoreBridge, type OwnerStoreEntry, type OwnerStoreReply, type SharedOAuthDisconnectReport } from '../contracts/owner-store.js';

const FAILED = 'Shared Keys could not finish the request. Refresh the key list and submit the secure form again. Details: OWNER_STORE_OPERATION_FAILED; secret values omitted.';

/** Fixed copy ignores arbitrary reply/transport messages that might contain submitted secrets.
 * @complexity O(1); no effects.
 */
function failureText({ code, errorId }: { code: string; errorId?: string }, _options = {}): string {
  const messages: Record<string, string> = {
    'recovery-required': 'The older key store needs its original owner.key. Restore it, or import a backup.',
    'invalid-backup': 'Check the encrypted backup and passphrase.',
    'invalid-input': 'Complete the saved key form and submit it again. Details: OWNER_STORE_INVALID_INPUT; secret values omitted.',
    conflict: 'This key changed. Refresh before replacing it.',
    'key-in-use': 'This key is still granted to a site. Revoke its site grants before deleting it. Details: P25_KEY_IN_USE; secret values omitted.',
    cancelled: 'The import was cancelled.',
    'source-changed': 'This saved connection or its sites changed. Refresh and review the disconnect again.',
    timeout: 'The operation timed out. Refresh before retrying.',
  };
  const text = messages[code] ?? FAILED;
  return errorId && /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/.test(errorId) ? `${text} Reference ${errorId}.` : text;
}

/** Past this many, the keys an import left behind are counted instead of listed, so the line stays short. */
const MAX_NOT_IMPORTED_LISTED = 5;

/** The keys an import left behind, one line each: the label and why, in the wording main's confirmation
 * uses. Labels only, never a provider or any secret. Empty when nothing was refused.
 * @complexity O(i) for i report items.
 */
function notImportedText({ report }: { report: LegacyImportReport }, _options = {}): string {
  const lines = report.items.flatMap(item => item.reason === undefined ? [] : [`• ${item.label}: ${LEGACY_IMPORT_SKIPPED[item.reason]}`]);
  if (lines.length === 0) return '';
  const more = lines.length - MAX_NOT_IMPORTED_LISTED;
  return ['', 'Not imported:', ...lines.slice(0, MAX_NOT_IMPORTED_LISTED), ...(more > 0 ? [`• and ${more} more`] : [])].join('\n');
}

/** Import feedback counts the report; sites never change, so their copies are only mentioned. A key the
 * import refused is named with its reason, whether or not anything else imported.
 * @complexity O(i) for i report items; no effects or payload reads.
 */
function importText({ report }: { report: LegacyImportReport }, _options = {}): string {
  const imported = report.items.filter(item => item.status === 'imported').length;
  const importedAny = report.applied && imported > 0;
  const keys = importedAny ? `Imported ${imported} key${imported === 1 ? '' : 's'}.` : 'Nothing new to import.';
  const summary = importedAny && report.pending.length ? `${keys} Sites that had copies keep them.` : keys;
  const refusals = legacyImportRefusalLines({ report });
  return refusals.length ? `${summary} Not imported: ${refusals.join(' ')}` : summary;
}

/** Fixed copy per action; a save never claims any site uses or received the key.
 * @complexity O(i) for an import report; O(1) otherwise.
 */
function successText({ reply }: { reply: Extract<OwnerStoreReply, { ok: true }> }, _options = {}): string {
  if (reply.action === 'import') return importText({ report: reply.data as LegacyImportReport });
  if (reply.action === 'disconnect') {
    const result = reply.data as SharedOAuthDisconnectReport;
    return result.remoteRevocation === 'confirmed' ? 'Stopped on every site on this Mac. The provider confirmed revocation.'
      : 'Stopped on every site on this Mac. Provider revocation has not been confirmed. Independent local connections remain connected.';
  }
  return reply.action === 'put' ? 'Saved to your project. Site usage is unavailable in this version.' : 'Done.';
}

/** One inventory read per open/refresh; one in-flight action, including refresh after mutations.
 * @param input Explicit renderer bridge; undefined handles stale preloads without IPC.
 * @returns Metadata, fixed feedback and an action runner. No secret or passphrase is retained.
 * @complexity O(e) inventory memory for e entries; one bounded main-process request at a time.
 * @example useSharedKeys({ bridge: ownerStoreBridge({}) }, {})
 */
export function useSharedKeys({ bridge }: { bridge: OwnerStoreBridge | undefined }, _options = {}) {
  const [entries, setEntries] = useState<OwnerStoreEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const mounted = useRef(false);

  /** Metadata refresh errors withdraw the inventory so stale revisions cannot be replaced. */
  const read = useCallback(async () => {
    if (!bridge) return;
    const reply = await bridge.list({ store: 'project' }, {});
    if (!mounted.current) return;
    if (!reply.ok) {
      setEntries([]); setLoaded(false); setError(failureText(reply.error)); return;
    }
    setEntries(reply.data.entries); setLoaded(true);
  }, [bridge]);

  /** Ref guard closes the same-render double-click gap; opaque throws never reach UI/logs. */
  const run = useCallback(async ({ action }: { action?: () => Promise<OwnerStoreReply> } = {}, _options = {}) => {
    /** Only completed actions refresh inventory; cancelled or unmounted replies stop here. */
    async function refreshAfterAction({ action }: { action?: () => Promise<OwnerStoreReply> }, _options = {}): Promise<void> {
      if (action) {
        const reply = await action();
        if (!mounted.current) return;
        if (!reply.ok) { setError(failureText(reply.error)); return; }
        setMessage(successText({ reply }));
      }
      await read();
    }
    if (!bridge || pending.current) return;
    pending.current = true;
    setBusy(true); setError(''); setMessage('');
    try {
      await refreshAfterAction({ action });
    } catch {
      if (mounted.current) { setEntries([]); setLoaded(false); setError(FAILED); }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [bridge, read]);

  useEffect(() => {
    mounted.current = true;
    void run();
    return () => { mounted.current = false; };
  }, [run]);
  return { entries, loaded, busy, message, error, available: bridge !== undefined, run };
}

/** Build the submit action for KeyForm. */
export function createKeyFormSubmit({ bridge, state, entry }: { bridge: OwnerStoreBridge; state: ReturnType<typeof useSharedKeys>; entry?: OwnerStoreEntry }, _options = {}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const provider = String(fields.get('provider')).trim();
    const replacement = entry ? { id: entry.id, kind: entry.kind, label: entry.label, provider: entry.provider,
      expectedRevision: entry.revision, meta: {}, payload: { token: String(fields.get('token')) } } : {
      kind: 'vendor' as const, label: String(fields.get('label')).trim(), provider,
      expectedRevision: null, meta: { credentialType: 'vendor', worksFor: [provider] },
      payload: { vendorId: provider, token: String(fields.get('token')) },
    };
    const input = { store: 'project' as const, entry: replacement };
    form.reset();
    void state.run({ action: () => bridge.put(input, {}) });
  };
  return submit;
}

/** Build the submit action for ProviderKeyForm. */
export function createProviderKeyFormSubmit({ bridge, state, entry }: { bridge: OwnerStoreBridge; state: ReturnType<typeof useSharedKeys>; entry: OwnerStoreEntry }, _options = {}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem('secrets') as HTMLInputElement;
    let secrets: Record<string, string>;
    try {
      secrets = JSON.parse(input.value);
      if (!secrets || Array.isArray(secrets) || typeof secrets !== 'object' || !Object.values(secrets).every(value => typeof value === 'string')) throw new Error();
    } catch { input.setCustomValidity('Enter a JSON object with secret field names and their new text values.'); input.reportValidity(); return; }
    input.setCustomValidity('');
    form.reset();
    void state.run({ action: () => bridge.put({ store: 'project', entry: { id: entry.id, kind: entry.kind, label: entry.label, provider: entry.provider,
      expectedRevision: entry.revision, meta: {}, payload: { secrets } } }, {}) });
  };
  return submit;
}

/** Build the submit action for ImportForm. */
export function createImportFormSubmit({ bridge, state }: { bridge: OwnerStoreBridge; state: ReturnType<typeof useSharedKeys> }, _options = {}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const passphrase = String(new FormData(form).get('passphrase'));
    form.reset();
    void state.run({ action: () => bridge.import({ source: 'backup', passphrase }, {}) });
  };
  return submit;
}
