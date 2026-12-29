/**
 * @file The bindings `installFirstPartyToolContributors` builds itself hand Jini the process's
 * incident reporter. The Playwright factory is replaced only to read the options it is given: the
 * failure it reports (a browser that will not close after a timeout) needs a real hung Chromium.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createContributionRegistry, type DerivedToolContributor, type ToolContributor } from "@jini-ai/core";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";

const captureOptions: { reporter?: unknown }[] = [];
const realCapture = await import("@jini-ai/observability/web-evidence/playwright-page-capture");
mock.module("@jini-ai/observability/web-evidence/playwright-page-capture", { namedExports: { ...realCapture,
  createPlaywrightPageCapture: (_required: unknown, options: { reporter?: unknown }) => { captureOptions.push(options); return { capture: async () => { throw new Error("unused"); } }; } } });
const { installFirstPartyToolContributors } = await import("../tool-catalog-manifest.js");

test("the screenshot capture adapter is given the process's incident reporter", () => {
  installFirstPartyToolContributors({ contributions: {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps> }) => contribution.domain }),
  } });

  assert.ok(captureOptions.length > 0);
  for (const options of captureOptions) assert.equal(options.reporter, processIncidentReporter);
});
