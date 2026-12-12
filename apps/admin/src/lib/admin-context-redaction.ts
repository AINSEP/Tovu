import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { redactUserText } from "@jini-ai/chat/core";

const ASSIGNMENT = /(?:key|password|passwd|passphrase|secret|token|authorization|bearer|cookie)\b[\s"'`]*(?:[:=]|is\b)/i;
const PRIVATE_BLOCK = /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi;

/** Apply the host and chat policies before paging. Hide the entire assignment
 * for short or multi-word values, including values split onto the next line. */
export function redactAdminContext({ text }: { text: string }, _optional = {}): string {
  const host = redactSecretShapes({ text: text.replace(PRIVATE_BLOCK, "[redacted]") });
  const safe = redactUserText({ text: host.text }, { safeIds: [] }).text;
  let continuation = false;
  return safe.split(/\r?\n/).map(line => {
    // A Tovu share path grants access even when copied without its origin.
    const sensitive = /\/_share\//i.test(line) || ASSIGNMENT.test(line) || /\bBearer\s+\S+/i.test(line);
    const mask = sensitive || continuation;
    continuation = mask && /(?:[:=]|\bis|^)\s*$/.test(line);
    return mask ? "[redacted]" : line;
  }).join("\n");
}
