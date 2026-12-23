/**
 * @file Every relative link in `docs/architecture/` must point at something that is still there, so a
 * moved or deleted file shows up in the change that moved it instead of leaving the docs pointing
 * nowhere. Web links and in-page anchors are not checked, nor are export names.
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

function missingTargets({ doc }: { doc: string }): string[] {
  const text = readFileSync(path.join(DOCS_DIR, doc), "utf8");
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map(match => match[1]!)
    .filter(link => !/^(?:[a-z]+:|#)/i.test(link))
    .filter(link => {
      const target = path.resolve(DOCS_DIR, link.split("#")[0]!);
      return !target.startsWith(NOTES_DIR) && !existsSync(target);
    })
    .map(link => `${doc} -> ${link}`);
}

test("every file the architecture docs link to exists", () => {
  const docs = readdirSync(DOCS_DIR).filter(name => name.endsWith(".md"));
  assert.ok(docs.length > 0, "no architecture docs were found to check");
  assert.deepEqual(docs.flatMap(doc => missingTargets({ doc })), []);
});
