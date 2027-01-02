import { randomUUID } from "node:crypto";
import { maintenanceState } from "#src/platform/db/sqlite/maintenance-state";

export interface Policy {
  frequency: "off" | "daily" | "hourly";
  hourly: number;
  daily: number;
  monthly: number;
  secondCopy: boolean;
}

export interface Copy {
  id: string;
  at: number;
  remote?: string[];
}
interface State {
  policy: Policy;
  copies: Copy[];
  pending?: Copy;
  next?: number;
  failure?: { retryAt: number; reason?: string };
  notice?: string;
  lastFailure?: number;
  verified?: { at: number; id: string; ok: boolean; reason?: string };
}

export interface Storage {
  bytes?(id: string): number;
  capture(id: string): Promise<void>;
  replicate(copy: Copy): Promise<string[]>;
  remove(copy: Copy): Promise<void>;
  verify(id: string): Promise<void>;
}

const defaults: Policy = { frequency: "off", hourly: 24, daily: 30, monthly: 12, secondCopy: false };
const hour = 3600000;

export function policy(input: unknown): Policy | undefined {
  if (!input || typeof input !== "object") return;
  const { frequency, hourly, daily, monthly, secondCopy } = input as Policy;
  if (!["off", "daily", "hourly"].includes(frequency) || typeof secondCopy !== "boolean") return;
  if (![hourly, daily, monthly].every(n => Number.isInteger(n) && n >= 0 && n <= 10000)) return;
  if (!hourly && !daily && !monthly) return;
  return { frequency, hourly, daily, monthly, secondCopy };
}

// Keep the newest representative of each distinct UTC hour, day and month. A copy may satisfy all three.
export function expired(copies: Copy[], keep: Policy) {
  const retained = new Set<string>();
  for (const [count, length] of [[keep.hourly, 13], [keep.daily, 10], [keep.monthly, 7]]) {
    const buckets = new Set<string>();
    for (const copy of copies) {
      if (buckets.size >= count) break;
      const bucket = new Date(copy.at).toISOString().slice(0, length);
      if (!buckets.has(bucket)) retained.add(copy.id);
      buckets.add(bucket);
    }
  }
  return copies.filter(copy => !retained.has(copy.id));
}

// The serving lease owns the worker. Route instances in this process share its lifetime,
// without leaving a durable "running" marker after a crash.
const active = new Map<string, Promise<void>>();

function failureReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (["ENOSPC", "EDQUOT", "INSUFFICIENT_STORAGE"].includes(code ?? "")) return "There is not enough free disk space.";
  if (code === "ENOENT") return "A required file is missing.";
  if (code?.startsWith("SQLITE_CORRUPT") || code === "SQLITE_NOTADB") return "The backup database is corrupt.";
  return knownReason(error instanceof Error ? error.message : "");
}

// Never persist an exception message. Storage failures may contain paths and credentials.
function knownReason(message: string) {
  if (/unable to authenticate data|invalid key length/i.test(message)) return "The key is wrong or the backup has been altered.";
  if (/disk full/i.test(message)) return "The disk is full.";
  switch (message) {
    case "Database verification failed.": return "The backup database is corrupt.";
    case "Connect object storage first.": return "Object storage is not connected.";
    case "Automatic capture unavailable.": return "Automatic capture is unavailable on this site.";
    case "Backup source changed.":
    case "Backup member size changed.": return "A file changed while it was being copied.";
    default: return "The backup operation could not finish. Check the error report.";
  }
}

function recordFailure(state: State, error: unknown, at: number) {
  state.lastFailure = at;
  if (!state.failure) state.notice = randomUUID();
  state.failure = { retryAt: at + 300000, reason: failureReason(error) };
}

function phase(state: State, running: boolean) {
  if (running) return "running";
  if (state.policy.frequency === "off") return "off";
  return state.failure ? "retrying" : "scheduled";
}

/** What the owner sees: the schedule, the kept copies and the last failure. */
function summary(current: State, bytes: (id: string) => number, running: boolean) {
  const { policy, copies, next, failure, lastFailure, verified, pending, notice } = current;
  const kept = pending ? [...copies, pending] : copies;
  const totalBytes = kept.reduce((sum, copy) => sum + bytes(copy.id), 0);
  const latest = copies[0];
  return { policy, next: failure?.retryAt ?? next, lastFailure, verified, count: copies.length,
    totalBytes, state: phase(current, running),
    latest: latest && { id: latest.id, at: latest.at, secondCopy: !!latest.remote, remoteIndex: latest.remote?.at(-1) },
    notice: notice ? { id: notice, message: failure ? `${failure.reason ?? "Automatic backup did not finish."} Tovu will retry.` : "An automatic backup failed. A later retry succeeded." } : undefined };
}

export function automaticBackups(root: string, storage: Storage, now = Date.now, reportError?: (error: unknown) => void) {
  const store = maintenanceState<State>(root, "automatic");
  const read = (): State => store.read() ?? { policy: defaults, copies: [] };
  const edit = (fn: (state: State) => void) => store.change(current => {
    const state = current ?? { policy: defaults, copies: [] };
    fn(state);
    return state;
  });

  const status = () => summary(read(), id => storage.bytes?.(id) ?? 0, active.has(root));

  async function makeCopy(state: State) {
    // Resume a failed upload from the same encrypted file. Never queue missed intervals.
    const copy = state.pending ?? { id: randomUUID(), at: now() };
    if (!state.pending) {
      await storage.capture(copy.id);
      edit(value => { value.pending = copy; });
    }
    if (state.policy.secondCopy && !copy.remote) copy.remote = await storage.replicate(copy);
    edit(value => {
      value.copies.unshift(copy);
      delete value.pending;
      value.next = now() + (value.policy.frequency === "hourly" ? hour : 24 * hour);
    });
  }

  async function prune() {
    const current = read();
    for (const copy of expired(current.copies, current.policy)) {
      const latest = read();
      if (latest.policy.frequency === "off" || !expired(latest.copies, latest.policy).some(item => item.id === copy.id)) return;
      await storage.remove(copy);
      edit(value => { value.copies = value.copies.filter(item => item.id !== copy.id); });
    }
  }

  async function run() {
    const current = read();
    if (current.policy.frequency === "off" || (current.failure?.retryAt ?? current.next ?? 0) > now()) return;
    try {
      // A failed sweep has its own retry deadline. Keep the next capture on its normal cadence.
      if ((current.next ?? 0) <= now()) await makeCopy(current);
      await prune();
      edit(value => { delete value.failure; });
    } catch (error) {
      reportError?.(error);
      edit(value => {
        recordFailure(value, error, now());
      });
    }
  }

  async function verify() {
    const copy = read().copies[0];
    if (!copy) return { state: "empty" };
    let reason: string | undefined;
    try {
      await storage.verify(copy.id);
    } catch (error) {
      reportError?.(error);
      reason = failureReason(error);
    }
    const ok = reason === undefined;
    const verified = { id: copy.id, at: now(), ok, reason };
    edit(value => { value.verified = verified; });
    return { state: ok ? "verified" : "invalid", ...verified };
  }

  function tick() {
    const running = active.get(root);
    if (running) return running;
    const job = Promise.resolve().then(run).finally(() => { active.delete(root); });
    active.set(root, job);
    return job;
  }

  return {
    status, verify, tick,
    configure(next: Policy) {
      edit(value => { value.policy = next; delete value.next; });
      return status();
    },
    acknowledge(id: string) {
      edit(value => { if (value.notice === id) delete value.notice; });
      return status();
    },
  };
}
