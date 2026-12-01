import type { Clock } from "@jini-ai/core/primitives";
// Request validation and secret scrubbing live in Jini packages/integrations/src/credentialed-http/credentialed-request.ts;
// the store/client/egress/remedy binding operations live in packages/integrations/src/custom-credentials/credentialed-request.ts.
/**
 * Tovu binds the shared request pipeline to its saved credentials and guarded HTTP client.
 * Jini owners: `credentialed-http/credentialed-request.ts` validates targets and injects auth;
 * `credentialed-http/response-redaction.ts` scrubs responses; `custom-credentials/credentialed-request.ts`
 * adapts host ports and maps diagnostics without inferring authentication remedies from a 401.
 *
 * The host supplies workspace-scoped store reads, installed authentication schemes, the guarded
 * transport and its egress-refusal identity. Describe reads metadata only; resolve opens one secret.
 * Audit entries contain safe metadata, with Tovu's console sink as the default.
 * DELETE approval belongs to tool-registrations.ts and happens before the secret is opened.
 * Keep host-specific policy beside the bindings below; shared validation and redaction rules
 * belong with their Jini implementations.
 */
import {
  ConsoleCredentialedRequestAuditLog as JiniConsoleAuditLog,
  type CredentialedRequestAuditEntry,
} from "@jini-ai/integrations/credentialed-http";
import { bindCustomCredentialRequestOperations, type CustomCredentialRequestInput, type CustomCredentialRequestOperations } from "@jini-ai/integrations/custom-credentials/credentialed-request";
import type { CredentialSchemeRule } from "@jini-ai/core/contracts/site/integrations-credentialed-http";
// EgressRefusedError is a runtime import so the request policy preserves refusal identity; the barrel
// otherwise supplies types, and feature code must receive its guarded client from composition.
import { EgressRefusedError, type HttpClientPort } from "../../platform/http/index.js";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import { describeCredentialByLabel, resolveCustomCredentialByLabel } from "./store.js";
import type { CustomCredentialSetRepoPort } from "./types.js";

/** Existing host audit port; entries contain metadata and safe refusal diagnostics only. */
export interface CredentialedRequestAuditPort {
  record(entry: CredentialedRequestAuditEntry): void;
}

/** Supply Tovu's log prefix while adapting the host logger to Jini's object arguments. */
export class ConsoleCredentialedRequestAuditLog implements CredentialedRequestAuditPort {
  private readonly audit: JiniConsoleAuditLog;

  constructor(_required: Record<string, never>, { log = (line: string) => console.log(line) }: { log?: (line: string) => void } = {}) {
    this.audit = new JiniConsoleAuditLog({ prefix: "[custom-credentials]", log: ({ line }) => log(line) });
  }

  record(entry: CredentialedRequestAuditEntry): void {
    this.audit.record({ entry });
  }
}

export interface CredentialedRequestDeps {
  readonly repo: CustomCredentialSetRepoPort;
  readonly sealer: SecretSealerPort;
  readonly httpClient: HttpClientPort;
  readonly clock: Clock;
  readonly audit?: CredentialedRequestAuditPort;
  readonly loadAuthSchemes: (ctx: { readonly workspaceId: string }) => Promise<readonly CredentialSchemeRule[]>;
}

export type MakeCredentialedRequestInput = CustomCredentialRequestInput;
type RequestOperations = CustomCredentialRequestOperations<CredentialedRequestDeps>;

/** Tovu's binding of Jini's request operations: its custom-credential store (describe never decrypts;
 * resolve uses the existing host AAD/store boundary), its positional guarded client, its egress-refusal
 * identity, its console audit default and the Access Tokens remedy wording. */
const operations = bindCustomCredentialRequestOperations<CredentialedRequestDeps>({
  host: {
    describe: (deps, input) => describeCredentialByLabel({ repo: deps.repo }, input),
    resolve: (deps, input) => resolveCustomCredentialByLabel({ repo: deps.repo, sealer: deps.sealer }, input),
    send: ({ httpClient, request }, options) => httpClient.send(request, options),
    EgressRefusedError,
    defaultAudit: () => new ConsoleCredentialedRequestAuditLog({}),
    savedHostRemedy: "add it to this credential in the Access Tokens form first",
  },
});

/** Validate a DELETE target before confirmation without opening the saved secret.
 * @throws Host not-found or package validation errors; no I/O beyond the workspace repo read.
 * @complexity O(workspace credentials) in the existing host store.
 */
export const resolveRequestTarget: RequestOperations["resolveRequestTarget"] = operations.resolveRequestTarget;

/** Probe through the guarded port, retaining Tovu's diagnostic policy and host error identity.
 * @complexity O(workspace credentials) plus one bounded HTTP request.
 */
export const verifyCustomCredential: RequestOperations["verifyCustomCredential"] = operations.verifyCustomCredential;

/** Execute an authorized request; Jini owns validation, header injection and response redaction.
 * @throws Validation/transport errors or the unchanged guarded egress refusal.
 * @complexity O(workspace credentials + bounded request/response bytes).
 */
// Tovu gates DELETE in tool-registrations.ts with MCP-UI confirmation (see the Jini binding's comment).
export const makeCredentialedRequest: RequestOperations["makeCredentialedRequest"] = operations.makeCredentialedRequest;

/** Adapt the guarded host client to Jini's bodyless, redirect-refusing GET probe.
 * @param required Trusted plugin URL, plaintext connection and installed auth schemes.
 * @param options Guarded host HTTP client; retains composition's observability and egress policy.
 * @returns Only ok/refused/unavailable; no transport error or response body escapes.
 * @complexity One bounded GET plus O(s) auth rules.
 * @example probeCredentialConnection({ connection, url, schemes }, { httpClient });
 */
export const probeCredentialConnection: RequestOperations["probeCredentialConnection"] = operations.probeCredentialConnection;
