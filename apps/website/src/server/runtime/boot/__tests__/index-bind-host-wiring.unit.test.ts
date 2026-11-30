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
      "the validated boot snapshot, unlike serve.ts's input.host ?? process.env.TOVU_HOST."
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

for (const [entry, expectedPins, compositionCount] of [
  [INDEX_TS_PATH, [
    { scheme: 'devTls.active ? "https" : "http"', host: 'bindHost', port: 'port' },
    { scheme: 'devTls.active ? "https" : "http"', host: 'bindHost', port: 'port' },
    { scheme: 'devTls.active ? "https" : "http"', host: 'bindHost', port: 'address.port' },
  ], 2],
] as const) {
  test(`${path.basename(entry)} pins composition, callback and actual listener origins in their owning boot phases`, () => {
    const ast = ts.createSourceFile(entry, fs.readFileSync(entry, 'utf8'), ts.ScriptTarget.Latest, true);
    const pins = callsMatching(ast, call => call.expression.getText(ast) === 'pinSiteListenerOrigin');
    assert.equal(pins.length, expectedPins.length);
    const fields = pins.map(pin => {
      const required = pin.arguments[0];
      assert.ok(required && ts.isObjectLiteralExpression(required));
      return Object.fromEntries(required.properties.map(property => {
        assert.ok(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property));
        return [property.name.getText(ast), (ts.isPropertyAssignment(property) ? property.initializer : property.name).getText(ast)];
      }));
    });
    assert.deepEqual(fields, expectedPins);
    const composition = callsMatching(ast, call => ['createRouteDeps', 'createSiteRouteDeps'].includes(call.expression.getText(ast)));
    assert.equal(composition.length, compositionCount);
    for (const consumer of composition) assert.ok(pins[0]!.pos < consumer.pos, 'composition must consume the initial listener pin');
    const actual = pins.at(-1)!;
    const listeners = callsMatching(ast, call => call.expression.getText(ast) === 'reserveBootListener' ||
      (ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'listen'));
    assert.equal(listeners.length, entry === INDEX_TS_PATH ? 1 : 2);
    for (const listener of listeners) assert.ok(listener.pos < actual.pos, 'actual port must follow listener binding');
    const callbacks = callsMatching(ast, call => call.expression.getText(ast) === 'startSiteDaemonListener');
    assert.equal(callbacks.length, 1);
    if (entry === INDEX_TS_PATH) {
      assert.ok(callbacks[0]!.pos < pins[1]!.pos && pins[1]!.end < callbacks[0]!.end, 'callback owns the second configured-origin pin');
    } else {
      assert.ok(actual.pos < callbacks[0]!.pos, 'callback consumes the actual listener origin');
    }
    const daemons = callsMatching(ast, call => call.expression.getText(ast) === 'startAssistantDaemon');
    assert.equal(daemons.length, 1);
    assert.ok(actual.pos < daemons[0]!.pos, 'daemon must consume the actual listener pin');
  });
}

// Serve's listener phase moved into serve-listen.ts; compare order within the owning functions.
function functionSource({ ast, name }: { ast: ts.SourceFile; name: string }, _optional = {}): ts.SourceFile {
  const owner = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(owner && ts.isFunctionDeclaration(owner) && owner.body, name);
  return ts.createSourceFile(ast.fileName, owner.body.getText(ast), ts.ScriptTarget.Latest, true);
}

test('serve.ts pins composition, callback and actual listener origins in their owning boot phases', () => {
  const read = ({ file }: { file: string }) => ts.createSourceFile(file, fs.readFileSync(path.resolve(import.meta.dirname, '../../../../cli/commands', file), 'utf8'), ts.ScriptTarget.Latest, true);
  const bootAst = read({ file: 'serve.ts' }), listenAst = read({ file: 'serve-listen.ts' });
  const boot = functionSource({ ast: bootAst, name: 'serveBootedSite' });
  const listening = functionSource({ ast: listenAst, name: 'onListening' });
  const binding = functionSource({ ast: listenAst, name: 'listenOnce' });
  const calls = ({ ast, name }: { ast: ts.SourceFile; name: string }) => callsMatching(ast, call => call.expression.getText(ast) === name);
  assert.equal(callsMatching(bootAst, call => ['createRouteDeps', 'createSiteRouteDeps'].includes(call.expression.getText(bootAst))).length, 1);
  assert.equal(calls({ ast: bootAst, name: 'pinSiteListenerOrigin' }).length + calls({ ast: listenAst, name: 'pinSiteListenerOrigin' }).length, 2);
  const initial = calls({ ast: boot, name: 'pinSiteListenerOrigin' });
  assert.equal(initial.length, 1);
  assert.equal(initial[0]!.arguments[0]!.getText(boot), '{ scheme: "http", host, port }');
  for (const name of ['createServeRouteDeps', 'serveListening']) {
    const consumer = calls({ ast: boot, name: name });
    assert.equal(consumer.length, 1);
    assert.ok(initial[0]!.pos < consumer[0]!.pos, `${name} consumes the configured origin`);
  }
  const actual = calls({ ast: listening, name: 'pinSiteListenerOrigin' });
  assert.equal(actual.length, 1);
  assert.equal(actual[0]!.arguments[0]!.getText(listening), '{ scheme: "http", host, port: (server.address() as import("node:net").AddressInfo).port }');
  for (const name of ['startSiteDaemonListener', 'launchAssistantDaemon']) {
    const consumer = calls({ ast: listening, name: name });
    assert.equal(consumer.length, 1);
    assert.ok(actual[0]!.pos < consumer[0]!.pos, `${name} consumes the actual origin`);
    assert.match(consumer[0]!.getText(listening), /siteApiOrigin/);
  }
  const listeners = callsMatching(binding, call => ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'listen');
  assert.equal(listeners.length, 2);
  const onListening = calls({ ast: binding, name: 'onListening' });
  assert.equal(onListening.length, 1);
  for (const listener of listeners) assert.ok(listener.pos < onListening[0]!.pos);
  assert.equal(callsMatching(bootAst, call => ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'listen').length, 0);
  const launch = functionSource({ ast: listenAst, name: 'launchAssistantDaemon' });
  const daemon = calls({ ast: launch, name: 'startAssistantDaemon' });
  assert.equal(daemon.length, 1);
  assert.match(daemon[0]!.arguments[0]!.getText(launch), /siteApiOrigin/);
});
