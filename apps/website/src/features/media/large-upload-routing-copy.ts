import { UPLOAD_CAPS } from "@tovu/contracts/upload-limits";

/**
 * @file A212 — routes an agent's large video to the local file import path.
 *
 * `media_upload_asset` takes the file's bytes inline (base64), and an agent's own upload channel —
 * e.g. a browser-driving agent's file-upload tool — caps out around 10 MB, so a typical demo video
 * had no agent route into the library even though the server accepts far more. The local file
 * import (`media_import_local_file`) already reads the bytes server-side from the site folder or the
 * owner-picked folder with the full cap and the same type/size checks; this only tells the agent, at
 * the moment it reaches for the inline upload, that the bigger route exists and how to use it.
 */

const LOCAL_IMPORT_TOOL_ID = "media_import_local_file";

const mib = (bytes: number) => Math.round(bytes / (1024 * 1024));

/** The plain-words routing sentence, with the caps derived from the ones the import is bound with
 *  (`UPLOAD_CAPS`) so it cannot drift. Videos have their own, larger ceiling (owner 2026-11-24). */
export const LARGE_UPLOAD_ROUTING =
  `A video or other file too big to send inline here (anything over about 10 MB) goes through the local file import instead: ` +
  `save it in this site's folder or the folder the owner picked, find it with fs_list_files, then call ${LOCAL_IMPORT_TOOL_ID} ` +
  `with that root and path. That import accepts videos up to ${mib(UPLOAD_CAPS.maxVideoUploadBytes)} MiB and other files up to ` +
  `${mib(UPLOAD_CAPS.maxUploadBytes)} MiB, and runs the same type and size checks.`;
