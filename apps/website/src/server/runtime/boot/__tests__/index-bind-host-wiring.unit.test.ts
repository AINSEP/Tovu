import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

/**
 * @file LAN-bind plan (2026-09-23), Slice 2: `index.ts` — the container/server entry point
 * (`npm run dev`/`dev:server`, `npm start`, Docker/Fly/Render's own CMD) — keeps its existing
 * default (Node's own all-interfaces bind) but must now honour an operator's `TOVU_HOST`, same as
 * `tovu serve` already does (Slice 1's `serve.ts`/`@jini-ai/devops/local-dev`'s `resolveBindHost`).
 *
 * `index.ts` is the one real top-level boot path — it is never imported by a test (its own file
 * header says so), and it runs a real `app.listen()` the moment it is imported, so there is no
 * lighter seam than reading its own source for this. Same shape and same reasoning as
 * `serve-command-wiring.unit.test.ts`'s coverage of `pinServedSiteDirIntoEnv`/`app.listen(port,
 * host)` in `serve.ts`.
 */

const INDEX_TS_PATH = path.resolve(import.meta.dirname, "../../../../index.ts");

function readSource(): string {
  return fs.readFileSync(INDEX_TS_PATH, "utf8");
}

test("index.ts resolves TOVU_HOST via resolveBindHost({ raw: bootEnv.TOVU_HOST, fallback: undefined, source: \"--host/TOVU_HOST\", invalidHost: ({ message }) => new ValidationError({ message }) }) -- undefined is its OWN existing all-interfaces default, unchanged", () => {
  const source = readSource();
  assert.ok(
    source.includes("resolveBindHost({ raw: bootEnv.TOVU_HOST, fallback: undefined, source: \"--host/TOVU_HOST\", invalidHost: ({ message }) => new ValidationError({ message }) })"),
    "index.ts no longer resolves TOVU_HOST with resolveBindHost({ raw: bootEnv.TOVU_HOST, fallback: undefined, source: \"--host/TOVU_HOST\", invalidHost: ({ message }) => new ValidationError({ message }) }) -- deleting or " +
      "rewording that call silently reverts every container/server boot to ignoring TOVU_HOST entirely " +
      "(see ADS-memory/.local-artifacts/lan-bind-plan-2026-09-23.md). index.ts has no --host flag, so it passes " +
      "the env value directly (read through readWebsiteBootEnv's schema), unlike serve.ts's input.host ?? bootEnv.TOVU_HOST."
  );
  // Parse the declaration itself: comments and an unused resolver call cannot satisfy it.
  const ast = ts.createSourceFile(INDEX_TS_PATH, source, ts.ScriptTarget.Latest, true);
  const bindings: ts.VariableDeclaration[] = [];
  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "bindHost") bindings.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(bindings.length, 1);
  // The resolver consumes the validated, once-read environment rather than rereading process.env.
  const envReads = callsMatching(ast, call => call.expression.getText(ast) === "readTovuBootEnv");
  assert.equal(envReads.length, 1);
  const envInput = envReads[0]!.arguments[0];
  assert.ok(envInput && ts.isObjectLiteralExpression(envInput));
  const envProperty = envInput.properties.find(property => property.name?.getText(ast) === "env");
  assert.ok(envProperty && ts.isPropertyAssignment(envProperty));
  assert.equal(envProperty.initializer.getText(ast), "process.env");
  const snapshotReads = callsMatching(ast, call => call.expression.getText(ast) === "readWebsiteBootEnv");
  assert.equal(snapshotReads.length, 1);
  const snapshotDeclaration = snapshotReads[0]!.parent;
  assert.ok(ts.isVariableDeclaration(snapshotDeclaration));
  assert.equal(snapshotDeclaration.name.getText(ast), "bootEnv");
  const initializer = bindings[0].initializer;
  assert.ok(initializer && ts.isCallExpression(initializer));
  assert.equal(initializer.expression.getText(ast), "resolveBindHost");
  assert.deepEqual(initializer.arguments.map((argument) => argument.getText(ast)), ['{ raw: bootEnv.TOVU_HOST, fallback: undefined, source: "--host/TOVU_HOST", invalidHost: ({ message }) => new ValidationError({ message }) }']);
});

function parseIndex(): ts.SourceFile {
  return ts.createSourceFile(INDEX_TS_PATH, readSource(), ts.ScriptTarget.Latest, true);
}

function callsMatching(ast: ts.SourceFile, matches: (call: ts.CallExpression) => boolean): ts.CallExpression[] {
  const found: ts.CallExpression[] = [];
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && matches(node)) found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return found;
}

// bebc5736f replaced the two `.listen(port, bindHost, onListening)` calls (one per TLS branch) with
// ONE `server` (HTTPS or HTTP) bound once; the bind itself is `reserveBootListener`, tested against a
// real socket in `boot-listener.unit.test.ts`. What only index.ts's source can show is that it hands
// that ONE server the resolved `bindHost`, and that no other `.listen()` bypasses it.
test("index.ts binds its one boot server through reserveBootListener with the resolved bindHost", () => {
  const ast = parseIndex();
  const reserves = callsMatching(ast, (call) => call.expression.getText(ast) === "reserveBootListener");
  assert.equal(reserves.length, 1);
  const [required] = reserves[0].arguments;
  assert.ok(required && ts.isObjectLiteralExpression(required));
  const properties = Object.fromEntries(
    required.properties.map((property) => {
      assert.ok(ts.isShorthandPropertyAssignment(property) || ts.isPropertyAssignment(property));
      const value = ts.isShorthandPropertyAssignment(property) ? property.name : property.initializer;
      return [property.name.getText(ast), value.getText(ast)];
    }),
  );
  assert.deepEqual(properties, { server: "server", port: "port", bindHost: "bindHost" });
});

test("index.ts calls no .listen() of its own -- neither TLS branch can bind around reserveBootListener", () => {
  const ast = parseIndex();
  const listens = callsMatching(
    ast,
    (call) => ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "listen",
  );
  assert.deepEqual(listens.map((call) => call.getText(ast)), []);
});

const SERVE_TS_PATH = path.resolve(import.meta.dirname, "../../../../cli/commands/serve.ts");
const SERVE_LISTEN_TS_PATH = path.resolve(import.meta.dirname, "../../../../cli/commands/serve-listen.ts");

function parseFile(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

function namedCalls(ast: ts.SourceFile, name: string): ts.CallExpression[] {
  return callsMatching(ast, (call) => call.expression.getText(ast) === name);
}

function pinFields(ast: ts.SourceFile, pins: ts.CallExpression[]): Record<string, string>[] {
  return pins.map((pin) => {
    const required = pin.arguments[0];
    assert.ok(required && ts.isObjectLiteralExpression(required));
    return Object.fromEntries(required.properties.map((property) => {
      assert.ok(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property));
      return [property.name.getText(ast), (ts.isPropertyAssignment(property) ? property.initializer : property.name).getText(ast)];
    }));
  });
}

function functionNamed(ast: ts.SourceFile, name: string): ts.FunctionDeclaration {
  const found = ast.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(found, `${path.basename(ast.fileName)} must declare ${name}`);
  return found;
}

function within(outer: ts.Node, inner: ts.Node): boolean {
  return outer.pos <= inner.pos && inner.end <= outer.end;
}

test("index.ts pins composition, callback and actual listener origins in their owning boot phases", () => {
  const ast = parseIndex();
  const pins = namedCalls(ast, "pinSiteListenerOrigin");
  assert.deepEqual(pinFields(ast, pins), [
    { scheme: 'devTls.active ? "https" : "http"', host: "bindHost", port: "port" },
    { scheme: 'devTls.active ? "https" : "http"', host: "bindHost", port: "port" },
    { scheme: 'devTls.active ? "https" : "http"', host: "bindHost", port: "address.port" },
  ]);
  const composition = callsMatching(ast, (call) => ["createRouteDeps", "createSiteRouteDeps"].includes(call.expression.getText(ast)));
  assert.equal(composition.length, 2);
  for (const consumer of composition) assert.ok(pins[0]!.pos < consumer.pos, "composition must consume the initial listener pin");
  const actual = pins.at(-1)!;
  const listeners = callsMatching(ast, (call) => call.expression.getText(ast) === "reserveBootListener" ||
    (ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "listen"));
  assert.equal(listeners.length, 1);
  for (const listener of listeners) assert.ok(listener.pos < actual.pos, "actual port must follow listener binding");
  const callbacks = namedCalls(ast, "startSiteDaemonListener");
  assert.equal(callbacks.length, 1);
  assert.ok(within(callbacks[0]!, pins[1]!), "callback owns the second configured-origin pin");
  const daemons = namedCalls(ast, "startAssistantDaemon");
  assert.equal(daemons.length, 1);
  assert.ok(actual.pos < daemons[0]!.pos, "daemon must consume the actual listener pin");
});

// 44d1b7a27b split `serveBootedSite` under the 50-line limit: the configured-origin pin and composition
// stay in serve.ts, while binding and every post-bind phase moved to serve-listen.ts. Source order
// across two files proves nothing, so each phase is pinned inside the function that owns it.
test("serve.ts pins the configured origin before composing the site and handing off to the listener", () => {
  const ast = parseFile(SERVE_TS_PATH);
  const pins = namedCalls(ast, "pinSiteListenerOrigin");
  assert.deepEqual(pinFields(ast, pins), [{ scheme: '"http"', host: "host", port: "port" }]);
  const booted = functionNamed(ast, "serveBootedSite");
  assert.ok(within(booted, pins[0]!));
  const [compose] = namedCalls(ast, "createServeRouteDeps").filter((call) => within(booted, call));
  const [handoff] = namedCalls(ast, "serveListening").filter((call) => within(booted, call));
  assert.ok(compose && pins[0]!.pos < compose.pos, "composition must consume the initial listener pin");
  assert.ok(handoff && compose.pos < handoff.pos, "the listener binds only after composition");
  assert.equal(callsMatching(ast, (call) => ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "listen").length, 0);
  assert.equal(namedCalls(ast, "createSiteRouteDeps").length, 1);
  assert.ok(within(functionNamed(ast, "createServeRouteDeps"), namedCalls(ast, "createSiteRouteDeps")[0]!));
});

test("serve-listen.ts pins the actual listener origin once bound, before the callback and the daemon consume it", () => {
  const ast = parseFile(SERVE_LISTEN_TS_PATH);
  const pins = namedCalls(ast, "pinSiteListenerOrigin");
  assert.deepEqual(pinFields(ast, pins), [{ scheme: '"http"', host: "host", port: '(server.address() as import("node:net").AddressInfo).port' }]);
  const listening = functionNamed(ast, "onListening");
  const actual = pins[0]!;
  assert.ok(within(listening, actual), "the actual origin is pinned only after the listener is bound");
  const listens = callsMatching(ast, (call) => ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "listen");
  assert.equal(listens.length, 2);
  for (const listen of listens) assert.ok(within(functionNamed(ast, "listenOnce"), listen));
  const onListening = namedCalls(ast, "onListening");
  assert.equal(onListening.length, 1);
  const listeningEvent = callsMatching(ast, (call) => call.expression.getText(ast) === "server.once" && call.arguments[0]?.getText(ast) === '"listening"');
  assert.ok(listeningEvent.length === 1 && within(listeningEvent[0]!, onListening[0]!), "onListening runs from the listening event");
  const [callback] = namedCalls(ast, "startSiteDaemonListener");
  assert.ok(callback && within(listening, callback) && actual.pos < callback.pos, "callback consumes the actual listener origin");
  const [launch] = namedCalls(ast, "launchAssistantDaemon");
  assert.ok(launch && within(listening, launch) && actual.pos < launch.pos, "daemon must consume the actual listener pin");
  assert.match(callback.getText(ast), /siteApiOrigin/);
  assert.match(launch.getText(ast), /siteApiOrigin/);
  assert.equal(namedCalls(ast, "startAssistantDaemon").length, 1);
  assert.ok(within(functionNamed(ast, "launchAssistantDaemon"), namedCalls(ast, "startAssistantDaemon")[0]!));
  assert.match(namedCalls(ast, "startAssistantDaemon")[0]!.arguments[0]!.getText(ast), /siteApiOrigin/);
  for (const listen of listens) assert.ok(listen.pos < onListening[0]!.pos);
});
