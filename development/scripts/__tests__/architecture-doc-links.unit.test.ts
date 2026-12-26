/**
 * @file What `docs/architecture/` points at must still be there, so a moved, renamed or deleted file
 * shows up in the change that moved it instead of leaving the docs pointing nowhere. Checked: relative
 * links, repository paths written in backticks, and a name the docs tie to a source file
 * ("`name` in `file`", "`file` owns/defines/exports `name`"). Other wording, web links and in-page
 * anchors are not checked, because reading them would mean guessing.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DOCS_DIR = path.join(REPO_ROOT, "docs/architecture");
// Links into the maintainers' working notes: those files are not part of a checkout.
const NOTES_DIR = path.join(REPO_ROOT, "ADS-memory") + path.sep;

// A folder ends in "/"; a file ends in an extension the repository keeps source or docs in.
const PATH_SPAN = /^\.?[\w-][\w.[\]-]*(?:\/[\w.[\]-]+)*(?:\.(?:ts|tsx|mts|mjs|cjs|js|json|md|css|html|yml|yaml)|\/)$/;
const SYMBOL = "`(?<name>[A-Za-z_$][\\w$]*)(?:\\(\\))?`";
const SOURCE_FILE = "\\[?`(?<file>[^`\\s]+\\.(?:tsx?|mts|mjs))`(?:\\]\\((?<href>[^)\\s#]+)\\))?";
const CLAIMS = [
  { pattern: `${SOURCE_FILE} exports ${SYMBOL}`, mustExport: true },
  { pattern: `${SOURCE_FILE} (?:owns|defines) (?:the local )?${SYMBOL}`, mustExport: false },
  { pattern: `${SYMBOL} in (?:repository file )?${SOURCE_FILE}`, mustExport: false }
];

type Claim = { name: string; file: string; href?: string };

/** The folder a doc says its paths start at, or the repository root when it says nothing. */
function declaredBase({ text }: { text: string }): string {
  const match = /Paths below (?:start at|are relative to) `([^`]+)`/.exec(text);
  return path.join(REPO_ROOT, match?.[1] ?? "");
}

function findFile({ span, base }: { span: string; base: string }): string | undefined {
  return [path.join(REPO_ROOT, span), path.join(base, span)].find(candidate => existsSync(candidate));
}

/**
 * True only for a code span that can be nothing but a repository path: it has a folder part, and its
 * first folder is real. A site's own folders, URL routes and package names fail one of those.
 */
function isRepositoryPath({ span, base }: { span: string; base: string }): boolean {
  if (!span.includes("/") || !PATH_SPAN.test(span)) return false;
  return findFile({ span: span.split("/")[0]!, base }) !== undefined;
}

function missingLinks({ text }: { text: string }): string[] {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map(match => match[1]!)
    .filter(link => !/^(?:[a-z]+:|#)/i.test(link))
    .filter(link => {
      const target = path.resolve(DOCS_DIR, link.split("#")[0]!);
      return !target.startsWith(NOTES_DIR) && !existsSync(target);
    });
}

function missingPaths({ text }: { text: string }): string[] {
  const base = declaredBase({ text });
  return [...text.matchAll(/`([^`\n]+)`/g)]
    .map(match => match[1]!)
    .filter(span => !span.startsWith("ADS-memory/") && isRepositoryPath({ span, base }))
    .filter(span => findFile({ span, base }) === undefined);
}

function isExported({ source, name }: { source: string; name: string }): boolean {
  const word = `(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`;
  const declaration = "(?:declare\\s+)?(?:default\\s+)?(?:async\\s+)?(?:abstract\\s+)?(?:function\\*?|const|let|class|interface|type|enum)";
  return new RegExp(`^export\\s+${declaration}\\s+${word}`, "m").test(source)
    || new RegExp(`^export\\s+(?:type\\s+)?\\{[^}]*${word}`, "m").test(source)
    // A star re-export can carry any name; following it would be guesswork.
    || /^export\s+\*\s+from/m.test(source);
}

/** Imports are left out: a file that only imports a name is not where the name lives or is used. */
function isUsed({ source, name }: { source: string; name: string }): boolean {
  const body = source.replace(/^import\s[^"']*["'][^"']*["'];?/gm, "");
  return new RegExp(`(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`).test(body);
}

/** A claim about a file that does not exist is left to the link and path checks. */
function holds({ claim, base, mustExport }: { claim: Claim; base: string; mustExport: boolean }): boolean {
  const file = claim.href ? path.resolve(DOCS_DIR, claim.href) : findFile({ span: claim.file, base });
  if (file === undefined || !existsSync(file)) return true;
  const source = readFileSync(file, "utf8");
  return (mustExport ? isExported : isUsed)({ source, name: claim.name });
}

function brokenClaims({ text }: { text: string }): string[] {
  const base = declaredBase({ text });
  return CLAIMS.flatMap(({ pattern, mustExport }) =>
    [...text.matchAll(new RegExp(pattern, "g"))]
      .map(match => match.groups as Claim)
      .filter(claim => !holds({ claim, base, mustExport }))
      .map(claim => `${claim.name} is not ${mustExport ? "exported by" : "in"} ${claim.file}`)
  );
}

function brokenAcrossDocs({ check }: { check: (required: { text: string }) => string[] }): string[] {
  const docs = readdirSync(DOCS_DIR).filter(name => name.endsWith(".md"));
  assert.ok(docs.length > 0, "no architecture docs were found to check");
  return docs.flatMap(doc => check({ text: readFileSync(path.join(DOCS_DIR, doc), "utf8") }).map(found => `${doc} -> ${found}`));
}

test("every file the architecture docs link to exists", () => {
  assert.deepEqual(brokenAcrossDocs({ check: missingLinks }), []);
});

test("every repository path the architecture docs write in backticks exists", () => {
  assert.deepEqual(brokenAcrossDocs({ check: missingPaths }), []);
});

test("every name the architecture docs tie to a source file is there", () => {
  assert.deepEqual(brokenAcrossDocs({ check: brokenClaims }), []);
});

test("a dead path or name is reported, and routes, packages and site folders are not", () => {
  const self = "development/scripts/__tests__/architecture-doc-links.unit.test.ts";
  assert.deepEqual(missingPaths({ text: "`development/scripts/gone.ts` `/api/admin` `@scope/pkg/sub` `ops/journal.db` `gone.ts`" }), [
    "development/scripts/gone.ts"
  ]);
  assert.deepEqual(brokenClaims({ text: `\`declaredBase\` in \`${self}\`` }), []);
  assert.deepEqual(brokenClaims({ text: `\`existsSync\` in \`${self}\`` }), []);
  assert.deepEqual(brokenClaims({ text: `\`${self}\` exports \`declaredBase\`` }), [`declaredBase is not exported by ${self}`]);
});
