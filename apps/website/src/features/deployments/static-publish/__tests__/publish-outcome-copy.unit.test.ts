import assert from "node:assert/strict";
import test from "node:test";
import type { StaticPublishOutcome } from "@jini-ai/devops/deploy/site/static-publish/types";
import { staticPublishPorts } from "../adapter.js";

const setupInstructions = " If no key is saved for this site, call credential_copy_from_project FIRST to choose from Shared Keys or keys saved on other sites; the picker includes 'Enter a new key'. Call credential_save directly only if credential_copy_from_project is unavailable. Never ask the person to create a token before showing the picker.";

test("shared publish jobs store screen-ready credential and export messages", () => {
  const { publishJobs } = staticPublishPorts;
  const cases: { outcome: StaticPublishOutcome; expected: string }[] = [
    {
      outcome: { ok: false, code: "NO_CREDENTIALS_CONFIGURED", message: "GITHUB_TOKEN is not set" + setupInstructions },
      expected: "No publish key is configured. Add or choose a key in the Static Site tab.",
    },
    {
      outcome: { ok: false, code: "NO_CREDENTIALS_CONFIGURED", message: "The saved publishing credential could not be read. Bearer fake-secret" + setupInstructions },
      expected: "The publish key could not be opened. Choose or save it again in the Static Site tab.",
    },
    {
      outcome: { ok: false, code: "EXPORT_FAILED", message: "refused to publish: 1 asset(s) failed to export (first: '/theme.css' — HTTP 404). Call deployment_diagnose_static_export for the full list." },
      expected: "Some site files could not be exported. Check the site and try again from the Static Site tab.",
    },
    {
      outcome: { ok: false, code: "INVALID_CONFIG", message: "Choose a valid repository name." },
      expected: "Choose a valid repository name.",
    },
  ];

  for (const [index, { outcome, expected }] of cases.entries()) {
    const jobId = `publish-${index}`;
    publishJobs.begin({ jobId, scopeId: "site", target: "github-pages", startedAtIso: "now" });
    publishJobs.settle({ jobId, status: "errored", finishedAtIso: "later", result: outcome });
    assert.deepEqual(publishJobs.get({ scopeId: "site", jobId })?.result, { ...outcome, message: expected });
  }
});
