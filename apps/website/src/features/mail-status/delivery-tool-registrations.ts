import { bindMailDeliveryTools, type MailDeliveryHostCollaborators } from "@jini-ai/user-management/mail/status/host-bindings";
import type { MailDeliveryToolDeps as Deps } from "@jini-ai/user-management/mail/status/delivery-tool-registrations";
import type { ContentKernel } from "../../platform/db/content-kernel.js";
import { approvalToolHandler } from "#src/contracts/core/human-confirm";
import { getMailActivity, listMailActivity, listMailSuppressions, MailActivityForbiddenError, MailActivityUnavailableError, MailSuppressionsUnavailableError, planMailSuppressionRemoval, readMailActivityId, readMailActivityQuery, readMailSuppressionQuery, readMailSuppressionRemoval, runMailSuppressionRemoval } from "@jini-ai/platform/mail";
import { readMailFeedbackSetup } from "@jini-ai/platform/mail/feedback-setup";
import { mailUseReadinessDepsFrom, readMailUseReadiness } from "@jini-ai/platform/mail/use-readiness";

export type MailDeliveryToolDeps = Deps & { contentKernel?: ContentKernel };
export type MailDeliveryToolCollaborators = MailDeliveryHostCollaborators<MailDeliveryToolDeps>;
export type MailCaptureClearPlanner = MailDeliveryToolCollaborators["planCaptureClear"];
export const { buildMailDeliveryRegistrations, contributeMailDeliveryTools } = bindMailDeliveryTools<MailDeliveryToolDeps>({ collaborators: {
  approvalToolHandler,
  deps: { getMailActivity, listMailActivity, listMailSuppressions, MailActivityForbiddenError, MailActivityUnavailableError, MailSuppressionsUnavailableError,
    planMailSuppressionRemoval, readMailActivityId, readMailActivityQuery, readMailSuppressionQuery, readMailSuppressionRemoval, runMailSuppressionRemoval,
    readMailFeedbackSetup, mailUseReadinessDepsFrom, readMailUseReadiness },
} });
