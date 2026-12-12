import { redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { redactUserText } from "@jini-ai/chat/core";

/** Free-form plugin notes and transfer notices may include pasted credentials.
 * Mask whole sensitive lines, including short or multi-word values, before slicing output. */
export function redactAdminContext({ text }: { text: string }, _optional = {}): string {
  const safe = redactUserText({ text: redactSecretShapes({ text }).text }).text;
  return safe.split(/\r?\n/).map(line =>
    /(?:password|passwd|passphrase|api[ _-]?key|access[ _-]?key|secret|token|authorization|bearer|private[ _-]?key|cookie)\b[\s"'`]*[:=]|\b(?:password|passphrase|token|secret|api key)\s+is\b|\bBearer\s+\S+/i.test(line)
      ? "[redacted]" : line).join("\n");
}
