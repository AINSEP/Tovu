/** One queue per Electron main. Only observed child exits retire an owned partition. */
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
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
 * Reserve time for the owned stop and exit observation inside the caller’s 30s IPC deadline.
 */
export function createDesktopLocalAccess({ preferencePath }: { preferencePath: string },
  { acknowledgementMs = 5_000, reporter }: { acknowledgementMs?: number; reporter?: Pick<ErrorReporter, "record"> } = {},
) {
  let mode = readLocalAccess({ preferencePath });
  const live = new Map<OwnedPartition, LocalAccess | undefined>();
  let pending = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  }

  async function stop(partition: OwnedPartition, { cause }: { cause?: unknown } = {}) {
    let failure = cause;
    if (live.has(partition)) await partition.server.stop().catch((error: unknown) => { failure = error; });
    if (live.has(partition)) throw new Error("Local access switch incomplete: child exit unconfirmed.", { cause: failure });
  }

  async function acknowledge(server: OwnedPartition["server"]) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        server.applyLocalAccess({ localAccess: mode }),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("The site did not acknowledge the local access switch in time.")), acknowledgementMs); }),
      ]);
    } catch (error) {
      reporter?.record({ error, operation: "desktop.local-access.acknowledge", step: "Confirm the site switched local access" });
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async function apply(partition: OwnedPartition) {
    if (!live.has(partition)) return;
    const { server } = partition;
    if (!server.connected()) return stop(partition);
    if (live.get(partition) === mode) return;
    // A lost reply leaves even a previously confirmed mode uncertain.
    live.set(partition, undefined);
    const reply = await acknowledge(server);
    if (reply?.localAccess === mode && server.connected()) {
      if (live.has(partition)) live.set(partition, mode);
      return;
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
      } catch (cause) {
        await stop(partition, { cause });
        throw new Error("Could not provision the Desktop launch cookie.", { cause });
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
      const failed = results.find(result => result.status === "rejected");
      if (failed) throw new Error("Local access switch incomplete.", { cause: (failed as PromiseRejectedResult).reason });
      return { localAccess };
    }),
  };
}
