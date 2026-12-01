import { askThenReport } from "@jini-ai/daemon/surface-exchanges";
import { defineSecretCardTool } from "@jini-ai/ui/mcp-ui/secret-card";
import { bindCredentialedRequestPort } from "@jini-ai/integrations/custom-credentials/credential-ports";
import type { CustomCredentialToolHost } from "@jini-ai/integrations/credentialed-http/tools";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { EgressRefusedError } from "#src/platform/http/index";
import { makeCredentialedRequest, probeCredentialConnection, resolveRequestTarget, verifyCustomCredential } from "../credentialed-request.js";
import { bindTovuCredentialToolOperations, type CustomCredentialsToolDeps } from "../tool-registrations.js";

/** Alternate-host tests use the package builders with the same real Tovu operations and ports. */
export function credentialToolTestInputs({ routeDeps, surfaces, host }: {
  routeDeps: CustomCredentialsToolDeps; surfaces: AssistantSurfaceDeps; host: CustomCredentialToolHost;
}, _optional = {}) {
  const deps = { repo: routeDeps.customCredentialSetRepo, sealer: routeDeps.siteAssistantSecretSealer,
    httpClient: routeDeps.customCredentialsHttpClient, clock: routeDeps.clock,
    ...(routeDeps.customCredentialsAudit !== undefined ? { audit: routeDeps.customCredentialsAudit } : {}),
    loadAuthSchemes: routeDeps.loadAuthSchemes };
  return { routeDeps, surfaces, host, cards: { defineSecretCardTool, askThenReport },
    operations: bindTovuCredentialToolOperations({ routeDeps, surfaces }),
    ports: { credentialedRequest: bindCredentialedRequestPort({ deps, EgressRefusedError,
      operations: { makeCredentialedRequest, probeCredentialConnection, resolveRequestTarget, verifyCustomCredential } }),
      sourceControlWrite: routeDeps.sourceControlWrite } };
}
