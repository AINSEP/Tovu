import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExportReport } from "@tovu/contracts/export-report";
import { addConsentWarnings, type ConsentWarningDeps } from "../consent-export-warnings.js";

/** @file Consent problems stopped blocking publishes, so they have to reach the owner on the export report. */

const report = (consentWarning?: string) => ({ ...(consentWarning ? { consentWarning } : {}) }) as ExportReport;
const siteConsent = (messages: string[]): NonNullable<ConsentWarningDeps["siteConsent"]> => ({
  deploymentWarnings: async () => messages.map(message => ({ code: "PRIVACY_LINK_REQUIRED", message })),
});
const ownerPrincipalId = Promise.resolve("owner");

test("consent problems join the warning the export already reports", async () => {
  const result = await addConsentWarnings({ report: report("No banner."), deps: { siteConsent: siteConsent(["Add a privacy link."]), ownerPrincipalId } });
  assert.equal(result.consentWarning, "No banner. Add a privacy link.");
});

test("a site with no consent problems, or no consent service, keeps the report as it was", async () => {
  const clean = report();
  assert.equal(await addConsentWarnings({ report: clean, deps: { siteConsent: siteConsent([]), ownerPrincipalId } }), clean);
  assert.equal(await addConsentWarnings({ report: clean, deps: {} }), clean);
});

test("an unreadable consent check warns in plain words instead of failing the export", async () => {
  const deps: ConsentWarningDeps = { siteConsent: { deploymentWarnings: async () => { throw new Error("denied"); } }, ownerPrincipalId };
  assert.match((await addConsentWarnings({ report: report(), deps })).consentWarning ?? "", /could not be checked/);
});
