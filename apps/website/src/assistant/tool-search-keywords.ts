import { createSearchEnricher } from "@jini-ai/core/tool-catalog-memory";
import { readAgentPluginMetadata } from "@jini-ai/agent-plugins/manifest";
import { nativeToolIndexQueries, nativeToolMetadata } from '../contracts/core/tool-metadata/index.js';
import type { ToolMetadata } from '@jini-ai/core';
import { collectDeclaredToolKeywords, mergeKeywordMaps } from '@jini-ai/registry/tool-catalog-builder';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { bundledAgentPluginsDir } from '../platform/site-dir/product-root.js';
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "#src/features/agent-plugins/identity-read-policy";

/** Product-owned source enumeration; installed packages cannot contribute search authority. */
type BundledToolKeywordSources = (required: { sourceRoot: string; filename: string }, optional?: Record<string, never>) => readonly { pluginId: string; packageRoot: string }[];

/**
 * Read search-only words from shipped manifests, including disabled plugins. Installed packages
 * cannot contribute here: this root follows the existing bundled contribution trust boundary.
 * Missing or malformed optional metadata contributes nothing; no plugin code is executed.
 * @param required Product-owned bundled root.
 * @param optional Source enumeration and text-reader ports for failure-path tests.
 * @returns Tool vocabulary only, with no authority over registration, approval or callbacks.
 * @complexity O(p + k) for p manifests and k keyword entries; one read per manifest.
 */
export function readBundledToolKeywords(required: { sourceRoot: string }, optional: {
  sources?: BundledToolKeywordSources;
  readText?: (file: string) => string;
} = {}): Record<string, string> {
  const listSources = optional.sources;
  if (!listSources) return Object.create(null);
  return collectDeclaredToolKeywords({
    listSources: () => listSources({ ...required, filename: 'plugin.json' }),
    readDeclaration: ({ source }) => {
      const readText = optional.readText ?? ((file: string) => readFileSync(file, 'utf8'));
      const manifest = JSON.parse(readText(path.join(source.packageRoot, 'plugin.json')));
      return readAgentPluginMetadata({ value: manifest }, TOVU_AGENT_PLUGIN_IDENTITY_READ).metadata.toolKeywords;
    },
    // Metadata can enrich only existing native tools.
    isKnownTool: ({ id }) => Object.hasOwn(nativeToolMetadata.byId, id),
  });
}

let bundledKeywords: Record<string, string> | undefined;

/** Read the caller-bound bundled vocabulary without selecting plugin sources. @complexity O(1). */
function bundledToolKeywords(_required: Record<string, never>, _optional: Record<string, never> = {}): Record<string, string> {
  return bundledKeywords ?? {};
}
/**
 * @file Operator vocabulary for tool search — the words a human uses that a tool's own description
 * does not contain.
 *
 * ## Why this exists
 *
 * BM25 can rank only indexed vocabulary. Operators ask for "images" or "snapshots" while domain
 * descriptions may say "assets" or "restore points". Meta-tool discovery is the model's route to
 * the catalog, so missing vocabulary makes a working tool unreachable.
 *
 * Choose everyday domain synonyms independently of evaluation queries. The held-out cases in
 * `development/evals/tool-search-quality.eval.ts` assess discovery without shaping this vocabulary.
 * Domain registration contracts own the words; Jini metadata projects them and the shared search
 * enricher folds/strips indexed text without changing authored descriptions.
 *
 * Only tools an operator plausibly asks for in plain language need an entry. A tool absent from this
 * map is unchanged — it keeps ranking on its id and description alone.
 */

/**
 * Tool id -> extra search vocabulary. Space-separated terms; word order does not matter (BM25 treats
 * these as a bag of terms). Include plurals AND singulars explicitly: the index uses FTS5's default
 * `unicode61` tokenizer, which does not stem, so "image" and "images" are different tokens.
 */
/** Host actions share vocabulary with catalog tools for different jobs: opening a screen versus
 * returning its URL, copying one entry versus a site, and reviewing a publish plan versus sending
 * changes live. Index these phrases alongside the portable descriptions and keyword declarations. */
const HOST_ACTION_KEYWORDS: Readonly<Record<string, string>> = {
  agent_plugin_ui_ux_design: "design systems component library ui components accessibility WCAG inclusive design keyboard navigation accessible frontend review UI compliance visual design guidance design audit web accessibility audit accessibility testing accessibility remediation",
  "admin.publish_content": "list pending publish items preview unpublished changes waiting to go live review changes that would be published show what is queued without publishing",
  "chat.cancel_run": "stop generating stop responding interrupt current answer halt reply cancel ongoing chat run",
  "chat.get_state": "check is chat busy message box composer text running currently typing unsent draft status latest answer",
  chat_settings_get: "which model conversation currently using current chat model permissions active model reasoning tools",
  get_page_context: "which editor open item selected inspect selected row current editor open record current admin context",
  "page.highlight": "point out outline control circle mark draw attention show where that field is",
  comments_update_settings: "turn off comments on the site disable site commenting stop accepting new comments",
  "content_read.content_post": "read saved page text body content about page what is in it current draft article",
  "content_read.setting_definition": "workspace define a setting available setting definition schema key field",
  "content_read.webhook_subscription": "webhooks webhook subscriptions destinations endpoints receiving sending events URLs",
  observability_read_timings: "operations take longest on average how often fail average latency percentiles operation failure rate",
  content_duplicate: "copy page copy post copy form duplicate page clone entry duplicate draft from existing content",
  credential_save: "save api key add api key enter api key store payment provider credential configure checkout integration secret token email service API key transactional email delivery SMTP sender provider credential",
  identity_policy_list_permissions: "view role permissions inspect role permissions role grants role actions audit role access role capabilities role privileges role resource constraints role authorization",
  plugin_capability_word_count: "article length text length word total reading time minutes to read estimate article reader length",
  "page.navigate": "open page open screen open settings open editor open menu open plugin open dashboard show admin show screen show page show editor bring up an admin panel go to section switch tabs no link needed",
  plugins_set_enabled: "turn off comments plugin toggle installed plugin turn on extension enable plugin disable plugin switch off plugin",
  publish_content_status: "live site not updating after publish check publish status site update stuck sync health last published troubleshoot publishing",
  sites_duplicate_site: "second working copy entire site for testing clone full website staging sandbox",
  sites_stop_site: "stop serving local test site on this machine shut down site process",
  sites_update_config: "change folders app scans for local sites discovery roots search location",
  theme_copy_file: "make spare copy theme stylesheet in same folder duplicate single theme file",
  settings_get_effective: "site settings app settings site configuration workspace settings view site settings read site preferences",
  site_describe_capabilities: "site capabilities discover what a site can do site functionality available site features website capabilities site tool overview",
};
let searchKeywords: Readonly<Record<string, string>> | undefined;

/** Merge search-only declarations on first use. Optional manifest failures contribute no words.
 * @complexity O(p + k) manifests and keyword entries once, then O(1). */
export function toolSearchKeywords(_required: Record<string, never>, optional: { sources?: BundledToolKeywordSources } = {}): Readonly<Record<string, string>> {
  if (optional.sources && !bundledKeywords) {
    bundledKeywords = readBundledToolKeywords({ sourceRoot: bundledAgentPluginsDir() }, optional);
    searchKeywords = undefined;
    enricher = undefined;
  }
  if (searchKeywords) return searchKeywords;
  const bundled = bundledToolKeywords({});
  searchKeywords = mergeKeywordMaps({ maps: [nativeToolMetadata.keywords, HOST_ACTION_KEYWORDS, bundled] });
  return searchKeywords;
}

/** Separates a tool's real description from its appended search vocabulary. Written once, used by
 *  both halves of the fold/strip pair below so the two can never disagree about the boundary.
 *  Exported for `content-read-tool.ts`'s own card-description builder: a merged
 *  `content_read.<resource>` card composes ITS OWN single marker boundary from several retired
 *  tools' plain descriptions plus their combined keyword/doc2query tails (see that file's header)
 *  — reusing this constant keeps that boundary byte-identical to the one `indexedDescriptionFor`
 *  itself would draw, so `stripSearchKeywords` cuts a card's description in exactly the right place
 *  without either file having to know the other's marker text separately. */
export const KEYWORD_MARKER = " — also known as: ";
let enricher: ReturnType<typeof createSearchEnricher> | undefined;

/** Defer vocabulary I/O until search first uses the shared fold/strip implementation. */
function searchEnricher(_required: Record<string, never>, _optional: Record<string, never> = {}): ReturnType<typeof createSearchEnricher> {
  enricher ??= createSearchEnricher({ marker: KEYWORD_MARKER, keywords: toolSearchKeywords({}), questions: { ...nativeToolMetadata.queries, ...nativeToolIndexQueries } });
  return enricher;
}

/** Preserve the host's complete search phrasing for its reviewed native entries.
 * Descriptors that supply their own queries keep them, including entries from other tool sources. */
export function toolSearchQueries({ toolId, metadata }: { toolId: string; metadata?: ToolMetadata }, _optional = {}): readonly string[] | undefined {
  const registered = metadata?.search?.queries;
  const reviewed = nativeToolMetadata.queries[toolId];
  if (!Object.hasOwn(nativeToolIndexQueries, toolId)) return registered ?? reviewed;
  if (!registered || (registered.length === reviewed?.length && registered.every((query, index) => query === reviewed[index]))) {
    return nativeToolIndexQueries[toolId];
  }
  return registered;
}

/**
 * Folds a tool's keywords into the text that gets INDEXED.
 *
 * Appending behind one marker lets the shared enricher strip the indexed vocabulary on return.
 *
 * The obvious cost of that shortcut — the model seeing a keyword tail on every hit — is NOT paid,
 * because {@link stripSearchKeywords} removes it again on the way out of `search_tools` and
 * `describe_tool`. The vocabulary exists only inside the FTS index, where BM25 can rank on it and
 * nothing else ever reads it. That split is the whole point: a tool's description is a contract
 * shown to a model, and padding it with synonyms to game a search index would degrade the thing
 * the model actually reasons about in order to fix the thing it searches with.
 */
export function indexedDescriptionFor(
  { toolId, description }: { toolId: string; description: string },
  /** Test seam, mirroring `buildToolCatalogQuery`'s own `includeSearchKeywords`. `false` folds the
   *  operator nouns but NOT the doc2query questions, which is the only way to still measure the
   *  pre-adoption baseline now that production includes both — without it, the adoption eval's
   *  "before" arm silently becomes its "after" arm and the comparison reports a null result. */
  options: { readonly includeDoc2query?: boolean; readonly metadata?: ToolMetadata } = {},
): string {
  // Keywords supply operator nouns; doc2query adds verbs and question phrasing that distinguish
  // sibling tools. Both sit behind KEYWORD_MARKER so callers see only authored descriptions.
  return searchEnricher({}).indexedDescription({ id: toolId, description,
    // Registered metadata takes precedence in Jini's enricher. Add the same declared words there
    // without mutating the registration or projecting plugin data into approval policy. A published
    // catalog entry can register its own keywords, so the host's words are added beside them, not
    // replaced by them.
    ...(options.metadata ? { metadata: { ...options.metadata, search: {
      ...options.metadata.search,
      keywords: [...new Set([options.metadata.search?.keywords, nativeToolMetadata.keywords[toolId], HOST_ACTION_KEYWORDS[toolId], bundledToolKeywords({})[toolId]])].filter(Boolean).join(' '),
      queries: toolSearchQueries({ toolId, metadata: options.metadata }),
    } } } : {}),
  }, { includeDoc2query: options.includeDoc2query ?? true });
}

/**
 * Inverse of {@link indexedDescriptionFor} — recovers the tool's authored description from whatever
 * was indexed, so no caller of `search_tools`/`describe_tool` ever sees the search vocabulary.
 *
 * Tolerates text with no marker unchanged because every hit passes here, including tools with
 * no search vocabulary. Demo-only tools are excluded from operator-language enrichment.
 */
export function stripSearchKeywords({ indexed }: { indexed: string }, _options = {}): string {
  return searchEnricher({}).authoredDescription({ description: indexed });
}
