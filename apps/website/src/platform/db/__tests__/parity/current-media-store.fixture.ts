/** Adapt the archived transcript's call shape to the current media store and Tovu vault policy. */
import { createHash } from 'node:crypto';
import * as store from '@jini-ai/cms/media/site/provider-credential-store';
import { MEDIA_PROVIDERS } from '@jini-ai/integrations/media-providers/catalog';
import { CredentialInputError, CREDENTIAL_MESSAGES, normalizeCredentialToken } from '@jini-ai/platform/secrets/credential-token';
import { assertCredentialFreeField } from '#src/contracts/core/credential-token';
import { createTovuStoreVault, parseTovuStoreMeta } from '#src/platform/secrets/vault-kinds';
import { createHostMediaProviderRegistry } from '#src/features/media-generation/host-media-providers';

const bindings = {
  vaultPolicy: { ownerKey: 'tovu', legacyIds: { grok: ['xai-grok-imagine'] },
    parseMeta: ({ meta }: { meta: unknown }) => parseTovuStoreMeta({ kind: 'media-provider', meta }) as { baseUrl: string | null; model: string | null } },
  credentialPolicy: { assertCredentialFreeField, normalizeCredentialToken },
  builtInProviderIds: new Set(MEDIA_PROVIDERS.map(provider => provider.id)),
  providerCatalog: createHostMediaProviderRegistry(),
  credentialInputMessage: ({ error }: { error: unknown }) => error instanceof CredentialInputError ? error.message : undefined,
  storageMessage: CREDENTIAL_MESSAGES.storage,
  sha256Hex: ({ text }: { text: string }) => createHash('sha256').update(text).digest('hex'),
  createVault: (required: Omit<Parameters<typeof createTovuStoreVault>[0], 'kind'>) => createTovuStoreVault({ ...required, kind: 'media-provider' }),
};

type ReadDeps = Omit<Parameters<typeof store.getMediaProviderCredentials>[0]['deps'], keyof typeof bindings>;
type SaveDeps = Omit<Parameters<typeof store.saveMediaProviderCredentials>[0]['deps'], keyof typeof bindings>;
type ResolveDeps = Omit<Parameters<typeof store.resolveMediaProviderCredential>[0]['deps'], keyof typeof bindings>;

export const currentMediaStore = {
  ...store,
  getMediaProviderCredentials: (deps: ReadDeps, input: { workspaceId: string }) =>
    store.getMediaProviderCredentials({ deps: { ...bindings, ...deps }, ...input }),
  saveMediaProviderCredentials: (deps: SaveDeps, input: Parameters<typeof store.saveMediaProviderCredentials>[0]['input']) =>
    store.saveMediaProviderCredentials({ deps: { ...bindings, ...deps }, input }),
  resolveMediaProviderCredential: (deps: ResolveDeps, input: { workspaceId: string; providerId: string }) =>
    store.resolveMediaProviderCredential({ deps: { ...bindings, ...deps }, ...input }),
};
