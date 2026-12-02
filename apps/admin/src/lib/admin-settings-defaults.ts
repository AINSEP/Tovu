/** Tovu admin policy: theme identity, visual defaults and source locale stay in the host. */
import type { AppearanceConfig, InterfaceConfig } from "@jini-ai/admin/core/settings-tabs";
/** Per-operator admin chrome preferences — registered by the website's
 *  `@jini-ai/cms/settings/site/admin-interface`, mirrored (not re-derived) here. */
export const INTERFACE_NAMESPACE = "core.interface";

/**
 * Defaults to LIGHT, not `'system'`.
 *
 * The rest of the Tovu admin is a light surface with no dark variant, so
 * following the OS would put a dark settings panel inside a light app for
 * every operator on a dark-mode machine. `'system'` is still selectable — it
 * is just not the default, because here it means "match an OS the surrounding
 * UI doesn't match".
 */
export const DEFAULT_APPEARANCE: AppearanceConfig = { theme: "light", accentColor: "#2563eb" };

export const DEFAULT_LOCALE = "en";

/** `hideChatFabWhileOpen: true`: the behaviour the owner approved before this became a choice
 *  (2026-10-06). `wrapTabs: false`: the swipeable one-row strip stays the phone default. */
export const DEFAULT_INTERFACE: InterfaceConfig = { hideChatFabWhileOpen: true, wrapTabs: false, adminTheme: "classic" };

