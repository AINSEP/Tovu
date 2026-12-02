import assert from "node:assert/strict";
import test from "node:test";

import { fileExtension, fileGroup, requiredThemeFiles, validateFileIdentityChange } from "../file-identity-lock.js";

/**
 * @file `validateFileIdentityChange` refuses a non-canonical path (an empty, `.`, or `..` segment,
 * or a `\` separator) BEFORE any of its other checks — see that function's own doc comment. Refusing
 * is the fix, not normalizing: silently collapsing `..` would turn a containment refusal into a
 * different (still non-canonical-looking, but now resolved) target.
 */

const THEME = { manifest: { apiVersion: 2 as const } };

test("extensionless paths stay identity locked even when a parent folder has an extension", () => {
  for (const relativePath of ["LICENSE", "assets.v2/LICENSE"]) {
    assert.equal(fileExtension({ relativePath }), "");
    assert.equal(fileGroup({ relativePath, apiVersion: 2 }), "other");
    assert.deepEqual(validateFileIdentityChange({ theme: THEME, path: relativePath, writeScope: { kind: "editable" }, action: "renamed" }), {
      status: 409, code: "READ_ONLY_FILE", error: `'${relativePath}' is read-only in Explore and cannot be renamed`,
    });
  }
});

test("uppercase media extensions are classified as assets and may be renamed", () => {
  for (const relativePath of ["assets/HERO.PNG", "assets/Display.WOFF2", "clips/INTRO.MP4"]) {
    assert.equal(fileGroup({ relativePath, apiVersion: 2 }), "asset");
    assert.equal(validateFileIdentityChange({ theme: THEME, path: relativePath, writeScope: { kind: "editable" }, action: "renamed" }), null);
  }
  assert.equal(fileExtension({ relativePath: "assets/Display.WOFF2" }), ".woff2");
});

test("a path with a '.' segment is refused as non-canonical, not normalized and allowed", () => {
  const req = requiredThemeFiles({ apiVersion: 2 })[0];
  const p = req.includes("/") ? req.replace("/", "/./") : `./${req}`;

  assert.deepEqual(validateFileIdentityChange({ theme: THEME, path: p, writeScope: { kind: "editable" } as never, action: "trashed" }), {
    status: 400,
    code: "NON_CANONICAL_PATH",
    error: `'${p}' is not a canonical theme path — remove empty, '.' and '..' segments`,
  });
});

test("a path with an empty segment (double slash) is refused as non-canonical", () => {
  const p = "pages//x.html";

  assert.deepEqual(validateFileIdentityChange({ theme: THEME, path: p, writeScope: { kind: "editable" } as never, action: "trashed" }), {
    status: 400,
    code: "NON_CANONICAL_PATH",
    error: `'${p}' is not a canonical theme path — remove empty, '.' and '..' segments`,
  });
});

for (const p of ["", "pages/../theme.json", "../x", "pages\\x.html"]) {
  test(`non-canonical path ${JSON.stringify(p)} is refused`, () => {
    assert.deepEqual(validateFileIdentityChange({ theme: THEME, path: p, writeScope: { kind: "editable" } as never, action: "trashed" }), {
      status: 400, code: "NON_CANONICAL_PATH",
      error: `'${p}' is not a canonical theme path — remove empty, '.' and '..' segments`,
    });
  });
}

test("canonical paths exercise each identity lock and compiled source exceptions", () => {
  const editable = { kind: "editable" } as const;
  for (const action of ["renamed", "deleted", "trashed"] as const) {
    for (const p of requiredThemeFiles({ apiVersion: 2 })) {
      assert.deepEqual(validateFileIdentityChange({ theme: THEME, path: p, writeScope: editable as never, action }), {
        status: 409, code: "REQUIRED_FILE_LOCKED",
        error: `'${p}' cannot be ${action} — every theme requires it at this exact path`,
      });
    }
    assert.deepEqual(validateFileIdentityChange({ theme: THEME, path: "render/pages/custom.html", writeScope: { kind: "generated-readonly", reason: "compiled output" } as never, action }), {
      status: 409, code: "GENERATED_READONLY", error: "'render/pages/custom.html' is read-only: compiled output",
    });
    assert.deepEqual(validateFileIdentityChange({ theme: THEME, path: "scripts/main.js", writeScope: editable as never, action }), {
      status: 409, code: "READ_ONLY_FILE", error: `'scripts/main.js' is read-only in Explore and cannot be ${action}`,
    });
    assert.equal(validateFileIdentityChange({ theme: THEME, path: "css/custom.css", writeScope: editable as never, action }), null);
    const compiled = { manifest: { apiVersion: 2 as const, build: { source: "compiled" as const } } };
    assert.equal(validateFileIdentityChange({ theme: compiled, path: "src/App.tsx", writeScope: editable as never, action }), null);
    assert.equal(validateFileIdentityChange({ theme: compiled, path: "src/main.js", writeScope: editable as never, action })?.code, "READ_ONLY_FILE");
    assert.equal(validateFileIdentityChange({ theme: compiled, path: "theme.json", writeScope: editable as never, action })?.code, "REQUIRED_FILE_LOCKED");
  }
});
