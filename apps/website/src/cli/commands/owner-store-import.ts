import { isDeepStrictEqual } from "node:util";
import type { LegacyOwnerSnapshot } from "@jini-ai/platform/secrets/legacy-owner";
import type { VaultArchiveEntry, SecretsVaultService } from "@jini-ai/platform/secrets/credential-sets";
import { ToolInputError } from "@jini-ai/core";
import { VaultError, type VaultSummary } from "@jini-ai/core/contracts/vault";
import type { ProjectKeyTransaction } from "@jini-ai/core/contracts/site/project-key-attachments";

/** @file The one explicit legacy import: owner-store entries (from owner.db or a passphrase backup)
 * become project keys. It never touches a site, never attaches a key, never deletes or rewrites the
 * source, and never changes a default: every row is saved non-default (`isDefault: false` opts out of
 * the vault's first-row rule), so neither a project default nor a site's effective selection moves.
 */

export type LegacyImportStatus = "new" | "imported" | "already-imported" | "conflict" | "unsupported" | "rejected";
export type LegacyImportReason = "different-secret" | "label-taken" | "kind" | "owner"
  | "source-control-unavailable" | "unreadable" | "invalid-meta" | "invalid-record" | "context" | "conflict";
export interface LegacyImportItem {
  id: string; label: string; kind: string; provider: string | null; status: LegacyImportStatus; reason?: LegacyImportReason;
}
export interface LegacyImportPending { entryId: string; site: string; reason: "keeps-copy" | "revoked-copy" }
// A type alias, not an interface: the CLI reply carries it as Record<string, unknown>.
// sourceDigest (the CLI adds it for a non-empty source): what an apply must name to confirm this plan.
export type LegacyImportReport = { applied: boolean; items: LegacyImportItem[]; pending: LegacyImportPending[]; sourceDigest?: string };
export const EMPTY_IMPORT: LegacyImportReport = Object.freeze({ applied: false, items: [], pending: [] }) as LegacyImportReport;

/** Owner-store kinds the import writes. The legacy store could also hold site-assistant and
 * database-destination rows; the project CHECK (`0001_project_credential_kinds`) rejects both, so
 * they are refused by name here rather than failing (or vanishing) inside the write. publish-peer and
 * media-provider rows pass that CHECK, but no project reader or site key picker uses them yet, so
 * they are listed as unsupported too instead of landing as keys nothing can select.
 */
const PROJECT_KINDS: ReadonlySet<string> = new Set(["vendor", "source-control"]);

/** What the label index compares: a project row, or an entry this import already plans to write. */
type LabelKey = Pick<VaultSummary, "kind" | "provider" | "label">;

interface ProjectTarget { vault: SecretsVaultService; workspaceId: string; transaction: ProjectKeyTransaction; rows: VaultSummary[] }

type EntryMapper = (entry: VaultArchiveEntry) => Promise<VaultArchiveEntry>;
type PlannedEntry = { entry: VaultArchiveEntry; item: LegacyImportItem };

/** Plan every entry (always a dry run first), then, only with `apply`, write the `new` ones in one
 * project transaction. An existing id counts as already imported only when kind, binding, provider,
 * label, metadata and the decrypted payload all match; otherwise it is a conflict and stays as it is.
 * The first eligible row reserves its id and label. Known row refusals are reported safely.
 * @param required The validated legacy snapshot and the opened project vault with its current rows.
 * @param optional apply: write the plan; default false (dry run). mapEntry maps a source row before planning.
 * @returns Per-entry outcomes plus every recorded site destination, reported pending (sites keep copies).
 * @throws Unexpected errors from the write; the transaction rolls back every row.
 * @complexity O(n * r) for n entries against r project rows, plus one decrypt per id match.
 * @example const report = await importLegacyKeys({ snapshot, target }, { apply: false });
 */
export async function importLegacyKeys({ snapshot, target }: { snapshot: LegacyOwnerSnapshot; target: ProjectTarget },
  { apply = false, mapEntry, unreadable }: { apply?: boolean; mapEntry?: EntryMapper; unreadable?: ReadonlySet<string> } = {}): Promise<LegacyImportReport> {
  const planned: PlannedEntry[] = [];
  const ids = new Set<string>();
  const labels = new Set<string>();
  for (const source of snapshot.entries) {
    const row = await prepareEntry({ source, target, mapEntry, unreadable });
    if (row.item.status === "new") reserveEntry({ row, ids, labels });
    planned.push(row);
  }
  const fresh = planned.filter(({ item }) => item.status === "new");
  if (apply && fresh.length > 0) {
    await target.transaction({ run: async () => {
      for (const row of fresh) await applyEntry({ row, target });
    } });
  }
  const items = planned.map(({ item }) => item);
  return { applied: items.some(item => item.status === "imported"), items, pending: pendingSites({ snapshot }) };
}

async function prepareEntry({ source, target, mapEntry, unreadable }: { source: VaultArchiveEntry; target: ProjectTarget; mapEntry?: EntryMapper; unreadable?: ReadonlySet<string> }): Promise<PlannedEntry> {
  if (unreadable?.has(source.id)) return { entry: source, item: { ...itemIdentity({ entry: source }), status: "unsupported", reason: "unreadable" } };
  let entry = source;
  try {
    if (mapEntry) entry = await mapEntry(source);
  } catch (error) {
    if (!(error instanceof ToolInputError)) throw error;
    return { entry: source, item: { ...itemIdentity({ entry: source }), status: "rejected", reason: "source-control-unavailable" } };
  }
  return { entry, item: await planEntry({ entry, target }) };
}

function reserveEntry({ row, ids, labels }: { row: PlannedEntry; ids: Set<string>; labels: Set<string> }): void {
  const { entry, item } = row;
  const labelKey = JSON.stringify([entry.kind, entry.provider, entry.label]);
  if (ids.has(entry.id)) {
    row.item = { ...item, status: "conflict", reason: "different-secret" };
  } else if (labels.has(labelKey)) {
    row.item = { ...item, status: "conflict", reason: "label-taken" };
  } else {
    ids.add(entry.id);
    labels.add(labelKey);
  }
}

/** The vault keeps a masked last-four and length only when it is handed the token itself. Without
 * them a saved key never matches the same key saved from another site, which then stores a duplicate.
 */
export function tokenHint({ payload }: { payload: unknown }, _optional = {}): { hintToken?: string } {
  const token = (payload as { token?: unknown } | null | undefined)?.token;
  // Provider-state payloads nest their secrets and have no single token to mask.
  return typeof token === "string" ? { hintToken: token } : {};
}

async function applyEntry({ row, target }: { row: PlannedEntry; target: ProjectTarget }): Promise<void> {
  const { entry, item } = row;
  try {
    // These are insert-only, non-default writes. A rejected row has no other rows to undo.
    await target.vault.put({ id: entry.id, kind: entry.kind, ownerKey: entry.ownerKey, binding: entry.binding,
      provider: entry.provider, label: entry.label, meta: entry.meta, payload: entry.payload, isDefault: false,
      expectedRevision: null, workspaceId: target.workspaceId, principalId: null, ...tokenHint({ payload: entry.payload }) });
    row.item = { ...item, status: "imported" };
  } catch (error) {
    if (!(error instanceof VaultError)) throw error;
    row.item = { ...item, status: "rejected", reason: error.code };
  }
}

function itemIdentity({ entry }: { entry: VaultArchiveEntry }) {
  const { id, label, kind, provider } = entry;
  return { id, label, kind, provider };
}

/** One entry's outcome. Refusals are explicit and named; nothing is silently dropped. */
async function planEntry({ entry, target }: { entry: VaultArchiveEntry; target: ProjectTarget }): Promise<LegacyImportItem> {
  const item = itemIdentity({ entry });
  if (!PROJECT_KINDS.has(entry.kind)) return { ...item, status: "unsupported", reason: "kind" };
  // Project rows are host-owned (CHECK owner_key = 'tovu'); a plugin-owned legacy row cannot move.
  if (entry.ownerKey !== "tovu") return { ...item, status: "unsupported", reason: "owner" };
  const existing = target.rows.find(row => row.id === entry.id);
  if (existing) return await sameKey({ entry, existing, target }) ? { ...item, status: "already-imported" } : { ...item, status: "conflict", reason: "different-secret" };
  if (target.rows.some(row => labelTaken({ entry, row }))) return { ...item, status: "conflict", reason: "label-taken" };
  return { ...item, status: "new" };
}

/** Same identity, metadata and decrypted payload: importing again would change nothing. */
async function sameKey({ entry, existing, target }: { entry: VaultArchiveEntry; existing: VaultSummary; target: ProjectTarget }): Promise<boolean> {
  const identity = [existing.kind, existing.binding, existing.provider, existing.label];
  if (!isDeepStrictEqual(identity, [entry.kind, entry.binding, entry.provider, entry.label]) || !isDeepStrictEqual(existing.meta, entry.meta)) return false;
  const stored = await target.vault.get({ id: existing.id, kind: existing.kind, ownerKey: "tovu", binding: existing.binding,
    workspaceId: target.workspaceId, principalId: null });
  return isDeepStrictEqual(stored?.payload ?? null, entry.payload);
}

/** The project's vendor/source-control label index (`secrets_vault_group_label`): one label per kind
 * and provider group (every imported row is host-owned and principal-free). A dry run reports it
 * instead of letting the write's rollback fail every row. `row` is a project row or an earlier
 * entry of this same import.
 */
function labelTaken({ entry, row }: { entry: VaultArchiveEntry; row: LabelKey }): boolean {
  return row.kind === entry.kind && row.provider === entry.provider && row.label === entry.label;
}

/** Every recorded destination of an entry in this snapshot: active grants keep their copy, and a
 * revoked copy whose cleanup never finished may still sit on that site.
 */
function pendingSites({ snapshot }: { snapshot: LegacyOwnerSnapshot }): LegacyImportPending[] {
  const ids = new Set(snapshot.entries.map(entry => entry.id));
  return [
    ...snapshot.grants.filter(row => ids.has(row.entryId)).map(row => ({ entryId: row.entryId, site: row.consumerId, reason: "keeps-copy" as const })),
    ...snapshot.revocations.filter(row => ids.has(row.entryId)).map(row => ({ entryId: row.entryId, site: row.consumerId, reason: "revoked-copy" as const })),
  ];
}
