import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { createPeerTransport } from "@jini-ai/cms/publish/content/peer-transport";
import { EgressRefusedError } from "#src/platform/http/index";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";

const DEV_HOSTS_SETTING = "TOVU_PUBLISH_CONTENT_DEV_HOSTS";

/** What an operator does about a destination the outbound address guard refused; Jini's own sentence names no setting. */
export const PEER_EGRESS_HINT = `If you trust it, add its hostname to this site's allowed development hosts (${DEV_HOSTS_SETTING}, a comma-separated list) and restart the site.`;

/**
 * Tovu's outbound peer transport: Jini's driver bound to Tovu's host values. `redactSecretShapes`
 * applies the shared diagnostics rules PLUS Tovu's own API-key shape, which the engine must not know
 * (owner decision B258); `EgressRefusedError` is this app's egress guard refusal; the dev-hosts env
 * name, the product name in operator diagnostics, and the already-saved history row kind are Tovu's.
 */
export const {
  callPeer,
  confirmPeerImport,
  describePeerEgressRefusal,
  executePeerImport,
  pullBlobsFromPeer,
  pullBundleFromPeer,
  pushBundleToPeer,
} = createPeerTransport({
  host: {
    redact: redactSecretShapes,
    asEgressRefusal: ({ err }) => (err instanceof EgressRefusedError ? err : undefined),
    devHostsSetting: DEV_HOSTS_SETTING,
    productName: "Tovu",
    history: { kind: "tovu-peer" },
    // A failed history save is shown only as a fixed sentence; the incident record keeps the cause.
    reporter: processIncidentReporter,
  },
});
