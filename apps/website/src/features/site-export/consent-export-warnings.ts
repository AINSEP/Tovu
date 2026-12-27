import { orFallback } from "@jini-ai/core/errors/idioms";
import type { SiteConsentService } from "@jini-ai/cookie-consent/site/service";
import type { ExportReport } from "@tovu/contracts/export-report";

export interface ConsentWarningDeps {
  readonly siteConsent?: Pick<SiteConsentService, "deploymentWarnings">;
  readonly ownerPrincipalId?: PromiseLike<string> | string;
}

/** Consent problems no longer block a publish, so the export's report carries them to the owner.
 *  Added to the finished report: the consent runtime assigns its own `exportWarning` while the export
 *  boots the site, which would overwrite a wrapper around it.
 *  @complexity One consent readiness read per export. */
export async function addConsentWarnings({ report, deps }: { report: ExportReport; deps: ConsentWarningDeps }, _optional = {}): Promise<ExportReport> {
  const { siteConsent, ownerPrincipalId } = deps;
  if (!siteConsent || !ownerPrincipalId) return report;
  // An export must never fail because its advice could not be read; the service logs the cause.
  const problems = await orFallback<readonly { message: string }[]>({
    work: async () => siteConsent.deploymentWarnings({ principalId: await ownerPrincipalId, permission: "system.publish" }),
    fallback: [{ message: "Cookie consent could not be checked for this copy. Open the Cookie Consent screen to review it." }],
    step: "export consent readiness",
  });
  const consentWarning = [report.consentWarning, ...problems.map(problem => problem.message)].filter(Boolean).join(" ");
  return consentWarning ? { ...report, consentWarning } : report;
}
