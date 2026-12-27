/** Browser-safe S3 contract. Values/passphrases travel only toward main; replies are metadata.
 * Shared keys are project references; the old owner store survives only as a read-only import source.
 */
export const OWNER_STORE_CHANNELS = {
  status: 'runner:owner-store:status', list: 'runner:owner-store:list',
  put: 'runner:owner-store:put', delete: 'runner:owner-store:delete', import: 'runner:owner-store:import',
  disconnect: 'runner:owner-store:disconnect',
} as const;
export type OwnerStoreAction = keyof typeof OWNER_STORE_CHANNELS;
type OwnerStoreKind = 'vendor' | 'site-assistant' | 'media-provider' | 'publish-peer' | 'source-control' | 'database-destination' | 'custom' | 'api-connection';

/** The CLI's safe inventory view; no payload, arbitrary meta, envelope or key hints. */
export interface OwnerStoreEntry {
  id: string; kind: OwnerStoreKind; label: string; provider: string | null;
  revision: number; configured: boolean; isDefault: boolean; worksFor: string[];
  sharedOAuth?: boolean; usedBy?: string[]; status?: string;
}
export interface SharedOAuthDisconnectReport {
  id: string; label: string; sites: string[]; revision: number; sourceDigest?: string;
  applied: boolean; status: string; remoteRevocation: 'confirmed' | 'pending' | 'not-needed';
}
interface OwnerStorePutEntry {
  id?: string; kind?: OwnerStoreKind; label: string; provider: string | null;
  meta: Record<string, unknown>; payload: Record<string, unknown>;
  /** null creates; replacing requires id and the last inventory revision. */
  expectedRevision: number | null;
}

/** backup: a passphrase file main picks; owner-store: this profile's legacy owner.db. */
export type LegacyImportSource = 'backup' | 'owner-store';
/** new → imported on apply. already-imported: same id and same secret. conflict: same id with a
 * different secret, or the label is taken. unsupported: a kind or owner project keys cannot hold.
 * rejected: the row could not be mapped or saved.
 */
export interface LegacyImportItem {
  id: string; label: string; kind: OwnerStoreKind; provider: string | null;
  status: 'new' | 'imported' | 'already-imported' | 'conflict' | 'unsupported' | 'rejected';
  reason?: keyof typeof LEGACY_IMPORT_REFUSALS;
}
export const LEGACY_IMPORT_REFUSALS = {
  'different-secret': 'a different key already uses its id',
  'label-taken': 'another project key already uses its name',
  kind: 'this kind of key cannot be a project key yet',
  owner: 'it belongs to another app',
  unreadable: 'it cannot be read here; save a replacement in Shared Keys',
  'source-control-unavailable': 'the older source-control key has no usable token or its provider is unavailable',
  'invalid-meta': 'its saved settings are invalid',
  'invalid-record': 'its saved record is invalid',
  context: 'its saved scope is invalid',
  conflict: 'its id or label is already in use',
} as const;

/** The CLI sends reason codes so arbitrary error messages and secret values never enter feedback. */
export function legacyImportRefusalLines(
  { report }: { report: LegacyImportReport },
  { includeProvider = true }: { includeProvider?: boolean } = {},
): string[] {
  return report.items.flatMap(item => item.reason === undefined ? [] : [
    `• ${includeProvider && item.provider ? `${item.label} (${item.provider})` : item.label}: ${LEGACY_IMPORT_REFUSALS[item.reason]}`,
  ]);
}

/** A site the legacy store copied a key to. Import never touches sites: each keeps its own copy. */
export interface LegacyImportPending { entryId: string; site: string; reason: 'keeps-copy' | 'revoked-copy' }
/** sourceDigest: set for a non-empty source; an apply must name the dry run's digest (else `source-changed`). */
export interface LegacyImportReport { applied: boolean; items: LegacyImportItem[]; pending: LegacyImportPending[]; sourceDigest?: string }
/** none: no owner.db. empty: no entries or grants, safe to delete. available: entries the project
 * lacks. settled: entries exist but nothing new would import.
 */
type LegacyOwnerState = 'none' | 'empty' | 'available' | 'settled';

/** CLI fields exclude userDataDir: main supplies Electron's resolved profile on every call. */
export interface OwnerStoreCliFields {
  status: {}; list: { store?: 'project' }; put: { entry: OwnerStorePutEntry; store?: 'project' };
  delete: { id: string; expectedRevision: number };
  disconnect: { id: string; expectedRevision: number; apply: boolean; expectedDigest?: string };
  import: { source: LegacyImportSource; apply: boolean; filePath?: string; passphrase?: string; expectedDigest?: string };
}
export interface OwnerStoreData {
  status: { legacy: LegacyOwnerState; entries: number; grants: number };
  list: { entries: OwnerStoreEntry[] };
  put: { entry: OwnerStoreEntry };
  delete: { removed: boolean };
  disconnect: SharedOAuthDisconnectReport;
  import: LegacyImportReport;
}
interface OwnerStoreError { code: string; message: string; errorId?: string }
export type OwnerStoreReply<A extends OwnerStoreAction = OwnerStoreAction> =
  | { version: 1; ok: true; action: A; data: OwnerStoreData[A] }
  | { version: 1; ok: false; action: A; error: OwnerStoreError };

/** Renderer supplies secrets and picks a source; main alone chooses filesystem paths. */
export interface OwnerStoreInput {
  status: {}; list: OwnerStoreCliFields['list']; put: OwnerStoreCliFields['put'];
  delete: OwnerStoreCliFields['delete'];
  disconnect: { id: string; expectedRevision: number };
  import: { source: LegacyImportSource; passphrase?: string };
}
/** Exposed as window.tovuOwnerStore. Example: await bridge.list({}, {}). */
export type OwnerStoreBridge = {
  [A in OwnerStoreAction]: (input: OwnerStoreInput[A], options?: {}) => Promise<OwnerStoreReply<A>>;
};
