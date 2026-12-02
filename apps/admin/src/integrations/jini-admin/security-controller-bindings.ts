import type { bindAccessTokens } from "@jini-ai/admin/security/host/hooks/use-access-tokens.hooks";
import { buildCredentialConnectionInput, requiredFieldsFilled, withPromotedDefault, PUBLISH_CREDENTIAL_ROW_LABEL } from "@jini-ai/devops/deploy/react/rules";
import { buildSourceControlConnectionInput, sourceControlProviderInfoFromDescriptor, SOURCE_CONTROL_CREDENTIAL_ROW_LABEL } from "@jini-ai/devops/source-control/react/rules";
import { formatCredentialHint, formatCredentialHints, translateCredentialMessage } from "@tovu/contracts/credential-copy";
import { credentialDraftError } from "@/lib/credential-copy";
import { suggestCredentialWorksFor } from "@jini-ai/platform/secrets/credential-sets/contracts";
import { localizePublishTargets, localizeSourceControlProviders } from "@jini-ai/admin/shell/lib/descriptor-i18n";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { useSerialWrites, useSettlementGeneration } from "@jini-ai/ui/panel-kit";
import { accessTokenExistingRowReadyToSave, accessTokenRowReadyToSave, buildAccessTokenConnectionInput, buildAccessTokenUpdatePatch, classifyAccessTokenSubmitError } from "@jini-ai/integrations/react/credentials/access-token-forms";
import { ApiError, describeApiError } from "@/lib/admin-http/request";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { tSecurity as defaultT } from "@/lib/i18n-common";
import { ACCESS_TOKENS_RESOURCE, ACCESS_TOKEN_CATEGORIES } from "@/features/security/rules";
import { ACCESS_TOKEN_PROVIDER_COPY } from "@/features/security/access-token-copy";
import { defaultAccessTokensPort } from "@/features/security/hooks/access-tokens-dependencies.hooks";
import type { bindOtherCredentials } from "@jini-ai/admin/security/host/hooks/use-other-credentials.hooks";
import { accessTokensLoadErrorMessage, accessTokenSaveErrorMessage } from "@jini-ai/admin/security/security-i18n";
import { OTHER_CREDENTIAL_STORES } from "@/features/security/other-credential-stores";
import { envNamesFact, maskedTailFact, mediaProviderCatalogFrom, mediaProviderLabel, otherCredentialMatchesQuery } from "@jini-ai/integrations/react/credentials/other-credential-stores";
import { defaultOtherCredentialsPort } from "@/features/security/hooks/other-credentials-dependencies.hooks";

/** Tovu ports and copy injected into Jini; controllers and write coordination stay in Jini. */
export const ACCESS_TOKENS_BINDINGS = {
  port: defaultAccessTokensPort,
  hooks: { useLocaleHook: useAdminLocale, useFetchQuery, useSettlementGeneration, useContentRefreshSubscription },
  deps: {
    defaultT,
    ACCESS_TOKENS_RESOURCE, ACCESS_TOKEN_CATEGORIES, ACCESS_TOKEN_PROVIDER_COPY,
    LEGACY_SENTINEL_LABELS: { publish: PUBLISH_CREDENTIAL_ROW_LABEL, "source-control": SOURCE_CONTROL_CREDENTIAL_ROW_LABEL },
    localizePublishTargets, localizeSourceControlProviders, credentialDraftError, describeApiError,
    isApiError: (error): error is ApiError => error instanceof ApiError,
    translateCredentialMessage, requiredFieldsFilled, suggestCredentialWorksFor, sourceControlProviderInfoFromDescriptor,
    buildCredentialConnectionInput, buildSourceControlConnectionInput, accessTokenRowReadyToSave,
    accessTokenExistingRowReadyToSave, buildAccessTokenConnectionInput, buildAccessTokenUpdatePatch,
    classifyAccessTokenSubmitError, withPromotedDefault,
  },
} satisfies Parameters<typeof bindAccessTokens>[0];

export const OTHER_CREDENTIALS_BINDINGS = {
  hooks: { useLocaleHook: useAdminLocale, useSerialWrites, useContentRefreshSubscription },
  deps: {
    port: defaultOtherCredentialsPort, translate: defaultT,
    stores: OTHER_CREDENTIAL_STORES, resource: ACCESS_TOKENS_RESOURCE,
    formatCredentialHint, formatCredentialHints, translateCredentialMessage, credentialDraftError,
    envNamesFact, maskedTailFact, mediaProviderCatalogFrom, mediaProviderLabel, otherCredentialMatchesQuery,
    describeApiError, accessTokensLoadErrorMessage, accessTokenSaveErrorMessage,
  },
} satisfies Parameters<typeof bindOtherCredentials>[0];
