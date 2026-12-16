import { createMediaApi } from "@jini-ai/admin/screens/media/api/media-api";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { describeUploadOverLimit } from "@jini-ai/core/text";
import { uploadLimitFor } from "@tovu/contracts/upload-limits";
import { ApiError, request } from "../../../lib/admin-http/request";
import { siteUrl } from "../../../lib/site-url";

const client = createMediaApi({ request, siteUrl });
type MediaInput = Parameters<typeof client.uploadMedia>[0];
type DocumentInput = Parameters<typeof client.uploadDocument>[0];
type Metadata = NonNullable<Parameters<typeof client.uploadMedia>[1]>;
type UploadResult = Awaited<ReturnType<typeof client.uploadMedia>>;

/**
 * Jini's Media and Library controllers pass a string from their injected reader straight to
 * the upload port. Pass a single-use handle through that slot until the port accepts File.
 * Each selection gets its own handle, including concurrent uploads with the same filename.
 */
const selectedFiles = new Map<string, File>();
let nextHandle = 0;

export async function prepareUploadFile({ file }: { file: File }, _optional = {}): Promise<string> {
  // The controller has a single ceiling. Keep the smaller image limit and its localized refusal.
  const limitBytes = uploadLimitFor({ contentType: file.type });
  if (file.size > limitBytes) {
    const body = { fileBytes: file.size, limitBytes };
    throw new ApiError({ status: 413, message: describeUploadOverLimit(body) }, { code: "MEDIA_UPLOAD_TOO_LARGE", body });
  }
  const handle = `file:${++nextHandle}`;
  selectedFiles.set(handle, file);
  return handle;
}

/** Release the handle before starting I/O. Explicit base64 callers retain the legacy JSON contract. */
export function takeUploadFile<T extends DocumentInput>(input: T, _optional = {}): T | { file: File } {
  if (!input.dataBase64.startsWith("file:")) return input;
  const file = selectedFiles.get(input.dataBase64);
  selectedFiles.delete(input.dataBase64);
  if (!file) throw new Error("The selected upload is no longer available.");
  return { file };
}

function uploadFile({ file, kind }: { file: File; kind: "media" | "document" }, metadata: Metadata = {}) {
  const query = new URLSearchParams({ filename: file.name, kind });
  if (kind === "media") query.set("contentType", file.type);
  for (const key of ["alt", "caption", "credit"] as const) {
    const value = metadata[key];
    if (value !== undefined) query.set(key, value);
  }
  return request<UploadResult>({ path: `/workspaces/${WORKSPACE_ID}/media?${query}` }, {
    init: { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file },
  });
}

export const mediaApi = {
  ...client,
  uploadMedia(input: MediaInput | { file: File }, options: Metadata = {}) {
    return "file" in input ? uploadFile({ file: input.file, kind: "media" }, options) : client.uploadMedia(input, options);
  },
  uploadDocument(input: DocumentInput | { file: File }, _optional = {}) {
    return "file" in input ? uploadFile({ file: input.file, kind: "document" }) : client.uploadDocument(input);
  },
};
