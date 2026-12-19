/**
 * @file Shared driving and evidence helpers for the Savant AI-flow sweep (manual CI only).
 *
 * Every scenario passes or fails on SAVED STATE (DB rows, settings, files, tool-call records), never
 * on the model's reply text. The helpers here drive the real admin chat like a user (send, click
 * Allow on confirm cards), enforce the per-scenario turn cap, and dump evidence for the CI artifacts.
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { createAdminChatDriver, type AdminChatDriver } from "../support/admin-chat-driver.js";
import type { IsolatedJourneySite } from "../support/isolated-journey-site.js";

export const WS_API = "/api/admin/v1/workspaces/workspace-local";
export const TURN_CAP = 25;
export const INCIDENT_ID = /ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}/g;
export const UNAVAILABLE_INCIDENT_ID = "ERR-0000-0000-0000-0000";
const TERMINAL = new Set(["succeeded", "failed", "canceled", "cancelled", "error"]);
const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
export const SAVANT_RESULTS_DIR = path.join(REPO_ROOT, "development/test-results/savant");
export const ERRORS_LOG = path.join(SAVANT_RESULTS_DIR, "errors-seen.jsonl");
export const FAKE_MCP_SERVER = path.join(import.meta.dirname, "fake-mcp-server.mjs");

export interface RunResult { readonly status: string; readonly messageId: string; readonly runId: string | null; readonly cardsSeen: readonly string[] }
export interface CardPolicy { (label: string): "approve" | "leave" }
export interface Scenario {
  readonly id: string;
  readonly page: Page;
  readonly chat: AdminChatDriver;
  readonly site: IsolatedJourneySite;
  readonly info: TestInfo;
  turns: number;
  readonly runIds: Set<string>;
  readonly conversationIds: Set<string>;
  readonly incidents: Set<string>;
  readonly cardsSeen: string[];
}

export function journeySite(info: TestInfo): IsolatedJourneySite {
  const site = (info.project.metadata.isolatedJourneySite ?? info.config.metadata.isolatedJourneySite) as IsolatedJourneySite | undefined;
  if (!site) throw new Error("Savant flows need the isolated site created by playwright.savant.config.ts");
  return site;
}

export function scenario({ id, page, info }: { id: string; page: Page; info: TestInfo }): Scenario {
  const chat = createAdminChatDriver({ page }, { adminPath: "/admin/", actionTimeoutMs: 30_000, answerTimeoutMs: 10 * 60_000 });
  return { id, page, chat, site: journeySite(info), info, turns: 0, runIds: new Set(), conversationIds: new Set(), incidents: new Set(), cardsSeen: [] };
}

/** Marker text that is unique per scenario run, so saved-state checks can find exactly our rows. */
export function marker(id: string): string { return `savant-${id}-${Date.now().toString(36)}`; }

/** In-page fetch on the admin origin, reusing the logged-in browser session. */
export async function api<T = unknown>(page: Page, url: string, { method = "GET", data, status }: { method?: string; data?: unknown; status?: number } = {}): Promise<{ status: number; body: T; text: string }> {
  const response = await page.evaluate(async ({ url, method, data }) => {
    const res = await fetch(url, { method, credentials: "same-origin",
      ...(data === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }) });
    return { status: res.status, text: await res.text() };
  }, { url, method, data });
  if (status !== undefined) expect(response.status, `${method} ${url}: ${response.text.slice(0, 500)}`).toBe(status);
  let body: unknown = undefined;
  try { body = response.text ? JSON.parse(response.text) : undefined; } catch { body = response.text; }
  return { status: response.status, body: body as T, text: response.text };
}

export async function putSetting(page: Page, { namespace, key, valueJson, scope = "workspace" }: { namespace: string; key: string; valueJson: unknown; scope?: "workspace" | "user" }): Promise<number> {
  return (await api(page, `${WS_API}/settings/value`, { method: "PUT", data: { namespace, key, scope, valueJson } })).status;
}

export async function readSettingRaw(page: Page, { namespace, key }: { namespace: string; key: string }): Promise<unknown> {
  return (await api(page, `${WS_API}/settings/raw?namespace=${encodeURIComponent(namespace)}&key=${encodeURIComponent(key)}`)).body;
}

function sqliteFiles(root: string, depth = 3): string[] {
  if (!existsSync(root) || depth < 0) return [];
  const out: string[] = [];
  for (const name of readdirSync(root)) {
    const full = path.join(root, name);
    let stat;
    try { stat = statSync(full); } catch { continue; }
    if (stat.isDirectory()) { if (name !== "node_modules") out.push(...sqliteFiles(full, depth - 1)); }
    else if (/\.(db|sqlite)$/.test(name)) out.push(full);
  }
  return out;
}

/** Rows from the first site database that has `table` (content.db, chat.db or a daemon db). */
export function sqlRows<T = Record<string, unknown>>(site: IsolatedJourneySite, table: string, sql: string, params: readonly unknown[] = []): T[] {
  for (const file of sqliteFiles(site.siteDir)) {
    // Default (read-write) open: a readonly handle cannot see a WAL the server has not checkpointed.
    const db = new Database(file, { fileMustExist: true });
    try {
      const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
      if (has) return db.prepare(sql).all(...params) as T[];
    } finally { db.close(); }
  }
  throw new Error(`No site database has table ${table}`);
}

/** Tool-call records for the given runs (agent_tool_attempts is the server's audit trail). */
export function toolAttempts(site: IsolatedJourneySite, runIds: Iterable<string>): Array<{ run_id: string; tool_id: string; phase: string }> {
  const ids = [...runIds];
  if (!ids.length) return [];
  return sqlRows(site, "agent_tool_attempts",
    `SELECT * FROM agent_tool_attempts WHERE run_id IN (${ids.map(() => "?").join(",")})`, ids);
}

/** Files under `root` whose text contains `needle` (databases and binaries skipped). */
export function filesContaining(root: string, needle: string, depth = 6): string[] {
  if (!existsSync(root) || depth < 0) return [];
  const hits: string[] = [];
  for (const name of readdirSync(root)) {
    const full = path.join(root, name);
    let stat;
    try { stat = statSync(full); } catch { continue; }
    if (stat.isDirectory()) { if (name !== "node_modules" && name !== ".git") hits.push(...filesContaining(full, needle, depth - 1)); }
    else if (stat.size < 2_000_000 && !/\.(db|db-wal|db-shm|sqlite|png|jpe?g|webp|gif|zip)$/.test(name)
      && readFileSync(full, "utf8").includes(needle)) hits.push(full);
  }
  return hits;
}

export function fakeMcpCalls(logFile: string): Array<{ tool: string; arguments: Record<string, unknown> }> {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** Registers a stdio fake MCP connection through the real admin route. */
export async function saveFakeMcpServer(page: Page, { serverId, logFile, tools = 0, longDescriptions = false, enabled = true, allowedToolNames }: {
  serverId: string; logFile: string; tools?: number; longDescriptions?: boolean; enabled?: boolean; allowedToolNames?: readonly string[];
}): Promise<{ status: number; text: string }> {
  const args = [`"${FAKE_MCP_SERVER}"`, "--log", `"${logFile}"`, ...(tools ? ["--tools", String(tools)] : []), ...(longDescriptions ? ["--describe-long"] : [])].join(" ");
  const saved = await api(page, `${WS_API}/mcp-servers/${serverId}`, { method: "PUT", data: {
    label: `Savant fake ${serverId}`, transport: "stdio", enabled, command: process.execPath, args,
    ...(allowedToolNames ? { allowedToolNames: allowedToolNames.join(",") } : {}),
  } });
  return { status: saved.status, text: saved.text };
}

async function newAssistantIds(page: Page, before: ReadonlySet<string>): Promise<string[]> {
  const ids = await page.locator('[data-message-id][data-agent-label="A reply from the assistant"]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-message-id") ?? ""));
  return ids.filter((id) => id && !before.has(id));
}

async function clickApproval(button: ReturnType<Page["locator"]>, label: string): Promise<void> {
  try {
    await button.click({ timeout: 10_000 });
  } catch (cause) {
    throw new Error(`Could not click approval "${label}"`, { cause });
  }
}

/**
 * Handles every visible confirm card once, as a user would. `policy` decides per card label
 * (`ui://tovu/<tool>/...`); the default approves. Also clicks a plain "Allow for <agent>" consent button.
 */
async function handleCards(s: Scenario, handled: Set<string>, policy: CardPolicy): Promise<void> {
  const hosts = s.page.locator("[data-mcpui-host]");
  const count = await hosts.count();
  for (let i = 0; i < count; i += 1) {
    const host = hosts.nth(i);
    const label = (await host.getAttribute("aria-label").catch(() => null)) ?? `card-${i}`;
    if (handled.has(label) || await host.locator("iframe").count() === 0) continue;
    s.cardsSeen.push(label);
    if (policy(label) === "approve") {
      const confirm = host.frameLocator("iframe").locator('[data-mcpui-action="confirm"]');
      await clickApproval(confirm, label);
    }
    handled.add(label);
  }
  const consent = s.page.getByRole("button", { name: /^Allow for /i });
  if (await consent.count() && !handled.has("consent") && policy("consent") === "approve") {
    s.cardsSeen.push("consent");
    await clickApproval(consent.first(), "consent");
    handled.add("consent");
  }
}

/** Ids of the assistant replies rendered now; pass to {@link awaitRun} as the "before" set. */
export async function assistantIds(s: Scenario): Promise<Set<string>> {
  return new Set(await s.page.locator('[data-message-id][data-agent-label="A reply from the assistant"]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-message-id") ?? "")));
}

/** Counts one agent turn against the scenario cap. */
export function countTurn(s: Scenario): void {
  s.turns += 1;
  if (s.turns > TURN_CAP) throw new Error(`turn cap hit: scenario ${s.id} needed more than ${TURN_CAP} agent turns`);
}

/** Waits for the newest assistant reply after `before` to reach a terminal run status, handling cards. */
export async function awaitRun(s: Scenario, before: ReadonlySet<string>, { policy = () => "approve", timeoutMs = 10 * 60_000 }: { policy?: CardPolicy; timeoutMs?: number } = {}): Promise<RunResult> {
  const handled = new Set<string>();
  const deadline = Date.now() + timeoutMs;
  let messageId = "";
  let status = "";
  while (Date.now() < deadline) {
    await handleCards(s, handled, policy);
    const fresh = await newAssistantIds(s.page, before);
    messageId = fresh.at(-1) ?? "";
    status = messageId ? (await s.page.locator(`[data-message-id="${messageId}"]`).getAttribute("data-run-status").catch(() => null)) ?? "" : "";
    if (status && TERMINAL.has(status)) break;
    await s.page.waitForTimeout(1_000);
  }
  if (!TERMINAL.has(status)) throw new Error(`run did not finish within ${Math.round(timeoutMs / 1000)} s (scenario ${s.id}, last status '${status || "none"}')`);
  const runId = await s.page.evaluate((id) => {
    const rows = (window as unknown as { __tovuAssistantMessages?: Array<{ id?: string; runId?: string }> }).__tovuAssistantMessages ?? [];
    return rows.find((row) => row.id === id)?.runId ?? null;
  }, messageId);
  if (runId) s.runIds.add(runId);
  const conversation = await s.chat.currentConversationId();
  if (conversation) s.conversationIds.add(conversation);
  if (runId) {
    // native_tool_gap rows are not extra calls: under OpenCode, Jini records each of its own `jini_*` calls there too.
    const steps = toolAttempts(s.site, [runId]).filter((row) => row.phase === "requested" && row.tool_id !== "native_tool_gap").length;
    if (steps > TURN_CAP) throw new Error(`turn cap hit: run ${runId} made ${steps} tool calls (cap ${TURN_CAP})`);
  }
  await recordErrorsShown(s);
  return { status, messageId, runId, cardsSeen: [...handled] };
}

/** Sends one chat turn and waits for its run to finish, approving cards per `policy`. */
export async function ask(s: Scenario, text: string, options: { policy?: CardPolicy; timeoutMs?: number } = {}): Promise<RunResult> {
  countTurn(s);
  const before = await assistantIds(s);
  await s.chat.send({ text });
  return awaitRun(s, before, options);
}

/** Sends one chat turn and returns once a confirm card is showing (the run stays pending). */
export async function askUntilCard(s: Scenario, text: string, { timeoutMs = 5 * 60_000 }: { timeoutMs?: number } = {}): Promise<string> {
  countTurn(s);
  await s.chat.send({ text });
  const handled = new Set<string>();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // Approve only the one-time tool-access consent; leave every action card pending.
    await handleCards(s, handled, (label) => label === "consent" ? "approve" : "leave");
    const pending = [...handled].find((label) => label !== "consent");
    if (pending) return pending;
    await s.page.waitForTimeout(1_000);
  }
  throw new Error(`no confirm card appeared within ${Math.round(timeoutMs / 1000)} s (scenario ${s.id})`);
}

/** Starts a fresh conversation in the open dock. */
export async function freshChat(s: Scenario, { adminPath = "/admin/" }: { adminPath?: string } = {}): Promise<void> {
  if (!new URL(s.page.url()).pathname.startsWith(adminPath)) await s.page.goto(adminPath);
  await s.chat.open();
  await s.chat.newConversation();
}

/** Appends every error the chat showed to the shared log scenario 20 sweeps. */
export async function recordErrorsShown(s: Scenario): Promise<void> {
  const texts = await s.page.locator('.jini-message-error, [role="alert"], .chat-fork-notice')
    .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()).filter(Boolean));
  const body = await s.page.locator("body").innerText().catch(() => "");
  for (const id of body.match(INCIDENT_ID) ?? []) s.incidents.add(id);
  if (!texts.length) return;
  mkdirSync(SAVANT_RESULTS_DIR, { recursive: true });
  for (const text of new Set(texts)) {
    for (const id of text.match(INCIDENT_ID) ?? []) s.incidents.add(id);
    appendFileSync(ERRORS_LOG, `${JSON.stringify({ scenario: s.id, text })}\n`);
  }
}

/** Run-event replay for one run, bounded so a live stream never hangs the dump. */
export async function runEvents(page: Page, runId: string): Promise<string> {
  return page.evaluate(async (id) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const res = await fetch(`/api/runs/${encodeURIComponent(id)}/events`, { credentials: "same-origin", signal: controller.signal });
      return (await res.text()).slice(0, 2_000_000);
    } catch (error) { return `events unavailable: ${String(error)}`; } finally { clearTimeout(timer); }
  }, runId).catch((error: unknown) => `events unavailable: ${String(error)}`);
}

/** Persisted messages and run events for the scenario; incident ids in them are recorded. */
export async function collectIncidents(s: Scenario): Promise<{ events: Record<string, string>; persisted: Record<string, unknown> }> {
  const events: Record<string, string> = {};
  for (const runId of s.runIds) events[runId] = await runEvents(s.page, runId);
  const persisted: Record<string, unknown> = {};
  for (const id of s.conversationIds) persisted[id] = (await api(s.page, `/api/assistant/chats/${encodeURIComponent(id)}/messages`).catch(() => ({ body: null }))).body;
  for (const text of [JSON.stringify(persisted), ...Object.values(events)]) for (const id of text.match(INCIDENT_ID) ?? []) s.incidents.add(id);
  return { events, persisted };
}

/** Writes transcript + run + tool-call evidence and a screenshot; adds summary annotations. */
export async function dumpEvidence(s: Scenario): Promise<void> {
  const dir = path.join(SAVANT_RESULTS_DIR, "transcripts");
  mkdirSync(dir, { recursive: true });
  const transcript = await s.page.evaluate(() => (window as unknown as { __tovuAssistantMessages?: unknown }).__tovuAssistantMessages ?? null).catch(() => null);
  let attempts: unknown = [];
  try { attempts = toolAttempts(s.site, s.runIds); } catch (error) { attempts = `unavailable: ${String(error)}`; }
  const { events, persisted } = await collectIncidents(s);
  const file = path.join(dir, `${s.id}.json`);
  writeFileSync(file, JSON.stringify({ scenario: s.id, turns: s.turns, runIds: [...s.runIds], conversationIds: [...s.conversationIds],
    cardsSeen: s.cardsSeen, incidents: [...s.incidents], transcript, persisted, toolAttempts: attempts, runEvents: events }, null, 2));
  await s.info.attach(`${s.id}-transcript.json`, { path: file, contentType: "application/json" });
  const shot = await s.page.screenshot({ fullPage: true }).catch(() => null);
  if (shot) await s.info.attach(`${s.id}-final.png`, { body: shot, contentType: "image/png" });
  s.info.annotations.push({ type: "incidents", description: [...s.incidents].join(" ") || "none" });
  copyOpenCodeLogs(s);
}

/**
 * OpenCode reports its own crashes to the chat only as "Unexpected server error" plus an err_ ref; the cause is
 * in its log, under the isolated test HOME that the cleanup reporter deletes. Copy it into the evidence first.
 */
function copyOpenCodeLogs(s: Scenario): void {
  const logDir = path.join(s.site.runtimeDir, "home", ".local", "share", "opencode", "log");
  if (existsSync(logDir)) cpSync(logDir, path.join(SAVANT_RESULTS_DIR, "opencode-log"), { recursive: true, force: true });
}

/** Records which saved-state check a scenario is on, so the summary can name the failed one. */
export function check(s: Scenario, description: string): void {
  s.info.annotations.push({ type: "saved-state", description });
}

/** Frontend-tab tools: the ones that need an open admin tab (see apps/website/src/assistant/frontend-control-capabilities.ts). */
export function isFrontendTabTool(toolId: string): boolean {
  return /^(page|admin|chat)\./.test(toolId) || ["get_page_context", "content_locate", "content_draft_state", "content_draft_resolve",
    "agent_plugin_memory_read", "site_transfer_context", "site_transfer_update", "export"].includes(toolId);
}
