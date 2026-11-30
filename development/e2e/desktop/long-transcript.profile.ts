import os from "node:os";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { closeDesktop, launchDesktop, makeSite, openSiteTab, removeScratchTree, scratchDir, startSite } from "./_fixtures.js";
import { makeTovuProfileTranscript, type TovuTranscriptProfile } from "./fixtures/long-transcript.js";
import { measureTovuTranscriptJourney, seedTovuProfileTranscript } from "./_transcript-profile.js";
import { connectTovuTranscriptProbe, evaluateTovuTranscriptGuest, tovuTranscriptApi } from "./_transcript-profile-electron.js";

const SITE = "transcript-profile";
const ROOT = '[data-testid="admin-chat-driver-root"]';
type GuestControl = { app: ElectronApplication; guestId: number };
const AFTER_PAINT = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))";

function profileInputs(_required = {}, _optional = {}) {
  const profile = process.env.TOVU_TRANSCRIPT_PROFILE ?? "long-chat";
  if (profile !== "smoke" && profile !== "long-chat") throw new Error("TOVU_TRANSCRIPT_PROFILE must be smoke or long-chat.");
  const buildSha = process.env.TOVU_PROFILE_BUILD_SHA ?? "";
  if (!/^[a-f0-9]{7,40}$/i.test(buildSha)) throw new Error("Set TOVU_PROFILE_BUILD_SHA to the packaged build commit SHA before profiling.");
  return { profile: profile as TovuTranscriptProfile, suppliedBuildSha: buildSha };
}

async function restoreTranscript({ control, conversationId, lastId }: { control: GuestControl; conversationId: string; lastId: string }, _optional = {}) {
  const target = `/admin/ai-assistant?conversation=${encodeURIComponent(conversationId)}`;
  await control.app.evaluate(async ({ webContents }, input) => {
    const guest = webContents.fromId(input.guestId) as { getURL(): string; loadURL(url: string): Promise<void> } | undefined;
    if (!guest) throw new Error("Tovu transcript restore lost the selected site guest.");
    await guest.loadURL(new URL(input.target, guest.getURL()).href);
  }, { guestId: control.guestId, target });
  const selector = `${ROOT}[data-conversation-id=${JSON.stringify(conversationId)}] [data-message-id=${JSON.stringify(lastId)}]`;
  await expect.poll(() => evaluateTovuTranscriptGuest<boolean>({ ...control, source: `!!document.querySelector(${JSON.stringify(selector)})` }),
    { timeout: 60_000, message: "The saved Tovu transcript never restored its final message in the selected conversation." }).toBe(true);
  await evaluateTovuTranscriptGuest({ ...control, source: AFTER_PAINT });
}

async function accessOldestMessage({ control, firstId }: { control: GuestControl; firstId: string }, _optional = {}) {
  const selector = `${ROOT} [data-message-id=${JSON.stringify(firstId)}]`;
  await evaluateTovuTranscriptGuest({ ...control, source: `document.querySelector('${ROOT} .jini-message-list').scrollTo({ top: 0, behavior: 'instant' })` });
  await evaluateTovuTranscriptGuest({ ...control, source: AFTER_PAINT });
  await expect.poll(() => evaluateTovuTranscriptGuest<boolean>({ ...control, source: `(() => {
    const row = document.querySelector(${JSON.stringify(selector)});
    const list = document.querySelector('${ROOT} .jini-message-list');
    if (!row || !list) return false;
    const rect = row.getBoundingClientRect(), viewport = list.getBoundingClientRect();
    return rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom;
  })()` }), { message: "The oldest saved Tovu message was not accessible after scrolling to the top." }).toBe(true);
}

async function toggleToolDetail({ control, messageId, expanded }: { control: GuestControl; messageId: string; expanded: boolean }, _optional = {}) {
  const selector = `${ROOT} [data-message-id=${JSON.stringify(messageId)}] .op-card-head[aria-expanded]`;
  const desired = String(expanded);
  const toggled = await evaluateTovuTranscriptGuest<boolean>({ ...control, source: `(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (!button || button.getAttribute('aria-expanded') !== ${JSON.stringify(String(!expanded))}) return false;
    button.click(); return true;
  })()` });
  expect(toggled, "The synthetic tool card must exist and toggle from the expected state.").toBe(true);
  await expect.poll(() => evaluateTovuTranscriptGuest<boolean>({ ...control, source: `(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (button?.getAttribute('aria-expanded') !== ${JSON.stringify(desired)}) return false;
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    return ${expanded ? "!!panel?.textContent.includes('Synthetic Tovu result 1/0')" : "true"};
  })()` }), { message: "The tool detail did not reach the requested state with its saved output." }).toBe(true);
  await evaluateTovuTranscriptGuest({ ...control, source: AFTER_PAINT });
}

async function packagedIdentity({ app }: { app: ElectronApplication }, _optional = {}) {
  const identity = await app.evaluate(({ app: electronApp }) => ({
    packaged: electronApp.isPackaged, version: electronApp.getVersion(),
    electron: process.versions.electron, chrome: process.versions.chrome, v8: process.versions.v8,
    node: process.versions.node, platform: process.platform, arch: process.arch,
  }));
  expect(identity.packaged, "Transcript measurements require a packaged Electron app.").toBe(true);
  return { ...identity, runnerOsRelease: os.release(), runnerPhysicalRamBytes: os.totalmem() };
}

/** Measurement callbacks retain the real Jini ChatPane, real site API and real persisted history. */
async function profileSelectedGuest({ control, conversationId, fixture }: {
  control: GuestControl; conversationId: string; fixture: ReturnType<typeof makeTovuProfileTranscript>;
}, _optional = {}) {
  const probe = await connectTovuTranscriptProbe(control);
  let debuggerDetached = true;
  let evidence: Awaited<ReturnType<typeof measureTovuTranscriptJourney>>;
  try {
    evidence = await measureTovuTranscriptJourney({ now: () => performance.now(), sample: probe.sample,
      restore: () => restoreTranscript({ control, conversationId, lastId: fixture.messages.at(-1)!.id }),
      older: () => accessOldestMessage({ control, firstId: fixture.messages[0]!.id }),
      expand: () => toggleToolDetail({ control, messageId: fixture.messages[1]!.id, expanded: true }),
      collapse: () => toggleToolDetail({ control, messageId: fixture.messages[1]!.id, expanded: false }),
    });
  } finally {
    try { await probe.dispose(); }
    catch { debuggerDetached = false; }
  }
  return { ...evidence, complete: evidence.complete && debuggerDetached, debuggerDetached };
}

test("packaged site restores a long transcript, reaches older messages and measures collapsed tool details", async ({}, testInfo) => {
  const inputs = profileInputs();
  const fixture = makeTovuProfileTranscript({ profile: inputs.profile });
  const root = scratchDir("transcript-profile");
  const startedAt = new Date().toISOString();
  const artifact: Record<string, unknown> = { schemaVersion: 1, complete: false, stage: "site-init", startedAt,
    fixture: fixture.metadata, suppliedBuildSha: inputs.suppliedBuildSha, siteCount: 1, scope: "packaged-site-renderer" };
  let launch: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const siteDir = await makeSite(root, SITE);
    artifact.stage = "desktop-launch";
    launch = await launchDesktop({ trackedSites: [siteDir] });
    artifact.identity = await packagedIdentity({ app: launch.app });
    artifact.stage = "site-start";
    await startSite(launch.win, SITE);
    await openSiteTab(launch.app, launch.win, SITE);
    const guestId = await launch.win.locator("webview").evaluate(node => (node as unknown as { getWebContentsId(): number }).getWebContentsId());
    const control = { app: launch.app, guestId };
    artifact.stage = "admin-ready";
    await expect.poll(() => evaluateTovuTranscriptGuest<boolean>({ ...control, source: "!!document.querySelector('.jini-admin-layout')" }),
      { timeout: 60_000, message: "The packaged site's authenticated admin never became ready for transcript seeding." }).toBe(true);
    artifact.stage = "transcript-seed";
    const conversationId = await seedTovuProfileTranscript({ fixture, request: tovuTranscriptApi(control) });
    artifact.stage = "renderer-journey";
    const evidence = await profileSelectedGuest({ control, conversationId, fixture });
    Object.assign(artifact, { complete: evidence.complete, journey: evidence });
    expect(evidence.complete, JSON.stringify(evidence.failure)).toBe(true);
  } finally {
    artifact.finishedAt = new Date().toISOString();
    try { await testInfo.attach("transcript-profile.json", { body: JSON.stringify(artifact, null, 2), contentType: "application/json" }); }
    finally {
      try { if (launch) await closeDesktop(launch); }
      finally { removeScratchTree({ root }); }
    }
  }
});
