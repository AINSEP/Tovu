/**
 * @file STAYS-HOST: host binding of the Jini Posts dictionary (`@jini-ai/admin/posts/posts-i18n/create-posts-dictionary`)
 * plus product copy. The neutral dictionary data and its factory live in Jini; this file only binds
 * Tovu's own `COMMON_I18N` as the shared-words fallback and re-exports the host-facing names the
 * feature's importers already use. No entry of this dictionary names the product today — one that
 * does (K3) goes in `productEntries` below, never into the Jini package.
 */
import { COMMON_I18N } from "../../lib/i18n-common";
import { createPostsDictionary } from "@jini-ai/admin/posts/posts-i18n/create-posts-dictionary";
import { t as translateEmail } from "@jini-ai/admin/screens/email/email-i18n";
import { EDITOR_FAILURE_DICT } from "@jini-ai/admin/shell/lib/editor-failure-i18n";

// The shared Email dictionary already translates this exact prompt in every admin locale.
const LEAVE_PROMPT = "You have unsaved changes. Leave without saving?";
const editorCommonDictionary = Object.fromEntries(
  Object.entries(COMMON_I18N).map(([locale, entries]) => [
    locale,
    { ...entries, [LEAVE_PROMPT]: translateEmail({ locale, key: LEAVE_PROMPT }) },
  ]),
);

export const { dictionary: POSTS_DICT, t } = createPostsDictionary({
  commonDictionary: editorCommonDictionary,
  editorFailureDictionary: EDITOR_FAILURE_DICT,
});
