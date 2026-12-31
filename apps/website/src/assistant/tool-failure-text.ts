import { redactSecretsWithCounts } from "@jini-ai/core/redaction";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

export function toolFailureText(input: { text: string }, _optional = {}) {
  const result = redactSecretShapes(input);
  const { redacted, counts } = redactSecretsWithCounts({ input: result.text });
  const redactions = Object.values(counts).reduce((sum, count) => sum + count, result.redactions);
  return { text: redacted, redactions };
}
