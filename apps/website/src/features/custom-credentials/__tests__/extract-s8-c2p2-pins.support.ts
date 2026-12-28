import { invalidatePublishCredentialCompatibility } from '#src/features/deployments/publish-credentials/store';
/**
 * @file Old-entry byte pins for EXTRACT-S8 C2 part 2: the emitted saved-key card, the emitted
 * create card and every registration descriptor of Tovu's old entries, as sha256 of their JSON.
 * The expected hashes are independent of these observers. They were first recorded before
 * the host-input seams so the port tests could prove the wiring preserved emitted bytes.
 * The expected hashes (now {@link REVIEWED_OLD_ENTRY_HASHES}, once a copy in `extract-s8-c2p2-host-inputs.test.ts`) were recorded from these exact
 * functions on the code BEFORE the host-input seams, so equality proves the seams kept the bytes.
 */
import { createHash } from 'node:crypto';
import type { SurfaceEmission, ToolRegistration } from '@jini-ai/core';
import { createSurfaceExchangeStore, SURFACE_DISMISSED_PARAM, type SurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createFakeClock } from '#src/__tests__/support/fake-clock';
import type { ProjectKeysPort } from "@jini-ai/user-management/project-keys/service";
import { AesGcmSecretSealer } from '@jini-ai/platform/secrets';
import { InMemoryKeyring } from '../../webhooks/keyring.env.js';
import { InMemoryCustomCredentialSetRepo } from '../repo.memory.js';
import type { CustomCredentialsToolDeps } from '../tool-registrations.js';
import { buildApiCredentialSaveHandlers, buildCustomCredentialsRegistrations } from '../tool-registrations.js';
import { buildCredentialCopyRegistrations, CREDENTIAL_COPY_TOOL_ID } from '../credential-copy-tool.js';
import { unusedSourceControlWrite } from "#src/features/source-control/__tests__/write-port.support";
import { bindPublishCompatibility } from "@jini-ai/devops/deploy/site/publish-credentials/compatibility-port";

export const sha256 = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The verify and request descriptors retain their reviewed search copy and descriptions,
// including the Basic-auth and audit guidance.
const VERIFIED_OPERATIONS_DESCRIPTOR_SHA256 = 'eaeeb9452ff5db073029997e486529d237127984f26a30abe7650d63b8e454cb';

/** The copy descriptor reflects Shared Keys' support for saved OAuth connections. Both card
 * hashes include the shared CSS contrast fix for required marks and partial outcomes.
 *
 * Recording history, from the copies `extract-s8-c2p2-host-inputs.test.ts` and
 * `extract-s8-c2p2c-ports.test.ts` each carried before sharing this one:
 * Recorded on the unmodified code (Tovu 3aa67be7, before the C2 part 2 seam commit).
 * Recorded on the unmodified code (Tovu 3aa67be7) by the C2 part 2 builder; still required.
 * copyCard and copyDescriptors re-recorded after 0b05623b changed the card and tool descriptions.
 * copyDescriptors re-recorded again for @jini-ai/core 0.7.5: its credential_copy_from_project search
 * metadata gained two queries (0.7.3-next.3 had two); Tovu's own descriptor bytes are unchanged.
 * credentialDescriptors re-recorded for f444caf8 (verify and make_request copy: never infer Basic,
 * every call is audited) and 397d6b29 (Jini 0.7.38: sectioned descriptions, purpose, and two new
 * search entries in @jini-ai/core's credential metadata); approval and schemas are unchanged.
 * Since then copyCard, createCard and copyDescriptors were re-recorded for the OAuth and CSS
 * changes above; credentialDescriptors is unchanged. */
export const REVIEWED_OLD_ENTRY_HASHES = {
  copyCard: '648cd5ef43dd54b2c9ce9469d2902c306cfad26eac60278fd8ef78c46de9944c',
  createCard: 'bc9e991e85e771792f7c68d3ad6d696218ee7201ffefef52c4ca56a97bb193db',
  credentialDescriptors: VERIFIED_OPERATIONS_DESCRIPTOR_SHA256,
  copyDescriptors: '25c254a9da2f09b69d021ed2eedf7ecd6e36972ce9554941ae67a146c8c61c6d',
};

/** A fixed-id exchange store whose timers never fire, so every emitted card is deterministic. */
export function fixedExchanges(prefix: string): SurfaceExchangeStore {
  let next = 0;
  return createSurfaceExchangeStore({ clock: createFakeClock({ startIso: '2026-11-09T00:00:00Z' }),
    idGenerator: { newId: () => { next += 1; return `${prefix}-${next}`; } }, defaultChannel: 'mcp-ui',
    scheduler: { schedule: () => () => undefined } });
}

/** A project-keys port that records its calls; `use` can be made to refuse (a revoked key). */
export function fakeProjectKeys({ log, permission = 'custom-credentials.write', refuseUse = false }: {
  log: string[]; permission?: string; refuseUse?: boolean;
}): ProjectKeysPort {
  return {
    site: { id: 'site-a', name: 'Site A' },
    list: async () => { log.push('list'); return [{ keyId: 'key-a', name: 'Key A', kind: 'custom', usedByThisSite: false, usedBy: [] }]; },
    listChoices: async () => { log.push('listChoices'); return [{ keyId: 'key-a', name: 'Key A', kind: 'custom', usedByThisSite: false, usedBy: [] }]; },
    listGranted: async () => [],
    permissionFor: async ({ keyId }) => { log.push(`permissionFor:${keyId}`); return permission; },
    use: async ({ keyId, use }) => {
      log.push(`use:${keyId}:${use}`);
      if (refuseUse) throw new Error('key no longer exists');
      return { keyId, usedByThisSite: use, usedBy: [], appliesAt: 'now' };
    },
    savedResult: async ({ result }) => result,
  };
}

/** Minimal custom-credential tool deps: an in-memory repo and sealer, and a recording authorize. */
export function credentialToolDeps({ authorizeCalls }: { authorizeCalls: Record<string, unknown>[] }): CustomCredentialsToolDeps {
  const keyring = new InMemoryKeyring();
  let next = 0;
  return {
    loadAuthSchemes: async () => [],
    loadSourceControlProviders: async () => ({ list: () => [], get: () => undefined, refusals: [] }),
    sourceControlWrite: unusedSourceControlWrite(),
    publishCompatibility: bindPublishCompatibility({ invalidatePublishCredentialCompatibility: invalidatePublishCredentialCompatibility, source: {} }),
    workspaceId: 'ws-c2p2', clock: createFakeClock({ startIso: '2026-11-09T00:00:00Z' }),
    customCredentialSetRepo: new InMemoryCustomCredentialSetRepo(),
    siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring }), siteAssistantSecretKeyring: keyring,
    idGen: { newId: () => { next += 1; return `cred-${next}`; } },
    customCredentialsHttpClient: { send: async () => { throw new Error('no network in this pin'); } },
    authorize: async (params: Record<string, unknown>) => { authorizeCalls.push(params); return { allowed: true, reason: 'fixture' }; },
  };
}

export const ctx = (id: string) => ({ executionId: id, principal: { id: 'owner' }, run: { id: 'run' }, input: {}, signal: new AbortController().signal });

/** Opens one card through `invoke`, captures its single emission, then dismisses it. */
export async function captureCard({ exchanges, exchangeId, toolId, invoke }: {
  exchanges: SurfaceExchangeStore; exchangeId: string; toolId: string; invoke: (emitSurface: (emission: SurfaceEmission) => Promise<void>) => Promise<unknown>;
}): Promise<{ emission: SurfaceEmission; result: unknown }> {
  let emission: SurfaceEmission | undefined;
  const result = await invoke(async (emitted) => {
    emission ??= emitted;
    // Answer after the card is out, as a human would; a dismissed card saves and grants nothing.
    setImmediate(() => exchanges.deliver({ exchangeId, principalId: 'owner', params: { [SURFACE_DISMISSED_PARAM]: true } }, { toolId, channel: 'mcp-ui' }));
  });
  if (!emission) throw new Error('no card was emitted');
  return { emission, result };
}

/** The four hashes the old entries must keep: copy card, create card, both descriptor lists. */
export async function oldEntryHashes(): Promise<Record<'copyCard' | 'createCard' | 'credentialDescriptors' | 'copyDescriptors', string>> {
  const copyExchanges = fixedExchanges('copy');
  const copy = buildCredentialCopyRegistrations({ deps: { workspaceId: 'ws-c2p2', ownerPrincipalId: Promise.resolve('owner'),
    projectKeys: fakeProjectKeys({ log: [] }), authorize: async () => ({ allowed: true, reason: 'fixture' }), gatedMutations: { gatewayDeps: {} } },
  surfaces: { surfaceExchanges: copyExchanges } });
  const copyCard = await captureCard({ exchanges: copyExchanges, exchangeId: 'copy-1', toolId: CREDENTIAL_COPY_TOOL_ID,
    invoke: emitSurface => copy[0]!.handler(ctx('copy'), { emitSurface }) });
  const createExchanges = fixedExchanges('create');
  const deps = credentialToolDeps({ authorizeCalls: [] });
  const create = buildApiCredentialSaveHandlers({ routeDeps: deps, surfaces: { surfaceExchanges: createExchanges } }).create;
  const createCard = await captureCard({ exchanges: createExchanges, exchangeId: 'create-1', toolId: 'credential_save',
    invoke: emitSurface => create(ctx('create'), { emitSurface }) });
  const descriptors = (registrations: ToolRegistration[]) => registrations.map(registration => registration.descriptor);
  return {
    copyCard: sha256(copyCard.emission), createCard: sha256(createCard.emission),
    credentialDescriptors: sha256(descriptors(buildCustomCredentialsRegistrations(deps, { surfaceExchanges: createExchanges }))),
    copyDescriptors: sha256(descriptors(copy)),
  };
}
