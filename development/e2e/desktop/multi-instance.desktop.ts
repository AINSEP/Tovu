// @unrun: authored 2026-10-04 by an agent, NEVER EXECUTED; selectors and flows unverified.
import { expect, test } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listProcessSnapshots, waitForProcessExit } from "@jini-ai/platform";
import { collectProcessTreePids } from "@jini-ai/core/contracts/runtime";

import { closeDesktop, removeScratchTree, launchDesktop, listSites, makeSite, portAnswers, siteCard, startSite, type DesktopLaunch } from "./_fixtures.js";
import { assertDefaultWorkspace, assistantInstanceSample, fakeCliEnvironment, startAssistantInstance } from "./_assistant-release-gate.js";
import { instanceCloseIsolated, type InstanceExecution } from "./_instance-ownership-evidence.js";

/**
 * D7 (SCOPE.md §3.3): no single-instance lock (owner ruling 2026-09-20, `main.ts` never calls
 * `requestSingleInstanceLock`). Two app instances with separate userData run side by side, each
 * starts its own site on its own port, and closing one never takes the other down. Also: two sites
 * running at once inside ONE instance get distinct ports and stop independently.
 */
const ALPHA = "journey-multi-alpha";
const BETA = "journey-multi-beta";
let root: string;
let alphaDir: string;
let betaDir: string;
const ownedPids = new Set<number>();
let processCaptureFailed = false;

test.beforeAll(async () => {
  test.setTimeout(360_000);
  // A surviving writer must retain its fixture: scratchDir's worker-exit cleanup cannot wait.
  root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-desktop-journey-multi-sites-"));
  alphaDir = await makeSite(root, ALPHA);
  betaDir = await makeSite(root, BETA);
  assertDefaultWorkspace({ dir: alphaDir });
  assertDefaultWorkspace({ dir: betaDir });
});
test.afterAll(async () => {
  test.setTimeout(60_000);
  expect(processCaptureFailed, `PID capture failed; retain ${root} rather than deleting under an unknown writer`).toBe(false);
  const remaining = (await Promise.all([...ownedPids].map(async (pid) =>
    await waitForProcessExit(pid, 30_000) ? undefined : pid))).filter((pid) => pid !== undefined);
  expect(remaining, `owned desktop/serve/daemon processes must exit before deleting ${root}`).toEqual([]);
  if (root) removeScratchTree({ root }, {});
});

/** Snapshot owned descendants while their parent is alive, including detached serve/daemon
 * groups. Uses Jini's process-tree owner; fails if enumeration is unavailable.
 * @complexity O(p * d) for p process snapshots and d descendant-tree passes; no signals sent.
 */
async function captureOwnedProcesses({ launch }: { launch: DesktopLaunch }, _options = {}): Promise<void> {
  const snapshots = await listProcessSnapshots();
  const pid = launch.app.process().pid;
  const desktopFound = snapshots.some((entry) => entry.pid === pid);
  if (!desktopFound) processCaptureFailed = true;
  expect(desktopFound, "process enumeration must include the live desktop").toBe(true);
  for (const owned of collectProcessTreePids({ processes: snapshots, rootPids: [pid] })) ownedPids.add(owned);
}

async function runningPort(launch: DesktopLaunch, name: string): Promise<number> {
  const record = (await listSites(launch.win)).find((s) => s.displayName === name);
  expect(record?.status, `${name} status`).toBe("running");
  return record!.port;
}

async function instancePorts({ first, second }: { first: DesktopLaunch; second: DesktopLaunch }, _optional = {}): Promise<number[]> {
  const ports = [await runningPort(first, ALPHA), await runningPort(second, BETA)];
  expect(new Set(ports).size).toBe(2);
  for (const port of ports) expect(await portAnswers(port)).toBe(true);
  return ports;
}

async function attachBeforeClosure({ before, processes }: {
  before: readonly InstanceExecution[]; processes: readonly { pid: number; ppid: number; command: string }[];
}, _optional = {}): Promise<void> {
  const selected = new Set(collectProcessTreePids({ processes: [...processes], rootPids: before.map(row => row.desktopPid) }));
  await test.info().attach('cross-instance-assistant-before-close', { contentType: 'application/json',
    body: JSON.stringify({ before, processes: processes.filter(row => selected.has(row.pid)).map(({ pid, ppid }) => ({ pid, ppid })) }) });
}

/** Keep the original run and process identities: a replacement would hide cross-instance damage. */
async function verifyInstanceClosure({ first, before, beforeProcesses }: {
  first: DesktopLaunch; before: readonly InstanceExecution[];
  beforeProcesses: readonly { pid: number; ppid: number; command: string }[];
}, _optional = {}): Promise<void> {
  const closedPids = collectProcessTreePids({ processes: [...beforeProcesses], rootPids: [before[1]!.desktopPid] });
  const exited = await Promise.all(closedPids.map(pid => waitForProcessExit(pid, 30_000)));
  expect(exited.every(Boolean), 'closing an instance must retire all its captured descendants').toBe(true);
  const survivor = await assistantInstanceSample({ launch: first, name: ALPHA, childPid: before[0]!.sample.childPid });
  const afterProcesses = (await listProcessSnapshots()).map(({ pid, ppid }) => ({ pid, ppid }));
  const proof = { before, beforeProcesses: beforeProcesses.map(({ pid, ppid }) => ({ pid, ppid })), survivor, afterProcesses };
  const selected = new Set([...closedPids, ...collectProcessTreePids({ processes: [...beforeProcesses], rootPids: [before[0]!.desktopPid] })]);
  await test.info().attach('cross-instance-assistant-ownership', { contentType: 'application/json', body: JSON.stringify({ ...proof,
    beforeProcesses: proof.beforeProcesses.filter(row => selected.has(row.pid)), afterProcesses: afterProcesses.filter(row => selected.has(row.pid)) }) });
  expect(instanceCloseIsolated(proof), 'closing one instance must leave the other original run, CLI, site server and daemon alive').toBe(true);
}

test("two instances own independent default-ID assistants and closing the second preserves the first run", { tag: ["@unrun"] }, async () => {
  test.setTimeout(600_000);
  const first = await launchDesktop({ trackedSites: [alphaDir], env: fakeCliEnvironment({ root: path.join(root, 'alpha-cli') }) });
  let second: DesktopLaunch | undefined;
  try {
    second = await launchDesktop({ trackedSites: [betaDir], env: fakeCliEnvironment({ root: path.join(root, 'beta-cli') }) });
    expect(second.app.process().pid).not.toBe(first.app.process().pid);
    await expect(first.win.locator(".app"), "the first instance must survive the second launch").toBeVisible();
    await expect(second.win.locator(".app")).toBeVisible();

    const before = [await startAssistantInstance({ launch: first, name: ALPHA }), await startAssistantInstance({ launch: second, name: BETA })];
    const [alphaPort, betaPort] = await instancePorts({ first, second });

    await captureOwnedProcesses({ launch: first });
    await captureOwnedProcesses({ launch: second });
    const beforeProcesses = await listProcessSnapshots();
    await attachBeforeClosure({ before, processes: beforeProcesses });
    await closeDesktop(second);
    second = undefined;
    await verifyInstanceClosure({ first, before, beforeProcesses });
    expect(first.app.process().exitCode, "closing the second instance must not exit the first").toBeNull();
    await expect(first.win.locator(".app")).toBeVisible();
    await expect(siteCard(first.win, ALPHA).locator(".jini-site-card__status")).toHaveText("Running");
    expect(await portAnswers(alphaPort!), "the first instance's site must keep serving").toBe(true);
    await expect.poll(() => portAnswers(betaPort!), { timeout: 30_000 }).toBe(false);
    await first.win.reload();
    await expect(first.win.locator(".app")).toBeVisible();
  } finally {
    try {
      if (second) {
        try { await captureOwnedProcesses({ launch: second }); }
        finally { await closeDesktop(second); }
      }
    } finally {
      try { await captureOwnedProcesses({ launch: first }); }
      finally { await closeDesktop(first); }
    }
  }
});

test("two sites in one instance run on distinct ports and stop independently", { tag: ["@unrun"] }, async () => {
  const launch = await launchDesktop({ trackedSites: [alphaDir, betaDir] });
  const { win } = launch;
  try {
    await startSite(win, ALPHA);
    await startSite(win, BETA);
    const alphaPort = await runningPort(launch, ALPHA);
    const betaPort = await runningPort(launch, BETA);
    expect(alphaPort).not.toBe(betaPort);
    expect(await portAnswers(alphaPort)).toBe(true);
    expect(await portAnswers(betaPort)).toBe(true);

    // Capture alpha's daemon before Stop can reparent it; capture again before Quit for beta.
    await captureOwnedProcesses({ launch });
    const alphaCard = siteCard(win, ALPHA);
    await alphaCard.getByRole("button", { name: `Stop ${ALPHA}`, exact: true }).click();
    await expect(alphaCard.locator(".jini-site-card__status")).toHaveText("Stopped", { timeout: 60_000 });
    await expect.poll(() => portAnswers(alphaPort), { timeout: 30_000 }).toBe(false);
    await expect(siteCard(win, BETA).locator(".jini-site-card__status"), "stopping one site must not stop the other").toHaveText("Running");
    expect(await portAnswers(betaPort)).toBe(true);
  } finally {
    try { await captureOwnedProcesses({ launch }); }
    finally { await closeDesktop(launch); }
  }
});
