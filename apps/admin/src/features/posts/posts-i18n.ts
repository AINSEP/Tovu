/**
 * @file STAYS-HOST: host binding of the Jini Posts dictionary (`@jini-ai/admin/posts/posts-i18n/create-posts-dictionary`)
 * plus product copy. The neutral dictionary data and its factory live in Jini; this file only binds
 * Tovu's own `COMMON_I18N` as the shared-words fallback and re-exports the host-facing names the
 * feature's importers already use. No entry of this dictionary names the product today — one that
 * does (K3) goes in `productEntries` below, never into the Jini package.
 */
import { COMMON_I18N } from "../../lib/i18n-common";
import { TRASHED_RECORD_ENTRIES } from "../../lib/trashed-record-i18n";
import { createPostsDictionary } from "@jini-ai/admin/posts/posts-i18n/create-posts-dictionary";
import { t as translateEmail } from "@jini-ai/admin/screens/email/email-i18n";
import { EDITOR_FAILURE_DICT } from "@jini-ai/admin/shell/lib/editor-failure-i18n";

/** `POSTS_DICT[locale]?.[key] ?? COMMON_I18N[locale]?.[key] ?? key` via `createDictionaryTranslator`
 *  (same fallback `trash-i18n.ts` uses); `Posts.tsx`, `rules.ts`'s `postRowMenuItems` and
 *  `use-post-editor.hooks.ts` call `t` directly. */
const { dictionary: POSTS_DICT, t: translatePosts } = createPostsDictionary({
  commonDictionary: COMMON_I18N,
  editorFailureDictionary: EDITOR_FAILURE_DICT,
  productEntries: TRASHED_RECORD_ENTRIES,
});

export { POSTS_DICT };

export const t = Object.assign(
  (input: Parameters<typeof translatePosts>[0]) => {
    // The shared Email translator already covers this exact prompt in every admin locale.
    if (input.key === "You have unsaved changes. Leave without saving?") return translateEmail(input);
    return translatePosts(input);
  },
  { dictionary: translatePosts.dictionary },
);
