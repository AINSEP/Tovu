import { entityTypeLabel as sharedEntityTypeLabel } from "@jini-ai/admin/screens/trash/rules";
import { t } from "./trash-i18n";
import { ApiError, REQUEST_TIMEOUT_CODE, describeApiError, redactAdminErrorText } from "@/lib/admin-http/request";

/** A timeout settles the load; give the operator a localized next action. */
export function describeTrashLoadError({ error, locale }: { error: unknown; locale: string }, _optional = {}): string {
  if (error instanceof ApiError && error.code === REQUEST_TIMEOUT_CODE) {
    return t({ locale: locale, key: "The Tovu API did not respond. Try refreshing the Trash." });
  }
  const label = t({ locale, key: "failed to load the Trash" });
  // The longer advice has no translations, so a translated label stands alone.
  if (label !== "failed to load the Trash") return describeApiError({ e: error, fallback: label });
  const cause = error instanceof Error ? redactAdminErrorText({ text: error.message }) : "";
  if (error instanceof ApiError && cause) return cause;
  return `${label}. ${cause || "No details were returned"}. Try refreshing the Trash.`;
}

const addedTrashLabels = new Map([
  ["entry", "Collection entry"],
  ["skill", "Skill"],
  ["webhook_subscription", "Webhook subscription"],
]);

export function addedTrashKindLabel({ entityType }: { entityType: string }, _optional = {}): string | undefined {
  return addedTrashLabels.get(entityType);
}

export function entityTypeLabel(input: Parameters<typeof sharedEntityTypeLabel>[0], _optional = {}): string {
  const kind = typeof input.entity === "string" ? input.entity : input.entity.entityType;
  const label = addedTrashKindLabel({ entityType: kind });
  return label ? input.translate(label) : sharedEntityTypeLabel(input);
}
