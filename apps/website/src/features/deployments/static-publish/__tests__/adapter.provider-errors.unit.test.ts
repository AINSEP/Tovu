import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { DeployError } from "@jini-ai/devops/deploy";
import type { LoadedDeployTarget } from "@jini-ai/devops/deploy/site/deploy-targets/types";
import { publishStaticSite } from '#src/features/deployments/static-publish/__tests__/adapter.support';
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";

/**
 * Jini 0.7.43 no longer copies a provider's own text into the publish outcome: the outcome carries one
 * fixed sentence plus the incident reference, and the provider's text goes only to the host's
 * redacting reporter. The guarantee these tests keep is that no credential reaches the outcome.
 */
const PROVIDER_FAILED = /^The hosting provider could not publish the site\. Check its dashboard before publishing again\. \(error (ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4})\)$/;

/** The outcome is the fixed sentence naming the one incident the host recorded for this failure. */
function assertFixedProviderFailure({ outcome, sinks }: { outcome: { ok: boolean; code?: string; message?: string }; sinks: ReturnType<typeof recordingComposedReporter> }, _optional: Record<string, never> = {}): void {
  assert.equal(outcome.ok, false);
  assert.equal(outcome.code, "PROVIDER_ERROR");
  const reference = PROVIDER_FAILED.exec(outcome.message ?? "")?.[1];
  assert.ok(reference, `the message is the fixed provider-failure sentence with its reference, got: ${outcome.message}`);
  assert.equal(sinks.records.length, 1, "one host record for the one failure");
  assert.equal((sinks.records[0]![1] as { meta: { errorId: string } }).meta.errorId, reference);
}

for (const errorKind of ["Error", "DeployError"] as const) {
  test(`provider ${errorKind} messages redact the resolved token before crossing the publish boundary`, async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "tovu-provider-error-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const token = "private-provider-token-73";
    let publishCalls = 0;
    const sinks = recordingComposedReporter();
    const target: LoadedDeployTarget = {
      pluginId: "deploy", descriptor: { id: "acme", label: "Acme", module: "targets/acme.mjs", configFields: [] },
      module: {
        create({ credential }) {
          assert.equal(credential.token, token);
          return {
            id: "acme",
            async publish() {
              publishCalls += 1;
              const message = `provider refused Bearer ${credential.token}; retry ${credential.token}`;
              if (errorKind === "DeployError") throw new DeployError({ message }, { status: 401, details: { raw: credential.token } });
              throw new Error(message);
            },
            async checkReachability() { assert.fail("a rejected publish must not check reachability"); },
          };
        },
      },
    };
    const outcome = await publishStaticSite({
      reporter: sinks.reporter,
      credentialSource: {
        async resolve() { return { ok: true, token, basis: { kind: "env" as const } }; },
        async isConfigured() { assert.fail("publish must resolve the credential directly"); },
      },
      loadDeployTargets: async () => ({ get: (id) => id === "acme" ? target : undefined, list: () => [target], refusals: [] }),
    }, {
      workspaceId: "ws-provider", publishOutputRootDir: root, idGen: { newId: () => "run-1" },
      config: { target: "acme" }, projectName: "Provider error regression",
      exportSiteBound: async () => ({
        outputDir: root, basePath: "/", startedAt: "2026-10-03T00:00:00.000Z", finishedAt: "2026-10-03T00:00:00.000Z",
        routes: { succeeded: [{ path: "/", kind: "page", outputFile: "index.html", data: "<p>Site</p>", contentType: "text/html" }], failed: [] },
        assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
      }),
    });
    // F6.3: the public response is the fixed sentence; neither the token nor any provider text crosses it.
    assert.equal(publishCalls, 1);
    assertFixedProviderFailure({ outcome, sinks });
    assert.equal(JSON.stringify(outcome).includes(token), false);
    assert.equal(JSON.stringify(outcome).includes("provider refused"), false);
  });
}

test("provider errors redact both declared credential secrets, including repeated occurrences", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "tovu-secondary-secret-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const primarySecret = ["private", "primary", "value"].join("-");
  const secondarySecret = ["private", "secondary", "value"].join("-");
  const sinks = recordingComposedReporter();
  const target: LoadedDeployTarget = {
    pluginId: "deploy", descriptor: { id: "acme", label: "Acme", module: "acme.mjs", configFields: [],
      credential: { vendorId: "acme", tokenField: "token", fields: [
        { name: "token", label: "Token", required: true, secret: true },
        { name: "secondSecret", label: "Secondary secret", required: true, secret: true },
      ] } },
    module: { create: ({ credential }) => ({
      id: "acme",
      publish: async () => { throw new Error(`provider refused ${credential.token}; secondary ${credential.secondSecret}; retry ${credential.secondSecret}`); },
      checkReachability: async () => assert.fail("no reachability check after failure"),
    }) },
  };
  const outcome = await publishStaticSite({
    reporter: sinks.reporter,
    credentialSource: {
      resolve: async () => ({ ok: true, token: primarySecret, secondSecret: secondarySecret, basis: { kind: "env" as const } }),
      isConfigured: async () => assert.fail("resolve directly"),
    },
    loadDeployTargets: async () => ({ get: () => target, list: () => [target], refusals: [] }),
  }, {
    workspaceId: "ws-provider", publishOutputRootDir: root, idGen: { newId: () => "run-1" },
    config: { target: "acme" }, projectName: "Secondary secret characterization",
    exportSiteBound: async () => ({
      outputDir: root, basePath: "/", startedAt: "2026-10-03T00:00:00.000Z", finishedAt: "2026-10-03T00:00:00.000Z",
      routes: { succeeded: [], failed: [] }, assets: { succeeded: [], failed: [] },
      skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [],
    }),
  });
  assertFixedProviderFailure({ outcome, sinks });
  assert.equal(JSON.stringify(outcome).includes(primarySecret), false);
  assert.equal(JSON.stringify(outcome).includes(secondarySecret), false);
});
