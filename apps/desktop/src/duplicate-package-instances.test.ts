/**
 * @file `duplicatePackageInstances` and `workspaceInstallRoots` over real throwaway trees: the
 * single-jini gate's decision rule. The failure class: a second physical `@jini-ai/*` copy (a stale
 * apps/desktop install, or a version npm had to nest) gives desktop and website code two module
 * instances, so `instanceof` across that boundary fails (commit 0d5e718915).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { duplicatePackageInstances, workspaceInstallRoots } from "./duplicate-package-instances.ts";

function writePackage({ dir, name }: { dir: string; name: string }): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
}

function tempRoot(t: { after: (fn: () => void) => void }): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dup-instances-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("one hoisted copy per package is clean, and a linked copy counts once by its real path", t => {
  const root = tempRoot(t);
  writePackage({ dir: path.join(root, "node_modules/@jini-ai/core"), name: "@jini-ai/core" });
  writePackage({ dir: path.join(root, "jini-checkout/platform"), name: "@jini-ai/platform" });
  fs.symlinkSync(path.join(root, "jini-checkout/platform"), path.join(root, "node_modules/@jini-ai/platform"), "dir");
  // A workspace link is not walked through: its member's install is a root of its own.
  fs.mkdirSync(path.join(root, "apps/desktop"), { recursive: true });
  fs.symlinkSync(path.join(root, "apps/desktop"), path.join(root, "node_modules/tovu-desktop"), "dir");
  const roots = [root, path.join(root, "apps/desktop")];
  assert.deepEqual(duplicatePackageInstances({ roots, scope: "@jini-ai" }), []);
});

test("a stale member install and a nested copy are both reported with every real path", t => {
  const root = tempRoot(t);
  writePackage({ dir: path.join(root, "node_modules/@jini-ai/core"), name: "@jini-ai/core" });
  writePackage({ dir: path.join(root, "apps/desktop/node_modules/@jini-ai/core"), name: "@jini-ai/core" });
  writePackage({ dir: path.join(root, "node_modules/@jini-ai/agentic"), name: "@jini-ai/agentic" });
  writePackage({ dir: path.join(root, "node_modules/@jini-ai/agentic/node_modules/@jini-ai/core"), name: "@jini-ai/core" });
  writePackage({ dir: path.join(root, "node_modules/@other/x/node_modules/@jini-ai/agentic"), name: "@jini-ai/agentic" });
  writePackage({ dir: path.join(root, "node_modules/plain/node_modules/unrelated"), name: "unrelated" });
  fs.mkdirSync(path.join(root, "node_modules/.bin"), { recursive: true });
  const found = duplicatePackageInstances({ roots: [root, path.join(root, "apps/desktop")], scope: "@jini-ai" });
  assert.deepEqual(found, [
    { name: "@jini-ai/agentic", paths: [
      path.join(root, "node_modules/@jini-ai/agentic"),
      path.join(root, "node_modules/@other/x/node_modules/@jini-ai/agentic"),
    ] },
    { name: "@jini-ai/core", paths: [
      path.join(root, "apps/desktop/node_modules/@jini-ai/core"),
      path.join(root, "node_modules/@jini-ai/agentic/node_modules/@jini-ai/core"),
      path.join(root, "node_modules/@jini-ai/core"),
    ] },
  ]);
});

test("a root without node_modules contributes nothing", t => {
  const root = tempRoot(t);
  assert.deepEqual(duplicatePackageInstances({ roots: [root], scope: "@jini-ai" }), []);
});

test("install roots are the repo root plus every workspace member, never a separate app install", t => {
  const root = tempRoot(t);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ workspaces: ["packages/*", "apps/desktop", "missing/*"] }));
  for (const dir of ["packages/contracts", "packages/sdk", "apps/desktop", "apps/admin"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, "packages/README.md"), "not a package");
  assert.deepEqual(workspaceInstallRoots({ root }), [
    root,
    path.join(root, "apps/desktop"),
    path.join(root, "packages/contracts"),
    path.join(root, "packages/sdk"),
  ]);
});

test("the object form of workspaces and a manifest without workspaces are both read", t => {
  const root = tempRoot(t);
  fs.mkdirSync(path.join(root, "apps/desktop"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ workspaces: { packages: ["apps/desktop"] } }));
  assert.deepEqual(workspaceInstallRoots({ root }), [root, path.join(root, "apps/desktop")]);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "solo" }));
  assert.deepEqual(workspaceInstallRoots({ root }), [root]);
});

test("workspace objects without package patterns contribute only the root install", t => {
  const root = tempRoot(t);
  // A directory on disk is not a workspace unless the manifest selects it.
  fs.mkdirSync(path.join(root, "apps/desktop"), { recursive: true });
  for (const workspaces of [{}, { packages: [] }]) {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ workspaces }));
    assert.deepEqual(workspaceInstallRoots({ root }), [root]);
  }
});
