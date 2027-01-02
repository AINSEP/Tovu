import { UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
import { apiErrorIdOf, describeApiError } from "@/lib/admin-http/request";
import { MAX_IMPORT_ZIP_BYTES, uploadOrExplain, validShareLink } from "./site-transfer-rules";
import type { useSiteImportState } from "./use-site-import-state.hooks";
import type { useSiteImport } from "./use-site-transfer.hooks";

/** Both import notices carry plain text, so include a server reference only once. */
export function importFailureMessage({ error, fallback }: { error: unknown; fallback: string }) {
  const message = describeApiError({ e: error, fallback });
  const reference = apiErrorIdOf({ error })?.trim();
  if (!reference || reference === UNAVAILABLE_ERROR_ID || message.includes(reference)) return message;
  return `${message} Reference ${reference}.`;
}

export async function completeSiteOwner(
  {
    password, confirm, current, settingOwner, setSettingOwner, setOwnerError, setCurrent, port, savedKeysPassword, setPassword, setConfirm, t,
    setSavedKeysPassword, refresh,
  }:
    Pick<ReturnType<typeof useSiteImportState>, "password" | "confirm" | "current" | "settingOwner" | "setSettingOwner" | "setOwnerError" | "setCurrent"
    | "savedKeysPassword" | "setPassword" | "setConfirm" | "setSavedKeysPassword" | "refresh"> &
    Pick<Parameters<typeof useSiteImport>[0], "port" | "t">,
  _optional = {},
) {
  const passwordsReady = password.length > 0 && confirm === password;
  if (!current || settingOwner || !passwordsReady) return;
  setSettingOwner(true);
  setOwnerError(null);
  try {
    setCurrent(await port.completeImportOwner({ importId: current.importId, adminPassword: password,
      ...(current.hasEncryptedKeys && savedKeysPassword ? { savedKeysPassword } : {}) }));
    setPassword("");
    setConfirm("");
  } catch (failure) {
    setOwnerError(importFailureMessage({ error: failure, fallback: t("Couldn't create the site.") }));
  } finally {
    // The archive password must not linger after an attempted submission, including failures.
    setSavedKeysPassword("");
    setSettingOwner(false);
    refresh();
  }
}

/** Why the chosen source cannot start an import, as a message key; `null` when it can. */
function importSourceRefusal({ file, link }: { file: File | null; link: string }): string | null {
  if (!file && !validShareLink({ link: link })) return "Paste an https:// share link.";
  if (file && file.size > MAX_IMPORT_ZIP_BYTES) return "This zip is over the 300 MB limit.";
  return null;
}

export async function startSiteImport(
  { importing, unavailable, file, link, setImportError, t, setImporting, setSavedKeysPassword, port, setCurrent, setLinkState, setFile, refresh }:
    Pick<ReturnType<typeof useSiteImportState>, "importing" | "unavailable" | "file" | "link" | "setImportError" | "setImporting" | "setSavedKeysPassword"
    | "setCurrent" | "setLinkState" | "setFile" | "refresh"> &
    Pick<Parameters<typeof useSiteImport>[0], "t" | "port">,
  _optional = {},
) {
  if (importing || unavailable) return;
  const refusal = importSourceRefusal({ file, link });
  if (refusal) {
    setImportError(t(refusal));
    return;
  }
  setImporting(true);
  setSavedKeysPassword("");
  setImportError(null);
  try {
    const source = file ? { uploadId: (await uploadOrExplain({ port, file })).uploadId } : { url: link.trim() };
    setCurrent(await port.startImport(source));
    setLinkState("");
    setFile(null);
  } catch (failure) {
    setImportError(importFailureMessage({ error: failure, fallback: t("Import failed. No site was changed.") }));
  } finally {
    setImporting(false);
    refresh();
  }
}
