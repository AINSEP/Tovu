import assert from "node:assert/strict";
import test from "node:test";

import type { OriginRegistryPort, VerifiedOrigin } from "@jini-ai/core/contracts/server/verified-origin";
import { exportPublicOrigin } from "@jini-ai/devops/static-export/site/public-origin-policy";

test("M3-a: only workspace-setting evidence supplies a public export origin", async () => {
  const evidence: VerifiedOrigin = {
    scheme: "https",
    host: "public.example.test",
    source: "workspace-setting",
    verifiedAt: "2026-10-30T00:00:00Z",
  };
  const registry: OriginRegistryPort = {
    canonicalOrigin: async ({ workspaceId }) => {
      assert.equal(workspaceId, "export-site");
      return evidence;
    },
    isAllowedRedirectTarget: async () => false,
    isAllowedEgressTarget: async () => false,
  };

  assert.equal(await exportPublicOrigin({ registry, workspaceId: "export-site" }), "https://public.example.test");

  // Keep the public host identical: loopback rejection must not hide a broken evidence-source check.
  evidence.source = "dev-capability";
  assert.equal(await exportPublicOrigin({ registry, workspaceId: "export-site" }), undefined);
});
