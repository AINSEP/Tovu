import { InMemoryVaultRepo, SecretsVaultService } from "@jini-ai/platform/secrets/credential-sets";
import { VaultError, type VaultMeta, type VaultRepoPort } from "@jini-ai/core/contracts/vault";
import { credentialTokenHint } from "@jini-ai/platform/secrets/credential-token";
import { byVaultLabel, createTovuVaultKinds } from "#src/platform/secrets/vault-kinds";
import { VaultPublishContentPeerRepo as PeerRegistryVaultRepo, type PublishContentPeerVaultBinding, type PublishContentPeerRepoPort } from "@jini-ai/cms/publish/content/peer-registry";

/**
 * @file Host binding for the publish-content peer registry (`@jini-ai/cms/publish/content/peer-registry`).
 *
 * Jini owns peer CRUD, the read model and the decrypt boundary; this file holds only the values
 * Tovu installs already wrote their peer rows under, plus the platform vault lifecycle that seals
 * and opens them. Callers import the operations from Jini directly and get these values through
 * the repository they already pass (`deps.repo`).
 */

const peerKinds = createTovuVaultKinds({ policy: {
  validateMeta: ({ meta }) => meta,
} });

/**
 * Tovu's publish-peer vault wiring. `kind` and `ownerKey` are AT-REST VALUES, bound into every sealed
 * peer key's AAD: changing either one makes every saved peer credential on every install fail to
 * open (pinned by `__tests__/peers.sealed-at-rest.pin.test.ts`). Never change them.
 */
export const publishPeerVaultBinding: PublishContentPeerVaultBinding = {
  kind: "publish-peer",
  ownerKey: "tovu",
  parseMeta: ({ meta }) => peerKinds.metaParsers["publish-peer"]({ meta: meta as VaultMeta }),
  createService: options => new SecretsVaultService({ ...options, metaParsers: peerKinds.metaParsers }),
  tokenHint: ({ token }) => credentialTokenHint({ token }),
  compareByLabel: byVaultLabel,
};

/** The SQL/any-vault peer repository, bound to Tovu's at-rest peer scope. */
export class VaultPublishContentPeerRepo extends PeerRegistryVaultRepo {
  constructor({ vault }: { vault: VaultRepoPort }, _options = {}) { super({ vault, binding: publishPeerVaultBinding }); }
}

/** Same facade as SQL, backed by Jini's memory adapter rather than a second lifecycle. */
export class InMemoryPublishContentPeerRepo extends VaultPublishContentPeerRepo {
  constructor(_required = {}, _options = {}) { super({ vault: new InMemoryVaultRepo({}) }); }
}


/** During grant changes the registry needs manual peers' labels for collision checks, but only a
 * keyless row represents an address it can reconnect. Keep the full records available to peer CRUD.
 */
export function connectedPeerRepo({ repo }: { repo: PublishContentPeerRepoPort }, _options = {}): PublishContentPeerRepoPort {
  const { vault, binding } = repo;
  const guardedVault: VaultRepoPort = {
    find: vault.find.bind(vault),
    list: vault.list.bind(vault),
    patchMeta: vault.patchMeta.bind(vault),
    async put(input, options) {
      if (input.expectedRevision !== null) await requireKeylessPeer({ vault, record: input.record });
      return vault.put(input, options);
    },
    async delete(input, options) {
      await requireKeylessPeer({ vault, record: input });
      return vault.delete(input, options);
    },
  };
  const connected = new PeerRegistryVaultRepo({ vault: guardedVault, binding });
  return {
    vault: guardedVault,
    binding,
    insert: connected.insert.bind(connected),
    update: connected.update.bind(connected),
    delete: connected.delete.bind(connected),
    findById: repo.findById.bind(repo),
    listByWorkspace: async (input, options) => (await repo.listByWorkspace(input, options)).map(row =>
      row.sealed === null ? row : { ...row, baseUrl: "" }),
  };
}

/** Recheck at the storage boundary. The vault's revision check covers a key saved concurrently
 * between this read and the conditional write.
 */
async function requireKeylessPeer({ vault, record }: { vault: VaultRepoPort; record: { workspaceId: string; id: string } }): Promise<void> {
  const current = await vault.find(record);
  if (!current || current.sealed !== null) throw new VaultError({ code: "conflict" });
}
