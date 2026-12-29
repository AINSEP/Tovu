/** Tovu SMTP wiring: lazily load the vendor and hand it to Jini's SMTP transport. */
import { createRequire } from "node:module";
// Delivery rationale lives in Jini/packages/platform/src/mail/smtp.ts; SMTP is the corporate-server
// escape hatch when the default hosted provider does not fit (ADR-037).
import type { SmtpTransport } from "@jini-ai/core/contracts/mail";
import { createNodemailerSmtpTransport as createJiniSmtpTransport } from "@jini-ai/platform/mail/smtp";

// Why: @jini-ai/platform 0.7.5 no longer exports its config interface, so take it from the function.
type JiniSmtpConfig = Parameters<typeof createJiniSmtpTransport>[0];

export type CreateNodemailerSmtpTransportConfig = Omit<JiniSmtpConfig, "nodemailer"> & { timeoutMs?: number };

/** Injects the lazily loaded nodemailer module into Jini; connections open only on send.
 * @example createNodemailerSmtpTransport({ host, port, secure, auth, timeoutMs })
 */
export function createNodemailerSmtpTransport({ timeoutMs, ...required }: CreateNodemailerSmtpTransportConfig): SmtpTransport {
  // Host owns vendor loading so sites without SMTP never load nodemailer.
  // createRequire is needed in this ESM module. Loading an npm vendor here avoids the duplicate
  // first-party TypeScript module graph that caused earlier require-based wiring bugs.
  const smtpModule: typeof import("nodemailer") = createRequire(import.meta.url)("nodemailer");
  return createJiniSmtpTransport({ ...required, nodemailer: smtpModule }, { timeoutMs });
}
