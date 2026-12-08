import type { Page, Request } from "@playwright/test";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as pollDelay } from "node:timers/promises";

type Observation = { elapsedMs: number | null; budgetMs: number };
type Milestone = Observation & { name: string };
type RequestTiming = Observation & { label: string; startedMs: number; state: "unfinished" | "finished" | "failed"; status?: number };
type TimingReport = { requests: RequestTiming[]; milestones: Milestone[]; excluded: string[] };

const uiBudget = 30_000;
const serverBudget = 60_000;
const milestones = ["API ready", "Admin first paint", "Chat draft ready", "Settings ready", "Plugins ready", "Model list ready"];

export function writeTimingReport(file: string, report: TimingReport) {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.${process.pid}.tmp`;
  writeFileSync(next, JSON.stringify(report, null, 2) + "\n");
  renameSync(next, file);
}

export function initializeTimingReport(file: string) {
  writeTimingReport(file, { requests: [], milestones: milestones.map((name, index) => ({ name, elapsedMs: null, budgetMs: index === 0 ? serverBudget : uiBudget })), excluded: [] });
}

export async function recordApiReady({ file, apiURL }: { file: string; apiURL: string }) {
  const report = JSON.parse(readFileSync(file, "utf8")) as TimingReport;
  const deadline = performance.timeOrigin + serverBudget;
  do {
    try {
      const response = await fetch(`${apiURL}/readyz`, { signal: AbortSignal.timeout(Math.max(1, Math.min(1_000, Math.ceil(deadline - Date.now())))) });
      if (response.ok && (await response.json()).ready === true) {
        report.milestones[0].elapsedMs = Math.round(performance.now());
        break;
      }
    } catch { /* The next readiness probe distinguishes a service still booting from a deadline. */ }
    if (Date.now() < deadline) await pollDelay(100);
  } while (Date.now() < deadline);
  writeTimingReport(file, report);
}

// These two authenticated EventSource endpoints stay open for the tab's lifetime. Ordinary
// fetches, even finite streams, remain measured. Measure paths only, never query tokens.
const longLived = ["/settings/events", "/api/frontend-sessions/stream"];

/** @param {{page: import('@playwright/test').Page, file: string, origin: string}} input */
export function recordStartup({ page, file, origin }: { page: Page; file: string; origin: string }) {
  const report = JSON.parse(readFileSync(file, "utf8")) as TimingReport;
  const records = new Map<Request, RequestTiming>();
  const beganAt = performance.now();
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin !== origin) return;
    const label = `${request.method()} ${url.pathname}`;
    if (request.resourceType() === "eventsource" && longLived.some(suffix => url.pathname.endsWith(suffix))) {
      report.excluded.push(label);
      return;
    }
    records.set(request, { label, startedMs: performance.now() - beganAt, budgetMs: uiBudget, elapsedMs: null, state: "unfinished" });
  });
  page.on("response", response => {
    const entry = records.get(response.request());
    if (entry) entry.status = response.status();
  });
  const finish = (request: Request, state: RequestTiming["state"]) => {
    const entry = records.get(request);
    if (entry) Object.assign(entry, { state, elapsedMs: Math.round(performance.now() - beganAt - entry.startedMs) });
  };
  page.on("requestfinished", request => finish(request, "finished"));
  page.on("requestfailed", request => finish(request, "failed"));
  return {
    mark(name: string, elapsedMs: number) {
      const milestone = report.milestones.find(item => item.name === name);
      if (!milestone) throw new Error(`Unknown startup milestone ${name}`);
      milestone.elapsedMs = Math.round(elapsedMs);
    },
    pendingWithinBudget() {
      return [...records.values()].filter(entry => entry.state === "unfinished" && performance.now() - beganAt - entry.startedMs < entry.budgetMs).length;
    },
    save() {
      report.requests = [...records.values()].map(entry => ({ ...entry, elapsedMs: entry.elapsedMs ?? Math.round(performance.now() - beganAt - entry.startedMs) }));
      writeTimingReport(file, report);
      return assertTimingBudget(report);
    },
  };
}

export function assertTimingBudget(report: TimingReport) {
  return [
    ...report.milestones.filter(item => item.elapsedMs === null || item.elapsedMs > item.budgetMs).map(item => `${item.name}: ${item.elapsedMs ?? "missing"} (budget ${item.budgetMs} ms)`),
    ...report.requests.filter(item => item.state === "unfinished" || item.elapsedMs === null || item.elapsedMs > item.budgetMs).map(item => `${item.label}: ${item.state}, ${item.elapsedMs} ms (budget ${item.budgetMs} ms)`),
  ];
}

export function printSlowest(file: string) {
  const report = JSON.parse(readFileSync(file, "utf8")) as TimingReport;
  console.log("Slowest ten startup observations (ms):");
  const rows = [...report.requests, ...report.milestones].filter(row => row.elapsedMs !== null).sort((a, b) => (b.elapsedMs ?? 0) - (a.elapsedMs ?? 0));
  for (const row of rows.slice(0, 10)) console.log(`${row.elapsedMs}\t${"label" in row ? row.label : row.name}${"state" in row && row.state === "unfinished" ? " (unfinished)" : ""}`);
  for (const failure of assertTimingBudget(report)) console.error(failure);
}
