import { refuseUnexpectedKeysPort, requireString, ToolInputError } from "@jini-ai/core";
import { PREPARE_SITE_OWNER_SETUP_CAPABILITY } from "@tovu/contracts/admin-chat-actions";
import { useAdminScreenAction } from "../../../lib/admin-screen-action";
import { siteNameErrorKey } from "../rules";
import type { SitesController } from "./use-sites.hooks";

type NewSiteForm = Pick<SitesController, "adminPassword" | "createName" | "creating" | "setCreateName" | "switchingEnabled">;

function prepareNewSiteForm({ controller, input }: { controller: NewSiteForm; input: Record<string, unknown> }) {
  refuseUnexpectedKeysPort(input, ["name"]);
  const name = requireString({ input, key: "name" }).trim();
  const invalidName = siteNameErrorKey({ raw: name });
  if (invalidName) throw new ToolInputError({ message: invalidName });
  if (!controller.switchingEnabled || controller.creating) {
    throw new ToolInputError({ message: "The New site form is unavailable right now." });
  }
  if (controller.createName.trim() !== name && (controller.createName || controller.adminPassword)) {
    throw new ToolInputError({ message: "There is already a draft in the New site form. Finish or clear it before preparing another site." });
  }
  controller.setCreateName(name);
  return { status: "input-required", name };
}

export function useSiteOwnerSetupChat({ controller }: { controller: NewSiteForm }, _optional = {}) {
  useAdminScreenAction({ id: PREPARE_SITE_OWNER_SETUP_CAPABILITY.id, handler: input => prepareNewSiteForm({ controller, input }) });
}
