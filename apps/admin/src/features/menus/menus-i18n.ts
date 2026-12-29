/**
 * @file STAYS-HOST: host binding of the Jini Menus dictionary (`@jini-ai/admin/screens/menus/menus-i18n/create-menus-dictionary`)
 * plus product copy. The neutral dictionary data and its factory live in Jini; this file only binds
 * Tovu's own `COMMON_I18N` as the shared-words fallback and exports the translator the
 * feature's importers use. No entry of this dictionary names the product today — one that
 * does (K3) goes in `productEntries` below, never into the Jini package. Today `productEntries`
 * carries only the host's trashed-record notice.
 */
import { COMMON_I18N } from "../../lib/i18n-common";
import { TRASHED_RECORD_ENTRIES } from "../../lib/trashed-record-i18n";
import { createMenusDictionary } from "@jini-ai/admin/screens/menus/menus-i18n/create-menus-dictionary";

/** Feature copy falls back to `COMMON_I18N`, then the key, via `createDictionaryTranslator`
 *  (same fallback `trash-i18n.ts` uses); `use-menus.hooks.ts` and `use-menu-editor.hooks.ts` call `t` directly. */
export const { t } = createMenusDictionary({ commonDictionary: COMMON_I18N, productEntries: TRASHED_RECORD_ENTRIES });
