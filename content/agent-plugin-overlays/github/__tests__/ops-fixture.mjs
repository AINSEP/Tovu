import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryKeyring } from "../../../../apps/website/src/features/webhooks/keyring.env.ts";
import { InMemoryCustomCredentialSetRepo } from "../../../../apps/website/src/features/custom-credentials/repo.memory.ts";
import { createCustomCredential } from "../../../../apps/website/src/features/custom-credentials/store.ts";
import { InMemoryCredentialedRequestAuditLog } from "../../../../apps/website/src/features/custom-credentials/__tests__/credentialed-request-audit.support.ts";
import { loadDeployOpsRegistryFromSource } from "../../../../apps/website/src/features/deployments/deploy-ops/__tests__/source-registry.support.ts";
import { agentPluginSourceDir } from "../../../../development/test-support/agent-plugin-source.mjs";

// Moved from content/agent-plugins/github (D-W): the plugin ships as @jini-ai/agent-plugins/github; this Tovu-bound test reads it from there.
const PLUGIN_ROOT = agentPluginSourceDir({ pluginId: "github" });

// Moved from core's deploy-ops/__tests__/ops-fixture.ts with the tests that drive the generic runners
// through this plugin's real adapter: saved ops credentials, a scripted HTTP fake and this package's registry.
export const AT = "2026-10-01T12:00:00.000Z";
const PACKAGE_ROOT = PLUGIN_ROOT;
export async function fixture(optional = {}) {
  const { labels = ["ops"], host = "https://api.github.com", additionalHosts = [] } = optional;
  const repo = new InMemoryCustomCredentialSetRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const clock = { nowMs: () => Date.parse(AT) };
  let id = 0;
  for (const label of labels) await createCustomCredential({ repo, keyring, sealer, clock, idGen: { newId: () => String(++id) } }, { workspaceId: "ws", label, category: "ops", baseUrl: host, additionalHosts, connection: { token: "saved-private-token" } });
  const registry = await loadDeployOpsRegistryFromSource({ pluginId: "github", packageRoot: PACKAGE_ROOT });
  const calls = [];
  let response = { status: 200, headers: {}, bodyText: "[]" };
  const audit = new InMemoryCredentialedRequestAuditLog();
  const httpClient = { send: async (request) => { calls.push(request); return response; } };
  return { calls, registry, audit, setResponse: (next) => { response = next; }, deps: { loadDeployWorkflowFiles: async () => ["example-deploy.yml"], workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "matched" }), customCredentialSetRepo: repo, siteAssistantSecretSealer: sealer, customCredentialsHttpClient: httpClient, deployOpsHttpClient: httpClient, clock, loadAuthSchemes: async () => [], customCredentialsAudit: audit, deployOpsRegistry: registry, loadDeployOps: async () => registry } };
}
export function execution(input, signal = new AbortController().signal) { return { executionId: "exec", run: { id: "run" }, principal: { id: "principal" }, input, signal }; }
