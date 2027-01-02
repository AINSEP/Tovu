import type { VaultMeta, VaultRecord } from "@jini-ai/core/contracts/vault";
import { DEFAULT_PROVIDER_PRESETS } from "@jini-ai/integrations/media-providers/catalog";

/**
 * @file Where a saved assistant key is meant to be sent. A key belongs to the provider and address
 * it was saved for. When settings move elsewhere the key is kept but not used, and `keyProvider` /
 * `keyBaseUrl` remember its destination until the settings match again or a new key replaces it.
 */

export interface CredentialDestination {
  /** The visitor chat's provider, or the execution assistant's protocol. */
  provider: string;
  baseUrl: string | null;
}

function trimAddress({ url }: { url: string | null | undefined }, _optional = {}): string {
  return (url ?? "").trim().replace(/\/+$/, "");
}

function presetAddress({ provider }: { provider: string }, _optional = {}): string | null {
  return DEFAULT_PROVIDER_PRESETS.find(preset => preset.protocol === provider)?.baseUrl || null;
}

/** The address requests actually go to: the saved one, else the provider's default. */
function fullAddress({ provider, baseUrl }: CredentialDestination, _optional = {}): string {
  return trimAddress({ url: baseUrl || presetAddress({ provider }) });
}

/** The destination of a key that the current settings no longer point at, or `null`. */
export function keptKeyDestination({ meta }: { meta: VaultMeta | undefined }, _optional = {}): CredentialDestination | null {
  if (typeof meta?.keyProvider !== "string") return null;
  return { provider: meta.keyProvider, baseUrl: (meta.keyBaseUrl as string | null | undefined) ?? null };
}

/** The address for the next write. An omitted address follows the provider and never carries over
 * to a different one. A new key without an address takes that provider's default. A first save has
 * no address to move away from, so an omitted one stays unset. */
export function nextBaseUrl(
  { requested, provider, current, kept, hasNewKey, isFirstSave }: {
    requested: string | undefined; provider: string; current: CredentialDestination;
    kept: CredentialDestination | null; hasNewKey: boolean; isFirstSave: boolean;
  },
  _optional = {},
): string | null {
  if (requested !== undefined) return requested;
  if (provider === current.provider) return current.baseUrl;
  if (hasNewKey || isFirstSave) return null;
  if (kept?.provider === provider && kept.baseUrl) return kept.baseUrl;
  return presetAddress({ provider });
}

/** Records or clears the kept key's destination for the next write. The key itself is untouched.
 * @complexity O(preset count); no I/O. */
export function bindKeyDestination(
  { meta, existing, current, next, hasNewKey }: {
    meta: VaultMeta; existing: VaultRecord | null; current: CredentialDestination;
    next: CredentialDestination; hasNewKey: boolean;
  },
  _optional = {},
): VaultMeta {
  const bound = { ...meta };
  delete bound.keyProvider;
  delete bound.keyBaseUrl;
  if (hasNewKey || existing?.sealed == null) return bound;
  const origin = keptKeyDestination({ meta: existing.meta }) ?? current;
  if (origin.provider === next.provider && fullAddress(origin) === fullAddress(next)) return bound;
  return { ...bound, keyProvider: origin.provider, keyBaseUrl: origin.baseUrl };
}

/** A plain name for a destination. Only the host of an unlisted address is shown.
 * @complexity O(preset count); no I/O. */
export function destinationName(destination: CredentialDestination, _optional = {}): string {
  const address = fullAddress(destination);
  const preset = DEFAULT_PROVIDER_PRESETS.find(candidate =>
    candidate.protocol === destination.provider && trimAddress({ url: candidate.baseUrl }) === address);
  if (preset) return preset.title;
  const host = URL.canParse(address) ? new URL(address).host : "";
  return host ? `${destination.provider} (${host})` : destination.provider;
}
