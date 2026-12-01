import { useIntegrationsRedirect } from "@jini-ai/admin/screens/integrations/hooks/use-integrations-redirect.hooks";

/** Old Workspace bookmarks replace history with the Workspace settings tab. */
export function useWorkspaceRedirect(_required = {}, _optional = {}): void {
  useIntegrationsRedirect({ defaultRoutePath: "/settings?tab=workspace" });
}
