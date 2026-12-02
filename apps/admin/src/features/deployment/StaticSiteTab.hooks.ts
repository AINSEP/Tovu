import type { StaticSiteTabBinding } from "@jini-ai/devops/deploy/react/StaticSiteTab";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { translateCredentialMessage } from "@tovu/contracts/credential-copy";
import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { localizePublishTargets } from "@jini-ai/admin/shell/lib/descriptor-i18n";
import {
  exportLoadErrorMessage, exportPollErrorMessage, exportTriggerErrorMessage,
  publishLoadErrorMessage, publishPollErrorMessage, publishPreviewErrorMessage, publishTriggerErrorMessage,
  publishCredentialSaveErrorMessage, publishCredentialsLoadErrorMessage,
  publishCredentialSelectErrorMessage, publishCredentialVerifyErrorMessage,
} from "@jini-ai/admin/deployment/deployment-i18n";
import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { describeApiError } from "@/lib/admin-http/request";
import { classifyCredentialSubmitError } from "@/lib/shell-collaborators";
import { credentialDraftError } from "@/lib/credential-copy";
import { defaultStaticExportPort } from "./hooks/static-export-dependencies.hooks";
import { defaultStaticPublishPort } from "./hooks/static-publish-dependencies.hooks";
import { defaultPublishCredentialsPort } from "./hooks/publish-credentials-dependencies.hooks";
import { t as translateForStaticSiteTab } from "./deployment-host-i18n";

/** Keep HTTP ports, locale, refresh subscription, errors and timers with this host; Jini composes
 * the controllers once, outside render, without choosing any host collaborators. */
export const STATIC_SITE_CONTROLLER_BINDINGS = {
  staticExport: {
    hooks: { useLocaleHook: useAdminLocale, useFetchQuery, useContentRefreshSubscription },
    deps: {
      port: defaultStaticExportPort, translate: translateForStaticSiteTab, describeApiError,
      exportLoadErrorMessage, exportPollErrorMessage, exportTriggerErrorMessage,
      setTimeout, clearTimeout,
    },
  },
  staticPublish: {
    hooks: { useLocaleHook: useAdminLocale, useFetchQuery },
    deps: {
      port: defaultStaticPublishPort, translate: translateForStaticSiteTab, localizePublishTargets, describeApiError,
      publishLoadErrorMessage, publishPollErrorMessage, publishPreviewErrorMessage, publishTriggerErrorMessage,
      errorRedactionOptions: TOVU_ERROR_REDACTION_OPTIONS, setTimeout, clearTimeout,
    },
  },
  publishCredentials: {
    hooks: { useLocaleHook: useAdminLocale, useFetchQuery },
    deps: {
      port: defaultPublishCredentialsPort, translate: translateForStaticSiteTab,
      classifyCredentialSubmitError, translateCredentialMessage, credentialDraftError, describeApiError,
      publishCredentialSaveErrorMessage, publishCredentialsLoadErrorMessage,
      publishCredentialSelectErrorMessage, publishCredentialVerifyErrorMessage,
    },
  },
} satisfies Pick<StaticSiteTabBinding, "staticExport" | "staticPublish" | "publishCredentials">;

/** Bind this screen's copy to the current locale. */
export function createStaticSiteTabTranslator({ locale }: { locale: string }, _options = {}) {
  return (key: string): string => translateForStaticSiteTab({ locale, key });
}

