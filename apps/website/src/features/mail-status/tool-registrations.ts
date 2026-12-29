import { bindMailStatusTools, type MailStatusHostDeps } from "@jini-ai/user-management/mail/status/host-bindings";
import { settingsApprovalToolHandler } from "#src/contracts/core/human-confirm";
import { isMailDeliveryAvailable, MAIL_DELIVERY_UNAVAILABLE_NOTE } from "../../platform/mail/index.js";
import { planMailTestSend, readTestRecipient, runMailTestSend } from "@jini-ai/platform/mail/test-send";

export type MailStatusToolDeps = MailStatusHostDeps;
export const { buildMailStatusRegistrations, contributeMailStatusTools } = bindMailStatusTools({ collaborators: {
  approvalToolHandler: settingsApprovalToolHandler, isMailDeliveryAvailable, unavailableNote: MAIL_DELIVERY_UNAVAILABLE_NOTE,
  planMailTestSend, readTestRecipient, runMailTestSend,
} });
