import { createPageEditorTranslator, type PageEditorTranslator } from "@jini-ai/admin/pages/page-editor-i18n";

import { COMMON_I18N } from "../../lib/i18n-common";
import { t as postT } from "../posts/posts-i18n";
import { pageBodyT } from "./page-body-i18n";

/**
 * @file Binds `@jini-ai/admin/pages/page-editor-i18n`'s Page editor translator to this app: the
 * fallback is this app's `COMMON_I18N`, and the editor vocabulary shared with the Posts editor
 * (`postEditorKeys` there) is routed to `features/posts/posts-i18n.ts`'s `t`. The dictionaries
 * themselves (`PAGE_EDITOR_DICT`, `SCRIPT_BLOCK_DICT`, markup and control copy) live in that module.
 */

/** Copy for a page whose text is read-only here, and for converting it. It describes this app's host
 *  screen, so it is not in the package's page editor dictionary. It also covers theme styles that did not load. */
export const PAGE_BODY_MESSAGES = {
  readOnly: "This page was saved in the older document format, so its text can't be edited here. Convert it to an HTML page to edit it. Until then, Save changes only the title, URL and status.",
  convert: "Convert to HTML to edit",
  confirmTitle: "Convert to HTML?",
  confirmBody: "The page becomes an HTML page. You can't switch it back from the admin, and it may look slightly different, so check the preview afterwards. If the page is published, the change is live right away.",
  confirm: "Convert page",
  saveFirst: "Save your other changes before converting.",
  changedElsewhere: "This page was changed somewhere else, so it was not converted. The latest version is shown now.",
  failed: "Converting this page failed. Check the preview before saving.",
  stylesFailed: "The theme's styles could not be loaded, so this editor may not look like the published page. Reload to try again.",
} as const;

const PAGE_BODY_KEYS = new Set<string>(Object.values(PAGE_BODY_MESSAGES));

const editorT = createPageEditorTranslator({ commonDictionary: COMMON_I18N }, { sharedEditorTranslator: postT });

/**
 * The Page editor owns its hook/error dictionary while reusing the established Posts editor
 * translator for identical editor controls. This host's page body notice has its own copy.
 */
export const t: PageEditorTranslator = ({ locale, key }) => PAGE_BODY_KEYS.has(key)
  ? pageBodyT({ locale, key })
  : editorT({ locale, key });
