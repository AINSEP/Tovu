import { ASSISTANT_CONTENT_EDIT_GUIDANCE } from "@tovu/contracts/assistant-content-guidance";
import { createPostAgentToolCatalog } from "@jini-ai/cms/posts/agent-tools";
import { FEATURED_IMAGE_SCHEMA, POST_ID_SCHEMA } from "./post-schema-binding.js";
import { TIPTAP_DOC_SCHEMA } from "./tiptap-doc-schema.js";

export const postAgentToolCatalog = createPostAgentToolCatalog({
  editGuidance: ASSISTANT_CONTENT_EDIT_GUIDANCE,
  featuredImageSchema: FEATURED_IMAGE_SCHEMA,
  postIdSchema: POST_ID_SCHEMA,
  postIdExample: "post-spring-newsletter",
  tiptapDocSchema: TIPTAP_DOC_SCHEMA,
  copy: { contentPostRead: "content_read.content_post", navigate: "page.navigate", menuRead: "content_read.menu", updateMenuTree: "menus_update_menu_tree", fetchPublishedPage: "fetch_published_page", postPreview: "content_post_preview", trashRestoreItem: "trash_restore_item" },
}).map(tool => {
  switch (tool.name) {
    case "content_post_get":
      // The generic reader projects document JSON. The page reader owns the saved HTML.
      return { ...tool, description: tool.description + " For saved HTML page content, call pages_read_html with the page ID, including for drafts." };
    case "content_post_delete":
      // The shared catalog serves hosts with different policies. Trash moves here are reversible and direct.
      return { ...tool, description: tool.description.replace("Waits for human approval, then moves", "Immediately moves") };
    default:
      return tool;
  }
});
