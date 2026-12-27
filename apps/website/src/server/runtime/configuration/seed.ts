import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { resolveProductRoot } from "#src/platform/site-dir/product-root";
import type { JsonObject } from "@jini-ai/core/primitives";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import type { PresentationSettingsRecord } from "#src/features/presentation/index";
import { DEFAULT_THEME_ID } from "#src/features/theme/index";
import type { WorkspaceRecord } from "@jini-ai/cms/workspace";

/**
 * @file First-run seed content.
 *
 * Purpose:
 * Single source of truth for the demo workspace + posts + presentation settings.
 *
 * How it relates to the project:
 * - The in-memory route deps seed these into their constructors (dev/tests).
 * - The SQLite content.db seeds these once, only when the store is empty
 *   (`db/sqlite/content-db.ts` → `seedContentDb`).
 * - Presentation settings are the single source of theme identity. A boot-time ledger
 *   copy would become stale after theme switches.
 *
 * Architectural role:
 * Keeps seed data out of both the composition root and the storage adapters so
 * the two persistence paths stay identical.
 *
 * These explainer pages are seeded as ordinary published posts and render at `/:slug` through
 * the active theme's `entry` template, so switching themes restyles them. The
 * body vocabulary is what `render.ts` supports: block nodes plus bold/italic/
 * code and (C7) an inline `link` mark, so prose can now cross-link between pages
 * in addition to the theme nav/footer.
 */
export const seededWorkspace: WorkspaceRecord = {
  id: "workspace-local",
  name: "Local Tovu Workspace",
  slug: "local-tovu",
  createdAt: "2026-04-06T00:00:00.000Z",
  version: 1,
};

// Starter content owns the download destination and the update-check disclosure so
// the runtime seed and the generated starter template present the same published text.
const desktopDistribution = z.object({ releaseUrl: z.string().url(), updateCheckNotice: z.string().min(1) }).parse(
  JSON.parse(readFileSync(
    path.join(resolveProductRoot({}), "content", "templates", "starter", "desktop-distribution.json"), "utf8",
  )),
);

// --- Tiny doc-authoring helpers (build TipTap-style bodyJson without raw JSON) ---
// Only nodes/marks the renderer supports (apps/website/src/server/inbound/public-http/http/site/render/doc/doc-nodes.ts).

type Node = JsonObject;

function t({ text }: { text: string }, { marks = [] }: { marks?: Array<"bold" | "italic" | "code"> } = {}): Node {
  return marks.length ? { type: "text", text, marks: marks.map((m) => ({ type: m })) } : { type: "text", text };
}
function link({ text, href }: { text: string; href: string }, _optional = {}): Node {
  return { type: "text", text, marks: [{ type: "link", attrs: { href } }] };
}
function p({ kids }: { kids: Array<Node | string> }, _optional = {}): Node {
  return { type: "paragraph", content: kids.map((k) => (typeof k === "string" ? t({ text: k }) : k)) };
}
function h({ level, text }: { level: number; text: string }, _optional = {}): Node {
  return { type: "heading", attrs: { level }, content: [t({ text })] };
}
function li({ kids }: { kids: Node[] }, _optional = {}): Node {
  return { type: "listItem", content: kids };
}
function ul({ items }: { items: Array<string | Node> }, _optional = {}): Node {
  return { type: "bulletList", content: items.map((i) => (typeof i === "string" ? li({ kids: [p({ kids: [i] })] }) : i)) };
}
function ol({ items }: { items: Array<string | Node> }, _optional = {}): Node {
  return { type: "orderedList", content: items.map((i) => (typeof i === "string" ? li({ kids: [p({ kids: [i] })] }) : i)) };
}
function quote({ lines }: { lines: string[] }, _optional = {}): Node {
  return { type: "blockquote", content: lines.map((l) => p({ kids: [l] })) };
}
function code({ text }: { text: string }, _optional = {}): Node {
  return { type: "codeBlock", content: [t({ text })] };
}
function doc({ kids }: { kids: Node[] }, _optional = {}): JsonObject {
  return { type: "doc", content: kids };
}

// NOTE: named `seededPost` (not `page`) to avoid colliding with the real
// `PostKind` "page" value now that `kind` exists on `PostRecord` — every row
// this helper builds defaults to `kind: "post"` (see the file comment above:
// these explainer docs predate the `kind` field and were never re-classified).
// `kind` is an optional field of the second object (not folded into a caller-supplied `PostRecord`
// shape) so every existing call site below stays untouched.
//
// `templateChoice` (2026-09-04 fix, an optional field of the second object, same "existing call sites stay untouched"
// shape) — needed because a `kind: "page"` row has NO "never chosen -> theme's first template"
// fallback (`isEligibleForTemplateBranch`'s doc, `features/theme/static-render.ts`): an
// untemplated Page falls through to the generic dynamic-post render, which for a `static`-tier
// theme means Tovu's own placeholder `siteHeader`/`siteFooter` markup (`render.ts`'s
// `fallbackSiteBody`), not the theme's real nav/footer. The seeded `"page-root"` row below is a
// `kind: "page"` row and hit exactly this gap: the content-owned homepage rendered with zero
// working internal links. `resolveStaticTierPageShellFallback` (the 2026-09-02 fix for the same
// symptom) does not cover it either — that fallback is scoped to `bodyFormat: "html"` Pages only,
// and every row this helper builds is `bodyFormat: "doc"` (see below). Passing an explicit
// `templateChoice` is the same fix an admin's template picker already applies by hand.
function seededPost(
  { id, title, slug, body }: { id: string; title: string; slug: string; body: JsonObject },
  { kind = "post", templateChoice }: { kind?: PostRecord["kind"]; templateChoice?: string } = {}
): PostRecord {
  return {
    id,
    workspaceId: seededWorkspace.id,
    title,
    slug,
    bodyJson: body,
    // SPEC-047/ADR-056 Decision 3 — every seeded row is a TipTap document, matching what every
    // pre-feature row already was; seed data has no reason to exercise the "html" branch.
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind,
    updatedAt: "2026-07-07T00:00:00.000Z",
    version: 1,
    ...(templateChoice !== undefined ? { templateChoice } : {}),
  };
}

// --- The original welcome post (a route test depends on id "post-home" / slug "welcome") ---

const welcomeDoc: JsonObject = doc({ kids: [
  p({ kids: ["This is your first post. It is listed on your Blog page. To change it, open ", t({ text: "Posts" }, { marks: ["bold"] }), " in the admin and choose Welcome to Tovu. When you no longer need it, delete it."] }),
  h({ level: 2, text: "Three things to do first" }),
  ol({ items: [
    li({ kids: [p({ kids: ["Change the text on your home page: open ", t({ text: "Pages" }, { marks: ["bold"] }), " and edit Home."] })] }),
    li({ kids: [p({ kids: ["Pick a look for your site: open ", t({ text: "Themes" }, { marks: ["bold"] }), " and choose ", t({ text: "Activate" }, { marks: ["bold"] }), "."] })] }),
    li({ kids: [p({ kids: ["Write your first post: open ", t({ text: "Posts" }, { marks: ["bold"] }), ", create a post and publish it."] })] }),
  ] }),
] });

// --- Content-owned homepage (`post.ts`'s `ROOT_SLUG`) ---
//
// A `kind: "page"` row claiming the literal slug "/" so a fresh `tovu init` site (and every
// dev/test boot that shares this module's seed) renders a real, authored home page instead of
// always falling back to the active theme's own `index.html` — the theme's stock `basic` demo
// page describes a fictional product named "Basic", which is misleading as a brand-new site's
// front door. Kept deliberately short and honest (unlike the fictional stock demo) rather than
// duplicating `welcomeDoc`'s first steps, which stay reachable at its own `/welcome` slug.

const rootDoc: JsonObject = doc({ kids: [
  p({ kids: ["This is your home page. The heading, buttons, cards and latest posts around this text come from your theme; this paragraph is yours to change under Pages in the admin."] }),
] });

// --- Blog listing page ---
//
// The landing template's "Read the blog" and "All posts" buttons (`tovu-starter`'s index.html) link
// to `/blog`; without a row at that slug both are dead links on a brand-new site. Bound to the
// starter's `listing-default.html`, whose post-previews marker lists the newest posts under this
// short intro. Another theme without that template falls back to its own first template
// (`resolveTemplate`), so the choice never strands the page.

const blogDoc: JsonObject = doc({ kids: [
  p({ kids: ["Everything published on this site, newest first."] }),
] });

// --- Site explainer pages (content, not theme-baked) ---

const aboutDoc = doc({ kids: [
  p({ kids: ["Tovu is a content platform you actually own. Your content, your themes, your data — on a machine you control."] }),
  h({ level: 2, text: "The idea" }),
  p({ kids: ["Most content platforms rent you a database and a dashboard. Tovu inverts that. By default the whole site — the database, your uploads, your themes, and your plugins — lives in one folder that you can back up or move while the site is stopped. Tovu sends no usage statistics or crash reports unless you turn that on; " + desktopDistribution.updateCheckNotice] }),
  ul({ items: [
    "No lock-in and no per-seat pricing.",
    "A SQLite database by default, or Postgres if you choose it.",
    "Edits the assistant makes to your posts and pages are recorded, so it can undo them.",
  ] }),
  h({ level: 2, text: "Why it reads like this" }),
  p({ kids: ["The page you're reading is itself content rendered through a theme. Change the theme in the admin and this same text re-skins instantly — because in Tovu, ", t({ text: "content is data and the theme is arrangement" }, { marks: ["italic"] }), "."] }),
  quote({ lines: ["Own your content the way you own a text file — not the way you rent a spreadsheet."] }),
] });

const themesDoc = doc({ kids: [
  p({ kids: ["A theme decides how your site looks and how its content is arranged. Tovu themes come in tiers, which differ in how much a theme is allowed to do."] }),
  h({ level: 2, text: "Kinds of theme" }),
  p({ kids: ["The same content renders through whichever theme you choose. What changes from tier to tier is how much a theme can do."] }),
  ul({ items: [
    li({ kids: [p({ kids: [t({ text: "Static" }, { marks: ["bold"] }), ": plain HTML, CSS and JavaScript, with every file editable. New sites start on one, Tovu Starter. Its scripts run in your visitors' browsers, so use static themes from authors you trust."] })] }),
    li({ kids: [p({ kids: [t({ text: "Declarative" }, { marks: ["bold"] }), ": pure data, meaning design tokens, JSON templates and a stylesheet. No code runs, so it is safe to install from anyone."] })] }),
    li({ kids: [p({ kids: [t({ text: "Templated" }, { marks: ["bold"] }), ": adds loops and conditions through Liquid, a sandboxed template language. It cannot run code on your server."] })] }),
    li({ kids: [p({ kids: [t({ text: "Handlebars" }, { marks: ["bold"] }), ": the same idea with the Handlebars template language."] })] }),
    li({ kids: [p({ kids: [t({ text: "Code" }, { marks: ["bold"] }), ": planned for full JavaScript and frameworks. It is not built yet."] })] }),
  ] }),
  h({ level: 2, text: "What ships in a theme" }),
  ul({ items: [
    li({ kids: [p({ kids: [t({ text: "theme.json" }, { marks: ["code"] }), ": the manifest, with the theme's id, version, fonts and tier."] })] }),
    li({ kids: [p({ kids: [t({ text: "tokens.json" }, { marks: ["code"] }), ": design tokens for color, type, spacing and radii."] })] }),
    li({ kids: [p({ kids: [t({ text: "render/pages/" }, { marks: ["code"] }), ": the templates, which arrange each kind of page."] })] }),
    li({ kids: [p({ kids: [t({ text: "render/partials/" }, { marks: ["code"] }), ": shared pieces such as navigation and footer."] })] }),
    li({ kids: [p({ kids: [t({ text: "css/theme.css" }, { marks: ["code"] }), ": the stylesheet."] })] }),
  ] }),
  code({ text: "themes/static/tovu-starter/\n  theme.json           # id, version, fonts, tier\n  tokens.json\n  render/\n    pages/index.html   # templates and pages, full HTML\n    partials/nav.html  # nav, footer, ...\n  css/theme.css\n  scripts/" }),
  h({ level: 2, text: "How your content gets into a theme" }),
  p({ kids: ["A template has an empty slot for your writing. When someone visits a page or post, Tovu puts its body into that slot, then fills in the menus, header, footer and any widgets or media. You pick a template for each page or post in the editor."] }),
  h({ level: 2, text: "Switching and editing" }),
  ul({ items: [
    li({ kids: [p({ kids: ["To switch, open ", t({ text: "Themes" }, { marks: ["bold"] }), " in the admin and choose ", t({ text: "Activate" }, { marks: ["bold"] }), ". Your writing stays as it is. If the new theme has no template with the name you picked, the page or post uses that theme's first template."] })] }),
    li({ kids: [p({ kids: ["To edit, open a theme there, change a file and save. ", t({ text: "Reset file" }, { marks: ["bold"] }), " puts that file back the way it came."] })] }),
    li({ kids: [p({ kids: ["Each site keeps its own copy of its themes, so your edits survive an upgrade of Tovu."] })] }),
  ] }),
  h({ level: 2, text: "Make your own" }),
  ol({ items: [
    li({ kids: [p({ kids: ["In ", t({ text: "Themes" }, { marks: ["bold"] }), ", use ", t({ text: "Duplicate" }, { marks: ["bold"] }), " on the theme closest to what you want."] })] }),
    li({ kids: [p({ kids: ["Change the colors and fonts in ", t({ text: "tokens.json" }, { marks: ["code"] }), ", then the layout in ", t({ text: "render/" }, { marks: ["code"] }), " and the styles in ", t({ text: "css/theme.css" }, { marks: ["code"] }), "."] })] }),
    li({ kids: [p({ kids: ["Activate your copy when you are happy with it."] })] }),
  ] }),
  h({ level: 2, text: "Where behavior comes from" }),
  p({ kids: ["Whatever the tier, new behavior comes from a ", t({ text: "plugin" }, { marks: ["bold"] }), ", which is code you turn on yourself. See ", link({ text: "How Plugins Work", href: "/how-plugins-work" }), " and ", link({ text: "The Plugin API", href: "/plugin-api" }), "."] }),
] });

const pluginsDoc = doc({ kids: [
  p({ kids: ["A theme decides how your site looks. A plugin adds something your site can do."] }),
  h({ level: 2, text: "Two kinds of plugin" }),
  ul({ items: [
    li({ kids: [p({ kids: ["Site plugins change how the site itself works. You find them under ", t({ text: "Plugins" }, { marks: ["bold"] }), " in the admin."] })] }),
    li({ kids: [p({ kids: ["Agent plugins give the assistant extra guidance and tools. You find them under ", t({ text: "Agent Plugins" }, { marks: ["bold"] }), "."] })] }),
  ] }),
  h({ level: 2, text: "Site plugins that come with Tovu" }),
  ul({ items: [
    li({ kids: [p({ kids: ["Word Count counts the words in a post each time you save it."] })] }),
    li({ kids: [p({ kids: ["Content Analyzer gives a post a search-engine score from 0 to 100 each time you save it."] })] }),
    li({ kids: [p({ kids: ["Recharts draws charts."] })] }),
  ] }),
  h({ level: 2, text: "Adding your own" }),
  p({ kids: ["When Tovu runs on your own computer, the ", t({ text: "Plugins" }, { marks: ["bold"] }), " page has an ", t({ text: "Add a plugin" }, { marks: ["bold"] }), " tab that takes a ZIP file or a folder. You review it first, and it is installed switched off. On a hosted site this is unavailable unless whoever runs the server allows it."] }),
  h({ level: 2, text: "Only turn on what you trust" }),
  p({ kids: ["A site plugin is code. Once you turn it on it has full server access: it can run code on your site and change its database."] }),
  p({ kids: ["An agent plugin lets the assistant use its guidance and tools. Each action still follows your access settings."] }),
  h({ level: 2, text: "Themes and plugins" }),
  p({ kids: ["Choosing a theme does not install or turn on any plugin. You do that yourself. To write a plugin, see ", link({ text: "The Plugin API", href: "/plugin-api" }), "."] }),
] });

const pluginApiDoc = doc({ kids: [
  p({ kids: ["A site plugin is a folder of built code with a manifest, ", t({ text: "jini.plugin.json" }, { marks: ["code"] }), " (the older name ", t({ text: "tovu.plugin.json" }, { marks: ["code"] }), " also works), and an entry file, ", t({ text: "server/index.mjs" }, { marks: ["code"] }), ". The manifest names the plugin, declares what it uses and lists a hash for each file, which Tovu checks before loading it."] }),
  h({ level: 2, text: "A hook" }),
  p({ kids: ["A plugin attaches to typed hooks. There is one today, which runs before a post or page is saved. In this example ", t({ text: "countWords" }, { marks: ["code"] }), " is a function you write yourself:"] }),
  code({ text: "import { definePlugin, HOOK_CONTENT_ENTRY_BEFORE_SAVE } from \"@tovu/sdk\";\n\nexport default definePlugin({\n  setup(sdk) {\n    sdk.addFilter(HOOK_CONTENT_ENTRY_BEFORE_SAVE, (entry) => ({\n      wordCount: countWords(entry.bodyJson),\n    }));\n  },\n});" }),
  h({ level: 2, text: "Storing your own data" }),
  p({ kids: ["To keep data with a post, write fields under ", t({ text: "ext.{pluginId}" }, { marks: ["code"] }), ". Declare each field in the manifest; a field you did not declare is refused. Because every plugin has its own name there, two plugins do not overwrite each other."] }),
  ul({ items: [
    li({ kids: [p({ kids: [t({ text: "definePlugin(...)" }, { marks: ["code"] }), ": takes a setup function that attaches your hooks. The plugin's id and capabilities live in its manifest."] })] }),
    li({ kids: [p({ kids: [t({ text: "content.entry.beforeSave" }, { marks: ["code"] }), ": the hook that runs before a save."] })] }),
    li({ kids: [p({ kids: [t({ text: "ext.{pluginId}" }, { marks: ["code"] }), ": where your plugin's fields are kept."] })] }),
  ] }),
  p({ kids: ["A plugin runs with full server access, so these fields are the supported way to store data, not a sandbox. See ", link({ text: "How Plugins Work", href: "/how-plugins-work" }), "."] }),
  p({ kids: [t({ text: "The API is not stable yet." }, { marks: ["italic"] })] }),
] });

const selfHostingDoc = doc({ kids: [
  p({ kids: ["You can run Tovu yourself. Your site lives in one folder on a machine you control."] }),
  h({ level: 2, text: "Ways to run it" }),
  ul({ items: [
    li({ kids: [p({ kids: ["The desktop app for Mac and Windows, from the ", link({ text: "releases page", href: desktopDistribution.releaseUrl }), "."] })] }),
    li({ kids: [p({ kids: ["From the source code, with Node.js 24 or newer: run ", t({ text: "npm install" }, { marks: ["code"] }), ", then ", t({ text: "npm start" }, { marks: ["code"] }), "."] })] }),
    li({ kids: [p({ kids: ["With Docker, using the ", t({ text: "Dockerfile" }, { marks: ["code"] }), " and ", t({ text: "docker-compose.yml" }, { marks: ["code"] }), " in the source code. Set an admin password and a site key first."] })] }),
  ] }),
  h({ level: 2, text: "Putting it online" }),
  p({ kids: ["Tovu is a server that keeps running and writes to its disk, so an online host has to allow a long-running program and a disk that is kept between restarts. The ", t({ text: "tovu deploy config" }, { marks: ["code"] }), " command writes setup files for some hosting services."] }),
  p({ kids: ["Set up your domain name and HTTPS certificate with your host. Tovu does not issue certificates."] }),
  p({ kids: ["If you only need the public pages, you can publish a static copy from ", t({ text: "Deployment" }, { marks: ["bold"] }), " in the admin. Features that need the server, such as form submissions, do not work on a static copy."] }),
  h({ level: 2, text: "Keeping a copy and moving" }),
  p({ kids: ["Under ", t({ text: "Import & Export" }, { marks: ["bold"] }), " you can export your site as a ", t({ text: ".tovu.zip" }, { marks: ["code"] }), " file and make a new site from it. Export a copy before big changes."] }),
  p({ kids: ["A site keeps its data in a SQLite file unless you choose otherwise. A new site can use Postgres instead: create it with ", t({ text: "tovu init --storage postgres" }, { marks: ["code"] }), "."] }),
  p({ kids: ["A managed hosting service is not available yet."] }),
] });

// --- Generic sample content (deliberately NOT about Tovu — a theming stress test) ---

const typographyDoc = doc({ kids: [
  p({ kids: ["Type has weight before it has meaning. Before a reader parses a single word, the shape of the page has already told them how to feel about it — formal or friendly, urgent or unhurried."] }),
  h({ level: 2, text: "Three decisions that carry a page" }),
  ol({ items: [
    "Measure: the line length that keeps the eye from getting lost on the return sweep.",
    "Rhythm: the vertical spacing that makes paragraphs feel like breathing, not stacking.",
    "Contrast: the jump between a heading and its body that signals hierarchy without shouting.",
  ] }),
  h({ level: 2, text: "The quiet defaults" }),
  p({ kids: ["Most good typography is subtraction. A comfortable measure, one restrained typeface used at two or three sizes, and enough air. The failures are almost always additions — a second decorative face, a tighter leading to \"fit more,\" a heading that competes with its own body."] }),
  quote({ lines: [
    "The best typography disappears. You notice a page that is hard to read; you rarely notice one that is easy.",
  ] }),
  p({ kids: ["Which is the honest test for any theme: read a long paragraph on it, and see whether you finish."] }),
] });

const morningsDoc = doc({ kids: [
  p({ kids: ["A slow morning is not an empty one. It is a morning with a deliberate order — a few small rituals that happen before the day starts asking for things."] }),
  h({ level: 2, text: "A short list" }),
  ul({ items: [
    "Light before screens: open a window before you open a laptop.",
    "One warm thing, made slowly, with both hands.",
    "Ten minutes of the day that belong to no one else.",
  ] }),
  p({ kids: ["None of it is productive in the way the word usually means. That is the point. The morning is the one stretch of the day you can refuse to optimize."] }),
  quote({ lines: ["Begin gently, and the rest of the day has to negotiate with a calm person."] }),
] });

export const seededPosts: PostRecord[] = [
  seededPost({ id: "post-home", title: "Welcome to Tovu", slug: "welcome", body: welcomeDoc }),
  seededPost({ id: "post-about", title: "What Is Tovu?", slug: "about", body: aboutDoc }),
  seededPost({ id: "post-themes", title: "How Themes Work", slug: "how-themes-work", body: themesDoc }),
  seededPost({ id: "post-plugins", title: "How Plugins Work", slug: "how-plugins-work", body: pluginsDoc }),
  seededPost({ id: "post-plugin-api", title: "The Plugin API", slug: "plugin-api", body: pluginApiDoc }),
  seededPost({ id: "post-self-hosting", title: "Self-Hosting", slug: "self-hosting", body: selfHostingDoc }),
  seededPost({ id: "post-typography", title: "Field Notes: The Weight of Type", slug: "the-weight-of-type", body: typographyDoc }),
  seededPost({ id: "post-mornings", title: "Slow Mornings", slug: "slow-mornings", body: morningsDoc }),
  // Content-owned homepage — see `rootDoc`'s own comment above. `kind: "page"` (not "post") is
  // what gates the literal "/" slug (`post.ts`'s `ROOT_SLUG`/`resolveExplicitSlug`).
  //
  // `templateChoice: "index"` (2026-09-27) — renders the page through the default theme's landing
  // template (`tovu-starter/render/pages/index.html`: hero, this page's body, feature cards, latest
  // posts) instead of the plain article shell. An explicit choice is required: a `kind: "page"` row
  // has no "never chosen" fallback into the template branch (`seededPost`'s doc). It replaced
  // `"page-shell.html"` (2026-09-04), which rendered "/" as a bare dated article. A theme without an
  // `index` template that carries a content slot falls back to its first template (`resolveTemplate`,
  // `features/theme/static-render.ts`).
  seededPost({ id: "page-root", title: "Home", slug: "/", body: rootDoc }, { kind: "page", templateChoice: "index" }),
  seededPost({ id: "page-blog", title: "Blog", slug: "blog", body: blogDoc }, { kind: "page", templateChoice: "listing-default.html" }),
];

export const seededPresentation: PresentationSettingsRecord = {
  workspaceId: seededWorkspace.id,
  // A fresh site is seeded into state 1 — the default theme EXPLICITLY active — not into the
  // resolver's fallback. `resolveActiveTheme`'s step 2 would produce the same theme, but a seeded
  // row is what makes the admin show "tovu-starter — Active" instead of a blank card, and what
  // keeps a new install distinguishable from a site whose theme has gone missing.
  //
  // `DEFAULT_THEME_ID`, not the literal `"basic"` (2026-09-12): until the resolver grew a named
  // default, this seed's literal and the resolver's implicit winner were two independent facts that
  // happened to agree, and the 2026-08-10 comment here recorded the resolver bug rather than fixing
  // it. One name means they cannot disagree. See `features/theme/active-theme.ts`.
  activeThemeId: DEFAULT_THEME_ID,
  updatedAt: "2026-04-06T00:00:00.000Z",
};

/**
 * The trusted boot-time actor settings-definition writes are
 * attributed to (mirrors `Jini packages/user-management/src/server/seed.ts`'s well-known `system` principal
 * convention — kept here rather than importing from `identity` so `settings`
 * doesn't need a real, resolved identity principal row to run this migration
 * before `identity`'s own async seed completes).
 */
export const SETTINGS_MIGRATION_SYSTEM_PRINCIPAL_ID = "system-settings-migration";
