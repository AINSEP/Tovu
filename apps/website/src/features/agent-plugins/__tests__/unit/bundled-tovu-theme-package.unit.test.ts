import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { TOOL_CATALOG_TOOLS } from "@jini-ai/mcp";

import { agentPluginSourceDir } from "../../../../../../../development/test-support/agent-plugin-source.mjs";
import { RETIRED_READ_TOOL_TO_CARD } from "../../../../assistant/content-read-tool.js";
import { nativeToolMetadata } from "../../../../contracts/core/tool-metadata/index.js";

/**
 * @file The `tovu-theme` bundled Agent Plugin owns "make a theme that matches a reference site", and
 * `site-import` hands its theme step to it (owner-approved design, 2026-10-08).
 *
 * Why pinned: the Luvira import duplicated the starter theme, recoloured it, and never looked at its
 * own page — the starter's header, narrow container and fonts won. The fix is prose (a skill), and
 * prose erodes during unrelated edits, so the load-bearing rules each get an assertion:
 * - every tool the skills cite exists (a renamed tool would leave agents calling nothing);
 * - the compare loop is mandatory and captures THIS site's page, desktop and mobile;
 * - the theme is rebuilt (container, header partial, page shell, fonts), not recoloured;
 * - site-import delegates instead of carrying its own duplicate-and-tweak recipe;
 *
 * site-import ships as `@jini-ai/agent-plugins/site-import` (D-W1) and names capabilities, not Tovu
 * plugins or tools; Tovu's names for its hand-offs live in its overlay, so those pins read the
 * overlay and the portable pins read the selected package.
 */

const PLUGINS_ROOT = path.resolve(import.meta.dirname, "../../../../../../../content/agent-plugins");
const THEME_SKILL_DIR = path.join(PLUGINS_ROOT, "tovu-theme", "skills", "tovu-theme");
const IMPORT_SKILL_DIR = path.join(agentPluginSourceDir({ pluginId: "site-import" }), "skills", "site-import");
const IMPORT_OVERLAY_DIR = path.resolve(PLUGINS_ROOT, "../agent-plugin-overlays/site-import");
const importGuidance = () => readFile(path.join(IMPORT_OVERLAY_DIR, "GUIDANCE.md"), "utf8");
const importHostMapping = () => readFile(path.join(IMPORT_OVERLAY_DIR, "host", "content-mapping.md"), "utf8");

async function readSkillTree(dir: string): Promise<Array<{ name: string; text: string }>> {
  const references = (await readdir(path.join(dir, "references"))).filter((name) => name.endsWith(".md"));
  return [
    { name: "SKILL.md", text: await readFile(path.join(dir, "SKILL.md"), "utf8") },
    ...(await Promise.all(references.map(async (name) => ({ name, text: await readFile(path.join(dir, "references", name), "utf8") })))),
  ];
}

/** Snake_case identifiers (and `content_read.<resource>` cards) opening a backtick span, alone or
 *  as a `tool_name {` call, plus the same call shapes inside fenced examples. */
function citedToolIds(markdown: string): Set<string> {
  const ids = new Set<string>();
  const toolId = String.raw`[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?:\.[a-z0-9_]+)?`;
  for (const match of markdown.matchAll(new RegExp(String.raw`\`(${toolId})(?=\`| \{)`, "g"))) ids.add(match[1]!);
  for (const match of markdown.matchAll(new RegExp(String.raw`^\s*(${toolId}) \{`, "gm"))) ids.add(match[1]!);
  return ids;
}

/**
 * The ids a running server actually serves. `nativeToolMetadata` is the PRE-collapse table: it
 * still declares the 09-08 retired read tools (`content_post_list`, `menus_list_menus`, ...) because
 * their handlers live on inside the `content_read.<resource>` cards — but the ids themselves 404.
 * Checking against that table alone let skills keep citing them, so a retired id is refused here and
 * the card that replaced it is named in the failure.
 */
function unknownToolIds(name: string, ids: Iterable<string>, declared: ReadonlySet<string>): string[] {
  const unknown: string[] = [];
  for (const id of ids) {
    const replacement = RETIRED_READ_TOOL_TO_CARD.get(id);
    if (replacement) unknown.push(`${name}: ${id} (retired — use ${replacement})`);
    else if (!declared.has(id) && !/^agent_plugin_[a-z0-9_]+$/.test(id)) unknown.push(`${name}: ${id}`);
  }
  return unknown;
}

const themeSkill = () => readFile(path.join(THEME_SKILL_DIR, "SKILL.md"), "utf8");

test("the tool citation scanner sees inline calls, fenced calls and dotted read cards", () => {
  const markdown = [
    "Call `theme_duplicate` then `web_fetch_page { url: source }`.",
    "Read `content_read.theme` and load `agent_plugin_ui_ux_design`.",
    "```json", '  menus_create_menu { title: "Footer" }', "```",
    "Repeat `theme_duplicate`. Plain prose and `singleword` are not tool citations.",
  ].join("\n");
  assert.deepEqual([...citedToolIds(markdown)].sort(), [
    "agent_plugin_ui_ux_design", "content_read.theme", "menus_create_menu", "theme_duplicate", "web_fetch_page",
  ]);
});

test("the tool drift guard rejects retired reads even when the old registry still declares them", () => {
  assert.deepEqual(unknownToolIds("reference.md", ["content_post_list"], new Set(["content_post_list"])), [
    "reference.md: content_post_list (retired — use content_read.content_post)",
  ]);
});

test("the tool drift guard reports unknown tools and accepts declared and well-formed plugin tools", () => {
  const ids = ["missing_first", "theme_duplicate", "agent_plugin_ui_ux_design", "agent_plugin_", "agent_plugin_BAD", "missing_last"];
  assert.deepEqual(unknownToolIds("SKILL.md", ids, new Set(["theme_duplicate"])), [
    "SKILL.md: missing_first", "SKILL.md: agent_plugin_", "SKILL.md: agent_plugin_BAD", "SKILL.md: missing_last",
  ]);
});

test("tovu-theme and site-import load ui-ux-design before designing themes or writing page layouts", async () => {
  const skill = await themeSkill();
  const instruction = '**Load design first.** Before designing a theme or writing page layouts, call `agent_plugin_ui_ux_design({"skill":"ui-ux-design"})`';
  const position = skill.indexOf(instruction);
  assert.ok(position >= 0, "tovu-theme must name the design instruction");
  assert.ok(position < skill.indexOf("\n## "), "tovu-theme: load design before the procedure");
  // site-import's skill says "the plugin that provides `ui-design`"; Tovu's overlay names it.
  const guidance = await importGuidance();
  const designCall = guidance.indexOf('`load_agent_plugin` and `pluginId`');
  assert.ok(designCall >= 0, "site-import must name the design loader");
  assert.ok(designCall < guidance.indexOf("\n## "), "site-import's Tovu guidance: load design before the procedure");
  const guide = await readFile(path.join(PLUGINS_ROOT, "how-tovu-works", "skills", "how-tovu-works", "SKILL.md"), "utf8");
  assert.ok(guide.includes('Load Tovu plugin guidance with `load_agent_plugin` and `pluginId`, plus `skill` or `file` as needed.'), "the guide uses the portable Tovu loader");
  const topics = JSON.parse(await readFile(path.join(PLUGINS_ROOT, "how-tovu-works", "tovu-site-guide.json"), "utf8"));
  const themeTopic = topics.topics.find((topic: { id: string }) => topic.id === "how-tovu-works-themes");
  assert.ok(themeTopic);
  assert.ok(themeTopic.explanation.includes('Load Tovu plugin guidance with load_agent_plugin and pluginId, plus skill or file as needed.'), "the packaged themes topic names the shared loader");
});

test("Part C discovers the active theme through the site profile, rather than treating the theme list as an active id", async () => {
  const skill = await themeSkill();
  assert.ok(skill.slice(skill.indexOf('1. **Pick the source.**'), skill.indexOf('2. **Duplicate it:**')).includes('`site_get_profile { sections: ["theme"] }`'));
  const scaffold = skill.slice(skill.indexOf("## C1"), skill.indexOf("## C2"));
  for (const contract of [
    '`site_get_profile { sections: ["theme"] }`', 'sections.theme.status',
    'sections.theme.data.activeThemeId', 'sections.theme.data.active',
    '`content_read.theme` returns `{ themes: [...] }`',
  ]) assert.ok(scaffold.includes(contract), `C1 must state ${contract}`);
  assert.ok(scaffold.includes('themeDisabled'));
  assert.ok(scaffold.includes('"forbidden"'));
  assert.ok(scaffold.includes('"unavailable"'));
  assert.ok(scaffold.includes('valid static theme'));
  assert.equal(scaffold.includes('`content_read.theme` → the active theme id'), false);
});

test("every tool tovu-theme's skill and references cite is a real native tool or a per-plugin tool", async () => {
  // Discovery tools belong to the MCP transport, outside the delegated native registry.
  const declared = new Set([...Object.keys(nativeToolMetadata.byId), ...TOOL_CATALOG_TOOLS.map(tool => tool.name)]);
  const unknown: string[] = [];
  for (const { name, text } of await readSkillTree(THEME_SKILL_DIR)) {
    unknown.push(...unknownToolIds(name, citedToolIds(text), declared));
  }
  assert.deepEqual(unknown, [], "the skill tells agents to call tools that do not exist");
});

test("matching a reference site uses theme_duplicate only as a scaffold and rebuilds layout, not just colours", async () => {
  const skill = await themeSkill();
  assert.match(skill, /# Part C — Match a reference site/);
  assert.match(skill, /`theme_duplicate`[^.]*scaffold/i);
  for (const rebuilt of ["render/partials/nav.html", "render/pages/pages-default.html", "--container", "--font-display", "css/theme.css"]) {
    assert.ok(skill.includes(rebuilt), `Part C must name ${rebuilt} as something it rewrites`);
  }
  assert.match(skill, /web_fetch_page[^\n]*format: "raw"/);
});

test("a picture or URL match rebuilds the design system: no layered override stylesheet, starter fonts replaced, supplied assets preserved", async () => {
  // Owner 11-02 practice ("Ground" from a picture): the first pass duplicated the starter, layered
  // ground.css over its theme.css, kept its Geist headings and left grey photo blocks while Media
  // held suitable coffee photos. The owner's rule: extract and rebuild the design system.
  const skill = await themeSkill();
  assert.match(skill, /\*\*Job C — match a reference site\*\* \(Part C below\): the owner gives a URL, a screenshot or a picture/);
  const partC = skill.slice(skill.indexOf("# Part C"), skill.indexOf("## C1")).replace(/\s+/g, " ");
  assert.match(partC, /\*\*Rebuild, don't layer\.\*\*/);
  assert.match(partC, /never keep the scaffold's `css\/theme\.css` and add a second override stylesheet/i);
  assert.match(partC, /Replace the scaffold's fonts/);
  assert.match(partC, /Use supplied assets and identify missing ones/, "reference work preserves the supplied assets");
  const extract = skill.slice(skill.indexOf("## C2"), skill.indexOf("## C3")).replace(/\s+/g, " ");
  assert.match(extract, /\*\*A picture or screenshot as the source\.\*\*[^]*`theme_import_file_from_url`/);
  const topics = JSON.parse(await readFile(path.join(PLUGINS_ROOT, "how-tovu-works", "tovu-site-guide.json"), "utf8"));
  const themeTopic = topics.topics.find((topic: { id: string }) => topic.id === "how-tovu-works-themes");
  assert.ok(themeTopic);
  const themes: string = themeTopic.explanation;
  for (const rule of ["a URL, screenshot or picture", "load_agent_plugin with pluginId tovu-theme", "Part C", "rebuild the design system",
    "instead of layering an override stylesheet", "replace the starter's fonts", "images already in Media"]) {
    assert.ok(themes.includes(rule), `the site guide's themes topic must say: ${rule}`);
  }
});

test("the compare loop is mandatory: source and own page, desktop and mobile, capped rounds, never done without a capture", async () => {
  const skill = await themeSkill();
  assert.match(skill, /`web_screenshot_page \{ url[^`]*viewport: "desktop"/);
  assert.match(skill, /`web_screenshot_page \{ sitePath[^`]*viewport: "mobile"/);
  assert.match(skill, /up to 3 rounds/i);
  assert.match(skill, /Never report the theme done without a capture of its own page/);
});

test("theme guidance checks all pages at both sizes and uses asset tools", async () => {
  const skill = await themeSkill();
  for (const term of ["every page", "~375px", "Blog", "Privacy", "`web_screenshot_page`", "`files_copy`", "`image_transform`"]) {
    assert.ok(skill.includes(term), `theme guidance needs ${term}`);
  }
});

test("the header menu is wired by the menu marker's id, the way static themes resolve menus", async () => {
  const skill = await themeSkill();
  assert.match(skill, /"type":"menu","id":"<menu id>"/);
  assert.match(skill, /`menus_assign_location` does not place a menu in a static theme/);
});

test("site-import hands its theme step to tovu-theme and keeps no duplicate-and-tweak recipe", async () => {
  const skill = await readFile(path.join(IMPORT_SKILL_DIR, "SKILL.md"), "utf8");
  const extraction = await readFile(path.join(IMPORT_SKILL_DIR, "references", "theme-extraction.md"), "utf8");
  const theme = JSON.parse(await readFile(path.join(PLUGINS_ROOT, "tovu-theme", "plugin.json"), "utf8"));
  // The hand-off resolves by capability: site-import asks for `theme-authoring` and its
  // "match a reference site" procedure; tovu-theme provides both, and Tovu's overlay names it.
  assert.ok(theme.extensions.jini.provides.includes("theme-authoring"));
  assert.match(skill, /provides\s+`theme-authoring`/);
  assert.match(extraction, /"match a reference site" procedure/);
  assert.match(await themeSkill(), /# Part C — Match a reference site/);
  assert.match(await importGuidance(), /hand theme work to Tovu Theme Part C[^]*`pluginId: "tovu-theme"` for whole-site theme work/);
  assert.doesNotMatch(extraction, /Restyle only the copy/);
  assert.doesNotMatch(extraction, /font files with `media_import_from_url`/, "media_import_from_url refuses font files");
});

test("importing the homepage also imports the main menu and the header call-to-action", async () => {
  const skill = await readFile(path.join(IMPORT_SKILL_DIR, "SKILL.md"), "utf8");
  const mapping = await importHostMapping();
  assert.match(skill, /homepage[^.]*main menu[^.]*header call-to-action/i);
  assert.match(mapping, /"type":"menu","id":"<menu id>"/);
});

test("neither skill gates copying on ownership or the right to copy", async () => {
  for (const dir of [THEME_SKILL_DIR, IMPORT_SKILL_DIR]) {
    for (const { name, text } of await readSkillTree(dir)) {
      assert.doesNotMatch(text, /ownership|right to copy|own the site|permission to copy|never by copying/i, `${dir}/${name}`);
    }
  }
});

test("W2 references edit the named page while migrations use inactive import themes", async () => {
  const guidance = await importGuidance();
  const skill = await themeSkill();
  for (const text of [guidance, skill.slice(skill.indexOf("# Part C"), skill.indexOf("## C1"))]) {
    for (const rule of ["Use the reference for the page or section named.", "A request to migrate a whole site uses the import workflow.", "Preserve the site’s shared header, footer and theme unless the owner asks to change them.", "Use supplied assets and identify missing ones.", "During a migration, copy the owner’s source material or material they can reuse.", "For a design reference, use its visual direction with the owner’s own identity and assets."]) {
      assert.ok(text.includes(rule), `reference routing must state: ${rule}`);
    }
  }
  assert.match(guidance, /existing page/, "a one-page reference targets the existing page");
  assert.match(guidance, /activate: false/, "whole-site import starts with an inactive theme");
  assert.doesNotMatch(skill, /Copy the source verbatim|Photos from Media first/, "source identity and supplied images are never silently substituted");
});

test("fonts are imported into the theme with theme_import_file_from_url; linking the source's font URLs is only the fallback", async () => {
  const skill = await themeSkill();
  const partC = skill.slice(skill.indexOf("# Part C"));
  assert.match(partC, /`theme_import_file_from_url \{[^`]*assets\/fonts\/[^`]*\.woff2/, "C3 must show the font import call");
  assert.match(partC, /@font-face[^\n]*\.\.\/assets\/fonts\//, "the imported file is referenced relative to css/theme.css");
  assert.match(partC, /fall back[^.]*(link|absolute)/i, "linking the source's URLs stays as the fallback");
  assert.doesNotMatch(skill, /no agent-tool\s+path in this product that can move a binary asset/, "URL binaries can now be imported");
});

test("the compare loop sees the theme copy through themeId, never by activating it, and reports cite the saved capture paths", async () => {
  const skill = await themeSkill();
  const partC = skill.slice(skill.indexOf("# Part C"));
  const compareLoop = partC.slice(partC.indexOf("## C4"), partC.indexOf("## C5"));
  for (const viewport of ["desktop", "mobile"]) {
    assert.match(compareLoop, new RegExp(`\`web_screenshot_page \\{ sitePath[^\`]*themeId: <copy id>[^\`]*viewport: "${viewport}"`), `C4 captures the copy at ${viewport} via themeId`);
  }
  assert.doesNotMatch(partC, /needs the copy active|Switch the site to the new theme while I compare|kept the copy inactive/, "activating the copy is no longer how Part C sees it");
  assert.match(partC.slice(partC.indexOf("## C5")), /`savedFiles`/, "C5 cites the saved capture paths");
  const guidance = await importGuidance();
  assert.match(guidance, /`web_screenshot_page` \([^|]*`themeId`/);
  assert.match(guidance, /savedFiles/);
});

/**
 * Luvira import (2026-10-08): the copied theme's `footer.html` hard-coded its "Explore" and "Legal"
 * link lists, so the footer never appeared in Admin → Menus. Owner: copying a site means breaking it
 * into modular parts — header and footer partials, every link list a menu rendered through a menu
 * marker, page sections reusing templates.
 */
test("copying a site is modular: every header and footer link list is a menu rendered through a marker, never hard-coded", async () => {
  const skill = await themeSkill();
  const partC = skill.slice(skill.indexOf("# Part C"));
  const rule = partC.indexOf("**Modular, not a flat copy.**");
  assert.ok(rule >= 0, "the modular rule must exist");
  assert.ok(rule < partC.indexOf("## C1"), "the modular rule must sit above C1");
  const ruleText = partC.slice(rule, partC.indexOf("\n\n", rule));
  for (const part of ["render/partials/nav.html", "render/partials/footer.html", "header nav", "footer column", "legal"]) {
    assert.ok(ruleText.includes(part), `the modular rule must name ${part}`);
  }
  assert.match(ruleText, /every link list[^.]*is a menu/i);
  assert.match(ruleText, /`menus_create_menu`/);
  assert.match(ruleText, /never hard-code a list of links/i);
  assert.match(ruleText, /site name, tagline and contact/i, "brand fields are named, with where they live");
  assert.match(ruleText, /page sections reuse/i);

  const footerStep = partC.slice(partC.indexOf("5. **Footer**"), partC.indexOf("6. **Page shell**"));
  assert.match(footerStep, /`menus_create_menu \{[^`]*slug: "footer-/, "each footer column becomes its own menu");
  assert.match(footerStep, /data-embed-config='\{"type":"menu","id":"footer-/, "the column renders that menu through a marker");
  assert.match(footerStep, /`theme_write_file`[^.]*`theme_edit_file`[^.]*`warning`/, "the write tools' guard is named");
});

test("site-import builds the footer link columns as menus too and hands their slugs to the theme step", async () => {
  const skill = await readFile(path.join(IMPORT_SKILL_DIR, "SKILL.md"), "utf8");
  const mapping = await readFile(path.join(IMPORT_SKILL_DIR, "references", "content-mapping.md"), "utf8");
  const hostMapping = await importHostMapping();
  const extraction = await readFile(path.join(IMPORT_SKILL_DIR, "references", "theme-extraction.md"), "utf8");
  assert.match(skill, /footer link column[^.]*menu/i);
  const section = (text: string) => text.slice(text.indexOf("## 9. Menu"), text.indexOf("## 10."));
  assert.match(section(hostMapping), /menus_create_menu \{\s*title: "Footer — [^"]+", slug: "footer-/, "a footer column example");
  assert.match(section(mapping), /never hard-code/i);
  assert.match(extraction, /footer menus'? slugs/i);
});

test("Tovuize asks exactly one unchecked static opt-out before either conversion branch", async () => {
  const skill = await themeSkill();
  const partB = skill.slice(skill.indexOf("# Part B"), skill.indexOf("# Part C"));
  const question = partB.slice(partB.indexOf("## B1"), partB.indexOf("## What this job"));
  const json = question.match(/```json\s*([^]*?)\s*```/);
  assert.ok(json, "the card must be a concrete existing assistant_ask_choice input");
  const card = JSON.parse(json[1]!);
  assert.equal(card.title, "How should I convert this website?");
  assert.equal(card.submitLabel, "Convert website");
  assert.deepEqual(card.multiSelect.options, [{ value: "static", label: "Keep it as a static theme — same appearance, without individual page editing" }]);
  assert.equal(card.singleSelect, undefined);
  assert.equal(card.selections, undefined, "the assistant cannot supply the owner's answer");
  assert.equal(card.multiSelect.options[0].checked, undefined);
  const choices = partB.match(/`assistant_ask_choice`/g);
  assert.ok(choices);
  assert.equal(choices.length, 1);
  assert.match(question, /only on `submitted: true`/);
  assert.match(question, /`selections: \[\]` selects\s+B2/);
  assert.match(question, /`selections: \["static"\]` selects B3/);
  assert.match(question, /Cancellation, expiry, no answer or ambiguous\s+free text stops conversion/);
  const surveyAt = partB.indexOf("## Survey");
  const choiceAt = partB.indexOf("## B1");
  assert.ok(surveyAt >= 0, "Part B keeps the survey");
  assert.ok(choiceAt >= 0, "Part B keeps the one choice");
  assert.ok(surveyAt < choiceAt, "the read-only survey now precedes the single choice card");
  assert.match(partB, /ask no plugin-enabling question, second scope question or second activation approval/);
});

test("Tovuize reuses local Media and shared Page mapping with matching family shells; static makes no Pages", async () => {
  const skill = await themeSkill();
  const partB = skill.slice(skill.indexOf("# Part B"), skill.indexOf("# Part C"));
  const editable = partB.slice(partB.indexOf("## B2"), partB.indexOf("## B3"));
  const staticBranch = partB.slice(partB.indexOf("## B3"), partB.indexOf("## B4"));
  for (const contract of ["media_import_local_file", "content_post_create", "pages_write_html", "data-agent-element", "data-agent-role", "content_post_update", "expectedVersion", '"type":"content"', "`agent_plugin_site_import`", '`file: "host/content-mapping.md"`']) {
    assert.ok(editable.includes(contract), "editable branch must reuse " + contract);
  }
  assert.match(editable, /Only after the approved theme switch, assign/, "custom templates wait for the approved switch");
  assert.match(editable, /draft\/preview request prevails/, "preview requests keep the staged pages unpublished");
  assert.match(editable, /CSS backgrounds and `srcset`/);
  assert.match(staticBranch, /Create no CMS Page rows/);
  assert.match(staticBranch, /publishedPages/);
  assert.match(partB, /Stage imports at free addresses/, "collisions stage without moving the current site");
  assert.match(partB, /desktop\/mobile/);
  assert.doesNotMatch(skill, /This produces a THEME|no agent-tool path into a theme|cannot go through\s+any agent tool today|binary asset\s+copy, at minimum/);
  // Tovu's local-folder write shapes live in site-import's Tovu overlay (the repo root is refused to site agents).
  assert.doesNotMatch(skill, /content\/agent-plugins\/site-import/);
  const mapping = await importHostMapping();
  assert.match(mapping, /Local-folder sources/);
  assert.match(mapping, /media_import_local_file/);
  assert.match(mapping, /source-path →/);
  assert.match(mapping, /do not run site-import's public-URL/);
  const plugin = JSON.parse(await readFile(path.join(PLUGINS_ROOT, "tovu-theme", "plugin.json"), "utf8"));
  assert.equal(plugin.name, "tovu-theme");
  assert.equal(plugin.extensions.jini.id, "tovu/tovu-theme");
  // f871c3ec2 shipped default motion as plugin 1.1.1; 1.1.2 starts new designs from structure only.
  // 1.1.4 surveys first, writes pages with a version and keeps the homepage staged.
  assert.equal(plugin.version, "1.1.4");
});

const partBOf = (skill: string) => skill.slice(skill.indexOf("# Part B"), skill.indexOf("# Part C"));
const headingSlice = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to));

test("survey comes before the single choice card", async () => {
  const skill = await themeSkill();
  const partB = partBOf(skill);
  const order = ["## Survey", "## B1", "## What this job", "## B2", "## B3", "## B4"].map(heading => partB.indexOf(heading));
  assert.ok(order.every(at => at >= 0), "every Part B heading survives the move");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "Part B order is Survey, B1, What this job, B2, B3, B4");
  const survey = headingSlice(partB, "## Survey", "## B1");
  assert.match(survey, /read-only/i, "the survey stays read-only");
  assert.match(survey, /current homepage, menu and theme/, "the survey reads the current homepage, menu and theme");
  assert.doesNotMatch(survey, /assistant_ask_choice|content_post_create|pages_write_html|theme_duplicate|theme_write_file|media_import_local_file/, "no write and no card inside the survey");
  const choice = headingSlice(partB, "## B1", "## What this job");
  assert.match(choice, /After the read-only survey and before any write/);
  assert.match(choice, /actual proposed changes/);
  assert.doesNotMatch(choice, /Before surveying or writing/);
  const bootstrap = headingSlice(partB, "## Shared bootstrap", "## B2");
  assert.ok(partB.indexOf("## Shared bootstrap") > choiceOf(partB), "theme_duplicate (a write) waits for the submitted card");
  assert.match(bootstrap, /theme_duplicate/);
  assert.match(headingSlice(skill, "## Set expectations up front", "## Tools"), /survey[^.]*read-only[^.]*before[^.]*choice card/i, "the opening summary says survey first");
  assert.match(skill, /no writes before the card|writes nothing before the card/i);
});

function choiceOf(partB: string) { return partB.indexOf("## B1"); }

test("writes carry expectedVersion and count only written:true", async () => {
  const skill = await themeSkill();
  const partB = partBOf(skill);
  const editable = headingSlice(partB, "## B2", "## B3");
  const mapping = await importHostMapping();
  const layoutBullet = mapping.slice(mapping.indexOf("- **Layout pages:**"), mapping.indexOf("## 6. Body conversion")).replace(/\s+/g, " ");
  for (const [name, raw] of [["B2", editable], ["host mapping §5", layoutBullet]] as const) {
    const text = raw.replace(/\s+/g, " ");
    assert.match(text, /pages_read_html \{ id \}/, `${name} reads the draft first`);
    assert.match(text, /pages_write_html \{ id, html, expectedVersion \}/, `${name} writes with the returned version`);
    assert.match(text, /`ok: true` and `result\.written === true`/, `${name} counts only a written page`);
    assert.match(text, /`written: false`/, `${name} reports a refused body as not imported`);
    assert.match(text, /[Rr]e-read and reconcile before retrying/, `${name} reconciles before a retry`);
    assert.doesNotMatch(text, /pages_write_html \{ id, html \}/, `${name} never writes without a version`);
  }
  assert.doesNotMatch(mapping, /pages_write_html \{ id, html \}/);
  assert.match(layoutBullet, /Keep stable `data-agent-element="<handle>"` and `data-agent-role="region"` attributes on top-level sections/);
  assert.match(layoutBullet, /Report warnings separately/);
});

test("draft homepage is previewed by entry id before / is checked", async () => {
  const partB = partBOf(await themeSkill());
  const slashCheck = /Check `\/` only after the named switch has been approved and applied/;
  for (const [name, text] of [["B2", headingSlice(partB, "## B2", "## B3")], ["B4", headingSlice(partB, "## B4", "# Part C")]] as const) {
    const preview = text.indexOf("`content_post_preview { id }`");
    const check = text.search(slashCheck);
    assert.ok(preview >= 0, `${name} previews the draft by entry ID`);
    assert.ok(check >= 0, `${name} checks / only after the approved, applied switch`);
    assert.ok(preview < check, `${name} previews the draft before the public route is checked`);
  }
});

test("tovu-theme packages the versioned import recipe as 1.1.4", async () => {
  const plugin = JSON.parse(await readFile(path.join(PLUGINS_ROOT, "tovu-theme", "plugin.json"), "utf8"));
  assert.equal(plugin.version, "1.1.4");
  const skill = await themeSkill();
  assert.match(headingSlice(partBOf(skill), "## B2", "## B3"), /pages_write_html \{ id, html, expectedVersion \}/);
});

test("W1 imports stage with provenance and only the named approved cutover", async () => {
  const mapping = await importHostMapping();
  const skill = await themeSkill();
  for (const text of [mapping, skill.slice(skill.indexOf("## B2"), skill.indexOf("# Part C"))]) {
    for (const rule of ["Stage imports at free addresses.", "Update a verified prior import by entry ID and current version.", "Put any proposed move, replacement, theme switch and local publication on the existing choice card.", "Apply only the changes it names and the owner approves."]) {
      assert.ok(text.includes(rule), `imports must state: ${rule}`);
    }
    assert.doesNotMatch(text, /move the original|first move that original|activate the finished theme/i, "staging never automatically moves or activates the current site");
  }
  assert.match(mapping, /source-URL\/source-path → saved-id mapping/, "repeat imports retain source provenance for URL and folder sources");
  assert.match(mapping, /This includes pages, posts, menus and forms\./, "provenance covers every imported record kind");
  assert.match(await importGuidance(), /Preview draft home by entry ID\. Check `\/` only after the agreed switch\./, "homepage checks follow draft staging and approved cutover");
});

test("W8 packaged guide and host overlays advertise the shared plugin loader", async () => {
  const guide = await readFile(path.join(PLUGINS_ROOT, "how-tovu-works", "skills", "how-tovu-works", "SKILL.md"), "utf8");
  assert.match(guide, /Call `site_guide` directly if exposed, otherwise use the delegated executor in your tool list/, "the guide follows the available executor");
  assert.doesNotMatch(guide, /execute_readonly_delegated_tool/, "the guide never assumes a fixed proxy");
  for (const text of [guide, await importGuidance(), await importHostMapping(), await readFile(path.resolve(PLUGINS_ROOT, "../agent-plugin-overlays/ui-ux-design/GUIDANCE.md"), "utf8")]) {
    // The owner-approved ui-ux-design chat rules name the loader only in its call form, `load_agent_plugin({ … })`.
    assert.match(text, /`load_agent_plugin[`(]/, "each Tovu guidance surface names the shared loader");
    assert.doesNotMatch(text, /agent_plugin_(?:site_import|tovu_theme|how_tovu_works)/, "host guidance uses the shared loader for named plugins");
  }
});

// Owner decision (combine-12 decision 2, 2026-11-22): the ui-ux-design chat rules keep the w1
// owner-approved wording (pinned exactly by the overlay's own test) and theme QA keeps the 6-width
// release gate. howto2's W11/W12 facts stay in the QA file.
test("W11–12 host design QA keeps the 6-width release gate and howto2's preview and route facts", async () => {
  const guidance = await readFile(path.resolve(PLUGINS_ROOT, "../agent-plugin-overlays/ui-ux-design/GUIDANCE.md"), "utf8");
  const qa = (await readFile(path.resolve(PLUGINS_ROOT, "../agent-plugin-overlays/ui-ux-design/host/theme-screenshot-qa.md"), "utf8")).replace(/\s+/g, " ");
  for (const rule of ["Save requested site work using the site’s tools.", "Preview a draft by entry ID.", "A public-route screenshot checks only the page served at that address."]) {
    assert.ok(qa.includes(rule), `theme QA must state: ${rule}`);
  }
  assert.match(qa, /the screenshot loop is a release gate\. Capture the actual authored theme at 360, 390, 768, 1024, 1280 and 1440px viewport widths/);
  assert.match(qa, /desktop 1280px, tablet 768px and mobile 375px/, "screenshot preset coverage is stated accurately");
  assert.doesNotMatch(qa, /Report only the widths actually checked|report those widths/, "the release gate is not reduced to the widths that happened to be checked");
  assert.match(guidance.replace(/\s+/g, " "), /Return the design in chat unless the user asks to save it through an available tool\./);
});
