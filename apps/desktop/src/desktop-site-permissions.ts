/** @file Reads the saved Agent permissions of the website on screen for the desktop chat. */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { parseCliPermissionsSnapshot } from "@tovu/contracts/assistant-native-fallbacks";
import type { AssistantCliPermissions } from "@tovu/contracts/assistant-subagents-policy";
import type { TurnAddressee } from "./desktop-agent-tools.ts";
import { assertLoopbackAdminUrl } from "./desktop-auth.ts";
import type { DesktopSiteToolTarget, SiteGatewayPorts } from "./desktop-site-tool-gateway.ts";

const READ_TIMEOUT_MS = 10_000;

/** The same route the admin's Agent permissions switches read. */
export function sitePermissionsPath({ workspaceId }: { workspaceId: string }, _optional = {}): string {
  return `/api/admin/v1/workspaces/${encodeURIComponent(workspaceId)}/system/assistant-full-cli`;
}

async function fetchPermissions({ target, request, timeoutMs }: { target: DesktopSiteToolTarget; request: SiteGatewayPorts["request"]; timeoutMs: number }): Promise<AssistantCliPermissions> {
  assertLoopbackAdminUrl({ adminUrl: target.origin });
  const response = await request({ target, path: sitePermissionsPath({ workspaceId: target.workspaceId }), init: {
    method: "GET", credentials: "include", redirect: "error", headers: { origin: target.origin }, signal: AbortSignal.timeout(timeoutMs),
  } });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`The site answered HTTP ${response.status}.`);
  }
  return parseCliPermissionsSnapshot({ value: await response.json() });
}

/**
 * Binds the per-turn permissions read. With no website on screen nothing is saved, so the default
 * (everything on) applies. A website whose switches cannot be read gets no native tools for that turn,
 * the same answer the site's own chat gives when its read fails.
 * @complexity One bounded loopback request per turn.
 */
export function createDesktopSitePermissionReader(
  { resolveSite, request }: SiteGatewayPorts,
  { timeoutMs = READ_TIMEOUT_MS }: { timeoutMs?: number } = {},
): (required: { addressee: TurnAddressee | null }) => Promise<boolean | AssistantCliPermissions> {
  return async ({ addressee }) => {
    if (!addressee) return true;
    try {
      const target = resolveSite({ siteDir: addressee.siteDir });
      if (!target) throw new Error("The site is not running.");
      return await fetchPermissions({ target, request, timeoutMs });
    } catch (error) {
      console.warn("[desktop-chat] The site's Agent permissions could not be read; native tools stay off for this turn.", describeErrorForLog({ err: error }));
      return false;
    }
  };
}
