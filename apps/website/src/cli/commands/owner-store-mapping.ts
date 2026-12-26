import { ToolInputError } from '@jini-ai/core';
import type { VaultMeta, VaultRecord } from '@jini-ai/core/contracts/vault';
import { sourceControlSavedApiKeyLabels } from '@jini-ai/devops/source-control/site/saved-key-bindings';
import { loadBundledSourceControlProviderRegistry } from '#src/features/source-control/provider-registry';
import { bundledAgentPluginsDir } from '#src/server/runtime/composition/site-paths';

/** A legacy source-control row that cannot become a key (no bundled provider, or no token). The import
 * catches this one class to set that row aside (reported "unreadable") and carry on with the others;
 * any other mapping failure still rejects the import. Its text is fixed and carries nothing from the
 * row. Still a ToolInputError, so existing `instanceof` checks keep working.
 */
export class LegacySourceControlKeyError extends ToolInputError {
  constructor() {
    super({ message: "This older source-control key cannot be imported. Save a replacement in Shared Keys. Details: P25_IMPORT_SOURCE_CONTROL_PAYLOAD; secret values omitted." });
  }
}

interface OwnerApiKeyMapping { kind: VaultRecord['kind']; provider: string | null; label: string; meta: VaultMeta; payload: VaultMeta | null }

/** Source-control aliases become the same custom API-key entry every provider reader resolves. */
export async function mapOwnerApiKey({ row, payload }: { row: Pick<VaultRecord, "kind" | "provider" | "label" | "meta">; payload: VaultMeta | null }, _options = {}): Promise<OwnerApiKeyMapping> {
  const label = row.kind === 'source-control' ? sourceControlSavedApiKeyLabels.get(row.provider ?? '') : undefined;
  if (!label) return { kind: row.kind, provider: row.provider, label: row.label, meta: row.meta, payload };
  const provider = (await loadBundledSourceControlProviderRegistry({ sourceRoot: bundledAgentPluginsDir() })).get({ providerId: row.provider! });
  if (!provider || typeof payload?.token !== 'string') throw new LegacySourceControlKeyError();
  return { kind: 'vendor' as const, provider: null, label,
    meta: { credentialType: 'custom', worksFor: [row.provider!], category: 'source-control',
      baseUrl: provider.descriptor.apiOrigin, additionalHosts: [], username: null }, payload: { token: payload.token } };
}

