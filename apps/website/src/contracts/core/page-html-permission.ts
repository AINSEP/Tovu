/**
 * The permission required to write a Page's bespoke HTML body, at every sink that can do so.
 *
 * Named once and imported by both writers so the gate and the 403/refusal body cannot drift apart.
 * The tests that certify it deliberately hand-type the literal instead of importing this — see
 * `pages-update-html-auth.test.ts`'s `LITERAL_PERMISSION` for why.
 */
export const PAGES_EDIT_HTML_PERMISSION = "pages.edit_html";
