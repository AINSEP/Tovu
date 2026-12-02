/** Host ledger, browser events and Tovu policy bound to Jini's shared settings codecs. */
import { createPrivacyConsentBrowserAdapter, createSettingsTabs, DEFAULT_INSTRUCTIONS } from "@jini-ai/admin/core/settings-tabs";
/** The sound catalog is `@jini-ai/ui`'s to grow; local default ids would drift
 * silently when it does. Registered defaults in `ui-tab-definitions.ts` genuinely
 * cannot import the UI package and are documented as needing to match. */
import { DEFAULT_NOTIFICATIONS_PREFERENCES, normalizeAccentColor } from "@jini-ai/ui";
import { DEFAULT_APPEARANCE, DEFAULT_INTERFACE, DEFAULT_LOCALE, INTERFACE_NAMESPACE } from "./admin-settings-defaults";
import { loadNamespaceValues, saveChangedEntries } from "./ledger-slice";

const privacyCallbacks = createPrivacyConsentBrowserAdapter({ deps: {
  getBrowser: () => typeof window === "undefined" ? undefined : window,
  createEvent: (type, init) => new CustomEvent(type, init),
  observe: () => undefined,
  withdrawalKey: "jini:metrics-withdrawal", consentEvent: "jini:metrics-consent-changed",
  saveMarkerStep: "Save metrics withdrawal marker", clearMarkerStep: "Clear metrics withdrawal marker",
} });

export const {
  loadInstructions, saveInstructions, loadNotifications, saveNotifications,
  loadPrivacy, savePrivacy, loadAppearance, saveAppearance,
  loadLanguage, saveLanguage, loadInterface, saveInterface,
  adminThemeAccent, withAdminThemeAccent,
} = createSettingsTabs({ deps: {
  loadNamespaceValues, saveChangedEntries, interfaceNamespace: INTERFACE_NAMESPACE, legacyThemeId: "classic",
  DEFAULT_INSTRUCTIONS, DEFAULT_LOCALE, DEFAULT_NOTIFICATIONS: DEFAULT_NOTIFICATIONS_PREFERENCES,
  DEFAULT_APPEARANCE, DEFAULT_INTERFACE, normalizeAccentColor, ...privacyCallbacks,
} });
