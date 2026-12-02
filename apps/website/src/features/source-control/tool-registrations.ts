import { SOURCE_CONTROL_CREDENTIAL_WRITE_HOST } from "./store.js";
import { bindSourceControlTools, type SourceControlToolDeps as Deps } from "@jini-ai/devops/source-control/site/tool-registrations";
import { createSourceControlAgentToolCatalog } from "@jini-ai/devops/source-control/site/agent-tools";
import { indexCatalogById } from "@jini-ai/core";
import { commitSiteToSourceControl, previewCommitExport } from "./commit-site.js";
import { switchedOffPluginSentence } from "./provider-registry.js";
import { applyPluginCredentialCard } from "../../contracts/core/plugin-credential-card.js";
import { findPluginCredentialCard } from "@jini-ai/agent-plugins/connect";
import { CREDENTIAL_SAVE_TOOL_ID } from "../../contracts/headless/index.js";
import { credentialText, formatCredentialHint } from '@tovu/contracts/credential-copy';
import { defineSecretCardTool } from '@jini-ai/ui/mcp-ui/secret-card';
import { askThenReport } from "@jini-ai/daemon/surface-exchanges";
import { bindSourceControlCredentials, type BoundSourceControlCredentialSetupDeps, type SourceControlCredentialHost } from "@jini-ai/devops/source-control/site/credential-bindings";

export type SourceControlCredentialSetupDeps = BoundSourceControlCredentialSetupDeps;

const SOURCE_CONTROL_CREDENTIAL_HOST = {
  ...SOURCE_CONTROL_CREDENTIAL_WRITE_HOST, defineSecretCardTool, applyPluginCredentialCard, findPluginCredentialCard, askThenReport,
  credentialSaveToolId: CREDENTIAL_SAVE_TOOL_ID, credentialFormUriHost: "tovu",
  backupRepositoryRules: 'For a site backup, the repository must be private and already have at least one commit (for example a README).',
  credentialText, formatCredentialHint, reportCredentialFailure: (message: string) => console.warn(message),
} satisfies SourceControlCredentialHost;

export const { proposeSourceControlCredential } = bindSourceControlCredentials({ host: SOURCE_CONTROL_CREDENTIAL_HOST }, {});

export const sourceControlAgentToolCatalog = createSourceControlAgentToolCatalog({ credentialSaveToolId: CREDENTIAL_SAVE_TOOL_ID });

const CATALOG_BY_ID = indexCatalogById({ catalog: sourceControlAgentToolCatalog });

export type SourceControlToolDeps = Omit<Deps, keyof typeof SOURCE_CONTROL_CREDENTIAL_HOST | "catalog" | "switchedOffPluginSentence" | "previewCommitExport" | "commitSiteToSourceControl">;

export const { buildSourceControlCredentialHandler, buildSourceControlRegistrations, contributeSourceControlTools } = bindSourceControlTools({
  ...SOURCE_CONTROL_CREDENTIAL_HOST, catalog: CATALOG_BY_ID, switchedOffPluginSentence, previewCommitExport, commitSiteToSourceControl,
}, {});
