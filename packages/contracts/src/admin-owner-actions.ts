/** Fixed labels for the admin action collector. No resource identity or form values cross the wire. */
export const ADMIN_OWNER_ACTIONS = [
  "static_export_requested",
  "static_publish_requested",
  "publish_preview_requested",
] as const;

export type AdminOwnerAction = typeof ADMIN_OWNER_ACTIONS[number];
