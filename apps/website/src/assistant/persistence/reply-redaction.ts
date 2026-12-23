import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

/**
 * Credential shapes in a saved assistant reply or its thinking become markers before the write, so a
 * key the assistant echoed is not kept in chat history or in a run's saved progress. The live stream
 * is not touched; only what is stored. Tovu's own key shape is included through its secret policy.
 * @complexity O(n) for n text characters per write.
 */
export function redactAssistantReply({ text }: { text: string }): string {
  return redactSecretShapes({ text }).text;
}
