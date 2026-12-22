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
      "the env value directly, unlike serve.ts's input.host ?? bootEnv.TOVU_HOST."
  );
  // `bootEnv` is index.ts's one validated read of process.env at module load (readTovuBootEnv).
  assert.ok(source.includes('const bootEnv = readWebsiteBootEnv();'), "index.ts reads TOVU_HOST from its validated boot env");
  assert.ok(source.includes('readTovuBootEnv({ env: process.env, scope: "website" })'), "the boot env is read from process.env");
  // Parse the declaration itself: comments and an unused resolver call cannot satisfy it.
  const ast = ts.createSourceFile(INDEX_TS_PATH, source, ts.ScriptTarget.Latest, true);
  const bindings: ts.VariableDeclaration[] = [];
  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "bindHost") bindings.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(bindings.length, 1);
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

/** The `{ key: source }` of a call's first object-literal argument. */
function requiredFields(ast: ts.SourceFile, call: ts.CallExpression): Record<string, string> {
  const required = call.arguments[0];
  assert.ok(required && ts.isObjectLiteralExpression(required));
  return Object.fromEntries(required.properties.map(property => {
    assert.ok(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property));
    return [property.name.getText(ast), (ts.isPropertyAssignment(property) ? property.initializer : property.name).getText(ast)];
  }));
}

function namedCalls(ast: ts.SourceFile, name: string): ts.CallExpression[] {
  return callsMatching(ast, call => call.expression.getText(ast) === name);
}

/** The one call of `name` in `ast`. */
function onlyCall(ast: ts.SourceFile, name: string): ts.CallExpression {
  const calls = namedCalls(ast, name);
  assert.equal(calls.length, 1, name);
  const [call] = calls;
  assert.ok(call);
  return call;
}

function parseAt(relative: string): ts.SourceFile {
  const file = path.resolve(import.meta.dirname, relative);
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

// be5749583a moved the listener's actual origin into `bindSiteListener` (it pins the bound socket's
// port and returns the origin), so the daemon callback reads `listener.origin` rather than owning a
// pin of its own. `advertisedHost` is `bindHost`, except "localhost" for a dev-supervised loopback.
test("index.ts pins composition, callback and actual listener origins in their owning boot phases", () => {
  const ast = parseIndex();
  const pins = namedCalls(ast, 'pinSiteListenerOrigin');
  assert.deepEqual(pins.map(pin => requiredFields(ast, pin)), [
    { scheme: 'devScheme', host: 'advertisedHost', port: 'port' },
    { scheme: 'devScheme', host: 'advertisedHost', port: 'address.port' },
  ]);
  const [initialPin, actualPin] = pins;
  assert.ok(initialPin && actualPin);
  assert.ok(onlyCall(ast, 'reserveBootListener').pos < initialPin.pos, 'the initial pin follows the listener reservation');
  const composition = callsMatching(ast, call => ['createRouteDeps', 'createSiteRouteDeps'].includes(call.expression.getText(ast)));
  assert.equal(composition.length, 2);
  for (const consumer of composition) assert.ok(initialPin.pos < consumer.pos, 'composition must consume the initial listener pin');
  const bind = onlyCall(ast, 'bindSiteListener');
  assert.deepEqual(requiredFields(ast, bind), { server: 'server', host: 'advertisedHost', scheme: 'devScheme' });
  const callback = onlyCall(ast, 'startSiteDaemonListener');
  assert.ok(bind.pos < callback.pos, 'the callback follows the bound-listener pin');
  assert.equal(requiredFields(ast, callback).publicOrigin, 'listener.origin');
  const daemon = onlyCall(ast, 'startAssistantDaemon');
  assert.ok(actualPin.pos < daemon.pos, 'daemon must consume the actual listener pin');
  assert.equal(requiredFields(ast, daemon).siteApiOrigin, 'siteApiOrigin');
});

// The serve path spans serve.ts (host/port resolution, initial pin, composition) and serve-listen.ts
// (the `.listen()` and its onListening callback, which binds, starts the callback, then the daemon).
test("serve.ts pins composition, callback and actual listener origins in their owning boot phases", () => {
  const serve = parseAt('../../../../cli/commands/serve.ts');
  const pin = onlyCall(serve, 'pinSiteListenerOrigin');
  assert.deepEqual(requiredFields(serve, pin), { scheme: '"http"', host: 'host', port: 'port' });
  assert.ok(pin.pos < onlyCall(serve, 'createServeRouteDeps').pos, 'composition must consume the initial listener pin');
  onlyCall(serve, 'createSiteRouteDeps');

  const listen = parseAt('../../../../cli/commands/serve-listen.ts');
  const listens = callsMatching(listen, call => ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'listen');
  assert.equal(listens.length, 2);
  const onListening = listen.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'onListening');
  const body = onListening?.body;
  assert.ok(body);
  const bind = onlyCall(listen, 'bindSiteListener');
  assert.deepEqual(requiredFields(listen, bind), { server: 'server', host: 'host', scheme: '"http"' });
  const callback = onlyCall(listen, 'startSiteDaemonListener');
  const launch = onlyCall(listen, 'launchAssistantDaemon');
  for (const call of [bind, callback, launch]) assert.ok(body.pos <= call.pos && call.end <= body.end, 'runs once the listener is bound');
  assert.ok(bind.pos < callback.pos && callback.pos < launch.pos, 'bind, then callback, then daemon');
  assert.equal(requiredFields(listen, callback).publicOrigin, 'siteApiOrigin');
  assert.equal(requiredFields(listen, onlyCall(listen, 'startAssistantDaemon')).siteApiOrigin, 'siteApiOrigin');
});
