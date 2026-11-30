import type { ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as sleep } from "node:timers/promises";
import { redactSecretShapes } from "@tovu/contracts/secret-redaction";

type Options = Record<string, never>;
type ServeOutput = ReturnType<typeof outputTail>;
const observed = new WeakMap<ChildProcessWithoutNullStreams, {
  started: number; stdout: ServeOutput; stderr: ServeOutput; error?: string;
}>();

/** One-minute load lags cold spawns: reserve grace even before the runner is oversubscribed. */
export function serveLoadFactor(
  { load = os.loadavg()[0], cores = os.availableParallelism() }: { load?: number; cores?: number } = {},
  _optional: Options = {},
): number {
  // A full runner gives a cold CLI another base interval; cap at six so a dead child stays bounded.
  return Math.min(1 + Math.max(load, 0) / Math.max(cores, 1), 6);
}

/** Host policy: the existing redactor plus literal inherited credentials and the CLI boot token. */
export function redactServeOutput({ text, env }: { text: string; env: NodeJS.ProcessEnv }, _optional: Options = {}): string {
  const secrets = Object.entries(env)
    .filter(([key, value]) => /password|passwd|secret|token|api.?key|site.?key|cookie|authorization/i.test(key) && value && value.length >= 4)
    .map(([, value]) => value ?? "").sort((a, b) => b.length - a.length);
  let redacted = text;
  for (const secret of secrets) redacted = redacted.split(secret).join("[REDACTED]");
  return redactSecretShapes({ text: redacted.replace(/(bootToken=)\S+/g, "$1[REDACTED]") }).text;
}

/** Redact complete lines before truncation, including credentials split across pipe chunks. */
function outputTail({ env }: { env: NodeJS.ProcessEnv }, _optional: Options = {}) {
  const lines: string[] = [];
  let pending = "", dropping = false, privateKey = false;
  const redact = (line: string) => privateKey ? "[REDACTED:private_key]" : redactServeOutput({ text: line, env });
  const appendLine = (line: string) => {
    const beginsKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line);
    const hidden = privateKey || beginsKey;
    lines.push(hidden ? "[REDACTED:private_key]" : redact(line).slice(-16_000));
    privateKey = hidden && !/-----END [A-Z ]*PRIVATE KEY-----/.test(line);
    if (lines.length > 40) lines.shift();
  };
  return {
    append: ({ chunk }: { chunk: string }) => {
      const parts = (pending + chunk).split("\n");
      pending = parts.pop() ?? "";
      for (const line of parts) {
        if (dropping) { dropping = false; continue; }
        appendLine(line);
      }
      // Drop an oversized unfinished line whole: cutting it could remove a secret's label/prefix.
      if (pending.length > 16_000) {
        privateKey ||= /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(pending);
        pending = ""; dropping = true;
      }
    },
    text: () => [...lines, dropping ? "[long output line omitted]" : redact(pending)].join("\n").trim().slice(-16_000) || "(no output)",
  };
}

/** Attach at spawn, before any await; draining both pipes also prevents output backpressure. */
export function observeServeProcess(
  { child, env }: { child: ChildProcessWithoutNullStreams; env: NodeJS.ProcessEnv }, _optional: Options = {},
): ChildProcessWithoutNullStreams {
  const state = { started: performance.now(), stdout: outputTail({ env }), stderr: outputTail({ env }), error: undefined as string | undefined };
  observed.set(child, state);
  for (const stream of ["stdout", "stderr"] as const) {
    const decoder = new StringDecoder("utf8");
    child[stream].on("data", (chunk: Buffer) => state[stream].append({ chunk: decoder.write(chunk) }));
    child[stream].on("end", () => state[stream].append({ chunk: decoder.end() }));
  }
  child.on("error", (error) => { state.error = redactServeOutput({ text: error.message, env }); });
  return child;
}

export function serveProcessDetails({ child }: { child: ChildProcessWithoutNullStreams }, _optional: Options = {}): string {
  const state = observed.get(child);
  if (!state) return "child output was not captured at spawn";
  const status = state.error ? "failed to start" : child.exitCode !== null || child.signalCode !== null ? "exited" : "running";
  return `child ${status}, pid=${child.pid ?? "not started"}, exitCode=${child.exitCode ?? "none"}, signal=${child.signalCode ?? "none"}, ` +
    `spawn error=${state.error ?? "none"}, time since spawn=${Math.round(performance.now() - state.started)}ms\n` +
    `last stdout lines (redacted):\n${state.stdout.text()}\nlast stderr lines (redacted):\n${state.stderr.text()}`;
}

/** Real HTTP readiness remains the proof; the budget is a bounded safety net, not a speed assertion. */
export async function waitForServeHttp(
  { port, child }: { port: number; child: ChildProcessWithoutNullStreams }, { timeoutMs = 20_000 }: { timeoutMs?: number } = {},
): Promise<void> {
  const load = os.loadavg()[0], cores = os.availableParallelism();
  const factor = serveLoadFactor({ load, cores }), budget = Math.ceil(timeoutMs * factor);
  const started = performance.now(), deadline = started + budget;
  const url = `http://127.0.0.1:${port}/`;
  while (performance.now() < deadline) {
    if (observed.get(child)?.error || child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`server process stopped before ${url} became ready\n${serveProcessDetails({ child })}`);
    }
    try {
      // A connected but silent server must yield to the outer deadline; never extend that deadline.
      const signal = AbortSignal.timeout(Math.max(1, Math.min(2000, Math.ceil(deadline - performance.now()))));
      const response = await fetch(url, { signal });
      void response.body?.cancel().catch(() => {});
      return;
    } catch {
      // Keep the existing 150 ms retry cadence without sleeping beyond the remaining budget.
      await sleep(Math.max(0, Math.min(150, deadline - performance.now())));
    }
  }
  throw new Error(`timed out waiting for ${url} to respond after ${Math.round(performance.now() - started)}ms ` +
    `(base ${timeoutMs}ms, budget ${budget}ms, deadline scaled ${factor.toFixed(2)}x; ` +
    `1-min load average ${load.toFixed(2)} -> ${os.loadavg()[0].toFixed(2)} across ${cores} cores)\n${serveProcessDetails({ child })}`);
}
