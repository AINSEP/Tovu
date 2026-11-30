import { UPLOAD_CAPS } from "@tovu/contracts/upload-limits";

/**
 * @file A212 — routes an agent's large video to the local file import path.
 *
 * `media_upload_asset` takes the file's bytes inline (base64), and an agent's own upload channel —
 * e.g. a browser-driving agent's file-upload tool — caps out around 10 MB, so a typical demo video
 * had no agent route into the library even though storage accepts videos up to 500 MiB. The local
 * import (`media_import_local_file`) streams large videos from the site or owner-picked folder when
 * the selected store supports staged writes. Keep the image and video ceilings separate here:
 * otherwise the assistant refuses a valid video before it even tries that import path.
 */

const LOCAL_IMPORT_TOOL_ID = "media_import_local_file";

const mib = (bytes: number) => Math.round(bytes / (1024 * 1024));

/** The plain-words routing sentence, with the caps derived from the ones the import is bound with
 *  (`UPLOAD_CAPS`) so it cannot drift. Videos have their own, larger ceiling (owner 2026-11-24). */
export const LARGE_UPLOAD_ROUTING =
  `An image or video too big to send inline here (anything over about 10 MB) goes through the local file import instead: ` +
  `save it in this site's folder or the folder the owner picked, find it with fs_list_files, then call ${LOCAL_IMPORT_TOOL_ID} ` +
  `with that root and path. That import accepts videos up to ${mib(UPLOAD_CAPS.maxVideoUploadBytes)} MiB and other files up to ` +
  `${mib(UPLOAD_CAPS.maxUploadBytes)} MiB, including images, and runs the same type and size checks. ` +
  `Large videos need a media store that supports streaming uploads.`;
