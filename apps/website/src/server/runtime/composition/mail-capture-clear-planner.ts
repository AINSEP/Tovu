import { MailActivityForbiddenError, MailActivityUnavailableError } from "@jini-ai/platform/mail";
import { createMailCaptureRepo } from "@jini-ai/platform/mail/sql";
import { planMailCaptureClear } from "@jini-ai/user-management/mail/site/capture-clear";
import type { CaptureClearPlan } from "@jini-ai/user-management/mail/status/delivery-tool-registrations";
import type { MailCaptureClearPlanner } from "#src/features/mail-status/delivery-tool-registrations";

/**
 * @file The host binding of `mail_clear_captured`'s planner: the capture repo over the site's
 * content kernel and the owner-grant check, supplied to `contributeMailDeliveryTools` at the tool
 * catalog manifest. Planning only reviews; the delete happens in the plan's `clear`, which the tool
 * calls only after the person approved the card.
 */

/** Plans "clear all" for this workspace as the caller; re-run at the write to catch a stale card. */
export function planMailDeliveryCaptureClear({ deps, ctx }: Parameters<MailCaptureClearPlanner>[0], _optional: Record<string, never> = {}): Promise<CaptureClearPlan> {
  return planSiteMailCaptureClear({ deps, principalId: ctx.principal.id });
}

/** Both entry points plan as their own principal; confirmation and revision checks stay with each caller. */
export function planSiteMailCaptureClear({ deps, principalId }: {
  deps: Pick<Parameters<MailCaptureClearPlanner>[0]["deps"], "contentKernel" | "workspaceId" | "authorize">; principalId: string;
}, _optional: Record<string, never> = {}): Promise<CaptureClearPlan> {
  if (!deps.contentKernel) throw new MailActivityUnavailableError();
  const checkPermission = ({ principalId, permission: name }: { principalId: string; permission: string }) => deps.authorize({ principalId, permission: name, workspaceId: deps.workspaceId, entityType: "mail" });
  return planMailCaptureClear({ principalId, workspaceId: deps.workspaceId, deps: { capture: createMailCaptureRepo({ db: deps.contentKernel }), checkPermission,
    forbidden: ({ permission }) => new MailActivityForbiddenError({ permission, message: "Only the site owner can clear captured test emails." }) } });
}
