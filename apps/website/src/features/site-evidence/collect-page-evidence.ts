// Jini implementation: packages/diagnostics/src/web-evidence/collect-page-evidence.ts
import {
  collectPageEvidence as collectDiagnosticEvidence,
  type CollectPageEvidenceOptions,
  type ObservationPolicy,
  type PageObservation,
  type SiteEvidenceResult,
} from "@jini-ai/diagnostics/web-evidence";

import type { OriginRegistryPort } from "@jini-ai/core/contracts/server/verified-origin";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

/** Required Tovu origin and browser ports, plus the requested site-relative paths. */
export type CollectPageEvidenceDeps = Omit<Parameters<typeof collectDiagnosticEvidence>[0], "originRegistry" | "observationPolicy"> & {
  readonly originRegistry: OriginRegistryPort;
  readonly paths: readonly string[];
};

/** Redacts one evidence string with Tovu's secret-only policy; never logs the raw value. */
function redactText({ text }: { text: string }, _optional = {}): string {
  return redactSecretShapes({ text }).text;
}

/** Keeps absence distinct from an observed empty string in accessibility metadata. */
function redactNullableText({ text }: { text: string | null }, _optional = {}): string | null {
  if (text === null) return null;
  return redactText({ text });
}

/**
 * Applies Tovu's evidence disclosure policy to browser-owned strings. Cookie/request/form values
 * remain unrepresentable in Jini's evidence contract. Credential-bearing response headers are
 * hidden in full, even when their value is too short to look like a token in ordinary prose.
 * @param required Browser observation to copy; input arrays and objects are never mutated.
 * @returns Evidence with secret values hidden, preserving numerical/boolean facts and absence.
 * @complexity O(n) time/space in captured text and nodes, bounded by Jini's capture limits.
 */
function redactObservation({ observation }: { observation: PageObservation }): PageObservation {
  const accessibility = observation.accessibility;
  return {
    document: {
      ...observation.document,
      finalUrl: redactText({ text: observation.document.finalUrl }),
      title: redactText({ text: observation.document.title }),
      lang: redactNullableText({ text: observation.document.lang }),
      textExcerpt: redactText({ text: observation.document.textExcerpt }),
      headers: observation.document.headers.map(({ name, value }) => ({
        name: redactText({ text: name }),
        value: /^(?:(?:proxy-)?authorization|(?:set-)?cookie|x-api-key|api-key|x-goog-api-key|x-auth-token)$/i.test(name)
          ? "[REDACTED:auth_header]" : redactText({ text: value }),
      })),
    },
    cookies: observation.cookies.map(cookie => ({
      ...cookie,
      name: redactText({ text: cookie.name }), domain: redactText({ text: cookie.domain }), path: redactText({ text: cookie.path }),
      sameSite: redactText({ text: cookie.sameSite }), expiresAt: redactNullableText({ text: cookie.expiresAt }),
    })),
    requests: observation.requests.map(request => ({
      ...request,
      method: redactText({ text: request.method }), host: redactText({ text: request.host }), pathname: redactText({ text: request.pathname }),
      resourceType: redactText({ text: request.resourceType }),
      ...(request.blockedReason === undefined ? {} : { blockedReason: redactText({ text: request.blockedReason }) }),
    })),
    ...(accessibility === undefined ? {} : { accessibility: {
      landmarks: accessibility.landmarks.map(node => ({
        ...node, role: redactText({ text: node.role }), selector: redactText({ text: node.selector }), accessibleName: redactNullableText({ text: node.accessibleName }),
      })),
      headings: accessibility.headings.map(node => ({ ...node, selector: redactText({ text: node.selector }), text: redactText({ text: node.text }) })),
      images: accessibility.images.map(node => ({
        ...node, selector: redactText({ text: node.selector }), src: redactText({ text: node.src }), alt: redactNullableText({ text: node.alt }),
      })),
      formControls: accessibility.formControls.map(node => ({
        ...node, selector: redactText({ text: node.selector }), tag: redactText({ text: node.tag }), type: redactNullableText({ text: node.type }),
        name: redactNullableText({ text: node.name }), accessibleName: redactNullableText({ text: node.accessibleName }), labelSource: redactText({ text: node.labelSource }),
      })),
      contrastSamples: accessibility.contrastSamples.map(node => ({
        ...node, selector: redactText({ text: node.selector }), foreground: redactText({ text: node.foreground }), background: redactText({ text: node.background }),
      })),
      truncated: accessibility.truncated.map((text) => redactText({ text })),
    } }),
    ...(observation.performance === undefined ? {} : { performance: {
      ...observation.performance, suspects: observation.performance.suspects.map((text) => redactText({ text })),
    } }),
    notes: observation.notes.map((text) => redactText({ text })),
  };
}

/** The collector invokes this policy before returning observations and browser failure messages. */
const TOVU_OBSERVATION_POLICY: ObservationPolicy = {
  redactObservation,
  redactMessage: ({ message }) => redactText({ text: message }),
};

/**
 * Supply the verified origin and Tovu disclosure policy; never infer an origin from tool input.
 * Origin errors propagate to the tool handler. Jini owns browser lifecycle and skip reporting.
 * Returns observations, never a compliance verdict; unavailable observations remain explicit skips.
 * @complexity Jini bounds page count, per-page time, whole-call time and output size.
 */
export function collectPageEvidence(required: CollectPageEvidenceDeps, options: CollectPageEvidenceOptions = {}): Promise<SiteEvidenceResult> {
  return collectDiagnosticEvidence({
    workspaceId: required.workspaceId,
    paths: required.paths,
    openBrowser: required.openBrowser,
    originRegistry: { canonicalOrigin: ({ workspaceId }) => required.originRegistry.canonicalOrigin({ workspaceId }) },
    observationPolicy: TOVU_OBSERVATION_POLICY,
  }, options);
}
