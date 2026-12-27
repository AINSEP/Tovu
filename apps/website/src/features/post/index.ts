export { createPublicPostReader, getAdminPostByIdOrSlug, listAdminPages, listAdminPosts, listPublishedPosts } from "@jini-ai/cms/posts/post-read";

// Pages live in `features/pages`, not here. A Page is a bespoke HTML document and a Post is a
// Tiptap one; they are separate features that happen to share a table. Nothing Pages-specific
// should be re-exported from this barrel.
export { InMemoryPostRepo } from "./repo.memory.js";
export { SqlitePostRepo } from "./repo.sqlite.js";

export { publicPostRepo } from "./public-reads.js";
