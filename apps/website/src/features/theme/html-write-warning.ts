import { htmlConsentWarning, isThemeMarkup } from "@tovu/contracts/html-consent-warning";

/** Assistant HTML writes have no deployment origin. Relative assets travel with the theme. */
export function themeHtmlConsentWarning({ path, content }: { path: string; content: string | null }, _options = {}): string | undefined {
  return content !== null && isThemeMarkup({ path }) ? htmlConsentWarning({ html: content }) : undefined;
}
