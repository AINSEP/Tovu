import { randomUUID } from "node:crypto";
import { maintenanceState } from "../maintenance/state.js";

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
  failure?: { retryAt: number };
  notice?: string;
  lastFailure?: number;
  verified?: { at: number; id: string; ok: boolean };
}

export interface Storage {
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

export function automaticBackups(root: string, storage: Storage, now = Date.now) {
  const store = maintenanceState<State>(root, "automatic");
  const read = (): State => store.read() ?? { policy: defaults, copies: [] };
  const edit = (fn: (state: State) => void) => store.change(current => {
    const state = current ?? { policy: defaults, copies: [] };
    fn(state);
    return state;
  });

  function status() {
    const { policy, copies, next, failure, lastFailure, verified, pending, notice } = read();
    const latest = copies[0];
    return { policy, next: failure?.retryAt ?? next, lastFailure, verified, count: copies.length,
      state: policy.frequency === "off" ? "off" : failure ? "retrying" : pending ? "running" : "scheduled",
      latest: latest && { id: latest.id, at: latest.at, secondCopy: !!latest.remote, remoteIndex: latest.remote?.at(-1) },
      notice: notice ? { id: notice, message: failure ? "Automatic backup did not finish. Tovu will retry." : "An automatic backup failed. A later retry succeeded." } : undefined };
  }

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
    } catch {
      edit(value => {
        value.lastFailure = now();
        if (!value.failure) value.notice = randomUUID();
        value.failure = { retryAt: now() + 300000 };
      });
    }
  }

  async function verify() {
    const copy = read().copies[0];
    if (!copy) return { state: "empty" };
    const ok = await storage.verify(copy.id).then(() => true, () => false);
    const verified = { id: copy.id, at: now(), ok };
    edit(value => { value.verified = verified; });
    return { state: ok ? "verified" : "invalid", ...verified };
  }

  let running: Promise<void> | undefined;
  return {
    status, verify,
    tick: () => running ??= run().finally(() => { running = undefined; }),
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
