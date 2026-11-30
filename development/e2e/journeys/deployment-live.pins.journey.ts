// Todo 11: original bug pins consolidated by area. Browser execution is pending.
import { GITHUB_REPO as EXPECTED_REPO } from "../support/bug-pin-fixtures.js";
import { GITHUB_OWNER as EXPECTED_OWNER } from "../support/bug-pin-fixtures.js";
import { test } from "../support/bug-pin-fixtures.js";
import { PUBLIC_URL as PIN_PUBLIC_URL } from "../support/bug-pin-fixtures.js";
import { JOURNEY_ADMIN_PASSWORD as PIN_PASSWORD } from "../support/bug-pin-fixtures.js";
import { execFileSync } from "node:child_process";
import { expect } from "../support/bug-pin-fixtures.js";
import { type Page } from "../support/bug-pin-fixtures.js";
import { DEFAULT_ADMIN_USERNAME } from "../support/bug-pin-auth.js";
import { DEFAULT_ADMIN_PASSWORD } from "../support/bug-pin-auth.js";
import { loginAsAdmin, pinSessionHeaders, pinSessionRequest } from "../support/bug-pin-auth.js";
import { waitForAgentDaemon } from "../support/bug-pin-daemon.js";
import { readPublishedMarker } from "../support/deployment-publish-witness.js";
import type { APIRequestContext } from "@playwright/test";

// Preserve the retired configs' effective Chromium viewport (Desktop Chrome or browser default).
// Nested test.use and explicit resizes still win.
test.use({ viewport: { width: 1280, height: 720 } });

// Migrated from live-publish-e2e.spec.ts; original pin intent and why comments follow.
// A real publisher owns remote resources and a real agent turn; keep its complete cold teardown.
{
  // trace/screenshot/video are off via the journeys config's "real-service" project: they are
  // worker-scoped, so a `test.use` inside this describe group cannot set them.
/**
 * @file The first fully automated, click-through proof that a real publish to GitHub Pages can
 * succeed through the Tovu assistant (dispatch: "Live publish end-to-end test", 2026-08-16).
 *
 * Everything before this file drove the flow by hand: `live-publish-driver.mjs` was a one-shot
 * fire-and-forget script; `live-publish-verify-launch.mjs`/`live-publish-verify-poll.mjs` were an
 * interactive multi-script session (see `ADS-memory/reports/verification/
 * 2026-08-16-live-publish-through-assistant.md`). That session got as far as a correctly-rendered
 * confirmation dialog showing `leonaburime-ucla/tovu-demo` and then stopped — the click was never
 * made, so no publish has ever actually completed through the assistant. This spec is that click,
 * saved as a real, rerunnable Playwright test rather than a one-off session.
 *
 * ## What is genuinely real here, and what is test setup standing in for a missing UI control
 *
 * Real: the browser, the login, the chat turn, the spawned `claude` CLI, the MCP-UI iframe, the click
 * on it, the GitHub push, the live URL fetch. Standing in for a UI control that does not exist yet:
 * `healGitHubAccountLabel` below calls `POST .../credentials/:id/verify` directly — the same
 * human-gated backend route a "Verify" button in `StaticSiteTab.tsx` would call, except that button
 * does not exist (tracked separately, `deployment-static-site-verify-gap.spec.ts`, NOT this file's job
 * to fix or duplicate). Calling the route directly through an authenticated `page.request` is the same
 * class of action the admin UI's own credential-save flow already makes automatically
 * (`verifyAfterSave` in `publish-credentials.ts`) — not a backdoor, just the one piece a human would
 * need a button for that this suite reaches directly instead.
 *
 * ## Why this seeds from a snapshot of the real `infra/content.db` (see the config's own header)
 *
 * The only working GitHub Pages token in this install lives in the live DB, with no env-var fallback.
 * `playwright.live-publish-e2e.config.ts` takes a `.backup`-consistent snapshot of it into an isolated
 * temp file before this suite's own dedicated server ever starts, so this test never opens the live
 * file the running dev server also has open.
 *
 * ## What this deliberately does NOT do
 *
 * Retry a failed publish. A real publish is not idempotent-safe to blindly retry (it pushes to a real
 * public repo), and `playwright.live-publish-e2e.config.ts` sets `retries: 0` for exactly that reason.
 * If this test fails, that is the finding — see the QA/E2E persona's own truthfulness mandate.
 */

const WORKSPACE_ID = "workspace-local";
const CREDENTIALS_PATH = `/api/admin/v1/workspaces/${WORKSPACE_ID}/system/publish/credentials`;
// Use an explicitly named disposable repository; never infer credentials from the owner DB.

/** The original bug's invented owner — verified NOT to appear anywhere in this run except as a
 *  substring of the correct `leonaburime-ucla`. Matches a bare `leonaburime` NOT immediately followed
 *  by `-ucla`, so it never false-positives on the correct account name. */
const WRONG_OWNER_PATTERN = /\bleonaburime\b(?!-ucla)/i;

interface CredentialSummary {
  id: string;
  providerId: string;
  isDefault: boolean;
  accountLabel: string | null;
}

/**
 * Heals the snapshot's `github-pages` credential's `account_label` column by calling the same
 * human-gated verify route a "Verify" button would (see this file's header). Asserts the token is
 * genuinely valid against the REAL GitHub API and returns the real, resolved account login — the
 * ground truth this test's "does the assistant resolve the correct account" assertions are checked
 * against.
 */
async function healGitHubAccountLabel(page: Page): Promise<string> {
  const headers = await pinSessionHeaders({ request: page.request });
  const credsRes = await page.request.get(CREDENTIALS_PATH, { headers });
  expect(credsRes.ok(), `listing publish credentials failed: ${credsRes.status()} ${await credsRes.text()}`).toBe(true);
  const { credentials } = (await credsRes.json()) as { credentials: CredentialSummary[] };
  const ghRow = credentials.find((c) => c.providerId === "github-pages" && c.isDefault);
  expect(ghRow, `expected a default github-pages credential in the snapshot DB; got: ${JSON.stringify(credentials)}`).toBeTruthy();

  const verifyRes = await page.request.post(`${CREDENTIALS_PATH}/${ghRow!.id}/verify`, { headers });
  expect(verifyRes.ok(), `verify route failed: ${verifyRes.status()} ${await verifyRes.text()}`).toBe(true);
  const { verification } = (await verifyRes.json()) as { verification?: { status: string; accountLabel?: string; message: string } };
  expect(
    verification?.status,
    `the real GitHub token must still verify as valid for this run to mean anything — got: ${JSON.stringify(verification)}`
  ).toBe("valid");
  expect(verification?.accountLabel, "verify succeeded but returned no accountLabel").toBeTruthy();
  return verification!.accountLabel!;
}

async function openAssistantDock(page: Page): Promise<void> {
  const dock = page.locator(".admin-chat-dock");
  if (await dock.evaluate((el) => !el.hasAttribute("hidden"))) return;
  await page.locator("button.chat-fab").click();
  await expect(dock).not.toHaveAttribute("hidden", "");
}

async function sendAssistantMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByPlaceholder(/ask the assistant to do something/i);
  await composer.waitFor({ state: "visible", timeout: 10_000 });
  await composer.fill(text);
  await composer.press("Enter");
}

/** Same debug transcript mirror `destructive-path.spec.ts` reads (`AssistantDock.tsx`'s
 *  `window.__tovuAssistantMessages`) — the actual persisted `ChatMessage[]`, not scraped DOM prose. */
async function readTranscript(page: Page): Promise<Array<{ role: string; content: string; runStatus?: string }>> {
  return page.evaluate(() => (window as unknown as { __tovuAssistantMessages?: Array<{ role: string; content: string; runStatus?: string }> }).__tovuAssistantMessages ?? []);
}

async function waitForTurnToFinish(page: Page, opts: { timeoutMs: number; pollMs?: number; afterMessageCount?: number }): Promise<void> {
  const terminal = new Set(["succeeded", "failed", "canceled"]);
  const deadline = Date.now() + opts.timeoutMs;
  while (Date.now() < deadline) {
    const transcript = await readTranscript(page);
    const last = transcript.at(-1);
    if (transcript.length > (opts.afterMessageCount ?? 0) && last && last.role === "assistant" && terminal.has(last.runStatus ?? "")) return;
    await page.waitForTimeout(opts.pollMs ?? 2_000);
  }
  throw new Error(`assistant turn did not reach a terminal status within ${opts.timeoutMs}ms`);
}

/** The publish confirmation/outcome surface is keyed by `ui://tovu/deployment-execute-static-publish/
 *  <exchangeId>` (`publish-agent-tools.ts`'s `publishConfirmationUri`) — the SAME uri for both the
 *  confirmation and, after a confirm click, the outcome that replaces it in place
 *  (`buildPublishOutcomeResource` deliberately reuses it). Matching on that prefix, not a generic
 *  `iframe` selector, fails loudly if some other surface renders first instead of silently reading the
 *  wrong dialog. */
function publishSurfaceFrame(page: Page) {
  // Repeat publishes retain the first outcome card; only the newest exchange can confirm a run.
  return page.frameLocator('iframe[title^="ui://tovu/deployment-execute-static-publish/"]').last();
}
async function assertPublishHistory(page: Page, { dbPath, historyBoundary, publishStartedAt, publishedUrl }: {
  dbPath: string | undefined; historyBoundary: number; publishStartedAt: number; publishedUrl: string | undefined;
}) {
  // --- Assertion 6: a publish_history row landed, triggered by the agent tool, with a real commit
  // sha — queried directly against this run's own isolated DB snapshot (no route exposes
  // triggeredBy/commitSha to the admin API; see this file's header). ---
  const raw = execFileSync("sqlite3", ["-json", dbPath!, `SELECT triggered_by, commit_sha, url, published_at FROM publish_history WHERE target='github-pages' AND rowid > ${historyBoundary} ORDER BY rowid DESC;`]).toString();
  const rows = JSON.parse(raw || "[]") as Array<{ triggered_by: string; commit_sha: string | null; url: string; published_at: string }>;
  expect(rows, "exactly this publish must add a history record").toHaveLength(1);
  const row = rows[0]!;
  expect(row.triggered_by, "publish_history row must be attributed to the agent tool, not the admin UI").toBe("agent_tool");
  expect(row.commit_sha, `publish_history row must carry a real commit sha; got: ${JSON.stringify(row)}`).toBeTruthy();
  expect(row.commit_sha).toMatch(/^[a-f0-9]{40}$/);
  expect(row.url).toBe(publishedUrl);
  expect(Date.parse(row.published_at)).toBeGreaterThanOrEqual(publishStartedAt);
  expect(Date.parse(row.published_at)).toBeLessThanOrEqual(Date.now());
  const headers = await pinSessionHeaders({ request: page.request });
  const statusResponse = await page.request.get(`/api/admin/v1/workspaces/${WORKSPACE_ID}/system/publish`, { headers });
  expect(statusResponse.ok()).toBe(true);
  const run = await statusResponse.json();
  expect(run.status).toBe("completed");
  expect(run.result.ok).toBe(true);
  expect(run.result.url).toBe(publishedUrl);
  expect(run.result.providerMetadata.commitSha).toBe(row.commit_sha);
  return row;
}
async function assertPublishChatOutcome({ page, outcomeText, outcomeSucceeded, publishedUrl, realAccountLabel, afterMessageCount }: {
  page: Page; outcomeText: string; outcomeSucceeded: boolean; publishedUrl: string | undefined;
  realAccountLabel: string; afterMessageCount: number;
}, _optional = {}) {
  // --- Assertion 5: the assistant's OWN chat message, once the parked turn resumes, must report the
  // same truth the outcome surface just showed — success as success, failure as failure. ---
  await waitForTurnToFinish(page, { timeoutMs: 240_000, afterMessageCount });
  const finalTranscript = await readTranscript(page);
  const finalReply = finalTranscript.at(-1);
  expect(finalReply?.role).toBe("assistant");
  if (outcomeSucceeded) {
    expect(publishedUrl, "success surface must carry its deployment URL").toBeTruthy();
    expect(finalReply?.content, "chat must identify the actual successful deployment").toContain(publishedUrl!);
    expect(finalReply?.content).not.toMatch(/publish(?:ing)?\s+(?:has\s+)?failed|not\s+(?:yet\s+)?live|could(?:n't| not)\s+publish|publication\s+failed/i);
    expect(finalReply?.content, "chat report must never claim a bare 'Done.' once the real outcome tool wired up (0f9bef4b)").not.toBe("Done.");
  } else {
    expect(finalReply?.content.toLowerCase(), `chat must truthfully report the failure it actually hit — outcome surface said: ${JSON.stringify(outcomeText)}`).toMatch(/fail|error|could not|couldn.t|problem/i);
  }

  if (!outcomeSucceeded) {
    // Everything below (DB row, live URL) only makes sense for a successful publish. Fail here with
    // the full outcome text as the diagnostic, rather than let later assertions produce a confusing
    // secondary failure.
    throw new Error(`live publish did not succeed — reporting as a real, valid test result, not retrying. Outcome surface: ${JSON.stringify(outcomeText)}`);
  }

  expect(publishedUrl, `expected a URL in the success outcome text: ${JSON.stringify(outcomeText)}`).toBeTruthy();
  expect(publishedUrl, "published URL must point at the real account, not the invented one").toContain(`${realAccountLabel}.github.io`);
}
async function confirmAndReadPublishOutcome(dialog: ReturnType<typeof publishSurfaceFrame>) {
  // --- The click. Real, irreversible, owner-authorized (see this file's header + the dispatch
  // brief). Scrolled into view first — a known, separately-tracked MCP-UI layout defect clips this
  // control off-screen at some viewports/content lengths (project memory:
  // "MCP-UI dialog clipped its own buttons" — a scroll-anchor issue, not fixed here, this is only a
  // test-side workaround so the click itself can land). ---
  const confirmButton = dialog.locator('[data-mcpui-action="confirm"]');
  const dbPath = process.env.E2E_LIVE_PUBLISH_CONTENT_DB;
  expect(dbPath, "config must publish E2E_LIVE_PUBLISH_CONTENT_DB").toBeTruthy();
  const historyBoundary = Number(execFileSync("sqlite3", [dbPath!, "SELECT COALESCE(MAX(rowid), 0) FROM publish_history;"]).toString().trim());
  const publishStartedAt = Date.now();
  await confirmButton.scrollIntoViewIfNeeded().catch(() => undefined);
  await confirmButton.click();

  // --- Assertion 3 + 4: the SAME surface (same `ui://` uri) replaces the confirmation with a real
  // outcome once the publish actually finishes server-side — never staying on a generic "Done.". A
  // real GitHub Pages push (export + git commit + push) takes real time; this waits, it does not
  // sleep a fixed amount. ---
  await expect
    .poll(async () => (await dialog.locator("body").innerText().catch(() => "")) || "", {
      message: "the publish outcome surface must eventually replace the confirmation dialog",
      timeout: 300_000,
      intervals: [3_000],
    })
    .toMatch(/Published|Publish failed|Uploaded, not live yet/);

  const outcomeText = (await dialog.locator("body").innerText().catch(() => "")) || "";
  expect(outcomeText.trim(), "the outcome surface must never be the old generic placeholder").not.toBe("Done.");

  const outcomeSucceeded = await dialog.getByRole("status").getAttribute("data-state") === "done";
  const outcomeMessage = await dialog.getByRole("status").innerText();
  const publishedUrl = outcomeSucceeded ? outcomeMessage.match(/^Published live at (https:\/\/\S+)\.$/)?.[1] : undefined;

  // This is the actual verdict of the run. Reported honestly either way — a failure here is a real,
  // valuable finding, not something to retry into looking better (config sets `retries: 0`).
  test.info().annotations.push({ type: "publish-outcome", description: outcomeText.slice(0, 2000) });
  return { dbPath, historyBoundary, publishStartedAt, outcomeText, outcomeSucceeded, publishedUrl };
}
async function assertPublishConfirmationOwner(dialog: ReturnType<typeof publishSurfaceFrame>, seenAssistantText: string[], realAccountLabel: string) {
  // --- Assertion 2: the old wrong-username fallback ("Type it, e.g. leonaburime") must not fire
  // anywhere in the conversation. ---
  // Keep the historical invented-owner guard only when it is not this token's actual owner.
  if (realAccountLabel !== "leonaburime") {
    for (const text of seenAssistantText) {
      expect(text, `assistant must not invent the historical wrong owner: ${JSON.stringify(text)}`)
        .not.toMatch(WRONG_OWNER_PATTERN);
    }
  }

  // --- Assertion 1: the RENDERED confirmation dialog names the real account, not the invented one.
  // ---
  const dialogText = (await dialog.locator("body").innerText().catch(() => "")) || "";
  expect(dialogText, "confirmation dialog must show the real resolved owner/repo").toContain(`${realAccountLabel}/${EXPECTED_REPO}`);
  if (realAccountLabel !== "leonaburime") {
    expect(dialogText, "confirmation dialog must never show the original wrong owner").not.toMatch(WRONG_OWNER_PATTERN);
  }
}
async function appendAssistantTextAtDialog(page: Page, seenAssistantText: string[]) {
  // Whatever the dialog itself said just before/as it appeared is also in-scope for the fallback
  // check below.
  const transcriptAtDialog = await readTranscript(page);
  const lastBeforeDialog = transcriptAtDialog.at(-1);
  if (lastBeforeDialog?.role === "assistant" && lastBeforeDialog.content) seenAssistantText.push(lastBeforeDialog.content);
}

async function waitForPublishConfirmation(page: Page) {
  // The assistant may either raise the confirmation dialog directly, or first ask a clarifying
  // question (its own tool description explicitly tells it to "still confirm the owner with the
  // human before publishing rather than assuming it silently" even when accountLabel is known). Loop
  // a bounded number of exchanges, collecting every assistant message seen along the way — that
  // collection is what assertion 2 (no wrong-username fallback) is checked against.
  const seenAssistantText: string[] = [];
  const dialog = publishSurfaceFrame(page);
  let dialogAppeared = false;
  const MAX_ROUNDS = 3;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    dialogAppeared = await dialog
      .locator('[data-mcpui-action="confirm"]')
      .waitFor({ state: "visible", timeout: round === 0 ? 240_000 : 90_000 })
      .then(() => true)
      .catch(() => false);
    if (dialogAppeared) break;

    // No dialog yet — the turn must have finished with a question instead. Read it, then answer it
    // WITHOUT ever supplying an owner ourselves, so the assistant's own resolution stays the only
    // source of the account name.
    await waitForTurnToFinish(page, { timeoutMs: 60_000 }).catch(() => undefined);
    const transcript = await readTranscript(page);
    const last = transcript.at(-1);
    if (last?.role === "assistant" && last.content) seenAssistantText.push(last.content);
    if (round < MAX_ROUNDS - 1) {
      await sendAssistantMessage(page, "Yes — go ahead and publish, using whichever GitHub account the saved credential verified against.");
    }
  }
  await appendAssistantTextAtDialog(page, seenAssistantText);

  expect(
    dialogAppeared,
    `publish confirmation dialog never appeared after ${MAX_ROUNDS} exchange(s). Assistant said: ${JSON.stringify(seenAssistantText)}`
  ).toBe(true);
  return { dialog, seenAssistantText };
}
async function seedPublishContentMarker(page: Page) {
  // --- Setup: heal the snapshot's credential (see this file's header for why this stands in for a
  // missing "Verify" click) and capture the REAL, ground-truth account login before the assistant
  // ever runs. Everything downstream is checked against this, not against what the test itself typed
  // anywhere. ---
  const realAccountLabel = await healGitHubAccountLabel(page);
  // The migrated fixture uses an explicit test token and creates a disposable repo under its
  // owner. Compare verification with that owner; the retired config copied the owner's DB.
  expect(realAccountLabel, "verification must identify the owner of this run's disposable repository").toBe(EXPECTED_OWNER);
  const contentMarker = `publish-e2e-${crypto.randomUUID()}`;
  const postsPath = `/api/admin/v1/workspaces/${WORKSPACE_ID}/posts`;
  const headers = await pinSessionHeaders({ request: page.request });
  // Keep the route independent of either content marker: canonical links retain the slug on edit.
  const created = await page.request.post(postsPath, { headers,
    data: { title: contentMarker, slug: `deployment-proof-${crypto.randomUUID()}` } });
  expect(created.ok()).toBe(true);
  const { post: markerPost } = await created.json();
  const saved = await page.request.put(`${postsPath}/${encodeURIComponent(markerPost.id)}`, {
    headers, data: { status: "published", bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: contentMarker }] }] } },
  });
  expect(saved.ok()).toBe(true);
  const { post: publishedMarkerPost } = await saved.json();
  expect(publishedMarkerPost.status).toBe("published");
  return { realAccountLabel, contentMarker, publishedMarkerPost };
}

async function publishThroughAssistant(
  { page, realAccountLabel }: { page: Page; realAccountLabel: string }, _optional = {},
) {
  // --- Turn 1: ask for a publish WITHOUT naming an owner anywhere. If the assistant ends up
  // publishing to the right account, that resolution has to have come from the verified credential,
  // not from this prompt. ---
  await openAssistantDock(page);
  const afterMessageCount = (await readTranscript(page)).length;
  await sendAssistantMessage(page,
    `Please publish this site to GitHub Pages. Use "${EXPECTED_REPO}" as the repository name. Check readiness first, ` +
    `then go ahead and publish — use whichever GitHub account the saved, verified credential belongs to.`);
  const { dialog, seenAssistantText } = await waitForPublishConfirmation(page);
  await assertPublishConfirmationOwner(dialog, seenAssistantText, realAccountLabel);
  const outcome = await confirmAndReadPublishOutcome(dialog);
  await assertPublishChatOutcome({ page, ...outcome, realAccountLabel, afterMessageCount });
  const row = await assertPublishHistory(page, outcome);
  return { url: outcome.publishedUrl!, commitSha: row.commit_sha! };
}

async function replacePublishMarker(
  { page, post, marker }: { page: Page; post: { id: string; slug: string }; marker: string }, _optional = {},
) {
  // Change the existing route rather than adding a page: an append-only upload must not pass.
  const headers = await pinSessionHeaders({ request: page.request });
  const saved = await page.request.put(`/api/admin/v1/workspaces/${WORKSPACE_ID}/posts/${encodeURIComponent(post.id)}`, {
    headers, data: { title: marker, slug: post.slug, status: "published",
      bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: marker }] }] } },
  });
  expect(saved.ok(), "replace the published marker before the second deploy").toBe(true);
  const { post: updated } = await saved.json();
  expect(updated.id).toBe(post.id);
  expect(updated.slug).toBe(post.slug);
  expect(updated.title).toBe(marker);
  expect(updated.status).toBe("published");
}

async function assertLivePublishWitness(
  { request, url, markerUrl, marker, previousMarker, phase, commitSha }: {
    request: APIRequestContext; url: string; markerUrl: string; marker: string;
    previousMarker?: string; phase: "fresh" | "repeat"; commitSha: string;
  }, _optional = {},
) {
  let observation: Awaited<ReturnType<typeof readPublishedMarker>> | undefined;
  let homeStatus = 0;
  const homeUrl = `${url.replace(/\/$/, "")}/`;
  try {
    // --- Assertion 7: the published URL is actually live. Polled, not a single shot — GitHub Pages'
    // own CDN can lag a published push by a few seconds even after the server's own reachability check
    // passed. ---
    await expect.poll(async () => {
      homeStatus = await request.get(homeUrl, { timeout: 10_000, maxRedirects: 0 })
        .then(response => response.status(), () => 0);
      return homeStatus;
    }, { message: `${phase} publish home must return 200`, timeout: 60_000, intervals: [3_000] }).toBe(200);
    await expect.poll(async () => {
      observation = await readPublishedMarker({ request, url: markerUrl, marker, previousMarker });
      return observation.ready;
    }, { message: `${phase} publish must replace content at the same page URL`,
      timeout: 60_000, intervals: [3_000] }).toBe(true);
  } finally {
    // Retain first-phase evidence even if the second publish fails; never attach the remote HTML.
    await test.info().attach(`publish-witness-${phase}.json`, { contentType: "application/json",
      body: Buffer.from(JSON.stringify({ phase, url, homeUrl, markerUrl, marker, previousMarker, commitSha,
        homeStatus, observation, observedAt: new Date().toISOString() }, null, 2)) });
  }
}

test.describe("Bug pin: live-publish-e2e", { tag: ["@real-service", "@isolated-site"] }, () => {
  // Preserve the retired config budget for hooks as well as the test body.
  test.describe.configure({ timeout: 600_000 });

test.describe("live-publish-e2e: a real, click-through GitHub Pages publish through the assistant", () => {
  test.beforeEach(async ({ page }) => {
    await waitForAgentDaemon();
    await loginAsAdmin(page);
    // This migrated journey uses a fresh isolated site, not the retired config's snapshot.
    const activation = await pinSessionRequest({ page, url: "/api/admin/v1/workspaces/workspace-local/agent-plugins/github-pages", method: "PATCH", data: { enabled: true } });
    expect(activation.ok, "github-pages: explicit host activation").toBe(true);
  });

  test("fresh and repeat publishes resolve the verified account, report the truth, record distinct commits and replace live content", async ({ page, request }) => {
    test.setTimeout(1_200_000);
    const seeded = await seedPublishContentMarker(page);
    const fresh = await publishThroughAssistant({ page, realAccountLabel: seeded.realAccountLabel });
    const markerUrl = new URL(`${seeded.publishedMarkerPost.slug.replace(/\/$/, "")}/`, `${fresh.url.replace(/\/$/, "")}/`).href;
    await assertLivePublishWitness({ request, url: fresh.url, markerUrl, marker: seeded.contentMarker,
      phase: "fresh", commitSha: fresh.commitSha });

    const repeatMarker = `publish-e2e-repeat-${crypto.randomUUID()}`;
    await replacePublishMarker({ page, post: seeded.publishedMarkerPost, marker: repeatMarker });
    const repeat = await publishThroughAssistant({ page, realAccountLabel: seeded.realAccountLabel });
    expect(repeat.url, "repeat publish must update the same destination").toBe(fresh.url);
    expect(repeat.commitSha, "changed content must produce a different commit").not.toBe(fresh.commitSha);
    await assertLivePublishWitness({ request, url: repeat.url, markerUrl, marker: repeatMarker,
      previousMarker: seeded.contentMarker, phase: "repeat", commitSha: repeat.commitSha });
  });
});
});
}
