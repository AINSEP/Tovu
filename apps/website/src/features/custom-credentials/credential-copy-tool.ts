import type { CredentialCopyRequired } from "@jini-ai/integrations/credentialed-http/tools";
import { buildFormSurface } from "@jini-ai/ui/mcp-ui/surfaces";
import { askThenReport } from "@jini-ai/daemon/surface-exchanges";
import { createCredentialCopyRegistrations } from "@jini-ai/integrations/credentialed-http/tools";
import { type AgentToolDefinition, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from '@jini-ai/core';
import type { AssistantSurfaceDeps } from '@jini-ai/core/contracts/site/daemon-surface-exchanges';
import { toolMetadata } from '@jini-ai/core/tool-metadata/custom-credentials';
import type { CredentialCopyToolHost } from '@jini-ai/integrations/credentialed-http/tools';
import { tovuCredentialCardIdentity } from './tovu-credential-card-identity.js';

export const CREDENTIAL_COPY_TOOL_ID = 'credential_copy_from_project';
const NEW_KEY = ':new-key';

/** Trusted host ports: the owner inventory is rendered only inside the principal-bound card. */
export type CredentialCopyToolDeps = CredentialCopyRequired;
export const catalog: AgentToolDefinition[] = [{ name: CREDENTIAL_COPY_TOOL_ID,
  description:
    'Open an owner-only approval picker to attach a Shared Key or a key saved on another site of this installation to the current site.\n' +
    'Use when: the installation owner wants to reuse an already-saved API key or OAuth connection from Shared Keys or another local site on this site.\n' +
    "Don't use when: entering a brand-new key directly without checking shared keys (use credential_save instead) or listing credentials already on this site (use content_read.custom_credential instead).\n" +
    'Arguments: Takes no arguments; pass an empty object {} (no selections, site identity, or secrets may be supplied by the model).\n' +
    'Returns: The approved { credentialId } on selection, or { granted: false, reason } where reason is "dismissed", "interrupted", or "nothing-to-pick"; choosing "Enter a new key" opens the standard credential save card.\n' +
    'Side effects: Shows an owner-only picker card; on approval, shares the chosen key (adding a site key to Shared Keys first) and attaches it to this site.\n' +
    'Fails when: authorization denies non-owner callers or callers lacking system.write, or throws ToolInputError if any input fields are passed, the session is not allowed, Shared Keys cannot open, the chosen key is no longer offered, or no interactive confirmation channel exists.\n' +
    'Keywords: reuse saved key, shared keys, copy credential. Example requests: "Use an API key I already saved on another site"; "Pick a key from Shared Keys for this website".',
  sideEffects: 'mutates-durable-state', authorization: { permission: 'system.write' },
  inputSchema: { type: 'object', additionalProperties: false, properties: {} } }];
export const credentialCopyDerivedRisk: DerivedRiskByToolId = new Map([[CREDENTIAL_COPY_TOOL_ID, 'mutates-durable-state']]);

/** Tovu's saved-key card: its ids, paths, words, and the actual surface helpers. */
const TOVU_CREDENTIAL_COPY_HOST: CredentialCopyToolHost = {
  vocabulary: { toolId: CREDENTIAL_COPY_TOOL_ID, domain: 'credential-copy', catalogModule: 'features/custom-credentials/credential-copy-tool.ts',
    ownerPermission: 'system.write', newKeyValue: NEW_KEY, cardPath: 'use-saved-key' },
  cardIdentity: tovuCredentialCardIdentity, catalog, metadata: toolMetadata, derivedRisk: credentialCopyDerivedRisk,
  messages: {
    ownerOnly: 'Use the installation owner’s session to choose a saved key.',
    instanceRefused: 'Using saved keys is not allowed for this session. Sign in as the installation owner.',
    unexpectedField: 'Choose one saved key in this card. No site identity or secret can be submitted.',
    notOffered: 'This saved key is no longer offered. Open Use a saved key again.',
    inputNotEmpty: 'Use a saved key accepts only {}. Choose the key in the human card.',
    keysUnavailable: 'Shared Keys could not open. Open the normal key card to save a key for this site.',
    needsInteractive: 'Using a saved key requires an interactive confirmation channel. Open this action in chat.',
    cardTitle: 'Use a saved key or connection on this site', siteLabel: 'Site', siteFallback: 'This site',
    // A site key is added to Shared Keys on approval; say so, the owner is approving it.
    cardDescription: 'A key saved on another site is added to Shared Keys first. This site can use only the one you choose.',
    emptyCardDescription: 'No saved keys yet on this computer. Enter a new key to save one.',
    lockedLabel: ({ names }) => `Can't use yet: ${names.join('; ')}`,
    outcomes: {
      dismissed: 'The owner closed the card without choosing a key.',
      interrupted: 'The run ended before the owner chose a key.',
      nothingToPick: 'No saved keys were available to pick from.',
    },
    fieldLabel: 'Shared Keys', fieldPlaceholder: 'Choose a key', newKeyLabel: 'Enter a new key',
    submitLabel: 'Use this key', cancelLabel: 'Cancel',
  },
  protocol: { askThenReport, buildFormSurface },
};

/** Tovu's old entry: the same registrations, bound to Tovu's saved-key card host inputs. */
export function buildCredentialCopyRegistrations({ deps, surfaces, saveNew }: {
  deps: CredentialCopyToolDeps; surfaces: AssistantSurfaceDeps; saveNew?: ToolHandler;
}, _optional = {}): ToolRegistration[] {
  return createCredentialCopyRegistrations({ deps, surfaces, host: TOVU_CREDENTIAL_COPY_HOST }, saveNew ? { saveNew } : {});
}
