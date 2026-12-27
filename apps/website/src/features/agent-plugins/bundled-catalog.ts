/**
 * Bundled plugins that seed ENABLED, not disabled, because a core product path runs through them.
 * Hosting plugins seed disabled (owner, 2026-10-22): operators enable their chosen host in
 * Agent Plugins before publishing. Existing activation records remain unchanged. Retirement of
 * an enabled `deploy` still enables its successors to preserve that existing site's capability;
 * `RETIRED_BUNDLED_AGENT_PLUGINS` below keeps that migration. GitHub Actions follows `github`.
 * `github` hosts the only git-host provider (`features/source-control/provider-registry.ts`),
 * moved out of core 2026-09-29: with it off, committing the site, `custom_credential_write_files`, site
 * backups and the Source Control form's account-name check would all stop. `site-import` (owner
 * decision 2026-10-08): bringing an existing website into Tovu is a first-run job, so the skill is
 * available without a trip to the Agent Plugins screen; it writes nothing until the owner approves
 * its plan, and imported entries are drafts. `tovu-theme` (owner auto-mode decision 2026-10-08):
 * `site-import` hands its theme step to this skill, so it must be on wherever `site-import` is; it
 * only ever edits a duplicated theme until the owner approves switching to it. `how-tovu-works`
 * enriches the core read-only site guide from the first boot; disabling it retains minimal cards.
 * `ui-ux-design` (owner, 2026-10-14): theme/page/import work must load the design skill first, so it
 * is on from first boot; `recordBundledAgentPluginIfAbsent` also switches on an existing site's
 * untouched disabled seed. An operator's explicit off decision still survives later boots.
 * `kuinetic` (owner, 2026-11-19): kUInetic is the owner's own animation library and is updated
 * independently of ui-ux-design, whose core tells the agent to load it first for kUInetic work.
 * Not seeded on: `shadcn-ui` (split from ui-ux-design 2026-11-19) is React/Tailwind app guidance built
 * around shell and package installs, which Tovu chat refuses; no core product path runs through it.
 */
export const BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED: ReadonlySet<string> = new Set(["github", "site-import", "tovu-theme", "how-tovu-works", "ui-ux-design", "kuinetic", "citation-review", "indexnow", "crawler-review"]);

/** Agent plugins ship as subpaths of ONE Jini package (owner, 11-02: no per-plugin npm packages). */
const JINI_AGENT_PLUGINS = "@jini-ai/agent-plugins";

/**
 * Bundled plugin id -> the npm specifier its payload ships under (plugins plan v2 §3.3). The build
 * composes these payloads with Tovu's own `content/agent-plugins` into one bundled root
 * (`development/scripts/compose-bundled-agent-plugins.mjs`); an id must never be in both places.
 * Tovu's host rules for these plugins live in `content/agent-plugin-overlays/<id>`.
 *
 * Every row is `@jini-ai/agent-plugins/<id>` (`<id>/plugin.json` via the package's `./<id>/*` export).
 * Vendor plugins may ship by default as long as each installs on its own (owner Q1, 11-02).
 * `charts-recharts` is the agent face of the default chart provider, whose runtime comes from
 * `@jini-ai/provider-plugins` (`charts-recharts-source.ts`). Not selected: `charts-echarts`
 * (Jini ships it; Tovu does not bundle it by default).
 *
 * Keep this file import-free and type-erasable: `build-server.mjs` loads it with Node's type
 * stripping, which cannot follow `./x.js` imports or compile enums.
 */
export const SELECTED_AGENT_PLUGIN_PACKAGES: ReadonlyMap<string, string> = new Map([
  "jev", "site-compliance", "site-import", "wordpress", "ui-ux-design", "kuinetic", "shadcn-ui", "slide-design", "software-engineering",
  "cloudflare", "netlify", "vercel", "github-pages", "s3-compatible", "fly", "render", "railway",
  "github", "resend", "meilisearch", "google-login", "composio", "supabase", "higgsfield-media", "commerce", "stripe",
  "posthog", "sentry", "opentelemetry", "google-workspace", "charts-recharts", "google-forms", "calendly",
].map((pluginId): [string, string] => [pluginId, `${JINI_AGENT_PLUGINS}/${pluginId}`]));

/**
 * Bundled plugins Tovu marks "soon" although their Jini manifest carries no maturity flag (owner,
 * 2026-11-10). They are the assistant faces of provider plugins the owner has not tested. "Soon" is only
 * a label (the plugin list and search show it, like a manifest-flagged one); it never blocks or switches
 * anything. Drop an id here once it is tested; a manifest flag still wins.
 */
export const HOST_SOON_AGENT_PLUGINS: ReadonlySet<string> = new Set(["posthog", "opentelemetry", "stripe", "sentry", "google-forms"]);

/**
 * Retired bundled plugin id -> the bundled plugin(s) that absorbed it. `seed-bundled.ts` never seeds a
 * retired id, even if a stale build still carries its directory.
 *
 * `tovu-deploy-fly` -> `deploy` (2026-09-29): one deploy plugin for every host; the fly.io server
 * procedure moved again to `fly` in Phase B, so it now retires straight into `fly`.
 *
 * `deploy` -> every hosting plugin split out of it (Phase B7, 2026-10-12): `fly`, `render`, `railway`
 * and Phase A's static hosts. All of them, not just `fly`: Jini keeps a
 * retired plugin until EVERY listed successor is installed at its seeded digest
 * (@jini-ai/agent-plugins 0.4.5, R6), and a workspace whose installed `deploy` predates the split still
 * carries what each of them took over; one failed seed must not cost that capability. Fly is first:
 * it is the outcome's `successorId` and the name `deploy` answers to (`RETIRED_PLUGIN_REPLACEMENTS`).
 * `github` took over Actions deploys but is not listed: Jini also carries an owner's "off" from
 * `deploy` to every successor, and turning hosting off must not turn source control off.
 *
 * `create-tovu-theme` and `tovuize-site` -> `tovu-theme` (2026-10-06): one theme plugin for both
 * jobs, a new theme or a converted static site. They shared the theme-format rules and had started
 * contradicting each other about them; `tovu-theme`'s skill now carries both procedures.
 *
 * `formspree` -> nothing (2026-11-10, owner): parked, not deleted. The plugin stays in
 * `@jini-ai/agent-plugins` and `@jini-ai/provider-plugins`; Tovu just stops shipping it, and boot
 * removes the installed copy from existing sites. To restore, drop this row and re-add
 * `"formspree"` to `SELECTED_AGENT_PLUGIN_PACKAGES`.
 */
export const RETIRED_BUNDLED_AGENT_PLUGINS: ReadonlyMap<string, string | readonly string[]> = new Map<string, string | readonly string[]>([
  ["tovu-deploy-fly", "fly"],
  ["deploy", ["fly", "render", "railway", "vercel", "netlify", "cloudflare", "github-pages", "s3-compatible"]],
  ["cloudflare-pages", "cloudflare"],
  ["create-tovu-theme", "tovu-theme"],
  ["tovuize-site", "tovu-theme"],
  ["formspree", []],
]);

/**
 * Retired plugin id -> the ONE successor that answers for it by name (Phase B7, 2026-10-12): a run
 * that pinned `deploy` resolves `fly` (`translateRetiredPluginRefs`), and `agent_plugin_deploy`
 * stays callable as a gated alias of `agent_plugin_fly` (`retired-plugin-tool-aliases.ts`). Fly holds
 * what `deploy`'s own skill used to teach; without this, a saved run pinning `deploy` would fail to
 * start once `deploy` is retired.
 */
export const RETIRED_PLUGIN_REPLACEMENTS: ReadonlyMap<string, string> = new Map([["deploy", "fly"], ["cloudflare-pages", "cloudflare"]]);

/** Maps each pinned ref through {@link RETIRED_PLUGIN_REPLACEMENTS}, keeping order and dropping a
 *  duplicate the translation creates (`deploy` and `fly` both pinned).
 *  @complexity O(n) in ref count. */
export function translateRetiredPluginRefs({ pluginRefIds }: { pluginRefIds: readonly string[] }, _optional: Record<string, never> = {}): readonly string[] {
  return [...new Set(pluginRefIds.map((id) => RETIRED_PLUGIN_REPLACEMENTS.get(id) ?? id))];
}

/** `agent_plugin_<pluginId>` (hyphens folded to underscores) — the id
 *  `features/agent-plugins/tool-registrations.ts`'s own `toAgentPluginToolId` mints for the same
 *  plugin, duplicated here as a one-line transform rather than imported: that function is private to
 *  a sibling module this file must not reach into (mirrors this codebase's own precedent for
 *  `humanize()`, duplicated three times across `@jini-ai/agent-plugins/lifecycle` /
 *  (the now-removed) `capability-source.ts` / `tool-registrations.ts`, each with the same "private
 *  formatting helper of a sibling module" reasoning). If the two ever drift, `resolve-agent-plugin-
 *  refs.unit.test.ts`'s pointer-mode tests assert against the REAL installed tool id, not this
 *  template, so a drift fails loudly there. */
export function toAgentPluginToolId({ pluginId }: { pluginId: string }, _optional: Record<string, never> = {}): string {
  return `agent_plugin_${pluginId.replace(/-/g, "_")}`;
}

/** Default reads require the plugin’s eponymous instructions; named skill/file reads use the loader.
 * Keep the call mandatory: the 2026-08-21 run ignored all 30 optional files, but read the four named
 * by SKILL.md. Keep the plain tool ID and proxy spelling: spawned agents reach host tools through
 * Jini’s MCP proxy (measured 2026-08-22), and naming only the tool caused repeated discovery hops.
 */
export function formatPluginToolPointer({ pluginId: pluginRefId, skill, file }: { readonly pluginId: string; readonly skill?: string; readonly file?: string }, _optional = {}): string {
  if (skill !== undefined || file !== undefined) return `load_agent_plugin(${JSON.stringify({ pluginId: pluginRefId, ...(skill === undefined ? {} : { skill }), ...(file === undefined ? {} : { file }) })})`;
  const toolId = toAgentPluginToolId({ pluginId: pluginRefId });
  return [
    `MANDATORY — before you begin this task, make this one tool call and follow what it returns:`,
    ``,
    `  ${toolId}({})`,
    ``,
    `If your tools are proxied, that call is:`,
    `  mcp__jini__execute_delegated_tool({ "toolId": "${toolId}", "input": {} })`,
    ``,
    `Called with no argument, it returns this Agent Plugin's own instructions — not a summary, and`,
    `not background material you may skip. Follow them, including any files they direct you to load,`,
    `before you start work.`,
  ].join("\n");

}
