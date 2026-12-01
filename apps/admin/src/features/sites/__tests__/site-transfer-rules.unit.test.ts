import { expect, it, vi } from "vitest";
import { ApiError } from "@/lib/admin-http/request";
import { createFakeSiteTransferPort } from "../hooks/site-transfer-dependencies.hooks";
import { uploadOrExplain } from "../hooks/site-transfer-rules";

it.each([
  new Error("ZIP read failed"),
  new ApiError({ status: 413, message: "Archive is too large" }, { code: "TOO_LARGE" }),
  "upload cancelled",
])("preserves an upload failure without probing unrelated server state: %s", async failure => {
  const file = new File(["PK"], "site.tovu.zip", { type: "application/zip" });
  const uploadImportZip = vi.fn(async () => { throw failure; });
  const listImports = vi.fn(async () => ({ imports: [] }));
  const port = createFakeSiteTransferPort({ uploadImportZip, listImports });
  await expect(uploadOrExplain({ port, file })).rejects.toBe(failure);
  expect(uploadImportZip).toHaveBeenCalledExactlyOnceWith({ file });
  expect(listImports).not.toHaveBeenCalled();
});
