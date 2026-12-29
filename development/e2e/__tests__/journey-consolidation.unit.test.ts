import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const root = path.resolve(import.meta.dirname, "../../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const original = readdirSync(path.join(root, "development/e2e"))
  .filter((name) => name.endsWith(".spec.ts") && name !== "desktop-shell.spec.ts");

// Fails on the pre-migration tree. These are collection/ownership invariants, not selector mocks.
test("all web bug pins are collected once by the journeys harness", () => {
  assert.equal(original.length, 0, `Unmigrated web specs: ${original.join(", ")}`);
  const files = readdirSync(path.join(root, "development/e2e/journeys")).filter((name) => name.endsWith(".pins.journey.ts"));
  assert.ok(files.length > 0);
  const source = files.map((name) => read(`development/e2e/journeys/${name}`)).join("\n");
  const retired = intents.filter((pin) => pin.superseded?.retired).length;
  assert.equal([...source.matchAll(/Migrated from .*\.spec\.ts/g)].length, 73 - retired);
  for (const name of files) {
    const code = read(`development/e2e/journeys/${name}`);
    assert.match(code, /support\/bug-pin-fixtures\.js/);
    const ast = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true);
    assert.equal((ast as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length, 0, name);
  }
});

test("live services are opt-in and old web configs are retired", () => {
  const config = read("development/playwright.journeys.config.ts");
  assert.match(config, /TOVU_E2E_REAL_SERVICES/);
  assert.match(config, /@real-service/);
  const configs = new Set(readdirSync(path.join(root, "development")));
  const retired = JSON.parse(read("development/e2e/__tests__/fixtures/retired-web-configs.json")) as string[];
  for (const name of retired) assert.ok(!configs.has(name), `Retired config remains: ${name}`);
  for (const name of ["playwright.desktop-journeys.config.ts", "playwright.desktop-shell.config.ts", "playwright.journeys.config.ts"]) assert.ok(configs.has(name));
  const pkg = JSON.parse(read("package.json"));
  for (const name of ["e2e:journeys", "e2e:journeys:real", "e2e:desktop", "e2e:desktop:app"]) assert.equal(typeof pkg.scripts[name], "string");
  assert.match(pkg.scripts["e2e:journeys:real"], /TOVU_E2E_REAL_SERVICES=1/);
  assert.match(read("apps/desktop/RELEASING.md"), /TOVU_E2E_DESKTOP_APP=.*npm run e2e:desktop:app/);
});

interface OriginalPin {
  name: string; destination: string; titles: string[]; comments: string[];
  superseded?: {
    reference: string;
    // Why a pin has no journey any more, or where a changed one's coverage went.
    retired?: string;
    note?: string;
    originalTitles?: string[];
    whyComments?: Array<{ hash: string; comment: string }>;
  };
}
const intents = JSON.parse(read("development/e2e/__tests__/fixtures/bug-pin-intents.json")) as OriginalPin[];

// Journeys split long describe bodies into same-file helpers, so what a wrapper registers, and the
// tags it hands down, follow the call and not the place the text sits.
function walkRegistrations<State>(root: ts.Node, initial: State, onCall: (call: ts.CallExpression, state: State) => State) {
  const open = new Set<ts.FunctionDeclaration>();
  function walk(node: ts.Node, state: State) {
    if (ts.isFunctionDeclaration(node)) return;
    let next = state;
    if (ts.isCallExpression(node)) {
      next = onCall(node, state);
      const helper = localHelper(node);
      if (helper?.body && !open.has(helper)) {
        open.add(helper);
        walk(helper.body, next);
        open.delete(helper);
      }
    }
    ts.forEachChild(node, (child) => walk(child, next));
  }
  walk(root, initial);
}

function localHelper(call: ts.CallExpression): ts.FunctionDeclaration | undefined {
  if (!ts.isIdentifier(call.expression)) return undefined;
  const name = call.expression.text;
  for (let scope: ts.Node | undefined = call.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    const found = scope.statements.find((statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (found) return found;
  }
  return undefined;
}

function registeredTitles(node: ts.Node, ast: ts.SourceFile): string[] {
  const result: string[] = [];
  walkRegistrations(node, undefined, (call) => {
    if (/^test(?:\.(?:skip|fixme|only))?$/.test(call.expression.getText(ast)) && call.arguments.length > 1) {
      const last = call.arguments.at(-1)!;
      if (ts.isArrowFunction(last) || ts.isFunctionExpression(last)) result.push(call.arguments[0].getText(ast));
    }
    return undefined;
  });
  return result;
}

function wrappersOf(ast: ts.SourceFile, pinName: string): ts.CallExpression[] {
  const title = JSON.stringify(`Bug pin: ${pinName.replace(".spec.ts", "")}`);
  const result: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.arguments[0]?.getText(ast) === title) result.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return result;
}

function commentHashes(ast: ts.SourceFile): Set<string> {
  const hashes = new Set<string>();
  function visit(node: ts.Node) {
    const ranges = [...(ts.getLeadingCommentRanges(ast.text, node.pos) ?? []), ...(ts.getTrailingCommentRanges(ast.text, node.end) ?? [])];
    for (const range of ranges) hashes.add(sha256(ast.text.slice(range.pos, range.end)));
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return hashes;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const parseJourney = (name: string) =>
  ts.createSourceFile(name, read(`development/e2e/journeys/${name}`), ts.ScriptTarget.Latest, true);

function pinProblems(pin: OriginalPin): string[] {
  const ast = parseJourney(pin.destination);
  const wrappers = wrappersOf(ast, pin.name);
  const expected = pin.superseded?.retired ? 0 : 1;
  if (wrappers.length !== expected) return [`${pin.name}: ${wrappers.length} registrations, expected ${expected}`];
  const problems: string[] = [];
  const titles = wrappers.flatMap((wrapper) => registeredTitles(wrapper, ast));
  if (!isDeepStrictEqual(titles, pin.titles)) {
    const missing = pin.titles.filter((title) => !titles.includes(title));
    const unlisted = titles.filter((title) => !pin.titles.includes(title));
    problems.push(`${pin.name}: test declarations differ from the reviewed list; missing ${JSON.stringify(missing)}, unlisted ${JSON.stringify(unlisted)}, registered ${JSON.stringify(titles)}`);
  }
  const hashes = commentHashes(ast);
  for (const hash of pin.comments) if (!hashes.has(hash)) problems.push(`${pin.name}: a reviewed comment was lost (${hash})`);
  if (pin.superseded) {
    if (pin.superseded.reference !== "ADS-memory/.local-artifacts/e2e-consolidation/STATIC-REVIEW.md") problems.push(`${pin.name}: unknown review reference`);
    for (const { hash, comment } of pin.superseded.whyComments ?? []) {
      if (sha256(comment) !== hash) problems.push(`${pin.name}: historical why text changed (${hash})`);
    }
  }
  return problems;
}

test("migration retains all pins, reviewed declaration revisions and why comments", () => {
  // Static review corrected intentionally superseded UI contracts after migration. Pin the
  // reviewed replacement text as strictly as the original, retaining historical why text too.
  assert.equal(intents.reduce((count, pin) => count + (pin.superseded?.originalTitles ?? pin.titles).length, 0), 282);
  assert.equal(intents.reduce((count, pin) => count + pin.titles.length, 0), 281);
  assert.deepEqual(intents.flatMap(pinProblems), []);
});

test("every known paid path carries the real-service tag", () => {
  const livePins = new Set(["admin-capability-discovery.spec.ts", "destructive-path.spec.ts", "surface-live-agent.spec.ts",
    "live-publish-e2e.spec.ts", "byok-google-live-smoke.spec.ts", "assistant-chat-regressions.spec.ts"]);
  const liveWrappers = new Set([...livePins].map((name) => JSON.stringify(`Bug pin: ${name.replace(".spec.ts", "")}`)));
  const untagged = new Set<string>();
  for (const destination of new Set(intents.map((pin) => pin.destination))) {
    const ast = parseJourney(destination);
    walkRegistrations(ast, false, (call, inherited) => {
      const callee = call.expression.getText(ast);
      if (!/^test(?:\.describe(?:\.serial)?)?$/.test(callee)) return inherited;
      const live = inherited || call.arguments.some((argument) => ts.isObjectLiteralExpression(argument) && /@real-service/.test(argument.getText(ast)));
      const title = call.arguments[0]?.getText(ast) ?? "";
      if (!live && (liveWrappers.has(title) || (callee === "test" && /LIVE AGENT:|LEVEL 3:|chat attaches/.test(title)))) {
        untagged.add(`${destination}: ${title}`);
      }
      return live;
    });
  }
  assert.deepEqual([...untagged], [], "Paid paths without the real-service tag");
});
