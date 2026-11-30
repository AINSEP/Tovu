/**
 * Moves the b-g6 run claimed complete must stay complete: once a module is deleted in favour of its
 * new owner, no source may reach the old path again under any specifier form (`#src/…`, relative
 * with or without `.js`, cross-app relative, or a bare package subpath). The still-open shell groups
 * (OAuth args/ports, mail, secrets, `cms/settings`) are deliberately NOT listed here; they are
 * tracked in `development/open-bugs.md` until their moves land.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { MOVED_MODULES, findOldSpecifierImports, scanRepoForOldSpecifiers } from "../check-moved-specifiers.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const MERGE24_MOVES = [
  { local: "pages/tool-registrations", owner: "@jini-ai/cms/pages/tool-registrations" },
  { local: "post/content-stats-tool", owner: "@jini-ai/cms/posts/content-stats-tool" },
  { local: "project-keys/tools", owner: "@jini-ai/user-management/project-keys/tools" },
  { local: "project-keys/site-references", owner: "@jini-ai/user-management/project-keys/site-references" },
  { local: "plugin-runtime/install-source", owner: "@jini-ai/plugins/runtime/install-source" },
  { local: "media/library-save-attachment", owner: "@jini-ai/cms/media/site/library-save-attachment" },
  { local: "media/promote-chat-attachment", owner: "@jini-ai/cms/media/site/promote-chat-attachment" },
  { local: "newsletter/confirmation", owner: "@jini-ai/user-management/newsletter/confirmation" },
  { local: "newsletter/subscriptions", owner: "@jini-ai/user-management/newsletter/subscriptions" },
];

/** Exercise the real CLI, including URL-escaped checkout paths, without scanning the real tree. */
function runScanner({ t, files }: { t: TestContext; files: Record<string, string> }, { viaLink = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "tovu moved scanner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, "development/scripts/check-moved-specifiers.ts");
  mkdirSync(path.dirname(script), { recursive: true });
  copyFileSync(path.join(REPO_ROOT, "development/scripts/check-moved-specifiers.ts"), script);
  writeFileSync(path.join(root, "package.json"), '{"type":"module"}');
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const entry = viaLink ? path.join(root, "scanner-link.ts") : script;
  if (viaLink) symlinkSync(script, entry);
  return spawnSync(process.execPath, [entry], { cwd: tmpdir(), encoding: "utf8" });
}

test("old-specifier CLI: an old import fails from a checkout path containing spaces", (t) => {
  const result = runScanner({ t, files: {
    "apps/website/src/example.ts": 'import { x } from "#src/features/post/contracts";',
  } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /old specifier: apps\/website\/src\/example.ts -> #src\/features\/post\/contracts/);
});

test("old-specifier CLI: a revived shell fails even without an import", (t) => {
  const result = runScanner({ t, files: { "apps/website/src/platform/oauth/ports.ts": "export {};" } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /apps\/website\/src\/platform\/oauth\/ports.ts \(deleted shell is back\)/);
});

test("old-specifier CLI: invoking through a symlink still enforces the guard", (t) => {
  const result = runScanner({ t, files: {
    "apps/website/src/example.ts": 'import { x } from "#src/features/post/contracts";',
  } }, { viaLink: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /old specifier: apps\/website\/src\/example.ts/);
});

test("old-specifier CLI: clean source succeeds from an unrelated working directory", (t) => {
  const result = runScanner({ t, files: { "apps/website/src/example.ts": 'import { x } from "@jini-ai/core/text";' } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
});

test("old-specifier: no source in apps/, packages/, content/ or development/ imports a moved module's old path", () => {
  assert.deepEqual(scanRepoForOldSpecifiers({ repoRoot: REPO_ROOT }), []);
});

test("old-specifier: the listed old paths are the deleted shells, not live files", () => {
  assert.deepEqual(MOVED_MODULES.map(entry => entry.oldPath).sort(), [
    "@jini-ai/cms/seo/xml-escape",
    "apps/website/src/features/post/contracts",
    "apps/website/src/platform/oauth/ports",
    ...MERGE24_MOVES.map(({ local }) => `apps/website/src/features/${local}`),
  ].sort());
});

for (const { local, owner } of MERGE24_MOVES) {
  test(`old-specifier: reviewed merge-24 move ${local} rejects old imports`, (t) => {
    const file = `apps/website/src/features/${path.posix.dirname(local)}/consumer.ts`;
    const alias = `#src/features/${local}`;
    const relative = `./${path.posix.basename(local)}.js`;
    const result = runScanner({ t, files: { [file]: `export { x } from '${alias}';\nawait import('${relative}');` } });
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(`${file} -> ${alias}`), result.stderr);
    assert.ok(result.stderr.includes(`${file} -> ${relative}`), result.stderr);
  });

  test(`old-specifier: reviewed merge-24 move ${local} rejects a revived shell`, (t) => {
    const file = `apps/website/src/features/${local}.ts`;
    const result = runScanner({ t, files: { [file]: `export * from '${owner}';` } });
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(`${file} (deleted shell is back)`), result.stderr);
  });

  test(`old-specifier: reviewed merge-24 owner for ${local} stays usable`, (t) => {
    const result = runScanner({ t, files: { 'apps/website/src/consumer.ts': `export { x } from '${owner}';` } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
  });
}

test("old-specifier: every specifier form that reaches a deleted shell is caught", () => {
  const cases: { file: string; specifier: string }[] = [
    { file: "apps/website/src/features/post/post-trash.ts", specifier: "./contracts.js" },
    { file: "apps/website/src/features/post/__tests__/x.test.ts", specifier: "../contracts" },
    { file: "apps/website/src/features/trash/a.ts", specifier: "#src/features/post/contracts" },
    { file: "apps/admin/src/a.ts", specifier: "../../website/src/features/post/contracts.js" },
    { file: "apps/website/src/platform/oauth/__tests__/helpers.ts", specifier: "../ports.js" },
    { file: "apps/website/src/x.ts", specifier: "@jini-ai/cms/seo/xml-escape" },
    { file: "apps/website/src/x.ts", specifier: "@jini-ai/cms/seo/xml-escape.js" },
  ];
  for (const { file, specifier } of cases) {
    const text = `import { x } from "${specifier}";\nconst y = await import('${specifier}');`;
    assert.equal(findOldSpecifierImports({ file, text }).length, 2, `${file} -> ${specifier}`);
  }
});

test("old-specifier: new owners and look-alike names are not flagged", () => {
  for (const { file, specifier } of [
    { file: "apps/website/src/features/post/a.ts", specifier: "#src/platform/publish-contracts" },
    { file: "apps/website/src/features/forms/a.ts", specifier: "./contracts.js" },
    { file: "apps/website/src/platform/oauth/a.ts", specifier: "./endpoint-safety.js" },
    { file: "apps/website/src/x.ts", specifier: "@jini-ai/core/text" },
    { file: "apps/website/src/x.ts", specifier: "@jini-ai/cms/seo" },
  ]) assert.deepEqual(findOldSpecifierImports({ file, text: `import { x } from "${specifier}";` }), [], specifier);
});
