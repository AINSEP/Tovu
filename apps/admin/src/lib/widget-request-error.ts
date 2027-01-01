import { ApiError, describeApiError, redactAdminErrorText } from "./admin-http/request";

/** A placement error can also be embedded in a successful creation notice, which supplies its own recovery step. */
export function describeWidgetError({ e, fallback }: { e: unknown; fallback: string }): string {
  const cause = e instanceof Error ? redactAdminErrorText({ text: e.message }).trim() : "";
  if (e instanceof ApiError && cause) return cause;
  if (fallback === "failed to place widget") return fallback;
  if (fallback === "failed to create widget") {
    return `The widget could not be created (${cause || "no details returned"}). Check the widget list before trying again.`;
  }
  if (fallback === "failed to load existing widgets") {
    return `The widget list did not load. ${cause || "No details were returned"}. Reopen the widget picker.`;
  }
  return describeApiError({ e, fallback });
}
