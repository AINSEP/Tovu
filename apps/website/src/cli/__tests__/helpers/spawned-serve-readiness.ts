import type { ChildProcessWithoutNullStreams } from "node:child_process";
import os from "node:os";
import { setTimeout } from "node:timers/promises";
import type { Readable } from "node:stream";

export const FETCH_POLL_TIMEOUT_MS = 2_000;

// A cold serve boot can outlast 20 seconds inside a CI shard, even around a load factor of 1.
export const BASE_READY_BUDGET_MS = 45_000;
const OUTPUT_TAIL_CHARS = 8_000;

export function loadFactor(): number {
  const cores = os.availableParallelism?.() ?? os.cpus().length;
  return Math.min(Math.max(os.loadavg()[0] / Math.max(cores, 1), 1), 6);
}

function observeOutput({ stream }: { stream: Readable }, _optional = {}) {
  let tail = "";
  const capture = (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-OUTPUT_TAIL_CHARS); };
  stream.on("data", capture);
  return {
    last: () => tail,
    // Keep draining the child pipe after readiness, but stop retaining its output.
    dispose: () => { stream.off("data", capture); stream.resume(); },
  };
}

async function responds({ url }: { url: string }, _optional = {}): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_POLL_TIMEOUT_MS) });
    void response.body?.cancel().catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** Wait for the test child to start answering HTTP. Include bounded child output on early exit or timeout. */
export async function waitForHttpReady({ port, child }: { port: number; child: ChildProcessWithoutNullStreams }, _optional = {}): Promise<void> {
  const factor = loadFactor();
  const budget = Math.ceil(BASE_READY_BUDGET_MS * factor);
  const deadline = Date.now() + budget;
  const url = `http://127.0.0.1:${port}/`;
  const stdout = observeOutput({ stream: child.stdout });
  const stderr = observeOutput({ stream: child.stderr });
  const lastOutput = () => `stdout:\n${stdout.last()}\nstderr:\n${stderr.last()}`;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`tovu serve exited (${child.signalCode ?? `code ${child.exitCode}`}) before answering ${url}.\n${lastOutput()}`);
      }
      if (await responds({ url })) return;
      await setTimeout(150);
    }
    throw new Error(`tovu serve did not answer ${url} within ${Math.round(budget / 1000)} seconds (CI load multiplier ${factor.toFixed(2)}).\n${lastOutput()}`);
  } finally {
    stdout.dispose();
    stderr.dispose();
  }
}
