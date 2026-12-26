import { Icon } from "@jini-ai/ui";
import { SecretInput } from "@jini-ai/admin/shell/components/SecretInput/SecretInput";
import { CredentialHint } from "@/components/CredentialHint";
import { LINE_ICON } from "@jini-ai/admin/shell/components/line-icon";
import { VIEWER_TIME_ZONE } from "@jini-ai/admin/shell/lib/viewer-time-zone";
import { asciiSlug } from "@jini-ai/admin/shell/lib/ascii-slug";
import { fieldHelpText, fieldNameHandleSegment } from "@jini-ai/devops/deploy/react/rules";
import { navigateSourceControlTab } from "@jini-ai/admin/source-control/host/SourceControl.hooks";
import { agentHandle } from "@jini-ai/core/agent-handles";

import { useAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { navigate } from "@jini-ai/admin/shell/lib/router";

import { TabBar } from "@jini-ai/admin/react/kit";
import { t } from "./source-control-host-i18n";
import { ProvidersTab } from "@jini-ai/devops/source-control/react/ProvidersTab";
import { SourceControlIcon } from "@jini-ai/devops/source-control/react/source-control-visuals";
import { useWiredSourceControlCredentials } from "./hooks/source-control-credentials-dependencies.hooks";

import { resolveActiveTabId } from '@jini-ai/core/text';
import { SourceControl as SourceControlShell } from "@jini-ai/devops/source-control/react";
/** Host binding for Jini SourceControl, which owns the tab layout and its rationale.
 *  This keeps its own Operations entry because credentials are shared beyond Deployment. */
interface SourceControlProps {
  /** The `?tab=` query value from `panels.tsx`'s `source-control` route (`URLSearchParams.get`
   *  returns `null` when the param is absent). */
  tabId?: string | null;
  useSourceControlCredentialsHook?: () => ReturnType<typeof useWiredSourceControlCredentials>;
  useDefaultCredentialsHook?: typeof useWiredSourceControlCredentials;
  useAdminLocaleHook?: (required: Record<string, never>, optional?: Record<string, never>) => string;
}

/** Adapts the host locale hook (optional port positional arg) to the Jini shell's
 *  `(required, optional?)` hook contract, so the real hook is still the injected default. */
function useShellAdminLocale(_required: Record<string, never>, _optional: Record<string, never> = {}): string {
  return useAdminLocale();
}

/** The admin stylesheet classes the neutral source-control view takes (its pre-move class names). */
const SOURCE_CONTROL_CLASSES = { page: "page", pageHeader: "page-header", pageHeaderText: "page-header-text", pageKicker: "page-kicker", pageTitle: "page-title", pageDescription: "page-description" } as const;

export function SourceControl({
  useAdminLocaleHook = useShellAdminLocale, useSourceControlCredentialsHook, useDefaultCredentialsHook = useWiredSourceControlCredentials, ...props
}: SourceControlProps) {
  // Providers subscribes with no arguments. Its controller owns the translated copy.
  const useProviderLocale = () => useAdminLocaleHook({}, {});
  const useCredentials = useSourceControlCredentialsHook ?? (() => useDefaultCredentialsHook({ useAdminLocaleHook: useProviderLocale }));
  return (
    <SourceControlShell
      tabId={props.tabId}
      useAdminLocaleHook={useAdminLocaleHook}
      classes={SOURCE_CONTROL_CLASSES}
      t={t}
      resolveActiveTabId={resolveActiveTabId}
      TabBar={TabBar}
      onTabChange={({ nextTabId }) => navigateSourceControlTab({ nextTabId, navigate })}
      providerIcon={<SourceControlIcon size={16} lineIcon={LINE_ICON} />}
      providers={<ProvidersTab useSourceControlCredentialsHook={useCredentials} useAdminLocaleHook={useProviderLocale} navigate={navigate} viewerTimeZone={VIEWER_TIME_ZONE} CredentialHint={CredentialHint} kit={{ SecretInput, Icon }} lineIcon={LINE_ICON} fieldHelpText={fieldHelpText} fieldNameHandleSegment={({ fieldName }) => fieldNameHandleSegment({ fieldName, asciiSlug })} copy={{ providersRegionLabel: "Connect a source-control account so Tovu can read and later push to your repositories", storedTokenHint: "Stored encrypted on the server. Once saved, Tovu never displays it again." }} />}
      headerAttrs={agentHandle({ handle: "source-control-header" }, {
        role: "region",
        label: "Source Control panel header — connect a git account so Tovu can read and later push to your repositories",
      })}
      copy={{
        descriptionKey: "Connect an account so Tovu can read your repositories, and push to them later. This doesn't turn your content into git-versioned files.",
        providerTabHandleLabel: "Switch to the Providers tab — connect a plugin-provided source control host so Tovu can read (and later push to) your repositories",
      }}
    />
  );
}
