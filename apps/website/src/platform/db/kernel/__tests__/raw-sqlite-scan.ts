import fs from "node:fs";
import path from "node:path";

import ts from "typescript";

/**
 * @file The scanner behind `no-raw-sqlite.boundary.test.ts`: which files talk SQLite directly,
 * how many times per rule, with comments blanked out first. See that test for the ratchet rules.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../../../..");
const SCAN_ROOTS = ["apps/website/src", "packages"];
export const BASELINE_PATH = path.join(import.meta.dirname, "raw-sqlite-baseline.json");

/** Where raw SQLite belongs, with the reason. Directory entries end in `/`. */
const ALLOWED: ReadonlyMap<string, string> = new Map([
  ["apps/website/src/platform/db/kernel/", "the storage kernel: drivers and dialect helpers are the one place a dialect is spelled"],
  // Shipped 2026-10-04 and auto-applied: its checksum is pinned in migrations/checksums.ts, and the
  // runner refuses to boot any database that recorded the old checksum (MigrationChecksumError).
  // Moving its PRAGMA/sqlite_master calls into kernel helpers would change those bytes, so the file
  // is frozen history, not code the ratchet can drive. Its runtime twin (forms'
  // submission-ip-retention-repo.ts) does use the kernel's listColumns helper.
  [
    "apps/website/src/platform/db/migrations/0006_submission_ip_retention.ts",
    "checksum-pinned shipped migration step (SQLite NOT NULL drop needs a table rebuild); its bytes can never change",
  ],
  ["apps/website/src/platform/db/migrations/0012_secrets_vault.ts",
    "checksum-pinned vault migration: SQLite parent rebuild and pointer triggers; frozen like 0006"],
  ["apps/website/src/platform/db/migrations/0020_vault_api_connection_kind.ts",
    "checksum-pinned vault migration: SQLite cannot alter a CHECK, so the vault is rebuilt like 0012; frozen like 0006"],
  ["apps/website/src/platform/db/migrations/project/0000_project_vault.ts",
    "checksum-pinned project vault DDL (owner 2026-10-25), frozen like 0012; preserve recorded checksums"],
  ["apps/website/src/platform/db/migrations/project/0001_project_credential_kinds.ts",
    "checksum-pinned project vault CHECK rebuild (owner 2026-10-25), frozen like 0020; preserve recorded checksums"],
  // Its checksum is pinned in migrations/checksums.ts, so it can't be edited: moving its raw SQL onto
  // the kernel would change the bytes and databases that recorded them would refuse to boot.
  ["apps/website/src/platform/db/migrations/chat/0004_chat_pinned.ts",
    "checksum-pinned shipped chat migration step; frozen like 0006"],
]);

const RULES: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  {
    id: "better-sqlite3-import",
    pattern: /(?:from\s*|require\(\s*|import\(\s*)["'](?:better-sqlite3|drizzle-orm\/better-sqlite3(?:\/[\w-]+)?)["']/g,
  },
  // A statement is always prepared FROM SQL text; a bare `.prepare()` is some other API's hook
  // (the boot lifecycle's `module.prepare()`), and an object-literal argument is a port call (the
  // secrets vault's `vault.prepare({ ... })`) — neither is better-sqlite3.
  { id: "prepare", pattern: /\.prepare\s*\(\s*[^\s){]/g },
  // Drizzle's better-sqlite3 terminals run synchronously; pg-core has none of them. (`Map#get`,
  // `Promise.all` always take an argument, so the empty call is specific.)
  { id: "sync-terminal", pattern: /\.(?:all|get|run)\(\)/g },
  // better-sqlite3's transaction takes a SYNC callback: `db.transaction((tx) => …)`.
  { id: "sync-transaction", pattern: /\.transaction\(\s*(?:\(\s*\w*\s*\)|\w+)\s*=>/g },
  { id: "$client", pattern: /\$client\b/g },
  // better-sqlite3's `inTransaction` is a property; the storage kernel's port method of the same
  // name (`kernel.inTransaction()`, `@jini-ai/db/kernel` port.ts) is the portable replacement, so a
  // CALL is not raw SQLite.
  { id: "in-transaction", pattern: /\.inTransaction\b(?!\s*\()/g },
  { id: "pragma", pattern: /\bPRAGMA\s|\bpragma_[a-z_]+\s*\(|\.pragma\s*\(/gi },
  { id: "sqlite-catalog", pattern: /\bsqlite_(?:master|schema|sequence|temp_master)\b/g },
  {
    id: "begin-transaction",
    pattern: /\bBEGIN\s+(?:IMMEDIATE|EXCLUSIVE|DEFERRED)\b|["'`]\s*BEGIN(?:\s+TRANSACTION)?\s*;?\s*["'`]/gi,
  },
  {
    id: "sqlite-json",
    pattern:
      /\bjson_(?:extract|set|insert|replace|remove|patch|each|tree|group_array|group_object|valid|type|quote|array_length)\s*\(/gi,
  },
  { id: "insert-or", pattern: /\bINSERT\s+OR\s+(?:IGNORE|REPLACE|ABORT|FAIL|ROLLBACK)\b/gi },
  { id: "sqlite-time", pattern: /\bstrftime\s*\(|\bjulianday\s*\(|\bdatetime\s*\(\s*['"]now/gi },
  { id: "autoincrement", pattern: /\bAUTOINCREMENT\b/gi },
  { id: "fts5", pattern: /\bfts5\b|\bbm25\s*\(/gi },
  { id: "sqlite-file-ops", pattern: /\bVACUUM\b|\.backup\s*\(|\bwal_checkpoint\b/g },
];

/** Cheap pre-filter: a file with no raw match cannot have one after comments are removed. */
const ANY_RULE = new RegExp([...RULES.map((rule) => rule.pattern.source), "prepare"].join("|"), "i");

export type Counts = Record<string, Record<string, number>>;

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", "__tests__", "__fixtures__"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listSourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx|mts|cts)$/.test(entry.name)) continue;
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry.name) || entry.name.endsWith(".d.ts")) continue;
    out.push(full);
  }
  return out;
}

/** `text` with every comment replaced by spaces (newlines kept), per the TypeScript parser. */
export function stripComments(fileName: string, text: string): string {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
  const chars = text.split("");
  const blank = (range: ts.CommentRange) => {
    for (let at = range.pos; at < range.end; at += 1) if (chars[at] !== "\n") chars[at] = " ";
  };
  const seen = new Set<number>();
  const visit = (node: ts.Node) => {
    const children = node.getChildren(source);
    if (children.length === 0) {
      // Comments on the lines before a token are its leading trivia; comments after it on the same
      // line are its trailing trivia. The file ends with an EndOfFile token, so none are missed.
      if (!seen.has(node.pos)) {
        seen.add(node.pos);
        for (const range of ts.getLeadingCommentRanges(text, node.pos) ?? []) blank(range);
        for (const range of ts.getTrailingCommentRanges(text, node.end) ?? []) blank(range);
      }
      return;
    }
    for (const child of children) visit(child);
  };
  visit(source);
  return chars.join("");
}

/** Loop declarations shadow the outer writer throughout the loop body; no module loading. */
function loopBindings({ scope }: { scope: ts.ForStatement | ts.ForOfStatement | ts.ForInStatement }, _options = {}): readonly ts.NamedDeclaration[] {
  return scope.initializer && ts.isVariableDeclarationList(scope.initializer) ? [...scope.initializer.declarations] : [];
}

/** Lexical declarations relevant to resolving a named receiver/factory; no module loading. */
function scopeBindings(scope: ts.Node): readonly ts.NamedDeclaration[] {
  if (ts.isFunctionLike(scope)) return [...scope.parameters];
  if (ts.isCatchClause(scope)) return scope.variableDeclaration ? [scope.variableDeclaration] : [];
  if (ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) {
    return loopBindings({ scope });
  }
  if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) return [];
  return scope.statements.flatMap<ts.NamedDeclaration>(statement => {
    if (ts.isVariableStatement(statement)) return [...statement.declarationList.declarations];
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return [statement];
    if (ts.isImportDeclaration(statement)) {
      const names = statement.importClause?.namedBindings;
      return names && ts.isNamedImports(names) ? [...names.elements] : [];
    }
    return [];
  });
}

/** Match bound identifiers, not property keys; array holes are not bindings.
 * O(n) in binding-pattern nodes; no module loading or initializer evaluation. */
function bindsName({ bindingName, name }: { bindingName: ts.BindingName; name: string }, _options = {}): boolean {
  if (ts.isIdentifier(bindingName)) return bindingName.text === name;
  return bindingName.elements.some(element => ts.isBindingElement(element) && bindsName({ bindingName: element.name, name }));
}

/** Resolve nearest lexical binding so a nested SQL receiver cannot inherit a writer exemption. */
function resolveBinding({ node, name }: { node: ts.Node; name: string }): ts.NamedDeclaration | undefined {
  for (let scope = node.parent; scope; scope = scope.parent) {
    const binding = scopeBindings(scope).find(entry => entry.name && ts.isBindingName(entry.name) && bindsName({ bindingName: entry.name, name }));
    if (binding) return binding;
  }
  return undefined;
}

function isArtifactWriterFactory(binding: ts.NamedDeclaration | undefined): boolean {
  if (!binding || !ts.isImportSpecifier(binding)) return false;
  if ((binding.propertyName ?? binding.name).text !== "createNodeArtifactWriter") return false;
  const declaration = binding.parent.parent.parent;
  return ts.isImportDeclaration(declaration) && ts.isStringLiteral(declaration.moduleSpecifier) &&
    declaration.moduleSpecifier.text === "@jini-ai/devops/static-export/node";
}

/** Only a const created by the canonical writer factory owns a non-SQL prepare lifecycle.
 * Unknown receivers, import lookalikes and shadowed parameters retain the SQL guard. */
function isArtifactWriterReceiver(receiver: ts.Expression): boolean {
  if (!ts.isIdentifier(receiver)) return false;
  const binding = resolveBinding({ node: receiver, name: receiver.text });
  if (!binding || !ts.isVariableDeclaration(binding) || !ts.isIdentifier(binding.name)) return false;
  if (!(ts.getCombinedNodeFlags(binding) & ts.NodeFlags.Const)) return false;
  const call = binding.initializer;
  if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return false;
  return isArtifactWriterFactory(resolveBinding({ node: call.expression, name: call.expression.text }));
}

function prepareReceiver(call: ts.CallExpression): ts.Expression | undefined {
  const member = call.expression;
  if (ts.isPropertyAccessExpression(member) && member.name.text === "prepare") return member.expression;
  if (!ts.isElementAccessExpression(member)) return undefined;
  const key = member.argumentExpression;
  return (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) && key.text === "prepare" ? member.expression : undefined;
}

/** A synchronous SQL terminal returns a plain value, so a call whose result is `.then`ed is some other
 * API's async `run()`: chaining a real statement's result would throw. */
function isPromiseChainedTerminal(call: ts.CallExpression): boolean {
  if (!/\.(?:all|get|run)\(\)$/.test(call.getText())) return false;
  const next = call.parent;
  return ts.isPropertyAccessExpression(next) && ["then", "catch", "finally"].includes(next.name.text);
}

/** Takes the calls the AST proved are not SQL back out of a text rule's count. */
function discount({ counts, rule, by }: { counts: Record<string, number>; rule: string; by: number }): void {
  if (by === 0) return;
  const left = (counts[rule] ?? 0) - by;
  if (left > 0) counts[rule] = left;
  else delete counts[rule];
}

export function countRawSqlite(text: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const rule of RULES) {
    if (rule.id === "prepare") continue; // AST below covers dot, computed and optional calls alike.
    const hits = text.match(rule.pattern)?.length ?? 0;
    if (hits > 0) counts[rule.id] = hits;
  }
  const source = ts.createSourceFile("probe.ts", text, ts.ScriptTarget.Latest, true);
  let asyncTerminals = 0;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && isPromiseChainedTerminal(node)) asyncTerminals += 1;
    if (ts.isCallExpression(node) && node.arguments.length > 0 && !ts.isObjectLiteralExpression(node.arguments[0]!)) {
      const receiver = prepareReceiver(node);
      if (receiver && !isArtifactWriterReceiver(receiver)) counts.prepare = (counts.prepare ?? 0) + 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  discount({ counts, rule: "sync-terminal", by: asyncTerminals });
  return counts;
}

function isAllowed(relative: string): boolean {
  for (const key of ALLOWED.keys()) {
    if (key.endsWith("/") ? relative.startsWith(key) : relative === key) return true;
  }
  return false;
}

export function scan(): Counts {
  const found: Counts = {};
  for (const root of SCAN_ROOTS) {
    for (const file of listSourceFiles(path.join(REPO_ROOT, root))) {
      const relative = path.relative(REPO_ROOT, file).split(path.sep).join("/");
      if (isAllowed(relative)) continue;
      const text = fs.readFileSync(file, "utf8");
      if (!ANY_RULE.test(text)) continue;
      const counts = countRawSqlite(stripComments(file, text));
      if (Object.keys(counts).length > 0) found[relative] = counts;
    }
  }
  return found;
}

export function sorted(counts: Counts): Counts {
  const out: Counts = {};
  for (const file of Object.keys(counts).sort()) {
    out[file] = {};
    for (const rule of Object.keys(counts[file]!).sort()) out[file]![rule] = counts[file]![rule]!;
  }
  return out;
}
