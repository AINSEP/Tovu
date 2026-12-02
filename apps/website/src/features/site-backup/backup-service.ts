import { createSiteBackupServiceBindings } from "@jini-ai/devops/backup/site/service-bindings";
import { buildAuthorizationHeader } from "@jini-ai/integrations/credentialed-http";
import { normalizeWriteFilePath, validateBranch, validateCommitMessage } from "@jini-ai/integrations/custom-credentials/write-files-validation";
import { resolveDefaultForSourceControl, SourceControlCredentialSecretStoreUnconfiguredError } from "@jini-ai/devops/source-control/site/store";
import { SOURCE_CONTROL_CREDENTIAL_DEPS } from "#src/features/source-control/store";
import { CustomCredentialSecretStoreUnconfiguredError, CustomCredentialValidationError, listCustomCredentials, resolveCustomCredentialByLabel } from "../custom-credentials/index.js";
import { validateRepositoryTarget } from "../custom-credentials/repository-target.js";
import { buildSourceControlProviders, pickSourceControlProviderForApi } from "../source-control/provider-registry.js";
import type { SiteBackupPlanContent } from "./plan-content.js";
import type { SiteBackupSources } from "./sources.js";
import { TOVU_SITE_BACKUP_POLICY, type TovuSiteBackupDeps } from "./host-policy.js";

/** Bind Tovu's credential stores and trusted provider catalog to Jini's shared backup service. */
export const { planSiteBackup, pushSiteBackup } = createSiteBackupServiceBindings<SiteBackupSources, SiteBackupPlanContent, TovuSiteBackupDeps>({
  ...TOVU_SITE_BACKUP_POLICY,
  deps: { CustomCredentialValidationError, normalizeWriteFilePath, validateBranch, validateCommitMessage, buildAuthorizationHeader },
  listCustomCredentials: ({ deps }, input) => listCustomCredentials({ repo: deps.customCredentialSetRepo }, input),
  resolveCustomCredentialByLabel: ({ deps }, input) => resolveCustomCredentialByLabel({ repo: deps.customCredentialSetRepo, sealer: deps.siteAssistantSecretSealer }, input),
  resolveDefaultForSourceControl: ({ deps }, input) => resolveDefaultForSourceControl({ repo: deps.sourceControlCredentialSetRepo!, sealer: deps.siteAssistantSecretSealer, deps: SOURCE_CONTROL_CREDENTIAL_DEPS }, input),
  isSourceControlCredentialSecretStoreUnconfiguredError: (err) => err instanceof SourceControlCredentialSecretStoreUnconfiguredError,
  isCustomCredentialSecretStoreUnconfiguredError: (err) => err instanceof CustomCredentialSecretStoreUnconfiguredError,
  buildSourceControlProviders: ({ deps }) => buildSourceControlProviders({
    load: deps.loadSourceControlProviders,
    workspaceId: deps.workspaceId,
    httpClient: deps.siteBackupHttpClient ?? deps.customCredentialsHttpClient,
    observability: deps.observability,
    ...(deps.siteBackupSleep ? { sleep: deps.siteBackupSleep } : {}),
  }),
  pickSourceControlProviderForApi: ({ providers, baseUrl, noProviderMessage }) => pickSourceControlProviderForApi({ providers, baseUrl }, { noProviderMessage }),
  validateRepositoryTarget,
}, {});
