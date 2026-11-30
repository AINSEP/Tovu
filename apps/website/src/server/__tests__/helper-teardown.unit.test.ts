import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Server } from "node:http";
import { once } from "node:events";
import ts from "typescript";
import { startStubProviderServer } from "./helpers/stub-provider-server.js";
import { onTeardown } from "#src/__tests__/fixtures/teardown";
import { createSiteShutdown } from "./helpers/unrun-site-lifecycle.js";

for (const fault of ["work", "remove", "close", "http-close", "late-readiness", "login", "init", "boot", "compose", "configure", "readiness", "none"]) {
  test(`site helper closes server and DB and restores fixtures after ${fault === "none" ? "successful boot" : `${fault} failure`}`, async () => {
    // The child is expected to fail on the injected error; its cleanup must still complete.
    const env: NodeJS.ProcessEnv = { ...process.env, TEARDOWN_FAULT: fault };
    delete env.NODE_TEST_CONTEXT;
    const result = await promisify(execFile)(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", "--test-timeout=120000",
      fileURLToPath(new URL("./helper-teardown.fixture.ts", import.meta.url))], {
      env, timeout: 15_000,
    }).then(output => ({ ...output, code: 0 }), error => ({ stdout: error.stdout as string, stderr: error.stderr as string, code: error.code }));
    assert.equal(result.code, fault === "none" ? 0 : 1, result.stderr);
    const early = ["init", "boot", "compose", "configure", "readiness"].includes(fault);
    const markers = ["parent removed", "socket removed", "socket env: original"];
    if (!["init", "boot"].includes(fault)) markers.push("database closed");
    if (!early) markers.push("server closed");
    for (const marker of markers) {
      assert.ok(result.stdout.includes(marker), `missing ${marker}: ${result.stdout}`);
    }
    if (!early) assert.ok(result.stdout.indexOf("server closed") < result.stdout.indexOf("database closed"), "HTTP must close before a DB teardown error can skip its hook");
    if (!["init", "boot"].includes(fault)) {
      assert.ok(result.stdout.indexOf("database closed") < result.stdout.indexOf("parent removed"), "the database must close before removing its site folder");
    }
    if (fault === "work") {
      assert.match(result.stdout, /background boot failed/);
      assert.ok(result.stdout.includes("sibling work settled"), result.stdout);
      assert.ok(result.stdout.indexOf("sibling work settled") < result.stdout.indexOf("database closed"), result.stdout);
    }
    if (early) assert.match(result.stdout, new RegExp(`${fault} failed`));
    if (fault === "remove") assert.match(result.stdout, /fixture removal failed/);
    if (fault === "close") assert.match(result.stdout, /database close failed/);
    if (fault === "login") assert.match(result.stdout, /login failed after listening/);
    if (fault === "http-close") assert.match(result.stdout, /HTTP close failed/);
    if (fault === "late-readiness") assert.match(result.stdout, /late readiness failed/);
  });
}

// Use the existing fixture's effect-injection seam to execute the actual declaration without
// loading the server composition. Assertions target resource state and promise completion.
function helper(name: string, relativeFile: string, bindings: Record<string, unknown>) {
  const source = ts.createSourceFile("helper.ts", readFileSync(new URL(relativeFile, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)!;
  const code = ts.transpileModule(`return (${declaration.getText(source).replace(/^export /, "")});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return new Function(...Object.keys(bindings), code)(...Object.values(bindings));
}

for (const failure of ["prepare", "kernel", "none"]) {
  test(`prepared content DB transfers ownership only after ${failure === "none" ? "successful preparation" : `${failure} failure`}`, async () => {
    let open = true;
    const db = { $client: { close: () => { open = false; } } };
    const error = new Error(`${failure} failed`);
    const openPrepared = helper("openPreparedContentDb", "../../platform/db/sqlite/__tests__/helpers/open-prepared-content-db.ts", {
      openContentDb: () => db,
      contentKernel: () => { if (failure === "kernel") throw error; return {}; },
      prepareContentStore: async () => { if (failure === "prepare") throw error; },
      closeSqliteConnection: (opened: typeof db) => opened.$client.close(),
    });
    if (failure === "none") assert.equal(await openPrepared("fixture.db"), db);
    else await assert.rejects(openPrepared("fixture.db"), caught => caught === error);
    assert.equal(open, failure === "none", "failed setup must relinquish its database");
  });
}

test("readiness rejection waits for every sibling and retains all errors in declaration order", async () => {
  const drain = helper("drainBootReadiness", "./helpers/unrun-site-boot.ts", {});
  const first = new Error("first readiness failed"), second = new Error("second readiness failed");
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let settled = false;
  // The second listed failure happens first in time. Error selection remains deterministic.
  const draining = drain({ identityReady: pending.then(() => { throw first; }), settingsReady: Promise.reject(second), pluginRuntimeReady: pending })
    .then(() => { settled = true; return undefined; }, (error: unknown) => { settled = true; return error; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, "rejected while another boot write was still pending");
  } finally { release(); }
  const error = await draining;
  assert.ok(error instanceof AggregateError);
  assert.deepEqual(error.errors, [first, second]);
  assert.equal(error.errors[0], first);
  assert.equal(error.errors[1], second);
  assert.equal(error.cause, first, "the first listed failure remains the primary cause");
});

test("reboot fixture reports background boot failure after closing HTTP and its store", async () => {
  const events: string[] = [];
  const failure = new Error("background reboot failed");
  const server = {
    listening: true,
    closeAllConnections: () => { events.push("connections"); },
    close: (done: () => void) => { events.push("http"); done(); },
  };
  const serve = helper("serve", "./integration/site-reboot-persistence.unrun.integration.test.ts", {
    path: { join: (...parts: string[]) => parts.join("/"), basename: () => "site" },
    bootSiteDir: async () => ({ workspaceId: "ws" }),
    resolveSiteDatabasePaths: () => ({ contentDbPath: "resolved/content.db" }),
    createSiteRouteDeps: async () => ({ workspaceId: "ws" }),
    createApp: (_deps: unknown, { onBootWork }: { onBootWork(input: { work: Promise<void> }): void }) => {
      const work = Promise.reject(failure);
      void work.catch(() => {});
      onBootWork({ work });
    },
    createServer: () => server,
    listen: async () => "http://fixture",
    loginAsOwner: async () => "cookie",
    drainBootReadiness: async () => { events.push("readiness"); },
    closeSiteDirBoot: async () => { events.push("store"); },
    createSiteShutdown,
  });
  const site = await serve({ siteDir: "site" });
  events.length = 0;
  await assert.rejects(site.stop(), error => error === failure);
  assert.deepEqual(events, ["connections", "http", "readiness", "store"]);
});

test("reboot fixture preserves a login error when closing the store also fails", async () => {
  const loginError = new Error("login failed after listening");
  const closeError = new Error("database close failed");
  const serve = helper("serve", "./integration/site-reboot-persistence.unrun.integration.test.ts", {
    path: { join: (...parts: string[]) => parts.join("/"), basename: () => "site" },
    bootSiteDir: async () => ({ workspaceId: "ws" }),
    resolveSiteDatabasePaths: () => ({ contentDbPath: "resolved/content.db" }),
    createSiteRouteDeps: async () => ({ workspaceId: "ws" }),
    createApp: () => ({}),
    createServer: () => ({ listening: true, closeAllConnections: () => {}, close: (done: () => void) => done() }),
    listen: async () => "http://fixture",
    loginAsOwner: async () => { throw loginError; },
    drainBootReadiness: async () => {},
    closeSiteDirBoot: async () => { throw closeError; },
    createSiteShutdown,
  });
  await assert.rejects(serve({ siteDir: "site" }), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [loginError, closeError]);
    return true;
  });
});

for (const [name, file, dialect] of [
  ["freshSite", "site-reboot-persistence", "pglite"],
  ["freshPgliteSite", "pglite-boot-owner", undefined],
] as const) {
  test(`${name} removes fixtures only after a failing store close`, async () => {
    const hooks: Array<() => unknown> = [];
    const t = { after: (hook: () => unknown) => { hooks.push(hook); } };
    const events: string[] = [];
    const closeError = new Error("store close failed");
    const env: Record<string, string> = { socket: "original" };
    const fresh = helper(name, `./integration/${file}.unrun.integration.test.ts`, {
      os: { tmpdir: () => "/fixture" },
      path: { join: (...parts: string[]) => parts.join("/") },
      fs: { mkdtempSync: () => "/fixture/site-parent", rmSync: (dir: string) => { events.push(dir); } },
      process: { env }, PG_SOCKET_ENV: "socket", PGLITE_DATA_DIR_NAME: "pglite", PGLITE_SOCKET_FILE: "pg.sock",
      defaultPgliteSocketDir: () => "/fixture/socket-dir",
      initSite: async () => {}, onTeardown,
    });
    await fresh({ t, dialect });
    onTeardown({ t, step: () => { events.push("store closed"); throw closeError; } });
    assert.equal(hooks.length, 1, "all cleanup must share one failure-resilient hook");
    await assert.rejects(Promise.resolve().then(hooks[0]), error => error === closeError);
    assert.deepEqual(events, ["store closed", "/fixture/site-parent", "/fixture/socket-dir"]);
    assert.equal(env.socket, "original");
  });
}

test("provider stub binds exactly the loopback address advertised to callers", async t => {
  const listens: unknown[][] = [];
  t.mock.method(Server.prototype, "listen", function(this: Server, ...args: unknown[]) {
    listens.push(args);
    setImmediate(() => this.emit("listening"));
    return this;
  });
  t.mock.method(Server.prototype, "address", () => ({ address: "127.0.0.1", family: "IPv4", port: 43210 }));
  const baseUrl = await startStubProviderServer(t, () => ({ status: 200, body: "ok" }));
  assert.equal(baseUrl, "http://127.0.0.1:43210");
  assert.deepEqual(listens, [[0, "127.0.0.1"]]);
});

test("reboot fixture binds exactly the loopback address advertised to callers", async t => {
  const listens: unknown[][] = [];
  t.mock.method(Server.prototype, "listen", function(this: Server, ...args: unknown[]) {
    listens.push(args);
    setImmediate(() => this.emit("listening"));
    return this;
  });
  t.mock.method(Server.prototype, "address", () => ({ address: "127.0.0.1", family: "IPv4", port: 43210 }));
  const listen = helper("listen", "./integration/site-reboot-persistence.unrun.integration.test.ts", { once });
  assert.equal(await listen({ server: new Server() }), "http://127.0.0.1:43210");
  assert.deepEqual(listens, [[0, "127.0.0.1"]]);
});
