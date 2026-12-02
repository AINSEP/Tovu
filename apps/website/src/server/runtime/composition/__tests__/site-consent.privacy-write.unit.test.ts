import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySettingsRepo, getEffective, set } from "@jini-ai/core/settings";
import { ensureSiteConsentDefinitions } from "@jini-ai/cookie-consent/site/settings";
import { SITE_CONSENT_NAMESPACE } from "@jini-ai/cookie-consent/site/config";
import { writeInitialPrivacyUrl } from "../site-consent.js";

test("a privacy bootstrap with a stale empty read cannot overwrite a new owner URL", async () => {
  let nextId = 0;
  const repo = new InMemorySettingsRepo();
  const clock = { nowMs: () => 0, nowIso: () => "2026-11-11T00:00:00.000Z" };
  const ids = { newId: () => `privacy-${++nextId}` };
  const principals = { findActiveById: async () => null };
  const deps = { repo, clock, ids, principals, authorize: async () => ({ allowed: true, reason: "test" }) };
  await ensureSiteConsentDefinitions({ settingsRepo: repo, clock, ids, principals }, { systemPrincipalId: "system" });
  const input = { namespace: SITE_CONSENT_NAMESPACE, key: "privacyPolicyUrl", scope: "workspace" as const,
    workspaceId: "site", callerPrincipalId: "owner", value: "/owner-policy" };
  // The bootstrap has finished its empty read; the owner commits before its pending write resumes.
  await set({ deps, input });
  await writeInitialPrivacyUrl({ deps, workspaceId: "site", principalId: "owner", url: "/privacy" });
  const saved = await getEffective({ deps: { repo }, namespace: SITE_CONSENT_NAMESPACE,
    key: "privacyPolicyUrl", scopeContext: { workspaceId: "site" } });
  assert.equal(saved?.value, "/owner-policy");
});
