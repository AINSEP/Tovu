import { isDeepStrictEqual } from "node:util";
import { ToolInputError } from "@jini-ai/core";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import { mediaProviderSetRevision, removeMediaProvider, type MediaProviderCredentialRowDeps } from "@jini-ai/cms/media/site/provider-credential-store";
import { MEDIA_CREDENTIAL_BINDINGS } from "#src/platform/secrets/media-provider-credentials";
import { CREDENTIAL_SAVE_TOOL_ID } from "../../contracts/headless/index.js";
import { assertCredentialFreeField } from '../../contracts/core/credential-token.js';
import { CREDENTIAL_MESSAGES } from '@jini-ai/platform/secrets/credential-token';
import { credentialText, formatCredentialHint } from '@tovu/contracts/credential-copy';
import { defineSecretCardTool } from '@jini-ai/ui/mcp-ui/secret-card';
import { askThenReport } from '@jini-ai/daemon/surface-exchanges';
import { getMediaProviderCredentials, saveMediaProviderCredentials } from "@jini-ai/cms/media/site/provider-credential-store";
import type { CredentialPrep, CredentialSaved, ProposalResult, saveMediaCredential } from '@jini-ai/cms/media/site-generation/providers-tools';

const CREDENTIAL_SAVE_FAILURE = 'Nothing was saved. Check the key and the server credential store, then try again.';

export const mediaProviderHost = {
  getMediaProviderCredentials: (deps, input) => getMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...deps }, workspaceId: input.workspaceId }),
  saveProviders: ({ deps, workspaceId }, { providers }) => saveMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...deps }, input: { workspaceId, providers } }),
  assertCredentialFreeField,
  credentialText,
  formatCredentialHint,
  secureCard: ({ ctx, surfaces, prep, save, result, outcome }, optional) => {
    const card = defineSecretCardTool<CredentialPrep, CredentialSaved, ProposalResult>({
      toolId: CREDENTIAL_SAVE_TOOL_ID,
      prepare: async () => prep,
    form: ({ prep }) => ({
      title: `Connect ${prep.provider.label}`,
      description: prep.reason ?? 'Type the API key directly into this form. The assistant never sees it.',
      submitLabel: 'Save provider key',
      fields: [{ kind: 'string', name: 'apiKey', label: 'API key', secret: true, required: !prep.configured, allowBlank: prep.configured }],
    }),
      save: ({ values, signal }) => save({ value: values.apiKey as string, signal }),
      result,
      outcome,
    }, {
    uriHost: 'tovu',
    text: { noEmitter: 'media_propose_provider_credential requires an interactive form channel. Nothing was saved.', saveFailure: CREDENTIAL_SAVE_FAILURE },
    safeError: err => {
      const id = Object.entries(CREDENTIAL_MESSAGES).find(([, text]) => err instanceof Error && text === err.message)?.[0];
      return id ? credentialText({ id: id as keyof typeof CREDENTIAL_MESSAGES, locale: prep.locale }) : undefined;
    },
    logFailure: metadata => console.warn(JSON.stringify(metadata)),
    });
    return card.handler({ surfaceExchanges: surfaces.surfaceExchanges, askThenReport })(ctx, optional);
  },
} satisfies Parameters<typeof saveMediaCredential>[0]['host'];

type ProviderRepo = MediaProviderCredentialRowDeps["repo"];
interface MediaProviderDeleteHostDeps {
  workspaceId: string;
  authorize: AuthorizeFn;
  mediaProviderCredentialRepo: ProviderRepo;
}

export interface MediaProviderDeletePorts {
  workspaceId: string;
  authorize: AuthorizeFn;
  prepareRemoval(required: { providerId: string }): Promise<{ providerId: string; remove(): Promise<void> }>;
}

/** Validate and freeze one provider row without resolving its secret. */
export function bindMediaProviderDelete({ deps }: { deps: MediaProviderDeleteHostDeps }, _optional = {}): MediaProviderDeletePorts {
  return { workspaceId: deps.workspaceId, authorize: input => deps.authorize(input), prepareRemoval: ({ providerId }) =>
    prepareProviderRemoval({ providerId, workspaceId: deps.workspaceId, repo: deps.mediaProviderCredentialRepo }),
  };
}

async function prepareProviderRemoval({ providerId, workspaceId, repo }: { providerId: string; workspaceId: string; repo: ProviderRepo }, _optional = {}): ReturnType<MediaProviderDeletePorts["prepareRemoval"]> {
  // The route's provider-row parser is internal to CMS; apply the same ID bounds before the card.
  const wellFormed = providerId.trim() !== "" && providerId.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(providerId);
  // A credential-shaped ID is refused with the same words, so the refusal never echoes the value.
  if (!wellFormed || !orFallbackSync({ work: () => { assertCredentialFreeField({ value: providerId, field: "providerId" }); return true; }, fallback: false, step: "Check a provider ID holds no credential" })) {
    throw new ToolInputError({ message: "Choose a provider ID from media_list_providers." });
  }
  const rows = await repo.listByWorkspaceId({ workspaceId });
  const find = (records: readonly (typeof rows)[number][]) => records.find(row => row.providerId === providerId);
  const row = find(rows);
  if (!row) throw new ToolInputError({ message: "No credential is saved for that provider. Check media_list_providers." });
  const snapshot = structuredClone(row);
  const revision = mediaProviderSetRevision({ records: [row], sha256Hex: MEDIA_CREDENTIAL_BINDINGS.sha256Hex });
  const guarded: ProviderRepo = {
    listByWorkspaceId: (input) => repo.listByWorkspaceId(input),
    replaceWorkspace: ({ plan, ...input }) => repo.replaceWorkspace({ ...input, plan: ({ existing }) => {
      // Compare inside Jini's atomic planner, so a rotation between approval and the write cannot be lost.
      const current = find(existing);
      if (!current || !isDeepStrictEqual({ ...current }, snapshot) ||
          mediaProviderSetRevision({ records: [current], sha256Hex: MEDIA_CREDENTIAL_BINDINGS.sha256Hex }) !== revision) {
        throw new ToolInputError({ message: "The provider credential changed while confirmation was open. Request a new approval; nothing was deleted." });
      }
      return plan({ existing });
    } }),
  };
  return { providerId, remove: async () => {
    await removeMediaProvider({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: guarded }, workspaceId, providerId });
  } };
}
