import { describeApiError } from "@/lib/admin-http/request";
import { requestAssistantPrompt } from "@jini-ai/admin/shell/lib/assistant-prompt-bus";
import { liveImportPrompt, validWebsiteAddress } from "./site-transfer-rules";
import type { passwordProblemFor } from "./site-transfer-rules";
import type { SiteImportController, useSiteImport } from "./use-site-transfer.hooks";
import type { useSiteImportState } from "./use-site-import-state.hooks";
import type { createSiteImportAction, createSiteOwnerAction } from "./site-import-actions";

export function createSiteImportController(
  {
    savedKeysPassword, setSavedKeysPassword, unavailable, list, t, link, setLink, file, chooseFiles, setFile, importing, importError, startImport, current,
    setPassword, setConfirm, setCurrent, setOwnerError, password, confirm, passwordProblem, settingOwner, ownerError, completeOwner, liveAddress, setLiveAddress,
    arrivedForImport, imports, nextCursor, loadingMore, moreError, loadMore,
  }:
    Pick<ReturnType<typeof useSiteImportState>, "savedKeysPassword" | "setSavedKeysPassword" | "unavailable" | "list" | "link" | "setLink" | "file"
    | "chooseFiles" | "setFile" | "importing" | "importError" | "current" | "setPassword" | "setConfirm" | "setCurrent" | "setOwnerError" | "password" | "confirm"
    | "settingOwner" | "ownerError" | "liveAddress" | "setLiveAddress" | "arrivedForImport" | "imports" | "nextCursor" | "loadingMore" | "moreError" | "loadMore"> &
    Pick<Parameters<typeof useSiteImport>[0], "t"> &
    Pick<ReturnType<typeof createSiteImportAction>, "startImport"> &
    Pick<ReturnType<typeof createSiteOwnerAction>, "completeOwner"> &
    { passwordProblem: ReturnType<typeof passwordProblemFor> },
  _optional = {},
) : SiteImportController {
  const liveAddressValid = validWebsiteAddress({ address: liveAddress });
  return {
    savedKeysPassword,
    setSavedKeysPassword,
    imports: unavailable ? [] : imports,
    nextCursor, loadingMore, moreError, loadMore,
    listError: list.error && !unavailable ? describeApiError({ e: list.error, fallback: t("Couldn't load imports.") }) : null,
    link,
    setLink,
    file,
    chooseFiles,
    clearFile: () => setFile(null),
    canImport: !unavailable && (Boolean(file) || link.trim().length > 0),
    importing,
    importError: importError ?? unavailable,
    startImport,
    current,
    password, setPassword, confirm, setConfirm, passwordProblem, settingOwner, ownerError, completeOwner,
    resume: ({ item }, _options = {}) => resumeSiteImport({ item, setSavedKeysPassword, setPassword, setConfirm, setCurrent, setOwnerError }),
    liveAddress,
    setLiveAddress,
    liveAddressValid,
    startLiveImport: () => {
      if (liveAddressValid) requestAssistantPrompt({ text: liveImportPrompt({ address: liveAddress }) });
    },
    arrivedForImport,
  };
}

/** Resume clears credentials from the previous import before selecting the history row. */
function resumeSiteImport({ item, setSavedKeysPassword, setPassword, setConfirm, setCurrent, setOwnerError }: {
  item: SiteImportController["current"];
} & Pick<ReturnType<typeof useSiteImportState>, "setSavedKeysPassword" | "setPassword" | "setConfirm" | "setCurrent" | "setOwnerError">, _optional = {}) {
  setSavedKeysPassword("");
  setPassword("");
  setConfirm("");
  setCurrent(item);
  setOwnerError(null);
}
