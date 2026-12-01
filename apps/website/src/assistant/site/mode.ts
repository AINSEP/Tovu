/** Public chat always uses the in-process provider. Retain diagnostics for legacy mode settings. */
interface SiteAssistantModeEnv {
  readonly TOVU_SITE_ASSISTANT_MODE?: string;
  readonly TOVU_SITE_ASSISTANT_ALLOW_CLI?: string;
  readonly NODE_ENV?: string;
}
/** No owner setting or full-access environment switch is accepted by this public policy. */
export function resolveSiteAssistantMode(env: SiteAssistantModeEnv, _optional = {}): string | undefined {
  const requested = env.TOVU_SITE_ASSISTANT_MODE?.trim().toLowerCase();
  if (!requested || requested === "byok") return undefined;
  return requested === "cli"
    ? "Visitor CLI execution is disabled locally and in production, regardless of TOVU_SITE_ASSISTANT_ALLOW_CLI; native access is owner-only."
    : `TOVU_SITE_ASSISTANT_MODE="${requested}" is not a recognized mode (expected byok); using byok`;
}
