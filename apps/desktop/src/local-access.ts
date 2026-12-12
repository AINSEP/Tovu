/** One queue per Electron main. Only observed child exits retire an owned partition. */
import type { LocalAccess } from "@tovu/contracts/local-access";
import { readLocalAccess, writeLocalAccess } from "./site-view-preference.ts";

type Mode = { localAccess: LocalAccess };
interface OwnedPartition {
  server: {
    connected(): boolean;
    applyLocalAccess(input: Mode): Promise<Mode>;
    stop(): Promise<void>;
    onExit(input: { listener: () => void }): void;
  };
  provision(): Promise<void>;
}

/** Admission and mode changes share the same queue so an arriving child cannot miss a switch.
 * Child RPC and forced stop each have a bounded wait in their respective transports.
 */
export function createDesktopLocalAccess({ preferencePath }: { preferencePath: string }, _options = {}) {
  let mode = readLocalAccess({ preferencePath });
  const live = new Map<OwnedPartition, LocalAccess | undefined>();
  let pending = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  }

  async function stop(partition: OwnedPartition) {
    if (live.has(partition)) await partition.server.stop().catch(() => {});
    if (live.has(partition)) throw new Error("Local access switch incomplete: child exit unconfirmed.");
  }

  async function apply(partition: OwnedPartition) {
    if (!live.has(partition)) return;
    const { server } = partition;
    if (server.connected()) {
      if (live.get(partition) === mode) return;
      // A lost reply leaves even a previously confirmed mode uncertain.
      live.set(partition, undefined);
      const reply = await server.applyLocalAccess({ localAccess: mode }).catch(() => undefined);
      if (reply?.localAccess === mode && server.connected()) {
        if (live.has(partition)) live.set(partition, mode);
        return;
      }
    }
    await stop(partition);
  }

  return {
    read: () => mode,
    adopt: (partition: OwnedPartition, _optional = {}) => enqueue(async () => {
      live.set(partition, undefined);
      partition.server.onExit({ listener: () => { live.delete(partition); } });
      try {
        await partition.provision();
      } catch {
        await stop(partition);
        throw new Error("Could not provision the Desktop launch cookie.");
      }
      await apply(partition);
      if (!live.has(partition)) throw new Error("Site exited during local access setup.");
    }),
    set: ({ localAccess }: Mode, _optional = {}) => enqueue(async () => {
      if (localAccess !== "locked" && localAccess !== "open") throw new Error("Invalid local access mode.");
      if (localAccess !== mode) {
        if (localAccess === "locked") {
          for (const partition of live.keys()) await partition.provision();
        }
        writeLocalAccess({ preferencePath, localAccess });
        mode = localAccess;
      }
      // Wait for every child even if one fails, before another queued change can start.
      const results = await Promise.allSettled(Array.from(live.keys(), apply));
      if (results.some(result => result.status === "rejected")) throw new Error("Local access switch incomplete.");
      return { localAccess };
    }),
  };
}
