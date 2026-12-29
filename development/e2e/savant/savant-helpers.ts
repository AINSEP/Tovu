/**
 * @file Shared driving and evidence helpers for the Savant AI-flow sweep (manual CI only).
 *
 * Every scenario passes or fails on SAVED STATE (DB rows, settings, files, tool-call records), never
 * on the model's reply text. `@jini-ai/agent-runtime/eval` owns the turn loop, turn cap and evidence
 * dump; this file is Tovu's host side of it: the admin chat selectors, routes, site databases and
 * where the evidence is written for the CI artifacts.
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  dumpEvidence as dumpEvalEvidence, recordErrorsShown, scenario as evalScenario,
  type EvalChatDriver, type EvalEvidenceReaders, type EvalEvidenceSink, type EvalScenario,
} from "@jini-ai/agent-runtime/eval";
import Database from "better-sqlite3";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { createAdminChatDriver, type AdminChatDriver } from "../support/admin-chat-driver.js";
import type { IsolatedJourneySite } from "../support/isolated-journey-site.js";

export const WS_API = "/api/admin/v1/workspaces/workspace-local";
export const INCIDENT_ID = /ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}/g;
export const UNAVAILABLE_INCIDENT_ID = "ERR-0000-0000-0000-0000";
const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
export const SAVANT_RESULTS_DIR = path.join(REPO_ROOT, "development/test-results/savant");
export const ERRORS_LOG = path.join(SAVANT_RESULTS_DIR, "errors-seen.jsonl");
export const FAKE_MCP_SERVER = fileURLToPath(import.meta.resolve("@jini-ai/agent-runtime/eval/fake-mcp-cli"));
const ASSISTANT_REPLIES = '[data-message-id][data-agent-label="A reply from the assistant"]';

/** Jini's eval chat port, plus the rest of Tovu's admin driver (attach, ui, ...) that flows use directly. */
export type SavantChat = Omit<AdminChatDriver, "send" | "open" | "newConversation"> & EvalChatDriver;
export interface Scenario extends EvalScenario {
  readonly page: Page;
  readonly chat: SavantChat;
  readonly site: IsolatedJourneySite;
  readonly info: TestInfo;
}

export function journeySite(info: TestInfo): IsolatedJourneySite {
  const site = (info.project.metadata.isolatedJourneySite ?? info.config.metadata.isolatedJourneySite) as IsolatedJourneySite | undefined;
  if (!site) throw new Error("Savant flows need the isolated site created by playwright.savant.config.ts");
  return site;
}

export function incidentIds(text: string): readonly string[] {
  return text.match(INCIDENT_ID) ?? [];
}

function savantChat(page: Page): SavantChat {
  const driver = createAdminChatDriver({ page }, { adminPath: "/admin/", actionTimeoutMs: 30_000, answerTimeoutMs: 10 * 60_000 });
  const message = (messageId: string) => page.locator(`[data-message-id="${messageId}"]`);
  return {
    ...driver,
    send: (text) => driver.send({ text }),
    open: async (adminPath = "/admin/") => {
      if (!new URL(page.url()).pathname.startsWith(adminPath)) await page.goto(adminPath);
      await driver.open();
    },
    newConversation: async () => { await driver.newConversation(); },
    assistantIds: () => page.locator(ASSISTANT_REPLIES).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-message-id") ?? "")),
    status: (messageId) => message(messageId).getAttribute("data-run-status"),
    runId: (messageId) => page.evaluate((id) => {
      const rows = (window as unknown as { __tovuAssistantMessages?: Array<{ id?: string; runId?: string }> }).__tovuAssistantMessages ?? [];
      return rows.find((row) => row.id === id)?.runId ?? null;
    }, messageId),
    conversationId: () => driver.currentConversationId(),
    actionCards: () => actionCards(page),
    consent: () => consentCard(page),
  };
}

export function scenario({ id, page, info }: { id: string; page: Page; info: TestInfo }): Scenario {
  const site = journeySite(info);
  const chat = savantChat(page);
  const base = evalScenario(
    // native_tool_gap rows are not extra calls: under OpenCode, Jini records each of its own `jini_*` calls there too.
    // Jini's default filter skips them; it reads `toolId`, the column here is `tool_id`.
    { id, chat, toolAttempts: async (runIds) => toolAttempts(site, runIds).map((row) => ({ ...row, toolId: row.tool_id })) },
    { wait: (ms) => s.page.waitForTimeout(ms), recordErrors: () => recordErrorsShown({ scenario: s, readers: evidenceReaders(s), sink: evidenceSink(s), incidentIds }) },
  );
  const s: Scenario = Object.assign(base, { page, chat, site, info });
  return s;
}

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

/**
 * Every visible confirm card, labelled `ui://tovu/<tool>/...`. The eval loop handles each label once
 * and approves by default, as a user would.
 */
async function actionCards(page: Page): ReturnType<EvalChatDriver["actionCards"]> {
  const hosts = page.locator("[data-mcpui-host]");
  const count = await hosts.count();
  const cards: Array<{ label: string; approve: () => Promise<void> }> = [];
  for (let i = 0; i < count; i += 1) {
    const host = hosts.nth(i);
    const label = (await host.getAttribute("aria-label").catch(() => null)) ?? `card-${i}`;
    if (await host.locator("iframe").count() === 0) continue;
    cards.push({ label, approve: async () => {
      const confirm = host.frameLocator("iframe").locator('[data-mcpui-action="confirm"]');
      await expect(confirm).toBeEnabled({ timeout: 10_000 }).catch(() => undefined); // 1500 ms dwell
      await confirm.click({ timeout: 10_000 }).catch(() => undefined);
    } });
  }
  return cards;
}

/** The plain "Allow tools for <agent>" consent button, when it is showing. */
async function consentCard(page: Page): ReturnType<EvalChatDriver["consent"]> {
  const consent = page.getByRole("button", { name: /^Allow tools for /i });
  if (!(await consent.count())) return null;
  return { label: "consent", approve: () => consent.first().click({ timeout: 10_000 }) };
}

/** Reads evidence through whatever page the scenario holds now (a flow may swap it mid-run). */
export function evidenceReaders(s: Scenario): EvalEvidenceReaders {
  return {
    // The abort lives in the page as well: a signal cannot cross into `evaluate`, and a live stream must not hang the dump.
    events: (runId) => s.page.evaluate(async (id) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(id)}/events`, { credentials: "same-origin", signal: controller.signal });
        return await res.text();
      } finally { clearTimeout(timer); }
    }, runId),
    persisted: async (id) => (await api(s.page, `/api/assistant/chats/${encodeURIComponent(id)}/messages`)).body,
    transcript: () => s.page.evaluate(() => (window as unknown as { __tovuAssistantMessages?: unknown }).__tovuAssistantMessages ?? null),
    screenshot: () => s.page.screenshot({ fullPage: true }),
    errorTexts: () => s.page.locator('.jini-message-error, [role="alert"], .chat-fork-notice')
      .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()).filter(Boolean)),
    pageText: () => s.page.locator("body").innerText(),
  };
}

function evidenceSink(s: Scenario): EvalEvidenceSink {
  return {
    appendError: (record) => {
      mkdirSync(SAVANT_RESULTS_DIR, { recursive: true });
      appendFileSync(ERRORS_LOG, `${JSON.stringify(record)}\n`);
    },
    attach: async ({ name, contentType, body }) => {
      if (typeof body !== "string") return s.info.attach(name, { body: Buffer.from(body), contentType });
      // The transcript is also a file in the CI artifacts, not only a report attachment.
      const dir = path.join(SAVANT_RESULTS_DIR, "transcripts");
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${s.id}.json`);
      writeFileSync(file, body);
      await s.info.attach(name, { path: file, contentType });
    },
    annotate: (annotation) => { s.info.annotations.push(annotation); },
    copyHostLogs: () => copyOpenCodeLogs(s),
  };
}

/** Writes transcript + run + tool-call evidence and a screenshot; adds summary annotations. */
export async function dumpEvidence(s: Scenario): Promise<void> {
  await dumpEvalEvidence({ scenario: s, readers: evidenceReaders(s), sink: evidenceSink(s), incidentIds });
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
