import { htmlConsentWarning, isThemeMarkup } from "@tovu/contracts/html-consent-warning";

export function themeHtmlConsentWarning({ path, content }: { path: string; content: string | null }, _options = {}): string | undefined {
  return content !== null && isThemeMarkup({ path }) ? htmlConsentWarning({ html: content }) : undefined;
}
