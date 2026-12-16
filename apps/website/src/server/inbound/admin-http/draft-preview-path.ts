import { adaptLegacyAuthorize, requireToolPermission, ToolInputError } from "@jini-ai/core";
import { SIGN_IN_HANDOFF_PATH } from "@tovu/contracts/hosted-sign-in-links";
import { mintSignInHandoff } from "./sign-in-handoff-store.js";
import type { RouteDeps } from "../../routes/types.js";

/** The editor distinguishes an explicit empty template choice from an omitted choice. */
export function draftPreviewPath({ workspaceId, entryId, templateChoice }: {
  workspaceId: string; entryId: string; templateChoice?: string | null;
}, _optional = {}): string {
  const base = `/api/admin/v1/workspaces/${encodeURIComponent(workspaceId)}/posts/${encodeURIComponent(entryId)}/template-preview`;
  return typeof templateChoice === "string" ? `${base}?templateChoice=${encodeURIComponent(templateChoice)}` : base;
}

/** The capture browser starts without a session. Give the caller one link to the saved preview. */
export async function resolveDraftPreviewPath({ deps, entryId, principalId, mint = mintSignInHandoff }: {
  deps: Pick<RouteDeps, "workspaceId" | "postRepo" | "authorize" | "siteBinding">;
  entryId: string;
  principalId?: string;
  mint?: typeof mintSignInHandoff;
}, _optional: Record<string, never> = {}): Promise<string> {
  if (!principalId) throw new ToolInputError({ message: "Draft previews need a signed-in caller. Sign in and retry the screenshot." });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId, permission: "content.read" }, { entityType: "post" });
  const entry = await deps.postRepo.findById({ workspaceId: deps.workspaceId, id: entryId });
  if (!entry) throw new ToolInputError({ message: `web_screenshot_page: no content entry '${entryId}' exists on this site, so check the entry id and try again.` });
  const token = mint({
    siteBinding: deps.siteBinding, workspaceId: deps.workspaceId,
    principalId,
    path: draftPreviewPath({ workspaceId: deps.workspaceId, entryId: entry.id, templateChoice: entry.templateChoice ?? null }),
  });
  return SIGN_IN_HANDOFF_PATH.replace(":token", token);
}
