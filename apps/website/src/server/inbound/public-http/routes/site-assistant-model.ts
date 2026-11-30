import type { Express } from "express";
import { isPublicAssistantEnabled } from "#src/assistant/public-assistant-settings";
import { resolvePublicAssistantAvailability } from "#src/assistant/public-assistant-availability";
import type { SiteAssistantErrorReporter } from "#src/assistant/site/public-errors";
import type { RouteDeps } from "#src/server/routes/types";

type ModelReadDeps = Pick<RouteDeps, "assistantSettingsReady" | "settingsRepo" | "getEffective" |
  "workspaceId" | "siteAssistantCredentialRepo" | "siteAssistantSecretSealer">;

/** Public display metadata only. Reuse the chat readiness owner so env/admin credentials cannot
 * advertise a model the visitor route will never run. Never serialize the credential object.
 * @complexity O(1) settings/credential reads; no provider requests. */
export function registerSiteAssistantModel({ app, deps, reportError }: {
  app: Express; deps: ModelReadDeps; reportError: SiteAssistantErrorReporter;
}, _optional = {}): void {
  app.get("/api/site-assistant/model", async (_req, res) => {
    // Open/close refreshes and owner edits must not reuse browser/proxy metadata snapshots.
    res.setHeader("Cache-Control", "no-store");
    try {
      await deps.assistantSettingsReady;
      const enabled = await isPublicAssistantEnabled({ settingsRepo: deps.settingsRepo, getEffective: deps.getEffective },
        { workspaceId: deps.workspaceId });
      if (!enabled) { res.status(404).json({ model: null }); return; }
      const availability = await resolvePublicAssistantAvailability({ repo: deps.siteAssistantCredentialRepo,
        sealer: deps.siteAssistantSecretSealer, workspaceId: deps.workspaceId },
      { onCredentialFailure: ({ error }) => { reportError({ code: "unavailable", diagnostic: error }); } });
      if (!availability.ready) { res.status(404).json({ model: null }); return; }
      res.json({ model: availability.credential.model!.trim() });
    } catch (error) {
      reportError({ code: "unavailable", diagnostic: error });
      res.status(503).json({ model: null });
    }
  });
}
