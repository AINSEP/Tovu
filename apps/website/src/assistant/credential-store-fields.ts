import type { VaultRecord } from '@jini-ai/core/contracts/vault';
import type { CredentialTokenHint } from "@jini-ai/core/contracts/site/secrets-credential-token";
import { destinationName, keptKeyDestination } from "./credential-destination.js";

function maskedToken(tokenHint: CredentialTokenHint | null) {
  return tokenHint?.last4 ? `••••${tokenHint.last4}` : null;
}

/** Both assistant views expose presence and hints from the same vault snapshot. A key kept for a
 * different destination reads as not set, and `savedKeyFor` names that destination. */
export function credentialViewFields({ record, tokenHint = null }: { record: VaultRecord | null; tokenHint?: CredentialTokenHint | null }, _options = {}) {
  const kept = record?.sealed != null ? keptKeyDestination({ meta: record.meta }) : null;
  if (record && kept) return { isSet: false, masked: null, tokenHint: null, updatedAt: record.updatedAt, savedKeyFor: destinationName(kept) };
  return { isSet: record?.sealed != null, masked: maskedToken(tokenHint),
    tokenHint, updatedAt: record?.updatedAt ?? null };
}

/** Omitted keys preserve envelopes; a new settings-only singleton has no payload. Jini still
 * owns preparation, sealing and CAS; these are the two feature adapters' shared input fields. */
export function credentialWriteFields({ existing, apiKey }: { existing: VaultRecord | null; apiKey: string | undefined }, _options = {}) {
  let payload: { apiKey: string } | null | undefined = existing ? undefined : null;
  if (apiKey !== undefined) payload = { apiKey };
  return { ...(existing ? { id: existing.id } : {}), expectedRevision: existing?.revision ?? null,
    label: existing?.label ?? '',
    payload,
    ...(apiKey === undefined ? {} : { hintToken: apiKey }) };
}
