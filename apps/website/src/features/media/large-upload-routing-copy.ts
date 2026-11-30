import { MAX_UPLOAD_BYTES, VIDEO_UPLOAD_LIMIT_BYTES } from "@tovu/contracts/upload-limits";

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

/** The plain-words routing sentence, with the cap derived from the enforced constant so it cannot drift. */
export const LARGE_UPLOAD_ROUTING =
  `An image or video too big to send inline here (anything over about 10 MB) goes through the local file import instead: ` +
  `save it in this site's folder or the folder the owner picked, find it with fs_list_files, then call ${LOCAL_IMPORT_TOOL_ID} ` +
  `with that root and path. That import accepts videos up to ${Math.round(VIDEO_UPLOAD_LIMIT_BYTES / (1024 * 1024))} MiB ` +
  `and images up to ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MiB and runs the same type and size checks. ` +
  `Large videos need a media store that supports streaming uploads.`;
