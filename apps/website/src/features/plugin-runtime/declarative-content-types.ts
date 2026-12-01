/**
 * @file A plugin's manifest-declared content types (`tovu.plugin.json` → `contentTypes`) — Tovu's
 * binding of the plugin-owned rules in `@jini-ai/plugins/host` (`createDeclarativeContentTypes`) to
 * this site's content-type vocabulary and reserved keys. AW-7 Tier 1, 2026-10-04; split by owner in
 * EXTRACT-S6 L1a. The bounds, grammar, tier rule, plan and apply live in Jini, with their rationale;
 * this module exports one bound operation bundle for the host and its tests.
 *
 * Host rules this binding keeps (the provisioner itself names no envelope or vocabulary):
 * - **Owner `site`.** Types are registered under the default `ext.site` envelope, not `ext.<plugin>`:
 *   every display path (collection marker, Collection list widget, entries SQL) reads `ext.site`
 *   only, so a plugin-owned envelope would be invisible on the public site. Recorded as a missing
 *   primitive in the AW-7 report.
 *   @agent-note `createDeclaredContentTypePorts` must keep registering with no `owner`, so a
 *   declared type stays in `ext.site`; the same ports object serves both plan and apply.
 * - @agent-note The vocabulary below is the CMS's own (`@jini-ai/cms/content-types`), the same rules
 *   `registerContentType` enforces; the grammar text is printed in saved/compared diagnostics, so
 *   its bytes stay exactly as before. A lost create race is recognized only as
 *   `ContentTypeAlreadyExistsError`; every other register error is rethrown unchanged.
 * - @agent-note ONE bound instance serves discovery (`validateManifest`), install and enable.
 */
import {
  CONTENT_TYPE_FIELD_KINDS,
  IDENTIFIER_GRAMMAR_PATTERN,
  ContentTypeAlreadyExistsError,
  isContentTypeFieldKind,
  isIndexableFieldKind,
  validateIdentifierGrammar,
} from "@jini-ai/cms/content-types";
import {
  createDeclarativeContentTypes,
} from "@jini-ai/plugins/host";

import { SYSTEM_CONTENT_TYPES } from "@jini-ai/cms/entries/site/system-content-types";

export const declarativeContentTypes = createDeclarativeContentTypes(
  {
    cms: {
      fieldKinds: CONTENT_TYPE_FIELD_KINDS,
      isFieldKind: isContentTypeFieldKind,
      isIndexable: isIndexableFieldKind,
      validateIdentifier: validateIdentifierGrammar,
      identifierGrammar: IDENTIFIER_GRAMMAR_PATTERN,
      isAlreadyExists: ({ error }) => error instanceof ContentTypeAlreadyExistsError,
    },
    /** Keys core owns: `post`/`page` are permanently reserved by the content-types package, and the
     *  system types (widgets, widget areas, menus) are platform plumbing. */
    reservedKeys: ["post", "page", ...SYSTEM_CONTENT_TYPES],
  },
  {}
);
