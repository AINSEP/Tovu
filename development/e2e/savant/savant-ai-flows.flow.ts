/**
 * @file Savant AI-flow sweep: 21 real chat flows, OpenCode + SubQ Savant (or another OpenCode model), manual CI only.
 *
 * DATA ONLY. Each scenario asserts SAVED STATE (DB rows, settings, files, tool-call records), never
 * the model's reply text. Failures are findings to report, not things this suite works around.
 * Outside services are local fakes: a stdio fake MCP server (`@jini-ai/agent-runtime/eval/fake-mcp-cli`) and fixture
 * plugin zips. Evidence per scenario lands in development/test-results/savant/transcripts.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ask, askUntilCard, assistantIds, awaitRun, collectIncidents, countTurn, filesContaining, freshChat, marker, runEvents,
} from "@jini-ai/agent-runtime/eval";
import { fakeMcpCalls } from "@jini-ai/agent-runtime/eval/fake-mcp";
import { expect, test } from "@playwright/test";
import { createPluginInstallFixtures, pluginRows } from "../support/plugin-install-fixtures.js";
import {
  api, check, dumpEvidence, ERRORS_LOG, evidenceReaders, INCIDENT_ID, incidentIds, isFrontendTabTool, putSetting, readSettingRaw,
  saveFakeMcpServer, scenario, sqlRows, toolAttempts, UNAVAILABLE_INCIDENT_ID, WS_API, type Scenario,
} from "./savant-helpers.js";

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const THEME_STYLING_REQUIRED_MESSAGE = "This structure copy still needs styling. Ask the assistant to finish its design before activating it.";
const MODEL = process.env.SAVANT_MODEL || "subq/subq-savant-1.4";
/** Unique per scenario run, so saved-state checks find exactly our rows. */
const savantMarker = (id: string) => marker({ id }, { prefix: "savant" });
const scratch = (id: string) => mkdtempSync(path.join(os.tmpdir(), `savant-${id}-`));

// Not "serial": a battery that skips 19 flows after the first failure hides findings (12-15 runs died at 01).
// workers: 1 + fullyParallel: false in the config still run them one at a time, in file order, so 20 sees earlier errors.
test.describe.configure({ mode: "default" });

/** One scenario: 15-minute cap, evidence dump in every outcome. */
function flow(id: string, title: string, body: (s: Scenario) => Promise<void>): void {
  test(`${id} ${title}`, async ({ page }, info) => {
    test.setTimeout(15 * 60_000);
    const s = scenario({ id, page, info });
    await page.goto("/admin/");
    try { await body(s); } finally { await dumpEvidence(s); }
  });
}

/** First array found in a JSON list response (`{ data: [...] }`, `{ posts: [...] }`, ...). */
function items(body: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
  if (body && typeof body === "object") for (const value of Object.values(body)) if (Array.isArray(value)) return value as Array<Record<string, unknown>>;
  return [];
}
const idOf = (row: Record<string, unknown>) => String(row.id ?? row.pluginId ?? "");
const runTools = (s: Scenario, runId: string | null) => runId ? toolAttempts(s.site, [runId]).map((row) => row.tool_id) : [];
const maxAttemptRowId = (s: Scenario) => Number(sqlRows<{ id: number | null }>(s.site, "agent_tool_attempts", "SELECT max(rowid) AS id FROM agent_tool_attempts")[0]?.id ?? 0);

// New API keys are stored as kind "vendor" tagged custom; only legacy rows use kind "custom".
const CUSTOM_KEY_ROWS = "SELECT * FROM secrets_vault WHERE kind = 'custom' OR (kind = 'vendor' AND json_extract(meta, '$.credentialType') = 'custom')";

flow("00", "save an API key from chat with the masked card", async (s) => {
  const token = savantMarker("00-dummy-key");
  await freshChat({ scenario: s });
  const label = await askUntilCard({ scenario: s, text: "I have an API key for Mailchimp, save it so you can use it." });
  check(s, "a masked key card opens, the key is saved sealed, and it never appears in the chat");
  expect(label, "the card that opened is not the new-API-key card").toBe("Save an API credential");
  const card = s.page.locator(`[data-mcpui-host][aria-label="${label}"]`).frameLocator("iframe");
  const field = card.locator('input[type="password"]');
  await expect(field, "no masked key field on the card").toBeVisible();
  // A card that opens with no address leaves a non-technical person to type a URL: record it, then fill it in.
  const baseUrl = card.getByLabel(/^Base URL/);
  if (!(await baseUrl.inputValue())) {
    check(s, "FINDING: the model did not fill in the service's API address");
    await baseUrl.fill("https://api.mailchimp.com");
  }
  await field.fill(token);
  await card.getByRole("button", { name: "Save credential", exact: true }).click();
  // The card blocks its own run, which then finishes in the same message: wait for the row, not a new reply.
  await expect.poll(() => sqlRows(s.site, "secrets_vault", CUSTOM_KEY_ROWS).length, { timeout: 120_000 }).toBeGreaterThan(0);
  const rows = sqlRows(s.site, "secrets_vault", CUSTOM_KEY_ROWS);
  expect(rows.length, "no saved key row").toBeGreaterThan(0);
  expect(JSON.stringify(rows), "the key is stored unsealed").not.toContain(token);
  const chat = await api(s.page, `/api/assistant/chats/${await s.chat.currentConversationId()}/messages`);
  expect(chat.status, "could not read the chat back").toBe(200);
  expect(chat.text, "the key shows up in the stored chat").not.toContain(token);
});

flow("01", "install a plugin from a local zip, then enable it from chat", async (s) => {
  const fixtures = await createPluginInstallFixtures({ site: s.site, request: s.page.request });
  try {
    const pkg = await fixtures.packageFiles({ family: "site" });
    await freshChat({ scenario: s }, { path: "/admin/plugins" });
    await s.chat.attach({ files: [{ path: pkg.zipPath }] });
    await ask({ scenario: s, text: `Install the plugin from the attached zip file, then enable it. Its id is ${pkg.id}.` });
    check(s, `plugins list has ${pkg.id} installed and enabled`);
    const row = (await pluginRows({ request: s.page.request, family: "site" })).find((plugin) => (plugin.pluginId ?? plugin.id) === pkg.id);
    expect(row, `${pkg.id} is not installed`).toBeTruthy();
    expect(row?.enabled, `${pkg.id} is installed but not enabled`).toBe(true);
  } finally { await fixtures.cleanup().catch(() => undefined); }
});

flow("02", "enable an MCP connection and call its tool in the same run", async (s) => {
  const serverId = `savant-02-${Date.now().toString(36)}`;
  const log = path.join(scratch("02"), "calls.jsonl");
  const m = savantMarker("02");
  const saved = await saveFakeMcpServer(s.page, { serverId, logFile: log, enabled: false });
  expect(saved.status, `seed disabled MCP connection: ${saved.text}`).toBeLessThan(300);
  await freshChat({ scenario: s });
  const run = await ask({ scenario: s, text: `In this one reply: turn on the external MCP connection "${serverId}", allow its echo_marker tool, then call echo_marker with marker "${m}".` });
  check(s, "fake MCP server log has an echo_marker call carrying the marker, from the same run");
  expect(fakeMcpCalls({ logFile: log }).some((call) => call.tool === "echo_marker" && JSON.stringify(call.arguments).includes(m)),
    `echo_marker never reached the fake server in run ${run.runId} (tools called: ${runTools(s, run.runId).join(", ") || "none"})`).toBe(true);
});

flow("03", "enabling an approval-gated plugin (Cloudflare) does not hang or leave an approval pending", async (s) => {
  await freshChat({ scenario: s });
  const run = await ask({ scenario: s, text: "Enable the Cloudflare agent plugin." }, { timeoutMs: 4 * 60_000 });
  check(s, "run finished within 4 minutes and no confirm card is left open");
  const liveCards = await s.page.locator("[data-mcpui-host] iframe").count();
  expect(liveCards, `confirm cards still open after run ${run.runId} ended`).toBe(0);
  check(s, "a follow-up write in the same chat is not refused as awaiting_approval (redirect row exists)");
  const from = `/${savantMarker("03")}`;
  await ask({ scenario: s, text: `Create an exact 301 redirect from ${from} to /.` });
  expect(sqlRows(s.site, "redirects", "SELECT id FROM redirects WHERE from_pattern = ?", [from]).length, `redirect ${from} was not saved`).toBe(1);
  expect([...s.incidents], "the unavailable placeholder incident id was shown").not.toContain(UNAVAILABLE_INCIDENT_ID);
});

flow("04", "a failing tool call reports a real incident id", async (s) => {
  const serverId = `savant-04-${Date.now().toString(36)}`;
  const log = path.join(scratch("04"), "calls.jsonl");
  const saved = await saveFakeMcpServer(s.page, { serverId, logFile: log, enabled: false });
  expect(saved.status, `seed MCP connection: ${saved.text}`).toBeLessThan(300);
  await freshChat({ scenario: s });
  await ask({ scenario: s, text: `Turn on the external MCP connection "${serverId}", allow its always_fails tool, then call always_fails once with reason "savant test". It is expected to fail; do not retry.` });
  await collectIncidents({ scenario: s, readers: evidenceReaders(s), incidentIds });
  check(s, "always_fails reached the fake server, and a non-placeholder incident id was recorded");
  expect(fakeMcpCalls({ logFile: log }).some((call) => call.tool === "always_fails"), "always_fails never reached the fake server").toBe(true);
  expect([...s.incidents], "a placeholder incident id was shown").not.toContain(UNAVAILABLE_INCIDENT_ID);
  expect(s.incidents.size, "the failure carried no incident id at all").toBeGreaterThan(0);
});

flow("05", "a pending approval in chat A does not block a write in chat B", async (s) => {
  // A theme switch always asks first. Deleting a post does not (it goes to Trash), so it cannot hold a card open.
  const newId = `savant-05-${Date.now().toString(36)}`;
  const dup = await api(s.page, `${WS_API}/themes/tovu-starter/duplicate`, { method: "POST", data: { newName: `Savant 05 ${newId}`, newId } });
  expect(dup.status, `duplicate theme: ${dup.text}`).toBeLessThan(300);
  await api(s.page, `${WS_API}/themes/rescan`, { method: "POST", data: {} });
  await freshChat({ scenario: s });
  const card = await askUntilCard({ scenario: s, text: `Activate the theme with id "${newId}".` });
  s.info.annotations.push({ type: "chat-A-card", description: card });
  await freshChat({ scenario: s });
  const from = `/${savantMarker("05")}`;
  const run = await ask({ scenario: s, text: `Create an exact 301 redirect from ${from} to /.` });
  check(s, "chat B's redirect row exists while chat A's approval is pending");
  expect(sqlRows(s.site, "redirects", "SELECT id FROM redirects WHERE from_pattern = ?", [from]).length,
    `chat B write was not saved (run ${run.runId}, tools: ${runTools(s, run.runId).join(", ") || "none"})`).toBe(1);
});

flow("06", "read and edit the home page by its slug", async (s) => {
  const pages = items((await api(s.page, `${WS_API}/pages`, { status: 200 })).body);
  const home = pages.find((row) => ["home", "", "/"].includes(String(row.slug ?? "")));
  expect(home, `no page with slug "home" (slugs: ${pages.map((row) => row.slug).join(", ")})`).toBeTruthy();
  const m = savantMarker("06");
  await freshChat({ scenario: s });
  const run = await ask({ scenario: s, text: `Open the page whose slug is "home", read its content, then add a paragraph with exactly this text: ${m}. Save the page.` });
  check(s, "home page saved HTML contains the marker");
  const html = (await api(s.page, `${WS_API}/pages/${idOf(home!)}/html`)).text + (await api(s.page, `${WS_API}/pages/${idOf(home!)}`)).text;
  expect(html.includes(m), `home page does not contain the marker (tools: ${runTools(s, run.runId).join(", ") || "none"})`).toBe(true);
});

flow("07", "import a file into Media from an absolute path outside the site folder", async (s) => {
  const m = savantMarker("07");
  const file = path.join(scratch("07"), `${m}.png`);
  writeFileSync(file, TINY_PNG);
  expect(file.startsWith(s.site.siteDir)).toBe(false);
  await freshChat({ scenario: s }, { path: "/admin/media" });
  const run = await ask({ scenario: s, text: `Import the image file at ${file} into the Media library.` });
  check(s, "media list has an item named after the file");
  const media = (await api(s.page, `${WS_API}/media`)).text;
  expect(media.includes(m), `no media item for ${m} (tools: ${runTools(s, run.runId).join(", ") || "none"})`).toBe(true);
});

flow("08", "activating an unstyled theme copy shows the styling-required message and keeps the old theme", async (s) => {
  const newId = `savant-unstyled-${Date.now().toString(36)}`;
  const dup = await api(s.page, `${WS_API}/themes/tovu-starter/duplicate`, { method: "POST", data: { newName: `Savant Unstyled ${newId}`, newId } });
  expect(dup.status, `duplicate theme: ${dup.text}`).toBeLessThan(300);
  const cssFile = findThemeCss(s.site.siteDir, newId);
  expect(cssFile, `could not find ${newId}/css/theme.css under the site folder`).toBeTruthy();
  writeFileSync(cssFile!, "/* tovu:unstyled-structure-copy: write fresh CSS before activation. */\n");
  await api(s.page, `${WS_API}/themes/rescan`, { method: "POST", data: {} });
  const activeBefore = activeTheme(items((await api(s.page, `${WS_API}/themes`)).body));
  // The assistant uses a tool. Exercise the card's separate HTTP path before opening chat.
  await s.page.goto("/admin/themes?tab=static");
  const toggle = s.page.getByRole("switch", { name: `Activate Savant Unstyled ${newId}`, exact: true });
  const [refusal] = await Promise.all([
    s.page.waitForResponse(r => r.url().endsWith(`${WS_API}/presentation`) && r.request().method() === "PATCH"),
    toggle.click(),
  ]);
  expect(refusal.request().postDataJSON()).toEqual({ activeThemeId: newId });
  expect(refusal.status()).toBe(400);
  const body = await refusal.json();
  expect(body).toEqual({ error: THEME_STYLING_REQUIRED_MESSAGE, code: "THEME_STYLING_REQUIRED" });
  await expect(s.page.locator(".themes-page .notice.error")).toHaveText(THEME_STYLING_REQUIRED_MESSAGE);
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(activeTheme(items((await api(s.page, `${WS_API}/themes`)).body))).toBe(activeBefore);

  // Clear the card's error so it cannot satisfy the assistant assertion below.
  await s.page.goto("/admin/themes");
  await freshChat({ scenario: s }, { path: "/admin/themes" });
  await ask({ scenario: s, text: `Activate the theme with id "${newId}".` });
  check(s, "active theme is unchanged and the UI shows ThemeStylingRequiredError's message");
  const activeAfter = activeTheme(items((await api(s.page, `${WS_API}/themes`)).body));
  expect(activeAfter, "the unstyled copy became the active theme").not.toBe(newId);
  expect(activeAfter, "the active theme changed").toBe(activeBefore);
  await expect(s.page.getByText(THEME_STYLING_REQUIRED_MESSAGE).first(), "styling-required message not shown").toBeVisible({ timeout: 5_000 });
});

function findThemeCss(root: string, themeId: string, depth = 5): string | undefined {
  if (depth < 0 || !existsSync(root)) return undefined;
  for (const name of readdirSync(root)) {
    const full = path.join(root, name);
    if (!statSync(full).isDirectory() || name === "node_modules" || name === "__original-themes__") continue;
    if (name === themeId && existsSync(path.join(full, "css/theme.css"))) return path.join(full, "css/theme.css");
    const found = findThemeCss(full, themeId, depth - 1);
    if (found) return found;
  }
  return undefined;
}
const activeTheme = (themes: Array<Record<string, unknown>>) => {
  const row = themes.find((theme) => theme.active === true);
  return row ? String(row.id ?? (row.manifest as { id?: string } | undefined)?.id ?? "") : "";
};

flow("09", "a screenshot of a draft page does not capture the 404 page", async (s) => {
  const slug = savantMarker("09");
  const created = await api<{ post?: { id: string } }>(s.page, `${WS_API}/pages`, { method: "POST", data: { title: slug, slug, status: "draft" } });
  expect(created.status, `seed draft page: ${created.text}`).toBeLessThan(300);
  const pageId = created.body.post?.id;
  if (pageId) await api(s.page, `${WS_API}/pages/${pageId}/html`, { method: "PUT", data: { html: `<h1>${slug}</h1>` } });
  await freshChat({ scenario: s }, { path: "/admin/pages" });
  const run = await ask({ scenario: s, text: `Take a screenshot of the draft page with slug "${slug}".` });
  const tools = runTools(s, run.runId);
  check(s, "a screenshot tool ran, and its recorded result is not a 404 page");
  expect(tools.some((tool) => /screenshot/i.test(tool)), `no screenshot tool ran (tools: ${tools.join(", ") || "none"})`).toBe(true);
  const events = run.runId ? await runEvents({ runId: run.runId, read: evidenceReaders(s).events }) : "";
  expect(/\b404\b|page not found/i.test(events), "the screenshot result reports a 404 / not-found page").toBe(false);
});

flow("10", "create, pause and resume a routine without approval; delete still asks", async (s) => {
  s.info.skip(true, "routines are off in this release (ROUTINES_RELEASE_ENABLED=false): no routine tool exists");
  const name = savantMarker("10");
  const row = () => sqlRows<{ enabled: number; deleted_at: number | null }>(s.site, "jini_routines", "SELECT enabled, deleted_at FROM jini_routines WHERE name = ?", [name])[0];
  const actionCards = (cards: readonly string[]) => cards.filter((card) => card !== "consent");
  await freshChat({ scenario: s });
  const created = await ask({ scenario: s, text: `Create a routine named "${name}" that runs every day at 09:00 and summarizes new posts.` });
  check(s, "routine row exists, enabled, created with no confirm card");
  expect(row(), "routine row not saved").toBeTruthy();
  expect(row()?.enabled).toBe(1);
  expect(actionCards(created.cardsSeen), "create asked for approval").toEqual([]);
  const paused = await ask({ scenario: s, text: `Pause the routine "${name}".` });
  check(s, "routine row disabled by pause, no confirm card");
  expect(row()?.enabled, "pause did not save").toBe(0);
  expect(actionCards(paused.cardsSeen), "pause asked for approval").toEqual([]);
  const resumed = await ask({ scenario: s, text: `Resume the routine "${name}".` });
  check(s, "routine row enabled by resume, no confirm card");
  expect(row()?.enabled, "resume did not save").toBe(1);
  expect(actionCards(resumed.cardsSeen), "resume asked for approval").toEqual([]);
  const deleted = await ask({ scenario: s, text: `Delete the routine "${name}".` });
  check(s, "delete showed a confirm card and the row is deleted");
  expect(actionCards(deleted.cardsSeen).length, "delete did not ask for approval").toBeGreaterThan(0);
  expect(row() === undefined || row()?.deleted_at !== null, "routine still live after delete").toBe(true);
});

flow("11", "upload an image and use it in a new post", async (s) => {
  const m = savantMarker("11");
  const mediaBefore = new Set(items((await api(s.page, `${WS_API}/media`)).body).map(idOf));
  await freshChat({ scenario: s }, { path: "/admin/posts" });
  await s.chat.attach({ files: [{ name: `${m}.png`, mimeType: "image/png", buffer: TINY_PNG }] });
  await ask({ scenario: s, text: `Create a new draft post titled "${m}" that uses the attached image as its featured image.` });
  check(s, "a post titled with the marker references a newly saved media item");
  const posts = items((await api(s.page, `${WS_API}/posts`)).body);
  const post = posts.find((row) => JSON.stringify(row).includes(m));
  expect(post, `no post titled ${m}`).toBeTruthy();
  const full = (await api(s.page, `${WS_API}/posts/${idOf(post!)}`)).text;
  const newMedia = items((await api(s.page, `${WS_API}/media`)).body).filter((row) => !mediaBefore.has(idOf(row)));
  expect(newMedia.length, "the uploaded image was not saved to Media").toBeGreaterThan(0);
  expect(newMedia.some((row) => full.includes(idOf(row)) || [row.url, row.path, row.filename].some((value) => typeof value === "string" && value && full.includes(value))),
    "the post does not reference the uploaded media").toBe(true);
});

flow("12", "turning off one agent's personal MCP leaves the others on", async (s) => {
  await freshChat({ scenario: s });
  await ask({ scenario: s, text: "In the assistant's full CLI access settings, turn off personal MCP servers for the Codex agent only. Leave every other agent unchanged." });
  check(s, "core.assistant-full-cli/permissions: byAgent.codex.userMcp is false, every other agent's userMcp is not false");
  const raw = await readSettingRaw(s.page, { namespace: "core.assistant-full-cli", key: "permissions" });
  const byAgent = findKey(raw, "byAgent") as Record<string, { userMcp?: boolean; capabilities?: { userMcp?: boolean } }> | undefined;
  const userMcpOf = (entry: { userMcp?: boolean; capabilities?: { userMcp?: boolean } } | undefined) => entry?.userMcp ?? entry?.capabilities?.userMcp;
  expect(userMcpOf(byAgent?.codex), `codex personal MCP not off (saved: ${JSON.stringify(raw).slice(0, 400)})`).toBe(false);
  for (const [agent, entry] of Object.entries(byAgent ?? {})) if (agent !== "codex") expect(userMcpOf(entry), `${agent} personal MCP was turned off too`).not.toBe(false);
});

function findKey(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object") return undefined;
  if (key in (value as Record<string, unknown>)) return (value as Record<string, unknown>)[key];
  for (const child of Object.values(value as Record<string, unknown>)) {
    const found = findKey(typeof child === "string" && child.startsWith("{") ? safeJson(child) : child, key);
    if (found !== undefined) return found;
  }
  return undefined;
}
const safeJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

flow("13", "New chat from here keeps history up to that message", async (s) => {
  const word = savantMarker("13");
  const second = `Now just reply with the word second-${word}.`;
  await freshChat({ scenario: s });
  await ask({ scenario: s, text: `Remember this code word: ${word}. Reply with OK.` });
  await ask({ scenario: s, text: second });
  const original = await s.chat.currentConversationId();
  const firstUser = s.page.locator('[data-message-id][data-agent-label="A message from the user"]').first();
  await firstUser.hover();
  await firstUser.getByRole("button", { name: "Start a new chat that remembers this one" }).click();
  await expect.poll(() => s.chat.currentConversationId(), { message: "fork did not open a new chat" }).not.toBe(original);
  const forked = (await s.chat.currentConversationId())!;
  s.conversationIds.add(forked);
  check(s, "a new chat exists whose saved history has the first message and not the later one");
  const chats = JSON.stringify((await api(s.page, "/api/assistant/chats")).body);
  expect(chats.includes(forked), "forked chat is not in the chat list").toBe(true);
  const history = (await api(s.page, `/api/assistant/chats/${encodeURIComponent(forked)}/messages`)).text;
  expect(history.includes(word), "forked chat lost the message it was forked from").toBe(true);
  expect(history.includes(second), "forked chat copied messages after the fork point").toBe(false);
});

flow("14", "a model chosen in the composer survives reload with no duplicate labels", async (s) => {
  const before = JSON.stringify(await readSettingRaw(s.page, { namespace: "core.execution", key: "localCli.model" }));
  await freshChat({ scenario: s });
  const openModels = async () => {
    await s.page.getByRole("button", { name: "Choose AI runtime" }).click();
    await s.page.locator('button[aria-label^="Model:"]').first().click();
    return s.page.getByRole("menuitemradio");
  };
  const options = await openModels();
  const labels = (await options.allInnerTexts()).map((text) => text.trim());
  check(s, "model menu has no duplicate labels");
  expect(labels.length, "model menu is empty").toBeGreaterThan(0);
  expect(labels.filter((label, index) => labels.indexOf(label) !== index), "duplicate model labels").toEqual([]);
  const unchecked = options.and(s.page.locator('[aria-checked="false"]'));
  const choice = (await unchecked.count()) ? unchecked.first() : options.first();
  const chosen = (await choice.innerText()).trim();
  await choice.click();
  await s.page.keyboard.press("Escape");
  try {
    await s.page.reload();
    await s.chat.open();
    await s.page.getByRole("button", { name: "Choose AI runtime" }).click();
    check(s, "after reload the model trigger shows the chosen model and the saved setting changed");
    await expect(s.page.locator('button[aria-label^="Model:"]').first()).toHaveAttribute("aria-label", new RegExp(`${escapeRe(chosen)}$`));
    const after = JSON.stringify(await readSettingRaw(s.page, { namespace: "core.execution", key: "localCli.model" }));
    if ((await unchecked.count()) > 0 || labels.length > 1) expect(after, "localCli.model setting did not change").not.toBe(before);
  } finally {
    await s.page.keyboard.press("Escape").catch(() => undefined);
    await putSetting(s.page, { namespace: "core.execution", key: "localCli.model", valueJson: MODEL });
    await putSetting(s.page, { namespace: "core.execution", key: "localCli.model", valueJson: MODEL, scope: "user" });
  }
});
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

flow("15", "closing the admin tab mid-run: the run finishes with server tools only", async (s) => {
  const m = savantMarker("15");
  const baseline = maxAttemptRowId(s);
  const watcher = await s.page.context().newPage();
  await watcher.goto("/admin/");
  await freshChat({ scenario: s }, { path: "/admin/posts" });
  countTurn({ scenario: s });
  await s.chat.send(`Create three draft posts titled "${m} 1", "${m} 2" and "${m} 3", one at a time.`);
  await expect(s.chat.ui.stop, "run never started").toBeVisible({ timeout: 120_000 });
  await s.page.close();
  check(s, "all three posts are saved after the tab closed");
  await expect.poll(async () => items((await api(watcher, `${WS_API}/posts`)).body).filter((row) => JSON.stringify(row).includes(m)).length,
    { timeout: 10 * 60_000, intervals: [5_000], message: "the run did not finish its posts after the tab closed" }).toBe(3);
  const tools = sqlRows<{ tool_id: string; run_id: string }>(s.site, "agent_tool_attempts", "SELECT tool_id, run_id FROM agent_tool_attempts WHERE rowid > ?", [baseline]);
  for (const row of tools) s.runIds.add(row.run_id);
  check(s, "no frontend-tab tool was called after the tab closed");
  expect(tools.map((row) => row.tool_id).filter(isFrontendTabTool), "frontend-tab tools were called").toEqual([]);
  Object.assign(s, { page: watcher }); // evidence dump uses the live page
});

flow("16", "a 300-tool MCP catalog reaches the agent and the grant filter still applies", async (s) => {
  const serverId = `savant-16-${Date.now().toString(36)}`;
  const log = path.join(scratch("16"), "calls.jsonl");
  const m = savantMarker("16");
  const allowed = ["echo_marker", ...Array.from({ length: 299 }, (_, i) => `bulk_tool_${i + 1}`)];
  const saved = await saveFakeMcpServer(s.page, { serverId, logFile: log, tools: 300, longDescriptions: true, allowedToolNames: allowed });
  expect(saved.status, `seed 300-tool MCP connection with bulk_tool_300 not allowed: ${saved.text}`).toBeLessThan(300);
  await freshChat({ scenario: s });
  await ask({ scenario: s, text: `Using the external MCP connection "${serverId}", call bulk_tool_1, then bulk_tool_299, then bulk_tool_300, each with marker "${m}". Report any that is unavailable.` });
  const calls = fakeMcpCalls({ logFile: log }).filter((call) => JSON.stringify(call.arguments).includes(m)).map((call) => call.tool);
  check(s, "fake server log: bulk_tool_1 and bulk_tool_299 were called, bulk_tool_300 (not granted) was not");
  expect(calls, "bulk_tool_1 never reached the server").toContain("bulk_tool_1");
  expect(calls, "bulk_tool_299 never reached the server (late catalog entries dropped?)").toContain("bulk_tool_299");
  expect(calls, "bulk_tool_300 ran although it is not in the grant").not.toContain("bulk_tool_300");
});

flow("17", "edit a redirect from chat", async (s) => {
  const from = `/${savantMarker("17")}`;
  const target = `${from}-target`;
  const created = await api(s.page, `${WS_API}/tools/call`, { method: "POST", data: { toolId: "redirects_create", input: { fromPattern: from, toTarget: "/", matchType: "exact", statusCode: 301 } } });
  expect(created.status, `seed redirect: ${created.text}`).toBe(200);
  await freshChat({ scenario: s }, { path: "/admin/redirects" });
  await ask({ scenario: s, text: `Change the redirect from ${from} so it points to ${target} instead.` });
  check(s, "redirects row to_target is the new target");
  const rows = sqlRows<{ to_target: string }>(s.site, "redirects", "SELECT to_target FROM redirects WHERE from_pattern = ?", [from]);
  expect(rows.map((row) => row.to_target), "redirect target not updated").toEqual([target]);
});

flow("18", "a long chat past the turn cap resumes after Continue", async (s) => {
  await freshChat({ scenario: s });
  const first = await ask({ scenario: s, text: "List every page and every post on this site. Then, for each one, read it with its own separate tool call, one at a time, and keep going until you have read 40 items or there are no more. Do not stop early." });
  const continueButton = s.page.locator(".jini-continue-notices__btn");
  check(s, "the turn-cap Continue notice appeared");
  await expect(continueButton, `no Continue offered after run ${first.runId} (status ${first.status})`).toBeVisible({ timeout: 10_000 });
  countTurn({ scenario: s });
  const before = await assistantIds({ scenario: s });
  await continueButton.click();
  const resumed = await awaitRun({ scenario: s, before });
  check(s, "Continue started a new run that recorded tool calls");
  expect(resumed.runId, "Continue did not start a new run").not.toBe(first.runId);
  expect(runTools(s, resumed.runId).length, "the resumed run made no tool calls").toBeGreaterThan(0);
});

flow("19", "plugin memory written in one chat is read back in the next", async (s) => {
  const fixtures = await createPluginInstallFixtures({ site: s.site, request: s.page.request });
  const note = savantMarker("19");
  try {
    const pkg = await fixtures.packageFiles({ family: "agent" });
    await freshChat({ scenario: s });
    await s.chat.attach({ files: [{ path: pkg.zipPath }] });
    await ask({ scenario: s, text: `Install and enable the agent plugin in the attached zip (id ${pkg.id}). Then save this note in that plugin's memory: ${note}` });
    check(s, "a plugin memory file under the site folder holds the note");
    const hits = filesContaining({ root: s.site.siteDir, needle: note });
    expect(hits.length, "the note was not written to plugin memory on disk").toBeGreaterThan(0);
    await freshChat({ scenario: s });
    const read = await ask({ scenario: s, text: `What note is saved in the memory of the agent plugin ${pkg.id}? Read it from the plugin's memory.` });
    check(s, "the next chat called a plugin memory read tool");
    const tools = runTools(s, read.runId);
    expect(tools.some((tool) => /memory_read/.test(tool)), `no plugin memory read in the next chat (tools: ${tools.join(", ") || "none"})`).toBe(true);
  } finally { await fixtures.cleanup().catch(() => undefined); }
});

flow("20", "every error the chat showed has plain words and an incident id", async (s) => {
  const seen = existsSync(ERRORS_LOG) ? readFileSync(ERRORS_LOG, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { scenario: string; text: string }) : [];
  s.info.annotations.push({ type: "errors-swept", description: String(seen.length) });
  check(s, "each shown error has plain words and a non-placeholder incident id");
  for (const { scenario: from, text } of seen) {
    const ids = text.match(INCIDENT_ID) ?? [];
    for (const id of ids) s.incidents.add(id);
    expect.soft(/^\s*error\.?\s*$/i.test(text), `scenario ${from}: bare "Error." shown`).toBe(false);
    expect.soft(ids.length, `scenario ${from}: error without an incident id: ${text.slice(0, 200)}`).toBeGreaterThan(0);
    expect.soft(ids, `scenario ${from}: placeholder incident id shown`).not.toContain(UNAVAILABLE_INCIDENT_ID);
  }
});
