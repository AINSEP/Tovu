import assert from "node:assert/strict";
import test from "node:test";

import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryPublishCredentialVerificationCache } from "@jini-ai/devops/deploy/site/static-publish/verify";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { InMemoryVendorCredentialSetRepo } from "#src/features/vendor-credentials/repo.memory";
import { loadBundledDeployTargets } from "#src/features/deployments/deploy-targets/__tests__/bundled-deploy-targets.fixture";
import { createPublishCredential } from "../publish-credentials/store.js";
import { buildPublishCredentialVerifyRegistrations } from "../publish-credential-verify-tool.js";

const WORKSPACE = "ws-verify-tool";
const TOKEN = "saved-secret-token";
const clock = { nowMs: () => 0, nowIso: () => "2026-12-22T00:00:00.000Z" };

async function fixture() {
  const keyring = new InMemoryKeyring();
  const repo = new InMemoryVendorCredentialSetRepo({});
  const sealer = new AesGcmSecretSealer({ keyring });
  await createPublishCredential(
    { repo, sealer, keyring, clock, idGen: { newId: () => "key-1" }, loadDeployTargets: loadBundledDeployTargets },
    { workspaceId: WORKSPACE, label: "main", connection: { providerId: "github-pages", token: TOKEN } },
  );
  const [registration] = buildPublishCredentialVerifyRegistrations({
    workspaceId: WORKSPACE, authorize: async () => ({ allowed: true, reason: "matched" }), clock,
    vendorCredentialSetRepo: repo, siteAssistantSecretSealer: sealer, loadDeployTargets: loadBundledDeployTargets,
    publishCredentialVerificationCache: new InMemoryPublishCredentialVerificationCache(),
    fetchFn: (async () => Response.json({ login: "site-account" })) as typeof fetch,
  });
  return (input: unknown) => registration!.handler(
    { executionId: "e1", principal: { id: "owner" }, run: { id: "r1" }, input, signal: new AbortController().signal }, {});
}

test("checks the saved key with its host and never returns the key", async () => {
  const call = await fixture();
  const result = await call({ providerId: "github-pages" }) as { status: string; label: string };
  assert.equal(result.status, "valid");
  assert.equal(result.label, "main");
  assert.equal(JSON.stringify(result).includes(TOKEN), false);
});

test("says so when no saved key matches the host", async () => {
  const call = await fixture();
  await assert.rejects(call({ providerId: "github-pages", label: "other" }), /No saved publish key/);
});
