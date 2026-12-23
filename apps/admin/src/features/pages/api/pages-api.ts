import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { request } from "@/lib/admin-http/request";
import { createPagesApi } from "@jini-ai/admin/pages/api/pages-api";

/** The admin API calls of the pages feature, over this host's `request`. */
export const pagesApi = createPagesApi({ request, workspaceId: WORKSPACE_ID });

/** Converting a document-format page: the server's HTML for its content, then the ordinary HTML write
 *  (which refuses a version that is no longer current). */
export const pageHtmlConversionApi = {
  read: ({ id }: { id: string }) =>
    request<{ html: string; version: number }>({
      path: `/workspaces/${WORKSPACE_ID}/pages/${encodeURIComponent(id)}/html-conversion`,
    }),
  write: pagesApi.updatePageHtml,
};
