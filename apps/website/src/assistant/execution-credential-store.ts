import { nowIso as readNowIso, type Clock as ClockPort, type ISODateTime, type UUID } from "@jini-ai/core/primitives";
import type { VaultRecord } from "@jini-ai/core/contracts/vault";
import type { SealedSecret } from "@jini-ai/platform/secrets";
import type { KeyringPort } from "@jini-ai/core/contracts/vault";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import type { CredentialTokenHint } from "@jini-ai/core/contracts/site/secrets-credential-token";
import { assistantVaultId, assistantVaultRepo, createAssistantVault, readAssistantVault, writeAssistantVault } from "./assistant-vault.js";
import {
  commitExecutionCredential, executionProviderRowId, executionVaultContext, readExecutionCredentialRows,
  selectExecutionCredentialRow, type ExecutionCredentialSelection,
} from "./execution-credential-selection.js";
import { credentialViewFields } from './credential-store-fields.js';
import { bindKeyDestination, keptKeyDestination, nextBaseUrl } from './credential-destination.js';

/** The admin session principal owns this feature contract. Jini owns vault persistence and
 * JSON sealing. Omitted keys preserve envelopes; clearing retains settings. Legacy AAD is opened
 * only during boot normalization/recovery (ADR-058 amendment, S3a). */
export interface AdminExecutionCredentialRecord {
  workspaceId: UUID;
  principalId: UUID;
  protocol: string;
  providerId: string | null;
  baseUrl: string | null;
  model: string | null;
  maxTokens: number | null;
  sealed: SealedSecret | null;
  /** `••••<last 4 chars>` — precomputed at write time. `null` iff `sealed` is `null`. */
  masked: string | null;
  /** Compatibility marker: 2 = vault AAD/JSON; 0 = no stored key. Legacy AAD belongs to boot. */
  aadVersion: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** Persistence for {@link AdminExecutionCredentialRecord}, scoped by `(workspaceId, principalId)`
 *  together — every method requires both, so there is no query shape that can return one admin's
 *  row for another admin's id. `upsert` always writes the full row; `clearKey` is a narrower
 *  partial update because deleting the key must not disturb the other fields. */
export interface AdminExecutionCredentialRepoPort {
  findByWorkspaceAndPrincipal(required: { workspaceId: UUID; principalId: UUID }): Promise<AdminExecutionCredentialRecord | null>;
  upsert(record: AdminExecutionCredentialRecord): Promise<void>;
  /** No-op if no row exists for `(workspaceId, principalId)` — idempotent, not an error to delete an
   *  already-unset key. */
  clearKey(input: ExecutionCredentialSelection & { updatedAt: ISODateTime }): Promise<void>;
}

/** The read model every route in this feature returns — never contains key material, only whether
 *  one is set and what it ends in. */
interface AdminExecutionCredentialView {
  isSet: boolean;
  masked: string | null;
  tokenHint?: CredentialTokenHint | null;
  protocol: string;
  providerId: string | null;
  baseUrl: string | null;
  model: string | null;
  maxTokens: number | null;
  updatedAt: ISODateTime | null;
  /** Set only while a saved key is kept for a protocol or address other than the current one. */
  savedKeyFor?: string;
}

function toView({ record, tokenHint = null }: { record: VaultRecord | null; tokenHint?: CredentialTokenHint | null }, _options = {}): AdminExecutionCredentialView {
  return { ...credentialViewFields({ record, tokenHint }),
    ...executionMetadata({ input: {}, meta: record?.meta ?? {} }), providerId: record?.provider ?? null };
}

function executionMetadata({ input, meta }: { input: Pick<SetExecutionCredentialInput, "protocol" | "baseUrl" | "model" | "maxTokens">; meta: VaultRecord["meta"] }, _options = {}) {
  return { protocol: input.protocol ?? meta.protocol as string ?? "anthropic",
    baseUrl: input.baseUrl ?? meta.baseUrl as string | null ?? null,
    model: input.model ?? meta.model as string | null ?? null,
    // Not `??`: `null` is a deliberate "remove the limit"; only an omitted field keeps the stored one.
    maxTokens: input.maxTokens !== undefined ? input.maxTokens : meta.maxTokens as number | null ?? null };
}

function executionSettings({ input, existing }: { input: SetExecutionCredentialInput; existing: VaultRecord | null }, _options = {}) {
  const stored = existing?.meta ?? {};
  const saved = executionMetadata({ input: {}, meta: stored });
  const current = { provider: saved.protocol, baseUrl: saved.baseUrl };
  const next = executionMetadata({ input, meta: stored });
  const hasNewKey = input.apiKey !== undefined;
  const baseUrl = nextBaseUrl({ requested: input.baseUrl, provider: next.protocol, current, kept: keptKeyDestination({ meta: stored }), hasNewKey, isFirstSave: existing === null });
  return bindKeyDestination({
    meta: { ...stored, ...next, baseUrl }, existing, current, next: { provider: next.protocol, baseUrl }, hasNewKey,
  });
}

interface ExecutionCredentialReadDeps { repo: AdminExecutionCredentialRepoPort; sealer?: SecretSealerPort; }

/** Metadata survives an unavailable key; hints open the same snapshot at most once. */
export async function getExecutionCredential(deps: ExecutionCredentialReadDeps, input: ExecutionCredentialSelection): Promise<AdminExecutionCredentialView> {
  const repo = assistantVaultRepo({ repo: deps.repo });
  const rows = await readExecutionCredentialRows({ repo, scope: input });
  const record = selectExecutionCredentialRow({ rows, providerId: input.providerId });
  if (!record) return toView({ record: null });
  return toView(await readAssistantVault({ repo, context: executionVaultContext(input), sealer: deps.sealer }, { record }));
}

export class ExecutionCredentialValidationError extends Error {}

/** Thrown when a caller supplies a new `apiKey` but the site key
 *  (`TOVU_SITE_KEY`) is unavailable — fail-closed, mirroring
 *  `SiteAssistantSecretStoreUnconfiguredError`. Distinct from
 *  {@link ExecutionCredentialValidationError} so the route can map it to its own `503
 *  SECRET_STORE_UNCONFIGURED` response rather than a `400`. */
export class ExecutionCredentialSecretStoreUnconfiguredError extends Error {}

interface ExecutionCredentialWriteDeps extends ExecutionCredentialReadDeps {
  sealer: SecretSealerPort;
  keyring: KeyringPort;
  clock: ClockPort;
}

interface SetExecutionCredentialInput {
  workspaceId: UUID;
  principalId: UUID;
  /** Omitted = leave the stored key untouched. Empty string is rejected (use DELETE to clear). */
  apiKey?: string;
  protocol?: string;
  providerId?: string | null;
  baseUrl?: string;
  model?: string;
  /** Omitted = keep the stored limit; `null` = remove it. */
  maxTokens?: number | null;
}

function assertValidExecutionCredentialApiKey({ apiKey }: { apiKey: string | undefined }, _optional = {}): void {
  if (apiKey !== undefined && apiKey.trim().length === 0) {
    throw new ExecutionCredentialValidationError("apiKey must not be empty — use DELETE to clear it");
  }
}

/** {@link setExecutionCredential}'s `protocol`/`baseUrl`/`model` string checks, split out purely to
 *  keep that function's validation under the shop complexity ceiling. */
function assertValidExecutionCredentialStringFields(input: Pick<SetExecutionCredentialInput, "protocol" | "baseUrl" | "model">): void {
  for (const [field, value] of [
    ["protocol", input.protocol],
    ["baseUrl", input.baseUrl],
    ["model", input.model],
  ] as const) {
    if (value !== undefined && typeof value !== "string") {
      throw new ExecutionCredentialValidationError(`${field} must be a string`);
    }
  }
}

/** {@link setExecutionCredential}'s `providerId` check, split out purely to keep that function's
 *  validation under the shop complexity ceiling. */
function assertValidExecutionCredentialProviderId({ providerId }: { providerId: string | null | undefined }, _optional = {}): void {
  if (providerId !== undefined && providerId !== null && typeof providerId !== "string") {
    throw new ExecutionCredentialValidationError("providerId must be a string or null");
  }
}

/** {@link setExecutionCredential}'s `maxTokens` check, split out purely to keep that function's
 *  validation under the shop complexity ceiling. */
function assertValidExecutionCredentialMaxTokens({ maxTokens }: { maxTokens: number | null | undefined }, _optional = {}): void {
  if (maxTokens !== undefined && maxTokens !== null && !(typeof maxTokens === "number" && maxTokens > 0)) {
    throw new ExecutionCredentialValidationError("maxTokens must be a positive number");
  }
}

/** Runs every {@link SetExecutionCredentialInput} validation, in the same order as the original
 *  inline checks, before any write. Split out of {@link setExecutionCredential} purely to keep
 *  that function's complexity under the shop ceiling — behavior (including message text and
 *  ordering) is unchanged. */
function assertValidSetExecutionCredentialInput(input: SetExecutionCredentialInput): void {
  assertValidExecutionCredentialApiKey({ apiKey: input.apiKey });
  assertValidExecutionCredentialStringFields(input);
  assertValidExecutionCredentialProviderId({ providerId: input.providerId });
  assertValidExecutionCredentialMaxTokens({ maxTokens: input.maxTokens });
}

/** A provider switch keeps the old envelope under its original identity. An omitted provider
 * edits the active credential, while an omitted key preserves only the selected provider's key. */
export async function setExecutionCredential(deps: ExecutionCredentialWriteDeps, input: SetExecutionCredentialInput): Promise<AdminExecutionCredentialView> {
  assertValidSetExecutionCredentialInput(input);
  const repo = assistantVaultRepo({ repo: deps.repo });
  const context = executionVaultContext(input);
  const rows = await readExecutionCredentialRows({ repo, scope: input });
  const active = selectExecutionCredentialRow({ rows });
  const existing = selectExecutionCredentialRow({ rows, providerId: input.providerId });
  const providerId = input.providerId === undefined ? active?.provider ?? null : input.providerId;
  const { record, tokenHint } = await writeAssistantVault({
    deps, context, apiKey: input.apiKey,
    unconfigured: ({ detail }) => new ExecutionCredentialSecretStoreUnconfiguredError(
      input.apiKey && detail.includes(input.apiKey) ? "Admin execution credential storage is unavailable" : detail,
    ),
    settings: ({ existing }) => ({
      provider: providerId,
      meta: executionSettings({ input, existing }),
    }),
  }, {
    target: {
      existing,
      // Concurrent first saves contend on the same identity, even for different providers.
      newId: () => active ? executionProviderRowId({ principalId: input.principalId, providerId }) : assistantVaultId({ context }),
      commit: commitExecutionCredential({ repo, active }),
    },
  });
  return toView({ record, tokenHint });
}

/** Explicitly clear only the selected envelope, leaving all provider settings in place. */
export async function deleteExecutionCredential({ deps, ...input }: { deps: ExecutionCredentialReadDeps & { clock: ClockPort } } & ExecutionCredentialSelection, _optional: Record<string, never> = {}): Promise<AdminExecutionCredentialView> {
  await deps.repo.clearKey({ ...input, updatedAt: readNowIso({ clock: deps.clock }) });
  return getExecutionCredential(deps, input);
}

interface ResolvedAdminExecutionCredential {
  apiKey: string;
  protocol: string;
  providerId: string | null;
  baseUrl: string | null;
  model: string | null;
  maxTokens: number | null;
}

/** Runtime fail-closed read: one indexed singleton lookup and at most one Jini open. Metadata and
 * payload come from one snapshot, so rotation cannot return a half-replaced credential. */
export async function resolveExecutionCredential({ deps, input, endpoint }: { deps: { repo: AdminExecutionCredentialRepoPort; sealer: SecretSealerPort }; input: ExecutionCredentialSelection; endpoint?: string }, { onDecryptFailure = () => {} }: { onDecryptFailure?: (required: { error: unknown }, optional?: Record<string, never>) => void } = {},
): Promise<ResolvedAdminExecutionCredential | null> {
  if (!input.principalId) return null;
  try {
    const context = executionVaultContext(input);
    const repo = assistantVaultRepo({ repo: deps.repo });
    const rows = await readExecutionCredentialRows({ repo, scope: input });
    const row = selectUsableExecutionRow({ rows, providerId: input.providerId, endpoint });
    if (!row) return null;
    // Open the selected snapshot, so rotation cannot change the endpoint after selection.
    const snapshot = Object.create(repo) as typeof repo;
    snapshot.find = async () => row;
    const opened = await createAssistantVault({ ...deps, repo: snapshot, context }).get({ ...context, id: row.id });
    if (typeof opened?.payload?.apiKey !== "string") return null;
    const { summary, payload } = opened;
    return { apiKey: payload!.apiKey as string, protocol: summary.meta.protocol as string, providerId: summary.provider,
      baseUrl: summary.meta.baseUrl as string | null, model: summary.meta.model as string | null,
      maxTokens: summary.meta.maxTokens as number | null, };
  } catch (error) { onDecryptFailure({ error }); return null; }
}

function selectUsableExecutionRow({ rows, providerId, endpoint }: {
  rows: VaultRecord[]; providerId: ExecutionCredentialSelection["providerId"]; endpoint: string | undefined;
}): VaultRecord | null {
  const selected = selectExecutionCredentialRow({ rows, providerId });
  const row = findExecutionCredentialForEndpoint({ rows, selected, endpoint });
  return row && !keptKeyDestination({ meta: row.meta }) ? row : null;
}

/** Use the active credential on its own endpoint. An inactive credential is eligible only when
 * the requested endpoint identifies exactly one saved key. The probe still checks the endpoint
 * against the snapshot that was actually opened. */
function findExecutionCredentialForEndpoint(
  { rows, selected, endpoint }: { rows: VaultRecord[]; selected: VaultRecord | null; endpoint: string | undefined }, _optional = {},
): VaultRecord | null {
  if (endpoint === undefined) return selected;
  const normalize = (url: unknown) => typeof url === "string" ? url.trim().replace(/\/+$/, "") : null;
  const requested = normalize(endpoint);
  if (normalize(selected?.meta.baseUrl) === requested) return selected;
  const matches = rows.filter(row => row.sealed !== null && !keptKeyDestination({ meta: row.meta }) && normalize(row.meta.baseUrl) === requested);
  return matches.length === 1 ? matches[0]! : selected;
}
