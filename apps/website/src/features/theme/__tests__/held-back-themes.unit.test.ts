import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { explainThemeTree as explainWithChecks } from "#src/features/site-backup/import-restore-placement";
import { checkHeldBackTheme, listHeldBackThemes, restoreHeldBackTheme } from "#src/features/theme/held-back-themes";
import { chosenThemeHeldBack, forgetHeldBackChoice, HeldBackThemeError, heldBackThemeName, isAbsent, isHeldBackFolder, parseHeldBackId, recordHeldBackChoice, readHeldBackChoice } from "#src/features/theme/held-back-choice";
import type { DiscoveredTheme } from "../theme.js";
import { THEME_PLACEMENT_CHECKS } from "#src/server/runtime/composition/theme-placement-checks";
/** The held-back re-check as the host binds it (`modules/theme-held-back.ts`). */
const explainThemeTree = (required: { root: string; id: string; files: readonly string[] }) => explainWithChecks({ ...required, themeChecks: THEME_PLACEMENT_CHECKS });

/**
 * @file The held-back theme service under the routes: id grammar, the link refusal, the import-time
 * marker writer, and the list's handling of a live compiled theme's preserved build source.
 */

const FIXTURE = path.resolve(import.meta.dirname, "../../../../../../development/fixtures/themes/minimal-declarative");

function site() {
  const siteDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-held-back-unit-"));
  const held = path.join(siteDir, ".import-quarantine", "themes");
  return { siteDir, themesDir: path.join(siteDir, "themes"), held };
}

function placeTheme(dir: string) {
  fs.cpSync(FIXTURE, dir, { recursive: true });
}

test("held-back id grammar rejects traversal, absolute paths and unknown tiers", () => {
  for (const themeId of ["../x", "static/../../etc", "/etc/passwd", "static/..", "static/.hidden", "templated/x", "static/a/b", "", "static/"]) {
    assert.throws(() => parseHeldBackId({ themeId }), (err: { code?: string }) => err.code === "INVALID_ID", themeId);
  }
  assert.deepEqual(parseHeldBackId({ themeId: "__original-themes__/static/My_Theme.v2" }), { id: "__original-themes__/static/My_Theme.v2", tierPath: "__original-themes__/static", name: "My_Theme.v2" });
});

test("held-back check refuses a tree that contains a link and never follows it", () => {
  const { siteDir, themesDir, held } = site();
  const dir = path.join(held, "declarative", "minimal-declarative");
  placeTheme(dir);
  const outside = path.join(siteDir, "secret.txt");
  fs.writeFileSync(outside, "do not read");
  fs.symlinkSync(outside, path.join(dir, "css", "linked.css"));
  const check = checkHeldBackTheme({ siteDir, themesDir, explainThemeTree, themeId: "declarative/minimal-declarative" });
  assert.equal(check.passes, false);
  assert.equal(check.digest, null);
  assert.match(check.problems.join(" "), /contains a link \(css\/linked\.css\)/);
  assert.throws(() => restoreHeldBackTheme({ siteDir, themesDir, explainThemeTree, themes: [], themeId: "declarative/minimal-declarative", approvedDigest: "x".repeat(64) }), (err: { code?: string }) => err.code === "CHECK_FAILED");
  assert.ok(fs.lstatSync(path.join(dir, "css", "linked.css")).isSymbolicLink());

  // A held-back folder that is itself a link is not addressable at all.
  fs.symlinkSync(dir, path.join(held, "declarative", "linked-theme"));
  assert.throws(() => checkHeldBackTheme({ siteDir, themesDir, explainThemeTree, themeId: "declarative/linked-theme" }), (err: { code?: string }) => err.code === "HELD_BACK_NOT_FOUND");
  assert.deepEqual(listHeldBackThemes({ siteDir, themesDir }).map(theme => theme.id), ["declarative/minimal-declarative"]);
});

test("held-back list skips a live compiled theme's preserved build source and keeps originals apart", () => {
  const { siteDir, themesDir, held } = site();
  fs.mkdirSync(path.join(themesDir, "static", "built"), { recursive: true });
  fs.mkdirSync(path.join(held, "static", "built", "src"), { recursive: true });
  fs.writeFileSync(path.join(held, "static", "built", "src", "main.tsx"), "export {};\n");
  placeTheme(path.join(held, "__original-themes__", "declarative", "minimal-declarative"));
  assert.deepEqual(listHeldBackThemes({ siteDir, themesDir }).map(({ id, tier, original }) => ({ id, tier, original })), [
    { id: "__original-themes__/declarative/minimal-declarative", tier: "declarative", original: true },
  ]);
});

test("held-back marker writer: writes the marker only when the chosen theme ended in quarantine", () => {
  const { siteDir, held } = site();
  placeTheme(path.join(held, "declarative", "minimal-declarative"));

  recordHeldBackChoice({ siteDir, chosenThemeId: "minimal-declarative", finalThemeId: "minimal-declarative" });
  assert.equal(readHeldBackChoice({ siteDir }), null, "kept live: no marker");
  recordHeldBackChoice({ siteDir, chosenThemeId: "not-held", finalThemeId: "starter" });
  assert.equal(readHeldBackChoice({ siteDir }), null, "switched off but not quarantined: no marker");
  // `themes/static/../declarative/minimal-declarative` would resolve to the real held-back folder.
  recordHeldBackChoice({ siteDir, chosenThemeId: "../declarative/minimal-declarative", finalThemeId: "starter" });
  assert.equal(fs.existsSync(path.join(siteDir, ".import-quarantine", "held-back-choice.json")), false, "an archive id is never used as a path");
  recordHeldBackChoice({ siteDir, chosenThemeId: null, finalThemeId: "starter" });
  assert.equal(readHeldBackChoice({ siteDir }), null);

  recordHeldBackChoice({ siteDir, chosenThemeId: "minimal-declarative", finalThemeId: "starter" });
  assert.deepEqual(readHeldBackChoice({ siteDir }), { chosenThemeId: "declarative/minimal-declarative", fallbackThemeId: "starter" });
});

test("held-back marker writer: a marker that arrived inside the imported archive is cleared when none is due", () => {
  const { siteDir, held } = site();
  placeTheme(path.join(held, "declarative", "minimal-declarative"));
  // Import places unknown archive files under `.import-quarantine/` verbatim, so an archive can
  // ship its own `held-back-choice.json`; only the import-time decision may leave one behind.
  const forged = path.join(siteDir, ".import-quarantine", "held-back-choice.json");
  fs.mkdirSync(path.dirname(forged), { recursive: true });
  fs.writeFileSync(forged, JSON.stringify({ chosenThemeId: "declarative/minimal-declarative", fallbackThemeId: "starter" }));
  recordHeldBackChoice({ siteDir, chosenThemeId: "starter", finalThemeId: "starter" });
  assert.equal(readHeldBackChoice({ siteDir }), null);
});

test("held-back list reads the manifest name without following a link and within a size bound", () => {
  const { siteDir, themesDir, held } = site();
  const linked = path.join(held, "declarative", "linked-manifest");
  placeTheme(linked);
  const outside = path.join(siteDir, "outside.json");
  fs.writeFileSync(outside, JSON.stringify({ name: "Read Through A Link" }));
  fs.rmSync(path.join(linked, "theme.json"));
  fs.symlinkSync(outside, path.join(linked, "theme.json"));
  const huge = path.join(held, "declarative", "huge-manifest");
  placeTheme(huge);
  // Valid JSON with a name, but far beyond any real manifest: must not be read whole.
  fs.writeFileSync(path.join(huge, "theme.json"), JSON.stringify({ name: "Huge", pad: "x".repeat(2 * 1024 * 1024) }));
  const names = Object.fromEntries(listHeldBackThemes({ siteDir, themesDir }).map(theme => [theme.id, theme.name]));
  assert.equal(names["declarative/linked-manifest"], "linked-manifest");
  assert.equal(names["declarative/huge-manifest"], "huge-manifest");
});

test("held-back restore refuses a live themes parent that is redirected by a link, and moves nothing", () => {
  const { siteDir, themesDir, held } = site();
  const dir = path.join(held, "declarative", "minimal-declarative");
  placeTheme(dir);
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-held-back-elsewhere-"));
  fs.mkdirSync(themesDir, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(themesDir, "declarative"));
  const check = checkHeldBackTheme({ siteDir, themesDir, explainThemeTree, themeId: "declarative/minimal-declarative" });
  assert.equal(check.passes, true);
  assert.throws(
    () => restoreHeldBackTheme({ siteDir, themesDir, explainThemeTree, themes: [], themeId: "declarative/minimal-declarative", approvedDigest: check.digest! }),
    (err: { code?: string }) => err.code === "LIVE_FOLDER_UNSAFE",
  );
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.ok(fs.lstatSync(path.join(dir, "theme.json")).isFile());
});

test("held-back checks use code-unit file order for the approved digest", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const dir = path.join(held, "declarative", "minimal-declarative");
  placeTheme(dir);
  fs.writeFileSync(path.join(dir, "Z.css"), "upper-case-path");
  fs.writeFileSync(path.join(dir, "a.css"), "lower-case-path");
  const paths = (fs.readdirSync(dir, { recursive: true }) as string[]).filter(file => fs.statSync(path.join(dir, file)).isFile()).sort();
  const expected = createHash("sha256");
  for (const file of paths) {
    const bytes = fs.readFileSync(path.join(dir, file));
    expected.update(`${file}\0${bytes.byteLength}\0${createHash("sha256").update(bytes).digest("hex")}\n`);
  }
  const observed: string[] = [];
  const check = checkHeldBackTheme({ siteDir, themesDir, themeId: "declarative/minimal-declarative", explainThemeTree: required => {
    observed.push(...required.files);
    return explainThemeTree(required);
  } });
  assert.equal(check.passes, true);
  assert.deepEqual(observed, paths.map(file => `themes/declarative/minimal-declarative/${file}`));
  assert.ok(paths.indexOf("Z.css") < paths.indexOf("a.css"));
  assert.equal(check.digest, expected.digest("hex"));
});

test("isAbsent takes one args object, so the object form works with the optional pad omitted: only a missing path counts as absent", () => {
  assert.equal(isAbsent({ err: Object.assign(new Error("gone"), { code: "ENOENT" }) }), true);
  assert.equal(isAbsent({ err: Object.assign(new Error("not a folder"), { code: "ENOTDIR" }) }), true);
  assert.equal(isAbsent({ err: Object.assign(new Error("denied"), { code: "EACCES" }) }), false);
  assert.equal(isAbsent({ err: null }), false);
});

test("a malformed held-back manifest falls back to the folder name", t => {
  const { siteDir } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(siteDir, "theme.json"), "{invalid");
  assert.equal(heldBackThemeName({ dir: siteDir, fallback: "editorial-rose" }), "editorial-rose");
});

test("a marker filed as a directory reports a read fault instead of hiding the held-back notice", t => {
  const { siteDir } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(siteDir, ".import-quarantine", "held-back-choice.json"), { recursive: true });
  assert.throws(() => readHeldBackChoice({ siteDir }), { code: "EISDIR" });
});

test("a quarantine path loop is reported as a filesystem fault, not as an empty roster", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const quarantine = path.dirname(held);
  fs.symlinkSync(quarantine, quarantine);
  assert.throws(() => listHeldBackThemes({ siteDir, themesDir }), { code: "ELOOP" });
  assert.throws(() => isHeldBackFolder({ siteDir, id: "static/evening" }), { code: "ELOOP" });
});

test("checking a held-back manifest does not swallow a real read fault", t => {
  const { siteDir } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const manifest = path.join(siteDir, "theme.json");
  fs.writeFileSync(manifest, '{"name":"Evening"}');
  const failure = Object.assign(new Error("manifest disk read failed"), { code: "EIO" });
  const open = fs.openSync;
  const calls: unknown[][] = [];
  t.mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
    const [file, flags] = args;
    if (file !== manifest) return open(...args);
    calls.push([file, flags]);
    throw failure;
  });
  assert.throws(() => heldBackThemeName({ dir: siteDir, fallback: "evening" }), error => error === failure);
  assert.deepEqual(calls, [[manifest, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW]]);
});

test("listing propagates a read fault while resolving an otherwise addressable theme", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const dir = path.join(held, "static", "evening");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), '{"name":"Evening"}');
  assert.deepEqual(listHeldBackThemes({ siteDir, themesDir }).map(({ id, name }) => ({ id, name })),
    [{ id: "static/evening", name: "Evening" }]);

  const failure = Object.assign(new Error("quarantine disk read failed"), { code: "EIO" });
  const realpath = fs.realpathSync;
  t.mock.method(fs, "realpathSync", (file: fs.PathLike) => {
    if (file === dir) throw failure;
    return realpath(file);
  });
  assert.throws(() => listHeldBackThemes({ siteDir, themesDir }), error => error === failure);
});

test("held-back lists sort across all tiers and omit invalid names and non-directory entries", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  for (const id of ["static/zeta", "static/alpha", "declarative/middle", "__original-themes__/static/original"]) {
    const dir = path.join(held, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "theme.json"), '{"name":"Held"}');
  }
  fs.mkdirSync(path.join(held, "static", ".unaddressable"));
  fs.writeFileSync(path.join(held, "static", "regular-file"), "not a theme folder");
  fs.writeFileSync(path.join(held, "__original-themes__", "declarative"), "not a tier folder");
  assert.deepEqual(listHeldBackThemes({ siteDir, themesDir }), [
    { id: "__original-themes__/static/original", name: "Held", tier: "static", original: true, files: 1, bytes: 15 },
    { id: "declarative/middle", name: "Held", tier: "declarative", original: false, files: 1, bytes: 15 },
    { id: "static/alpha", name: "Held", tier: "static", original: false, files: 1, bytes: 15 },
    { id: "static/zeta", name: "Held", tier: "static", original: false, files: 1, bytes: 15 },
  ]);
});

test("checking an absent held-back folder reports the addressable-id refusal", t => {
  const { siteDir, themesDir } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  assert.throws(() => checkHeldBackTheme({ siteDir, themesDir, themeId: "static/missing", explainThemeTree }), {
    name: "HeldBackThemeError", code: "HELD_BACK_NOT_FOUND", message: "No held-back theme has that name.",
  });
});

test("placement problems are returned unchanged with no approval digest", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const dir = path.join(held, "static", "evening");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), "{}");
  const requests: unknown[] = [];
  const check = checkHeldBackTheme({ siteDir, themesDir, themeId: "static/evening", explainThemeTree: request => {
    requests.push(request);
    return ["missing required page", "unsafe script"];
  } });
  assert.deepEqual(requests, [{ root: path.dirname(held), id: "static/evening", files: ["themes/static/evening/theme.json"] }]);
  assert.deepEqual(check, { themeId: "static/evening", passes: false, problems: ["missing required page", "unsafe script"], digest: null, nameTaken: false });
});

test("a theme that passes placement must still load valid before approval", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const dir = path.join(held, "declarative", "minimal-declarative");
  placeTheme(dir);
  fs.writeFileSync(path.join(dir, "theme.json"), "{invalid");
  const requests: unknown[] = [];
  const check = checkHeldBackTheme({ siteDir, themesDir, themeId: "declarative/minimal-declarative", explainThemeTree: request => {
    requests.push(request.id);
    return [];
  } });
  assert.deepEqual(requests, ["declarative/minimal-declarative"]);
  assert.equal(check.passes, false);
  assert.equal(check.digest, null);
  assert.equal(check.problems.length, 1);
  assert.match(check.problems[0], /^It does not load as a working theme: /);
});

for (const depth of [11, 12, 13]) {
  test(`held-back folder depth ${depth} respects the 12-folder safety boundary`, t => {
    const { siteDir, themesDir, held } = site();
    t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
    const dir = path.join(held, "static", "deep");
    const leaf = path.join(dir, ...Array.from({ length: depth }, () => "nested"));
    fs.mkdirSync(leaf, { recursive: true });
    fs.writeFileSync(path.join(leaf, "leaf.txt"), "x");
    const calls: unknown[] = [];
    const check = checkHeldBackTheme({ siteDir, themesDir, themeId: "static/deep", explainThemeTree: request => {
      calls.push(request);
      return ["placement reviewed"];
    } });
    assert.equal(check.passes, false);
    assert.equal(check.digest, null);
    assert.deepEqual(calls, depth <= 12 ? [{ root: path.dirname(held), id: "static/deep",
      files: [`themes/static/deep/${Array.from({ length: depth }, () => "nested").join("/")}/leaf.txt`] }] : []);
    assert.deepEqual(check.problems, depth <= 12 ? ["placement reviewed"] : ["It is too large to restore safely (more than 2000 files, 12 folders deep or 50000000 bytes)."]);
  });
}

for (const count of [1999, 2000, 2001]) {
  test(`held-back file count ${count} respects the 2000-file safety boundary`, t => {
    const { siteDir, themesDir, held } = site();
    t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
    const dir = path.join(held, "static", "many");
    fs.mkdirSync(dir, { recursive: true });
    for (let index = 0; index < count; index++) fs.writeFileSync(path.join(dir, `${index}.txt`), "");
    const calls: unknown[] = [];
    const check = checkHeldBackTheme({ siteDir, themesDir, themeId: "static/many", explainThemeTree: request => {
      calls.push(request);
      return ["placement reviewed"];
    } });
    assert.equal(check.passes, false);
    assert.equal(check.digest, null);
    assert.deepEqual(calls, count <= 2000 ? [{ root: path.dirname(held), id: "static/many",
      files: Array.from({ length: count }, (_, index) => `themes/static/many/${index}.txt`).sort() }] : []);
    assert.deepEqual(check.problems, count <= 2000 ? ["placement reviewed"] : ["It is too large to restore safely (more than 2000 files, 12 folders deep or 50000000 bytes)."]);
  });
}

for (const size of [49_999_999, 50_000_000, 50_000_001]) {
  test(`held-back byte size ${size} respects the 50MB safety boundary`, t => {
    const { siteDir, themesDir, held } = site();
    t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
    const dir = path.join(held, "static", "large");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "large.bin");
    fs.writeFileSync(file, "");
    // Sparse length exercises the walk's byte policy without allocating or hashing 50MB.
    fs.truncateSync(file, size);
    const calls: unknown[] = [];
    const check = checkHeldBackTheme({ siteDir, themesDir, themeId: "static/large", explainThemeTree: request => {
      calls.push(request);
      return ["placement reviewed"];
    } });
    assert.equal(check.passes, false);
    assert.equal(check.digest, null);
    assert.deepEqual(calls, size <= 50_000_000 ? [{ root: path.dirname(held), id: "static/large", files: ["themes/static/large/large.bin"] }] : []);
    assert.deepEqual(check.problems, size <= 50_000_000 ? ["placement reviewed"] : ["It is too large to restore safely (more than 2000 files, 12 folders deep or 50000000 bytes)."]);
  });
}

test("restore requires approval before checking or creating a live folder", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const dir = path.join(held, "declarative", "minimal-declarative");
  placeTheme(dir);
  const calls: unknown[] = [];
  assert.throws(() => restoreHeldBackTheme({ siteDir, themesDir, themes: [], themeId: "declarative/minimal-declarative", approvedDigest: "", explainThemeTree: request => {
    calls.push(request);
    return [];
  } }), { name: "HeldBackThemeError", code: "APPROVAL_REQUIRED", message: "Approve this theme before it is restored." });
  assert.deepEqual(calls, []);
  assert.equal(fs.existsSync(themesDir), false);
  assert.equal(fs.existsSync(path.join(dir, "theme.json")), true);
});

test("restore rejects changed bytes and accepts a fresh approval on retry", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const themeId = "declarative/minimal-declarative";
  const dir = path.join(held, themeId);
  placeTheme(dir);
  const request = { siteDir, themesDir, themeId, explainThemeTree };
  const before = checkHeldBackTheme(request);
  assert.equal(before.passes, true);
  assert.ok(before.digest);
  fs.writeFileSync(path.join(dir, "css", "theme.css"), "body{color:purple}");
  const themes: DiscoveredTheme[] = [];
  assert.throws(() => restoreHeldBackTheme({ ...request, themes, approvedDigest: before.digest! }), {
    name: "HeldBackThemeError", code: "CHANGED_SINCE_CHECK", message: "This theme's files changed after you approved them. Check it again.",
  });
  assert.equal(fs.existsSync(themesDir), false);
  assert.equal(themes.length, 0);
  const after = checkHeldBackTheme(request);
  assert.equal(after.passes, true);
  assert.ok(after.digest);
  assert.notEqual(after.digest, before.digest);
  assert.deepEqual(restoreHeldBackTheme({ ...request, themes, approvedDigest: after.digest }), {
    theme: { id: "minimal-declarative", name: "Minimal Declarative", status: "valid" }, restoredFrom: themeId,
  });
  assert.equal(fs.readFileSync(path.join(themesDir, themeId, "css", "theme.css"), "utf8"), "body{color:purple}");
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(themes.map(theme => ({ id: theme.manifest.id, status: theme.status, css: theme.css })),
    [{ id: "minimal-declarative", status: "valid", css: "body{color:purple}" }]);
});

test("restoring a theme clears its held-back notice and makes it choosable immediately", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const themeId = "declarative/minimal-declarative";
  const dir = path.join(held, themeId);
  placeTheme(dir);
  const originalManifest = fs.readFileSync(path.join(dir, "theme.json"), "utf8");
  recordHeldBackChoice({ siteDir, chosenThemeId: "minimal-declarative", finalThemeId: "starter" });
  assert.deepEqual(readHeldBackChoice({ siteDir }), { chosenThemeId: themeId, fallbackThemeId: "starter" });
  const check = checkHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree });
  assert.equal(check.passes, true);
  assert.ok(check.digest);
  const themes: DiscoveredTheme[] = [];
  assert.deepEqual(restoreHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree, themes, approvedDigest: check.digest }), {
    theme: { id: "minimal-declarative", name: "Minimal Declarative", status: "valid" }, restoredFrom: themeId,
  });
  assert.equal(fs.readFileSync(path.join(themesDir, themeId, "theme.json"), "utf8"), originalManifest);
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(listHeldBackThemes({ siteDir, themesDir }), []);
  assert.equal(readHeldBackChoice({ siteDir }), null);
  assert.deepEqual(themes.map(theme => ({ id: theme.manifest.id, status: theme.status })), [{ id: "minimal-declarative", status: "valid" }]);
});

test("restoring an original preserves the chosen-theme marker and keeps the original out of the live roster", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const themeId = "__original-themes__/declarative/minimal-declarative";
  placeTheme(path.join(held, themeId));
  placeTheme(path.join(held, "declarative/minimal-declarative"));
  recordHeldBackChoice({ siteDir, chosenThemeId: "minimal-declarative", finalThemeId: "starter" });
  const check = checkHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree });
  assert.equal(check.passes, true);
  assert.ok(check.digest);
  const themes: DiscoveredTheme[] = [];
  assert.deepEqual(restoreHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree, themes, approvedDigest: check.digest }), {
    theme: { id: "minimal-declarative", name: "Minimal Declarative", status: "valid" }, restoredFrom: themeId,
  });
  assert.deepEqual(themes, []);
  assert.equal(fs.existsSync(path.join(themesDir, themeId, "theme.json")), true);
  assert.equal(fs.existsSync(path.join(held, themeId)), false);
  assert.deepEqual(readHeldBackChoice({ siteDir }), { chosenThemeId: "declarative/minimal-declarative", fallbackThemeId: "starter" });
});

test("restore never overwrites an installed theme with the same name", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const themeId = "declarative/minimal-declarative";
  placeTheme(path.join(held, themeId));
  const target = path.join(themesDir, themeId);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "keep.txt"), "installed theme bytes");
  const check = checkHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree });
  assert.equal(check.passes, true);
  assert.equal(check.nameTaken, true);
  assert.ok(check.digest);
  assert.throws(() => restoreHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree, themes: [], approvedDigest: check.digest! }), error => {
    assert.ok(error instanceof HeldBackThemeError);
    assert.equal(error.code, "NAME_TAKEN");
    assert.equal(error.message, "A theme with this name is already installed. Rename or remove it first.");
    assert.deepEqual(error.problems, []);
    assert.ok(error.cause instanceof Error);
    assert.equal((error.cause as NodeJS.ErrnoException).code, "EEXIST");
    return true;
  });
  assert.equal(fs.readFileSync(path.join(target, "keep.txt"), "utf8"), "installed theme bytes");
  assert.deepEqual(fs.readdirSync(target), ["keep.txt"]);
  assert.equal(fs.existsSync(path.join(held, themeId, "theme.json")), true);
});

test("restore exposes the exact placement problems through its typed check failure", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  placeTheme(path.join(held, "declarative/minimal-declarative"));
  assert.throws(() => restoreHeldBackTheme({ siteDir, themesDir, themes: [], themeId: "declarative/minimal-declarative", approvedDigest: "approved", explainThemeTree: () => ["unsafe asset path"] }), error => {
    assert.ok(error instanceof HeldBackThemeError);
    assert.equal(error.code, "CHECK_FAILED");
    assert.equal(error.message, "This theme still fails the safety checks, so it stays held back.");
    assert.deepEqual(error.problems, ["unsafe asset path"]);
    return true;
  });
  assert.equal(fs.existsSync(themesDir), false);
  assert.equal(fs.existsSync(path.join(held, "declarative/minimal-declarative/theme.json")), true);
});

test("a failed restore rename removes the claimed live folder and leaves the held-back choice intact", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const themeId = "declarative/minimal-declarative";
  const dir = path.join(held, themeId);
  placeTheme(dir);
  recordHeldBackChoice({ siteDir, chosenThemeId: "minimal-declarative", finalThemeId: "starter" });
  const check = checkHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree });
  assert.equal(check.passes, true);
  assert.ok(check.digest);
  const target = path.join(themesDir, themeId);
  const failure = Object.assign(new Error("rename storage failure"), { code: "EIO" });
  const rename = fs.renameSync;
  const calls: unknown[][] = [];
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (from !== dir) return rename(from, to);
    calls.push([from, to]);
    throw failure;
  });
  const themes: DiscoveredTheme[] = [];
  assert.throws(() => restoreHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree, themes, approvedDigest: check.digest! }), error => error === failure);
  assert.deepEqual(calls, [[dir, target]]);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.existsSync(path.join(dir, "theme.json")), true);
  assert.deepEqual(themes, []);
  assert.deepEqual(readHeldBackChoice({ siteDir }), { chosenThemeId: themeId, fallbackThemeId: "starter" });
});

test("unexpected live-folder claim faults propagate without moving the held-back theme", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const themeId = "declarative/minimal-declarative";
  const dir = path.join(held, themeId);
  placeTheme(dir);
  const check = checkHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree });
  assert.equal(check.passes, true);
  assert.ok(check.digest);
  const target = path.join(themesDir, themeId);
  const failure = Object.assign(new Error("claim storage failure"), { code: "EIO" });
  const mkdir = fs.mkdirSync;
  const calls: unknown[][] = [];
  t.mock.method(fs, "mkdirSync", (...args: Parameters<typeof fs.mkdirSync>) => {
    if (args[0] !== target) return mkdir(...args);
    calls.push(args);
    throw failure;
  });
  assert.throws(() => restoreHeldBackTheme({ siteDir, themesDir, themeId, explainThemeTree, themes: [], approvedDigest: check.digest! }), error => error === failure);
  assert.deepEqual(calls, [[target]]);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.existsSync(path.join(dir, "theme.json")), true);
});

test("a failed digest read closes its file descriptor and permits a subsequent check", t => {
  const { siteDir, themesDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  placeTheme(path.join(held, "declarative/minimal-declarative"));
  const failure = Object.assign(new Error("digest read failed"), { code: "EIO" });
  const read = fs.readFileSync;
  const failedDescriptors: number[] = [];
  const readStub = t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (typeof args[0] !== "number") return read(...args);
    failedDescriptors.push(args[0]);
    throw failure;
  });
  const close = t.mock.method(fs, "closeSync");
  const request = { siteDir, themesDir, themeId: "declarative/minimal-declarative", explainThemeTree };
  assert.throws(() => checkHeldBackTheme(request), error => error === failure);
  assert.equal(failedDescriptors.length, 1);
  assert.deepEqual(close.mock.calls.map(call => call.arguments), [[failedDescriptors[0]]]);
  readStub.mock.restore();
  const check = checkHeldBackTheme(request);
  assert.equal(check.passes, true);
  assert.deepEqual(check.problems, []);
  assert.match(check.digest!, /^[a-f0-9]{64}$/);
});

test("held-back name grammar accepts 128 characters and refuses a 129th", () => {
  const name = "A" + "x".repeat(127);
  assert.deepEqual(parseHeldBackId({ themeId: "static/" + name }), { id: "static/" + name, tierPath: "static", name });
  assert.throws(() => parseHeldBackId({ themeId: "static/" + name + "x" }), {
    name: "HeldBackThemeError", code: "INVALID_ID", message: "That is not a held-back theme name.",
  });
});

test("held-back id grammar refuses a trailing newline instead of accepting a partial name", () => {
  assert.throws(() => parseHeldBackId({ themeId: "static/evening\n" }), {
    name: "HeldBackThemeError", code: "INVALID_ID", message: "That is not a held-back theme name.",
  });
});

test("the held-back notice follows the fallback choice and disappears after the folder moves", t => {
  const { siteDir, held } = site();
  t.after(() => fs.rmSync(siteDir, { recursive: true, force: true }));
  const dir = path.join(held, "declarative/minimal-declarative");
  placeTheme(dir);
  recordHeldBackChoice({ siteDir, chosenThemeId: "minimal-declarative", finalThemeId: "starter" });
  assert.deepEqual(chosenThemeHeldBack({ siteDir, activeThemeId: "starter" }), {
    themeId: "declarative/minimal-declarative", name: "Minimal Declarative", fallbackThemeId: "starter",
  });
  assert.equal(chosenThemeHeldBack({ siteDir, activeThemeId: "other-theme" }), null);
  fs.renameSync(dir, path.join(siteDir, "moved-theme"));
  assert.equal(chosenThemeHeldBack({ siteDir, activeThemeId: "starter" }), null);
  forgetHeldBackChoice({ siteDir, themeId: "declarative/minimal-declarative" });
  assert.equal(readHeldBackChoice({ siteDir }), null);
  assert.equal(chosenThemeHeldBack({ siteDir, activeThemeId: "starter" }), null);
});
