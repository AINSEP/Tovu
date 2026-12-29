import type { ProviderProtocol } from "@jini-ai/agent-runtime/providers/tool-turn";

/** The existing visitor-chat deployment override belongs to the Gemini adapter. Saved keys
 * and model choices still come from the credential store. */
export function siteAssistantEndpointOverride({ env, protocol }: { env: NodeJS.ProcessEnv; protocol: ProviderProtocol }, _options = {}): string | undefined {
  return protocol === "google" ? env.TOVU_SITE_ASSISTANT_BASE_URL?.trim() || undefined : undefined;
}
