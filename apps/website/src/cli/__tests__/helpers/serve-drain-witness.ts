import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { createNodeIpcChannel } from "@jini-ai/sidecar/supervisor/node";
import { DESKTOP_AGENT_SERVICE_ENV } from "@tovu/contracts/startup-secret-keys";
import { daemonControlRequest } from "@tovu/contracts/daemon-connection";
import { isolatedCatalogEnv } from "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { resolveSiteDatabasePaths } from "../../../platform/site-dir/site-databases.js";
import { removeFixtureTree } from "./remove-fixture-tree.js";

export type DrainStop = "stdin-eof" | "SIGTERM" | "SIGINT";
export type DrainEvent = {
  tovuDrain: true; phase: string; workspaceId?: string; probeOpen?: boolean;
  scopeRetired?: boolean; saveCommitted?: boolean;
};
type Exit = { code: number | null; signal: NodeJS.Signals | null };

function barrier(_required = {}, _optional = {}) {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

/** Retain bounded phase/diagnostic evidence so fast IPC cannot race a later observer. */
class DrainMonitor {
  readonly phases: DrainEvent[] = [];
  readonly changes = new EventEmitter();
  readonly closed: Promise<Exit>;
  diagnostics = "";
  exit: Exit | undefined;

  constructor({ child }: { child: ChildProcess }) {
    child.on("message", message => {
      if (message && typeof message === "object" && "tovuDrain" in message && message.tovuDrain === true) {
        this.record({ event: message as DrainEvent });
      }
    });
    for (const stream of [child.stdout, child.stderr]) stream?.on("data", chunk => {
      this.diagnostics = (this.diagnostics + String(chunk)).slice(-16_000);
    });
    child.once("error", error => { this.diagnostics = (this.diagnostics + error.message).slice(-16_000); });
    this.closed = new Promise(resolve => child.once("close", (code, signal) => {
      this.exit = { code, signal }; this.changes.emit("change"); resolve(this.exit);
    }));
  }

  record({ event }: { event: DrainEvent }, _optional = {}): void {
    this.phases.push(event);
    this.changes.emit("change");
  }

  waitFor({ phase }: { phase: string }, { timeoutMs = 60_000 } = {}): Promise<DrainEvent> {
    return new Promise((resolve, reject) => {
      const done = (event?: DrainEvent, error?: Error) => {
        clearTimeout(timer); this.changes.removeListener("change", check);
        if (error) reject(error); else resolve(event!);
      };
      const check = () => {
        const event = this.phases.find(event => event.phase === phase);
        if (event) done(event);
        else if (this.exit) done(undefined, new Error(`Serve exited before ${phase}: ${JSON.stringify(this.exit)}\n${this.diagnostics}`));
      };
      const timer = setTimeout(() => done(undefined, new Error(`Serve did not reach ${phase} within ${timeoutMs}ms.\n${this.diagnostics}`)), timeoutMs);
      this.changes.on("change", check); check();
    });
  }
}

/** OS port allocation is only a hint; a conflicting bind is reported by the real serve boot. */
async function freePort(_required = {}, _optional = {}): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The shutdown fixture could not allocate its loopback port.");
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

function sendCommand({ child, command }: { child: ChildProcess; command: string }, _optional = {}): Promise<void> {
  return new Promise((resolve, reject) => child.send({ tovuDrainCommand: command }, error => error ? reject(error) : resolve()));
}

/** A real IPC transport with a fake desktop scope owner. Retirement acknowledgement is gated. */
function desktopParent({ child, monitor, siteDir }: { child: ChildProcess; monitor: DrainMonitor; siteDir: string }, _optional = {}) {
  const acknowledge = barrier();
  // Mirror the launched-child binding: default workspace IDs are values, never shared keys.
  const scopeKey = path.resolve(siteDir);
  const scopes = new Map<string, string>();
  const operations: string[] = [];
  const channel = createNodeIpcChannel({ peer: child }, { handle: async payload => {
    const request = daemonControlRequest.parse(payload);
    operations.push(request.operation);
    if (request.operation === "register") {
      if (scopes.has(scopeKey)) throw new Error("The shutdown fixture tried to register its scope twice.");
      scopes.set(scopeKey, request.siteId);
      return { url: "http://127.0.0.1:1/s/drain-fixture", token: "drain-fixture-capability", pid: process.pid };
    }
    if (request.operation !== "withdraw" || scopes.get(scopeKey) !== request.siteId) throw new Error("The shutdown fixture requested an unknown scope operation.");
    monitor.record({ event: { tovuDrain: true, phase: "withdraw-requested" } });
    await acknowledge.promise;
    scopes.delete(scopeKey);
    // IPC preserves send order: this marker reaches the child before the channel's reply.
    await sendCommand({ child, command: "scope-retired" });
    return {};
  } });
  return { channel, acknowledge, operations };
}

async function closedWithin({ monitor }: { monitor: DrainMonitor }, { timeoutMs = 10_000 } = {}): Promise<Exit> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([monitor.closed, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Serve did not close within ${timeoutMs}ms.\n${monitor.diagnostics}`)), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

function databaseEvidence({ dir }: { dir: string }, _optional = {}) {
  const { contentDbPath, chatDbPath } = resolveSiteDatabasePaths({ dir });
  // Child env deliberately has no journal relocation; do not consult the parent's ambient env.
  const journal = path.join(path.dirname(contentDbPath), "ops", "database-journal.db");
  const files = [contentDbPath, chatDbPath, journal];
  for (const file of files) if (!fs.existsSync(file)) throw new Error(`The shutdown fixture did not create ${path.basename(file)}.`);
  const remainingSidecars = files.flatMap(file => ["-wal", "-shm"].filter(suffix => fs.existsSync(`${file}${suffix}`)).map(suffix => `${path.basename(file)}${suffix}`));
  // Reading the original could replay a surviving WAL and conceal an unclean close.
  const copy = `${contentDbPath}.main-only`;
  fs.copyFileSync(contentDbPath, copy);
  const db = new Database(copy, { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare("SELECT title FROM posts WHERE title = ? LIMIT 1").get("T03 save admitted before Stop") as { title: string } | undefined;
    return { remainingSidecars, savedTitle: row?.title };
  } finally { db.close(); }
}

async function exerciseStop({ child, monitor, parent, port, stop, dir }: {
  child: ChildProcess; monitor: DrainMonitor; parent: ReturnType<typeof desktopParent>; port: number; stop: DrainStop; dir: string;
}, _optional = {}) {
  const ready = await monitor.waitFor({ phase: "ready" });
  const saving = fetch(`http://127.0.0.1:${port}/__tovu_drain_fixture/save`, { method: "POST", signal: AbortSignal.timeout(15_000) })
    .then(async response => ({ status: response.status, body: await response.text() }));
  // Attach a rejection handler immediately; the awaited phase may fail before the HTTP request.
  void saving.catch(() => {});
  await monitor.waitFor({ phase: "save-entered" });
  if (stop === "stdin-eof") child.stdin!.end(); else child.kill(stop);
  await monitor.waitFor({ phase: "workers-draining" });
  await monitor.waitFor({ phase: "save-committed" });
  const save = await saving;
  await monitor.waitFor({ phase: "withdraw-requested" });
  await sendCommand({ child, command: "probe-store" });
  const probe = await monitor.waitFor({ phase: "store-probed" });
  const walBeforeClose = fs.existsSync(`${resolveSiteDatabasePaths({ dir }).contentDbPath}-wal`);
  parent.acknowledge.resolve();
  const closing = await monitor.waitFor({ phase: "store-close-start" });
  const exit = await closedWithin({ monitor });
  return { workspaceId: ready.workspaceId, saveStatus: save.status, saveBody: save.body, probeOpen: probe.probeOpen, walBeforeClose,
    closeObservation: { scopeRetired: closing.scopeRetired, saveCommitted: closing.saveCommitted }, exit };
}

/** Source-process witness only. Published Jini handles shutdown and transport; Tovu boots itself. */
export async function witnessServeDrain({ stop }: { stop: DrainStop }, _optional = {}) {
  const port = await freePort({});
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-serve-drain-"));
  const dir = path.join(root, "site");
  const fixture = fileURLToPath(new URL("../fixtures/serve-drain-child.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", "tsx", fixture, dir, String(port)], {
    stdio: ["pipe", "pipe", "pipe", "ipc"],
    // Owner credentials, relocation overrides and startup-IPC flags must not enter the fixture.
    env: { ...isolatedCatalogEnv, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      PATHEXT: process.env.PATHEXT, TEMP: root, TMP: root, TMPDIR: root,
      // Follow the CLI integration neighbours: child V8 images must not corrupt parent coverage.
      NODE_V8_COVERAGE: path.join(root, "worker-coverage"),
      TOVU_SITE_DIR: dir, TOVU_STOP_ON_STDIN_EOF: stop === "stdin-eof" ? "1" : "0", [DESKTOP_AGENT_SERVICE_ENV]: "1",
      TOVU_ADMIN_ASSISTANT: "on", TOVU_HOST: "127.0.0.1", NODE_ENV: "test" },
  });
  const monitor = new DrainMonitor({ child });
  let parent: ReturnType<typeof desktopParent> | undefined;
  try {
    parent = desktopParent({ child, monitor, siteDir: dir });
    const execution = await exerciseStop({ child, monitor, parent, port, stop, dir });
    return { ...execution, ...databaseEvidence({ dir }), operations: [...parent.operations],
      phases: monitor.phases.map(event => event.phase), diagnostics: monitor.diagnostics };
  } finally {
    parent?.acknowledge.resolve();
    parent?.channel.dispose({});
    if (!monitor.exit) child.kill("SIGKILL");
    // A failed reap retains the fixture; deleting underneath a live writer would hide the failure.
    await closedWithin({ monitor });
    removeFixtureTree(root);
  }
}
