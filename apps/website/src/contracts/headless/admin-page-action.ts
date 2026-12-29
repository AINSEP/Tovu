import { adminControlApproval } from "./admin-page-control-handles.js";

export type AdminPageAction = "edit" | "publish" | "delete";

export const ADMIN_PAGE_ACTION_QUERY = "__tovu_page_action__:";
export const ADMIN_PAGE_ACTION_CHECK = "__tovuPageAction";

export function isAdminPageAction(required: { value: unknown }, _optional = {}): required is { value: AdminPageAction } {
  const { value } = required;
  return value === "edit" || value === "publish" || value === "delete";
}

export function isAdminPageMutation({ capabilityId }: { capabilityId: string }, _optional = {}): boolean {
  return capabilityId === "page.click" || capabilityId === "page.drag";
}

export function adminPageAction({ capabilityId, input, declarationFor }: {
  capabilityId: string;
  input: Record<string, unknown>;
  declarationFor: (required: { handle: unknown }) => AdminPageAction | undefined;
}, _optional = {}): AdminPageAction {
  const source = effectForHandle({ handle: input.handle, declarationFor });
  if (capabilityId !== "page.drag") return source;
  // The driver resolves an indexed destination later. Its effect cannot be inferred from the list.
  if (input.listHandle !== undefined || input.index !== undefined) return "delete";
  const destination = effectForHandle({ handle: input.targetHandle, declarationFor });
  if (source === "delete" || destination === "delete") return "delete";
  return source === "publish" || destination === "publish" ? "publish" : "edit";
}

function effectForHandle({ handle, declarationFor }: {
  handle: unknown;
  declarationFor: (required: { handle: unknown }) => AdminPageAction | undefined;
}, _optional = {}): AdminPageAction {
  // Handles already published by older screens keep their established behavior until the control
  // declares its effect. Everything else needs a card when the action is opaque.
  return declarationFor({ handle }) ?? (adminControlApproval({ handle }) === "direct" ? "edit" : "delete");
}
