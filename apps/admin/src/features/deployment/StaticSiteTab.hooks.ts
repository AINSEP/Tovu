import { useLayoutEffect, useState } from "react";
import { bindStaticPublish } from "@jini-ai/devops/deploy/react/hooks/use-static-publish.hooks";
import type { StaticSiteTabBinding } from "@jini-ai/devops/deploy/react/StaticSiteTab";
import { adminFailureNow, TOVU_ADMIN_ERROR_OPTIONS } from "@/lib/admin-error-options";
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
      errorRedactionOptions: TOVU_ADMIN_ERROR_OPTIONS, now: adminFailureNow, setTimeout, clearTimeout,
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


type PreviewConnection = (target: string) => { id?: string };
interface ProjectPreviewOptions {
  currentConnection?: PreviewConnection;
  triggerPublish?: typeof defaultStaticPublishPort.triggerPublish;
}

function bindProjectPreview({ currentConnection, triggerPublish }: ProjectPreviewOptions, _optional = {}) {
  // Updated after the form commits, read only by its Preview click.
  let projectName = "";
  const binding = STATIC_SITE_CONTROLLER_BINDINGS.staticPublish;
  const usePublish = bindStaticPublish({ ...binding, deps: { ...binding.deps,
    port: { ...binding.deps.port, triggerPublish: triggerPublish ?? binding.deps.port.triggerPublish, getPublishPreview: config => binding.deps.port.getPublishPreview(
      config.fields.customDomain
        ? { ...config, fields: { ...config.fields, projectName, ...credentialField({ id: currentConnection?.(config.target).id }) } }
        : config,
    ) },
  } });
  return { usePublish, setProjectForPreview: (value: string) => { projectName = value; } };
}

/** Jini's readiness preview passes descriptor fields only. Bind the same project label the form
 * publishes with so the existing preview action can do the authenticated custom-domain read. */
export function useProjectAwareStaticPublish(_required?: Record<string, never>, options: ProjectPreviewOptions = {}) {
  const [{ usePublish, setProjectForPreview }] = useState(() => bindProjectPreview(options));
  const controller = usePublish({});
  const { configValues, projectName, selectedTarget } = controller;
  const customDomain = configValues.customDomain ?? "";
  useLayoutEffect(() => setProjectForPreview(selectedTarget?.projectName === undefined ? selectedTarget?.id ?? "" : projectName),
    [projectName, selectedTarget, setProjectForPreview]);
  function setProjectName(value: string) {
    controller.setProjectName(value);
    // The shared controller already fences in-flight replies whenever a config field is edited.
    if (customDomain.trim()) controller.setConfigField({ name: "customDomain", value: customDomain });
  }
  const needsProject = Boolean(customDomain.trim() && selectedTarget?.projectName && !projectName.trim());
  return { ...controller, canPreview: controller.canPreview && !needsProject, setProjectName };
}

function credentialField({ id }: { id?: string }, _optional = {}): Record<string, string> {
  return id === undefined ? {} : { credentialId: id };
}
