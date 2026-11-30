// @unrun: T07 rounds 2–3, code-only dispatch. Requires an approved live-account cloud run.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { TestInfo } from "@playwright/test";
import { test, expect, type Page, type FrameLocator } from "../support/credential-journey-fixtures.js";
import { createAdminChatDriver, type AdminChatDriver } from "../support/admin-chat-driver.js";
import { assistantJourneyApi, configureLocalCliJourney, selectLiveJourneyAgent, type AssistantJourneyApi, LIVE_ANSWER_TIMEOUT_MS } from "../support/assistant-journey-state.js";
import { createCredentialLeakAudit, type CredentialLeakAudit } from "../support/credential-card-leak-audit.js";
import { parseSupabaseJourneyCredential, readSupabaseSqlWitness, supabaseJourneyTarget, SUPABASE_WITNESS_SQL } from "../support/supabase-journey.js";
import { waitForAgentDaemon } from "../support/bug-pin-daemon.js";

const SERVERS = "/api/admin/v1/workspaces/workspace-local/mcp-servers";
const CHAT = "/api/assistant/chats";
const agentId = selectLiveJourneyAgent({ selection: process.env.TOVU_E2E_ASSISTANT_AGENT });
interface Server { serverId: string; authMode: string; enabled: boolean; version: number; url: string; hasAccessToken: boolean; allowedToolNames: string[]; writeAllowedToolNames: string[] }
interface Probe { probedAt: string; tools: Array<{ remoteName: string; admitted: boolean }> }
type JsonApi = <T>(required: { url: string; method?: string; data?: unknown; status?: number }, optional?: {}) => Promise<T>;

/** Keep vendor failures and unexpected response bodies out of Playwright assertion diagnostics. */
function auditedApi({ api, audit }: { api: AssistantJourneyApi; audit: CredentialLeakAudit }, { checkClean = true }: { checkClean?: boolean } = {}): JsonApi {
  return async <T>({ url, method, data, status = 200 }: { url: string; method?: string; data?: unknown; status?: number }, _options = {}): Promise<T> => {
    const response = await api({ url, method, data });
    audit.scan({ source: "Supabase journey admin API", bytes: response.body });
    if (checkClean) await audit.assertClean();
    expect(response.status, "the authenticated admin operation completed").toBe(status);
    try { return (response.body ? JSON.parse(response.body) : undefined) as T; }
    catch { throw new Error("Supabase journey admin operation returned invalid JSON; inspect the redacted response capture."); }
  };
}

async function openConnectionCard({ page, chat, serverId, url }: {
  page: Page; chat: AdminChatDriver; serverId: string; url: string;
}, _optional = {}): Promise<FrameLocator> {
  const [started] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/runs" && response.request().method() === "POST"),
    chat.send({ text: `Call external_mcp_save once with id=${JSON.stringify(serverId)}, transport="streamable_http", authMode="static_env", url=${JSON.stringify(url)}, allowedToolNames="", writeAllowedToolNames="". The human will enter the token in the card. Wait for their choice; do not retry after Cancel, probe, connect via OAuth, or perform any other operation. Reply briefly.` }),
  ]);
  expect(started.status()).toBe(201);
  expect(started.request().postDataJSON().agentId).toBe(agentId);
  const card = chat.ui.assistantMessages.last().frameLocator('iframe[title^="ui://tovu/secret-card/external_mcp_save/"]');
  await expect(card.getByRole("heading", { name: `Add "${serverId}"`, exact: true })).toBeVisible({ timeout: LIVE_ANSWER_TIMEOUT_MS });
  await expect(card.getByLabel("URL", { exact: true })).toHaveValue(url);
  await expect(card.getByLabel("Access token", { exact: true })).toHaveAttribute("type", "password");
  return card;
}

async function answerCard({ page, card, accessToken, cancel }: {
  page: Page; card: FrameLocator; accessToken: string; cancel: boolean;
}, _optional = {}) {
  // Native paste avoids putting the secret into a locator.fill call's failure diagnostics.
  await page.evaluate(value => navigator.clipboard.writeText(value), accessToken);
  try {
    const token = card.getByLabel("Access token", { exact: true });
    await token.focus();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+V" : "Control+V");
    expect(await token.inputValue() === accessToken, "the complete token reached the masked card field").toBe(true);
    const delivery = page.waitForResponse(response => new URL(response.url()).pathname === "/api/admin/v1/mcp-ui/tool-calls"
      && response.request().method() === "POST" && response.request().postDataJSON().toolName === "external_mcp_save");
    await card.getByRole("button", { name: cancel ? "Cancel" : "Add server", exact: true }).click();
    expect((await delivery).status(), "the genuine card answer reaches its live exchange").toBe(202);
  } finally { await page.evaluate(() => navigator.clipboard.writeText("")); }
}

async function saveAndCancel({ page, chat, json, serverId, url, accessToken }: {
  page: Page; chat: AdminChatDriver; json: JsonApi; serverId: string; url: string; accessToken: string;
}, _optional = {}) {
  const cancelledId = `${serverId}-cancel`;
  const cancelled = await openConnectionCard({ page, chat, serverId: cancelledId, url });
  await answerCard({ page, card: cancelled, accessToken, cancel: true });
  await chat.waitForAnswer({ outcome: "succeeded" });
  expect((await json<{ servers: Server[] }>({ url: SERVERS })).servers.some(row => row.serverId === cancelledId), "Cancel creates no connection").toBe(false);
  const card = await openConnectionCard({ page, chat, serverId, url });
  await answerCard({ page, card, accessToken, cancel: false });
  await chat.waitForAnswer({ outcome: "succeeded" });
  const saved = (await json<{ servers: Server[] }>({ url: SERVERS })).servers.find(row => row.serverId === serverId);
  expect(saved?.authMode).toBe("static_env");
  expect(saved?.enabled).toBe(true);
  expect(saved?.hasAccessToken).toBe(true);
  // Persistence is a distinct oracle: a configured row alone says nothing about live reachability.
  expect(saved?.allowedToolNames).toEqual([]);
  expect(saved?.writeAllowedToolNames).toEqual([]);
  expect(saved?.url).toBe(url);
  return saved!;
}

async function admitSql({ json, saved }: { json: JsonApi; saved: Server }, _optional = {}) {
  const probe = await json<Probe>({ url: `${SERVERS}/${saved.serverId}/probe`, method: "POST" });
  expect(Number.isFinite(Date.parse(probe.probedAt)), "live probe has its own timestamp").toBe(true);
  expect(probe.tools.some(tool => tool.remoteName === "execute_sql"), "Supabase actually advertised SQL").toBe(true);
  expect(probe.tools.some(tool => tool.admitted), "saving a credential grants no tools").toBe(false);
  // R5 freezes admission for an open connection. Use the real admin Off/On path to close it
  // before changing grants; a best-effort roster notification alone cannot prove readmission.
  const current = (await json<{ servers: Server[] }>({ url: SERVERS })).servers.find(row => row.serverId === saved.serverId)!;
  const access = { transport: "streamable_http", url: saved.url, authMode: "static_env", allowedToolNames: "execute_sql", writeAllowedToolNames: "" };
  const off = await json<{ server: Server }>({ url: `${SERVERS}/${saved.serverId}`, method: "PUT",
    data: { ...access, expectedVersion: current.version, enabled: false } });
  await json({ url: `${SERVERS}/${saved.serverId}`, method: "PUT", data: { ...access, expectedVersion: off.server.version, enabled: true } });
  await expect.poll(async () => {
    const report = await json<{ connections: Array<{ connectionId: string; report: { admitted: Array<{ remoteName: string }> } }> }>({ url: `${SERVERS}/admissions` });
    return report.connections.find(row => row.connectionId === saved.serverId)?.report.admitted.map(tool => tool.remoteName);
  }, { timeout: 60_000, message: "SQL must be admitted by the real running federation" }).toEqual(["execute_sql"]);
}

async function checkSql({ chat, serverId, witness }: {
  chat: AdminChatDriver; serverId: string; witness: Awaited<ReturnType<typeof readSupabaseSqlWitness>>;
}, _optional = {}) {
  await chat.send({ text: `You may discover and describe the admitted mcp__${serverId}__execute_sql tool, then call it exactly once to run this SELECT against its already scoped project: ${SUPABASE_WITNESS_SQL}. Do not use Bash, HTTP, files, another connection, or any other SQL. Return the resulting database_name, database_oid and database_started_at as JSON. If the tool fails, report the failure; do not guess.` });
  const answer = await chat.waitForAnswer({ outcome: "succeeded" });
  // This value came directly from Supabase, never from the prompt or Tovu's connection listing.
  expect(answer.content).toContain(witness.database_name);
  expect(answer.content).toContain(witness.database_oid);
  expect(answer.content).toContain(witness.database_started_at);
  await expect(chat.ui.assistantMessages.last().locator(".op-title").filter({ hasText: /execute.*sql/i }), "the actual SQL tool appears in this turn").toHaveCount(1);
  await expect(chat.ui.messageErrors).toHaveCount(0);
}

async function removeRows({ page, json, serverId, conversationId }: {
  page: Page; json: JsonApi; serverId: string; conversationId?: string;
}, _optional = {}) {
  // Delete the conversation first: its real route cancels an in-flight run before row removal.
  await page.goto(CHAT);
  try {
    if (conversationId) await json({ url: `${CHAT}/${encodeURIComponent(conversationId)}`, method: "DELETE", status: 204 });
  } finally {
    const rows = (await json<{ servers: Server[] }>({ url: SERVERS })).servers;
    for (const row of rows.filter(value => value.serverId === serverId || value.serverId === `${serverId}-cancel`)) {
      await json({ url: `${SERVERS}/${row.serverId}`, method: "DELETE" });
    }
    expect((await json<{ servers: Server[] }>({ url: SERVERS })).servers.filter(row => row.serverId === serverId || row.serverId === `${serverId}-cancel`).length).toBe(0);
  }
}

async function readCredentialFixture({ testInfo }: { testInfo: TestInfo }, _optional = {}) {
  for (const capture of ["trace", "screenshot", "video"] as const) {
    expect(testInfo.project.use[capture], "credential input requires the real-service project's disabled captures").toBe("off");
  }
  const credentialFile = process.env.TOVU_E2E_SUPABASE_CREDENTIAL_FILE;
  if (!credentialFile) throw new Error("Set TOVU_E2E_SUPABASE_CREDENTIAL_FILE to a runner-owned JSON file outside the checkout and test output.");
  let json: string;
  try { json = await readFile(credentialFile, "utf8"); }
  catch { throw new Error("Supabase journey could not read its credential fixture; check the runner-owned file's location and permissions."); }
  return parseSupabaseJourneyCredential({ json });
}

test.describe("Supabase credential card and real SQL", { tag: ["@real-service", "@isolated-site", "@unrun"] }, () => {
  test.describe.configure({ timeout: 16 * 60_000 });
  test(`${agentId}: cancel and save a masked credential, verify live, then read SQL independently`, async ({ page, journeySite: site, credentialAuditFinalizers }, testInfo) => {
    const credential = await readCredentialFixture({ testInfo });
    const witness = await readSupabaseSqlWitness({ credential });
    const serverId = `t07-sql-${randomBytes(6).toString("hex")}`;
    const audit = await createCredentialLeakAudit({ page, testInfo, canaries: [credential.accessToken] }, { agentId });
    credentialAuditFinalizers.push(() => audit.finishAfterSiteCleanup({ siteDir: site.siteDir }));
    const contentDb = path.join(site.siteDir, "content.db"), chatDb = path.join(site.siteDir, "chat.db");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: site.adminURL });
    await page.goto("/admin/");
    const api = assistantJourneyApi({ page }), json = auditedApi({ api, audit });
    const restore = await configureLocalCliJourney({ api, agentId });
    const chat = createAdminChatDriver({ page }, { answerTimeoutMs: LIVE_ANSWER_TIMEOUT_MS });
    const startedAgents: unknown[] = [];
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/runs") startedAgents.push(request.postDataJSON().agentId);
    });
    let conversationId: string | undefined;
    try {
      await waitForAgentDaemon();
      await chat.open({ navigate: true });
      conversationId = await chat.newConversation();
      const saved = await saveAndCancel({ page, chat, json, serverId, accessToken: credential.accessToken, url: supabaseJourneyTarget({ credential }) });
      await admitSql({ json, saved });
      await checkSql({ chat, serverId, witness });
      expect(startedAgents, "both credential turns and the SQL turn select the requested real CLI").toEqual([agentId, agentId, agentId]);
      expect(await readSupabaseSqlWitness({ credential }), "independent downstream read-back after the CLI's SELECT").toEqual(witness);
      await audit.browserSnapshot();
    } finally {
      try {
        await audit.scanDatabase({ file: contentDb });
        await audit.scanDatabase({ file: chatDb });
        await audit.scanTree({ dir: site.runtimeDir });
        await audit.assertClean();
      } finally {
        // A detected leak must still allow cleanup. Capture cleanup bodies without rethrowing
        // the sticky leak assertion; the final audit continues to fail the run for that leak.
        try { await removeRows({ page, json: auditedApi({ api, audit }, { checkClean: false }), serverId, conversationId }); }
        finally { try { await restore(); } finally { await audit.detach(); } }
      }
    }
  });
});
