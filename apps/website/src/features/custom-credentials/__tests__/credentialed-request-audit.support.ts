import { InMemoryCredentialedRequestAuditLog as JiniMemoryAuditLog, type CredentialedRequestAuditEntry } from "@jini-ai/integrations/credentialed-http";
import type { CredentialedRequestAuditPort } from "../credentialed-request.js";

/** Test audit sink retaining the host ABI and Jini's ordered entry storage. */
export class InMemoryCredentialedRequestAuditLog implements CredentialedRequestAuditPort {
  private readonly audit = new JiniMemoryAuditLog();

  get entries(): CredentialedRequestAuditEntry[] { return this.audit.entries; }

  record(entry: CredentialedRequestAuditEntry): void {
    this.audit.record({ entry });
  }
}

