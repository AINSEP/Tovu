import type { CapabilityDef } from "@jini-ai/core/contracts/capabilities";

export const CHOOSE_WORKING_FOLDER_CAPABILITY = {
  id: "admin.choose_working_folder",
  description: "Open the native folder picker on the computer running Tovu. The person chooses a directory for the chat or cancels. Takes no path or other arguments. Uses the existing composer folder picker and its local admin session permission. Returns whether the person selected a folder.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  risk: "write",
  surface: "session",
} as const satisfies CapabilityDef;
