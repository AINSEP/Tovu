import type { Translate } from "@jini-ai/core/text";
import { redactAdminErrorText } from "@/lib/admin-http/request";

const explanations: Record<string, string> = {
  "preview reload failed": "The preview did not reload",
  "failed to load themes": "The theme list did not load",
  "failed to rescan themes": "The theme scan did not finish",
  "failed to duplicate theme": "The site did not confirm the theme copy",
  "failed to delete theme": "The site did not confirm moving the theme to Trash",
  "failed to switch theme": "The site did not confirm the theme change",
  "failed to load theme": "The theme did not load",
  "failed to read file": "The file did not open",
  "failed to refresh file list": "The file list did not refresh",
  "failed to save file": "The site did not confirm saving the file",
  "failed to save the original": "The site did not confirm saving the original",
  "failed to rename file": "The site did not confirm renaming the file",
  "failed to reset file": "The site did not confirm resetting the file",
  "failed to copy file": "The site did not confirm copying the file",
  "failed to delete file": "The site did not confirm deleting the file",
  "failed to update publish state": "The site did not confirm the publishing change",
  "failed to check theme": "The theme check did not finish"
};

/** Keep specific server explanations. A rejected request without an explanation does not tell us whether a write succeeded. */
export function themeRequestError({ error, key, t }: { error: unknown; key: string; t: Translate }): string {
  const label = t(key);
  const cause = error instanceof Error ? redactAdminErrorText({ text: error.message }).trim() : "";
  if (cause && cause !== key && cause !== label) return cause;
  const message = label === key ? explanations[key] ?? label : label;
  return `${message}. ${t("No details were returned. Check your connection to the site.")}`;
}
