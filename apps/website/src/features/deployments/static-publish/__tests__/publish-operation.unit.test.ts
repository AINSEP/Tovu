import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createTracker } from "@jini-ai/observability/node";
import assert from "node:assert/strict";
import test from "node:test";

import {
  createNoopObservabilityPort,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";

import { publishStaticSite } from '#src/features/deployments/static-publish/__tests__/adapter.support';
import { createRouteDeps } from "#src/server/runtime/composition/app";

/** @file The publish/deploy chokepoint: every `publishStaticSite` run is one `site.publish` operation (fake port; no network). */

function recordingObservability(log: string[]): ObservabilityPort {
  const noop = createNoopObservabilityPort({});
  return { ...noop, trackOperation: ({ name, attributes }) => {
    log.push(`start:${name}:${JSON.stringify(attributes)}`);
    return { ...noop.trackOperation({ name, attributes }), end: ({ outcome, failed }) => { log.push(`end:${outcome}:${failed}`); } };
  } };
}

/** One registered target that requires an `accountId`, so a config without it is refused after the lookup. */
const registeredTargets = async () => {
  const target = { pluginId: "deploy", descriptor: { id: "cloudflare-pages", label: "Cloudflare Pages", module: "targets/cloudflare-pages.mjs",
    configFields: [{ name: "accountId", label: "Account", required: true }] }, module: {} };
  return { refusals: [], list: () => [target], get: (id: string) => (id === target.descriptor.id ? target : undefined) };
};

test("a refused publish is one site.publish operation labelled by target and failure code", async () => {
  const log: string[] = [];
  const outcome = await publishStaticSite({ tracker: createTracker({ observability: recordingObservability(log) }), loadDeployTargets: registeredTargets } as never,
    { workspaceId: "workspace-local", projectName: "demo", config: { target: "cloudflare-pages" } } as never);
  assert.deepEqual(outcome, { ok: false, code: "INVALID_CONFIG", message: "'accountId' (non-empty string) is required for target 'cloudflare-pages'" });
  assert.deepEqual(log, ['start:site.publish:{"publish.target":"cloudflare-pages"}', "end:INVALID_CONFIG:true"]);
});

test("a publish refused before its target is looked up is labelled unknown, never with the caller's raw target text", async () => {
  // The label is the registered descriptor id the lookup resolved, so caller input never becomes a span attribute.
  const log: string[] = [];
  const outcome = await publishStaticSite({ tracker: createTracker({ observability: recordingObservability(log) }) } as never,
    { projectName: " ", config: { target: "cloudflare-pages" } } as never);
  assert.deepEqual(outcome, { ok: false, code: "INVALID_CONFIG", message: "projectName must be 1-200 characters" });
  assert.deepEqual(log, ['start:site.publish:{"publish.target":"unknown"}', "end:INVALID_CONFIG:true"]);
});
