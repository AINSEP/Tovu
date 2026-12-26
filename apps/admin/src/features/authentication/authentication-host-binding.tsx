import { useEffect, type ReactNode } from "react";
import type { AuthenticationSettingsShellProps } from "@jini-ai/admin/screens/authentication/authentication-host-slots";
import { I18nProvider, SETTINGS_DIALOG_DICTIONARIES, SettingsDialogShell, useI18n } from "@jini-ai/ui";
import "@jini-ai/ui/settings-dialog.css";
import "@jini-ai/admin/screens/authentication/authentication.css";

/** Keep the provider mounted on locale changes so the inline shell retains its selected tab. */
function SyncAuthenticationLocale({ locale }: { locale: string }) {
  const { locale: activeLocale, setLocale } = useI18n();
  useEffect(() => {
    if (activeLocale !== locale) setLocale(locale);
  }, [activeLocale, locale, setLocale]);
  return null;
}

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

/** Bind the inline shell and its styles at the host boundary. */
export function AuthenticationSettingsShell(props: AuthenticationSettingsShellProps) {
  return <SettingsDialogShell {...props} tabs={[...props.tabs]} />;
}
