import { UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";

/** Incident replies contain only a closed code, the recorded reference and any retained run ID. */
const COPY = {
  CHAT_START_FAILED: "The desktop assistant could not start the reply. Try sending again.",
  CHAT_ATTACH_FAILED: "Could not open the reply stream. Reopen the conversation to reconnect to the existing reply.",
  CHAT_STOP_FAILED: "Could not stop the reply. It may still be running. Press Stop again; if it keeps running, stop the site.",
  CHAT_STATUS_FAILED: "Could not check the reply status. Check the conversation again.",
  CHAT_INVENTORY_FAILED: "Could not list assistant runtimes. Try scanning again.",
  CHAT_CONVERSATION_FAILED: "Could not update or load the conversation. Reopen it to check its state.",
  CHAT_DIRECTORY_FAILED: "Could not open or check the working folder. Check its permissions.",
  PROJECT_CATALOG_FAILED: "Could not read the websites list. Open Projects and try again.",
  PROJECT_LIFECYCLE_FAILED: "Could not finish changing the website's running state. Check its status in Projects.",
  PROJECT_SETTINGS_FAILED: "Could not finish the websites settings request. Reopen Settings to check its state.",
  PROJECT_IMPORT_FAILED: "Could not finish adding the website. Check Projects before trying again.",
  PROJECT_WRITE_FAILED: "Could not finish updating the website. Check its card in Projects.",
  PROJECT_VIEW_FAILED: "Could not open the requested website view. Check the website in Projects.",
  PROJECT_SIGNIN_FAILED: "Could not check which services can be connected during setup.",
  STORAGE_LIST_FAILED: "Could not check storage. Close and reopen Storage to try again.",
  STORAGE_PREVIEW_FAILED: "Could not prepare that storage action. Reopen Storage to check the item.",
  STORAGE_ACTION_FAILED: "Could not finish the storage action. Check what changed before trying again.",
  PREVIEW_WATCH_FAILED: "Could not watch for site preview changes. Reopen this view to try again.",
  PREVIEW_UNWATCH_FAILED: "Could not finish closing the site preview connection.",
  CHAT_ANSWER_FAILED: "Could not confirm the site's response to this approval. Check the site before repeating the action.",
} as const;

export type DesktopIpcFailureCode = keyof typeof COPY;
export type DesktopIpcFailure = {
  kind: "desktop-failure";
  code: DesktopIpcFailureCode;
  errorId: string;
  runId?: string;
};

const INCIDENT_ID = /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/;

type FailureWireValue = Partial<Record<keyof DesktopIpcFailure, unknown>>;

function hasFailureHeader(failure: FailureWireValue, _optional = {}): failure is Omit<DesktopIpcFailure, "runId"> & { runId?: unknown } {
  return failure.kind === "desktop-failure" && typeof failure.code === "string" && Object.hasOwn(COPY, failure.code)
    && typeof failure.errorId === "string" && INCIDENT_ID.test(failure.errorId);
}

export function readDesktopIpcFailure({ value }: { value: unknown }, _optional = {}): DesktopIpcFailure | undefined {
  if (!value || typeof value !== "object") return undefined;
  const failure = value as FailureWireValue;
  if (!hasFailureHeader(failure)) return undefined;
  const { kind, code, errorId, runId } = failure;
  return { kind, code, errorId, ...(typeof runId === "string" && runId.length <= 128 ? { runId } : {}) };
}

export function desktopIpcFailureError({ failure }: { failure: DesktopIpcFailure }, _optional = {}): Error & { code: DesktopIpcFailureCode } {
  const reference = failure.errorId === UNAVAILABLE_ERROR_ID ? "" : ` Reference ${failure.errorId}.`;
  return Object.assign(new Error(`${COPY[failure.code]}${reference}`), { code: failure.code });
}

export function unwrapDesktopIpcReply<T>({ value }: { value: T }, _optional = {}): Exclude<T, DesktopIpcFailure> {
  const failure = readDesktopIpcFailure({ value });
  if (failure) throw desktopIpcFailureError({ failure });
  return value as Exclude<T, DesktopIpcFailure>;
}
