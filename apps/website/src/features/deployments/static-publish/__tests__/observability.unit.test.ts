import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { SpanStatusCode } from "@opentelemetry/api";
import type { DeployTarget } from "@jini-ai/devops/deploy";

import { loadBundledDeployTargets } from "#src/features/deployments/deploy-targets/__tests__/bundled-deploy-targets.fixture";
import type { DeployTargetModule, DeployTargetRegistry } from "@jini-ai/devops/deploy/site/deploy-targets/types";
import { assertSpanOmits, createInMemoryOtel } from "#src/platform/observability/__tests__/fixtures/in-memory-otel";
import { createRouteDeps } from "#src/server/runtime/composition/app";

import { publishStaticSite } from "../adapter.js";
import type { PublishCredentialSource } from "@jini-ai/devops/deploy/site/static-publish/types";
import { InMemoryPublishCredentialVerificationCache } from "@jini-ai/devops/deploy/site/static-publish/verify";
import { verifyPublishCredential } from "../verify.js";

/**
 * @file The two static-publish entry points hand `deps.observability` to the kit they build by
 * default, so a credential check and a real plugin publish both export their deploy-host egress.
 * Real SDK with an in-memory exporter; transport is an injected `fetchFn` or a loopback server.
 */

const TOKEN = "pub-tok-91c2";
const clock = { nowIso: () => "2026-10-04T00:00:00.000Z" };
const source: PublishCredentialSource = {
  async resolve() { return { ok: true, basis: { kind: "env" as const }, token: TOKEN }; },
  async isConfigured() { return { configured: true, basis: { kind: "env" as const } }; },
};

test("a credential check through the default kit is one outbound span without the token", async () => {
  const { exporter, port } = createInMemoryOtel();
  const fetchFn = (async () => new Response(JSON.stringify({ login: "octo" }), { status: 200 })) as typeof fetch;
  const result = await verifyPublishCredential(
    { credentialSource: source, cache: new InMemoryPublishCredentialVerificationCache(), clock, fetchFn, observability: port, loadDeployTargets: loadBundledDeployTargets },
    { workspaceId: "ws-otel", target: "github-pages" },
  );
  assert.equal(result?.status, "valid");
  const [span] = exporter.getFinishedSpans();
  assert.equal(span.name, "GET api.github.com");
  assert.equal(span.attributes["http.response.status_code"], 200);
  assertSpanOmits(span, [TOKEN, "/user"]);
});

for (const httpStatus of [201, 422]) test(`a plugin publish through the default kit traces HTTP ${httpStatus} and preserves its outcome`, async () => {
  const requests: unknown[] = [];
  const server: Server = createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
    res.statusCode = httpStatus;
    res.end(httpStatus === 201 ? "created" : "bad");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const outputDir = mkdtempSync(path.join(tmpdir(), "tovu-publish-otel-"));
  try {
    const { exporter, port } = createInMemoryOtel();
    const deployUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/sites/acme/deploys?token=${TOKEN}`;
    const module: DeployTargetModule = {
      create({ kit }) {
        return {
          id: "netlify",
          async publish() {
            const response = await kit.fetch(deployUrl, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }, { timeoutMs: 2_000 });
            return { targetId: "netlify", url: "https://demo.netlify.app", status: response.ok ? "ready" : "failed" };
          },
          async checkReachability() { return { reachable: true }; },
        } satisfies DeployTarget;
      },
    };
    const registry: DeployTargetRegistry = {
      get: (id) => (id === "netlify" ? { descriptor: { id, label: id, module: "targets/netlify.mjs", configFields: [] }, pluginId: "deploy", module } : undefined),
      list: () => [],
      refusals: [],
    };
    const routeDeps = createRouteDeps();
    const outcome = await publishStaticSite(
      { credentialSource: source, loadDeployTargets: async () => registry, observability: port },
      { workspaceId: routeDeps.workspaceId, publishOutputRootDir: outputDir, idGen: routeDeps.idGen,
        exportSiteBound: async ({ outputDir }) => ({ outputDir,
          routes: { succeeded: [{ path: "/", kind: "home", outputFile: "index.html", data: "site" }], failed: [] },
          assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
        }), config: { target: "netlify" }, projectName: "demo" },
    );
    assert.deepEqual(requests, [{ method: "POST", url: `/sites/acme/deploys?token=${TOKEN}`, authorization: `Bearer ${TOKEN}` }]);
    assert.deepEqual(outcome, httpStatus === 201
      ? { ok: true, targetId: "netlify", url: "https://demo.netlify.app", status: "ready" }
      : { ok: false, code: "PROVIDER_ERROR", message: "Publishing to netlify failed. Check the provider dashboard before publishing again. Deployment ID: unknown." });
    assert.equal(exporter.getFinishedSpans().length, 1);
    const [span] = exporter.getFinishedSpans();
    assert.equal(span.name, "POST 127.0.0.1");
    assert.equal(span.status.code, httpStatus === 201 ? SpanStatusCode.UNSET : SpanStatusCode.ERROR);
    assert.equal(span.attributes["http.response.status_code"], httpStatus);
    assertSpanOmits(span, [TOKEN, "acme"]);
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
