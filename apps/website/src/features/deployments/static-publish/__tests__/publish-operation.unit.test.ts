import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import assert from "node:assert/strict";
import test from "node:test";

import {
  createNoopObservabilityPort,
  type ObservabilityPort,
} from "@jini-ai/core/contracts/observability";

import { publishStaticSite } from '#src/features/deployments/static-publish/__tests__/adapter.support';
import { createRouteDeps } from "#src/server/runtime/composition/app";

/** @file The publish/deploy chokepoint: every `publishStaticSite` run is one `site.publish` operation (fake port; no network). */

/** The bundled hosting plugins' targets, read from source: they decide which targets exist and what config is valid. */
const loadDeployTargets = createRouteDeps().loadDeployTargets;

async function refusedPublish({ projectName, config }: { projectName: string; config: Record<string, string> }) {
  const log: string[] = [];
  const noop = createNoopObservabilityPort({});
  const observability: ObservabilityPort = { ...noop, trackOperation: ({ name, attributes }) => {
    log.push(`start:${name}:${JSON.stringify(attributes)}`);
    return { ...noop.trackOperation({ name, attributes }), end: ({ outcome, failed }) => { log.push(`end:${outcome}:${failed}`); } };
  } };
  const outcome = await publishStaticSite({ loadDeployTargets, tracker: createTracker({ observability }) } as never, { projectName, config } as never);
  return { outcome, log };
}

test("a refused publish is one site.publish operation labelled by target and failure code", async () => {
  const { outcome, log } = await refusedPublish({ projectName: "demo", config: { target: "github-pages", owner: "not valid owner!!", repo: "demo" } });
  assert.equal(outcome.ok, false);
  assert.equal((outcome as { code?: string }).code, "INVALID_CONFIG");
  assert.deepEqual(log, ['start:site.publish:{"publish.target":"github-pages"}', "end:INVALID_CONFIG:true"]);
});

test("a publish refused before any target is looked up is labelled unknown, never with the requested text", async () => {
  const { outcome, log } = await refusedPublish({ projectName: " ", config: { target: "cloudflare-pages" } });
  assert.deepEqual(outcome, { ok: false, code: "INVALID_CONFIG", message: "projectName must be 1-200 characters" });
  assert.deepEqual(log, ['start:site.publish:{"publish.target":"unknown"}', "end:INVALID_CONFIG:true"]);
});
