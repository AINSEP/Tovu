import { useEffect, type ReactNode } from "react";
import type { AuthenticationSettingsShellProps } from "@jini-ai/admin/screens/authentication/authentication-host-slots";
import { I18nProvider, SETTINGS_DIALOG_DICTIONARIES, SettingsDialogShell, useI18n } from "@jini-ai/ui";
import "@jini-ai/ui/settings-dialog.css";
import "@jini-ai/admin/screens/authentication/authentication.css";

/** Keep the provider mounted on locale changes so the inline shell retains its selected tab. */
function SyncAuthenticationLocale({ useI18nHook = useI18n, locale }: { locale: string } & { useI18nHook?: typeof useI18n }) {
  const { locale: activeLocale, setLocale } = useI18nHook();
  useEffect(() => {
    if (activeLocale !== locale) setLocale(locale);
  }, [activeLocale, locale, setLocale]);
  return null;
}

// Give the inline settings shell its own chrome dictionary and styles. It can translate its
// controls without taking ownership of the document locale.
export function AuthenticationLocaleProvider({ children, locale }: { children: ReactNode; locale: string }) {
  return (
    <I18nProvider initialLocale={locale} dictionaries={SETTINGS_DIALOG_DICTIONARIES}
      fallbackLocale="en" syncDocumentAttributes={false}>
      <SyncAuthenticationLocale locale={locale} />
      {children}
    </I18nProvider>
  );
}

export function useAuthenticationLocale(): string {
  return useI18n().locale;
}

/** `@jini-ai/ui`'s settings shell as the Authentication page's `SettingsShell` slot. */
export function AuthenticationSettingsShell(props: AuthenticationSettingsShellProps) {
  return <SettingsDialogShell {...props} tabs={[...props.tabs]} />;
}
