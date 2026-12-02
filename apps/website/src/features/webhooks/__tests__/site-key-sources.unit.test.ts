import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SITE_KEY_ENV_VAR_NAME, LEGACY_SITE_KEY_FILENAME, readSiteKeySourceMaterial, readSiteMetaId, readSiteMetaJson, resolveSiteKeyEnv, resolveSiteKeyFingerprint, resolveSiteKeyId, siteKeyEnvOnlySources, siteKeyFilePathFrom, siteKeySources, siteKeySourcesForSiteDir } from "../site-key-read-bindings.js";
import { isSafeSiteKeyId } from "@jini-ai/platform/secrets/root-key/sources";

/**
 * @file Site-key plan §A.1 slice 1 — `siteKeySources` is a pure ordering function: given a mode,
 * env snapshot, home/cwd, and this site's `siteKeyId`, it returns the candidate places to look, in
 * precedence order. It never touches the filesystem or `process.env` itself.
 */

const HOME = "/home/owner";
const CWD = "/workspace/Tovu";

test("readSiteMetaJson preserves metadata fields and rereads changes without rewriting the file", (t) => {
  const siteDir = mkdtempSync(join(tmpdir(), "tovu-site-meta-read-"));
  t.after(() => rmSync(siteDir, { recursive: true, force: true }));
  const filePath = join(siteDir, ".site-meta.json");
  const first = { siteId: "site-first", siteKeyId: "key-first", siteKeyFingerprint: "abc123", extra: { retained: true } };
  const raw = `  ${JSON.stringify(first)}\n`;
  writeFileSync(filePath, raw);
  assert.deepEqual(readSiteMetaJson({ siteDir }), first);
  assert.equal(readFileSync(filePath, "utf8"), raw);
  writeFileSync(filePath, '{"siteId":"site-second","extra":42}');
  assert.deepEqual(readSiteMetaJson({ siteDir }), { siteId: "site-second", extra: 42 });
});

test("readSiteMetaId prefers site identity over the distinct encryption key identity", (t) => {
  const siteDir = mkdtempSync(join(tmpdir(), "tovu-site-meta-identity-"));
  t.after(() => rmSync(siteDir, { recursive: true, force: true }));
  writeFileSync(join(siteDir, ".site-meta.json"), '{"siteId":"site-own","siteKeyId":"key-other"}');
  assert.equal(readSiteMetaId({ siteDir }), "site-own");
  assert.equal(resolveSiteKeyId({ siteDir }), "key-other");
});

test("readSiteMetaId falls back to the first-boot key id when site identity is absent, blank or not a string", (t) => {
  const siteDir = mkdtempSync(join(tmpdir(), "tovu-site-meta-first-boot-"));
  t.after(() => rmSync(siteDir, { recursive: true, force: true }));
  for (const metadata of [{}, { siteId: "" }, { siteId: 42 }, { siteId: null }]) {
    writeFileSync(join(siteDir, ".site-meta.json"), JSON.stringify({ ...metadata, siteKeyId: "first-boot-key" }));
    assert.equal(readSiteMetaId({ siteDir }), "first-boot-key", JSON.stringify(metadata));
  }
});

test("metadata readers return no value for missing, malformed and non-object metadata or unusable identity fields", (t) => {
  const siteDir = mkdtempSync(join(tmpdir(), "tovu-site-meta-unreadable-"));
  t.after(() => rmSync(siteDir, { recursive: true, force: true }));
  assert.equal(readSiteMetaJson({ siteDir }), undefined);
  assert.equal(readSiteMetaId({ siteDir }), undefined);
  for (const raw of ["{broken", "null", "[]", "42", '"text"']) {
    writeFileSync(join(siteDir, ".site-meta.json"), raw);
    assert.equal(readSiteMetaJson({ siteDir }), undefined, raw);
    assert.equal(readSiteMetaId({ siteDir }), undefined, raw);
  }
  for (const metadata of [{}, { siteId: "", siteKeyId: "" }, { siteId: 42, siteKeyId: false }]) {
    writeFileSync(join(siteDir, ".site-meta.json"), JSON.stringify(metadata));
    assert.deepEqual(readSiteMetaJson({ siteDir }), metadata);
    assert.equal(readSiteMetaId({ siteDir }), undefined, JSON.stringify(metadata));
  }
});

test("site-aware source composition uses the metadata key id and caller mode, environment and paths", (t) => {
  const siteDir = mkdtempSync(join(tmpdir(), "tovu-site-aware-key-"));
  t.after(() => rmSync(siteDir, { recursive: true, force: true }));
  writeFileSync(join(siteDir, ".site-meta.json"), JSON.stringify({ siteId: "site-xyz", siteKeyId: "key-distinct" }));
  const env = { [SITE_KEY_ENV_VAR_NAME]: "a".repeat(64) };
  const local = siteKeySourcesForSiteDir({ siteDir, mode: "local", env, home: HOME, cwd: CWD });
  assert.deepEqual(local, [
    { kind: "per-site-file", path: join(HOME, ".tovu", "site-keys", "key-distinct.hex") },
    { kind: "env" },
    { kind: "legacy-shared-file", path: join(HOME, ".tovu", LEGACY_SITE_KEY_FILENAME) },
  ]);
  assert.equal(siteKeyFilePathFrom({ sources: local }), join(HOME, ".tovu", "site-keys", "key-distinct.hex"));
  assert.deepEqual(siteKeySourcesForSiteDir({ siteDir, mode: "production", env, home: HOME, cwd: CWD }), [
    { kind: "env" },
    { kind: "volume-file", path: join(CWD, "sites", ".tovu", "site-key.hex") },
    { kind: "legacy-volume-file", path: join(CWD, "sites", ".tovu", LEGACY_SITE_KEY_FILENAME) },
  ]);
});

test("local mode with a siteKeyId: [per-site file, env, legacy shared file], in that order", () => {
  const sources = siteKeySources({ mode: "local", env: {}, home: HOME, cwd: CWD, siteKeyId: "site-abc" });

  assert.deepEqual(
    sources.map((s) => s.kind),
    ["per-site-file", "env", "legacy-shared-file"]
  );
  assert.equal(sources[0].path, join(HOME, ".tovu", "site-keys", "site-abc.hex"));
  assert.deepEqual(sources[1], { kind: "env" });
  assert.equal(sources[2].path, join(HOME, ".tovu", LEGACY_SITE_KEY_FILENAME));
});

test("production mode: [env, legacy volume file] — never a per-site file, regardless of siteKeyId", () => {
  const sources = siteKeySources({ mode: "production", env: {}, home: HOME, cwd: CWD, siteKeyId: "site-abc" });

  assert.deepEqual(
    sources.map((s) => s.kind),
    ["env", "volume-file", "legacy-volume-file"]
  );
  assert.deepEqual(sources[0], { kind: "env" });
  assert.equal(sources[1].path, join(CWD, "sites", ".tovu", "site-key.hex"));
  assert.equal(sources[2].path, join(CWD, "sites", ".tovu", LEGACY_SITE_KEY_FILENAME));
});

test("a missing siteKeyId drops the per-site candidate in local mode: [env, legacy shared file]", () => {
  const sources = siteKeySources({ mode: "local", env: {}, home: HOME, cwd: CWD });

  assert.deepEqual(
    sources.map((s) => s.kind),
    ["env", "legacy-shared-file"]
  );
});

test("an empty-string siteKeyId is treated the same as missing — no per-site candidate", () => {
  const sources = siteKeySources({ mode: "local", env: {}, home: HOME, cwd: CWD, siteKeyId: "" });

  assert.deepEqual(
    sources.map((s) => s.kind),
    ["env", "legacy-shared-file"]
  );
});

test("the env candidate resolves TOVU_SITE_KEY", () => {
  const sources = siteKeySources({
    mode: "local",
    env: { [SITE_KEY_ENV_VAR_NAME]: "aa".repeat(32) },
    home: HOME,
    cwd: CWD,
    siteKeyId: "site-abc",
  });

  const envSource = sources.find((s) => s.kind === "env");
  assert.deepEqual(envSource, { kind: "env" });
  assert.deepEqual(resolveSiteKeyEnv({ env: { [SITE_KEY_ENV_VAR_NAME]: "aa".repeat(32) } }), { kind: "ok", value: "aa".repeat(32), varName: "TOVU_SITE_KEY" });
});

test("the pre-rename env name is no longer read at all — only TOVU_SITE_KEY resolves", () => {
  // Built from parts so the site-key naming guard does not flag this regression check itself.
  const removedName = ["TOVU", "INTEGRATIONS", "ROOT", "KEY"].join("_");
  assert.deepEqual(resolveSiteKeyEnv({ env: { [removedName]: "bb".repeat(32) } }), { kind: "absent" });
  assert.deepEqual(resolveSiteKeyEnv({ env: { [removedName]: "bb".repeat(32), [SITE_KEY_ENV_VAR_NAME]: "aa".repeat(32) } }), { kind: "ok", value: "aa".repeat(32), varName: "TOVU_SITE_KEY" });
});

test("every non-env source carries a path and no envVarName; the env source carries envVarName and no path", () => {
  const sources = siteKeySources({ mode: "local", env: {}, home: HOME, cwd: CWD, siteKeyId: "site-abc" });

  for (const source of sources) {
    if (source.kind === "env") {
      assert.equal(source.path, undefined);
      assert.deepEqual(source, { kind: "env" });
    } else {
      assert.ok(source.path);
      assert.equal("envVarName" in source, false);
    }
  }
});

/**
 * §A3a/A3b — `resolveSiteKeyId`: the boot/admin-route reader for `.site-meta.json`'s site-key id.
 * A4 (not built yet) is what WRITES a distinct `siteKeyId` field; until then every site's key is
 * named after its `siteId` (A.1: "It defaults to siteId when missing") — so this function accepts
 * either field, preferring `siteKeyId` when both are present (forward-compatible with A4's write).
 */
test("resolveSiteKeyId: reads .site-meta.json's siteId when there is no distinct siteKeyId field yet", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-id-"));
  try {
    writeFileSync(join(dir, ".site-meta.json"), JSON.stringify({ siteId: "site-xyz" }));
    assert.equal(resolveSiteKeyId({ siteDir: dir }), "site-xyz");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSiteKeyId: prefers a distinct siteKeyId field over siteId when both are present (A4 forward-compat)", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-id-"));
  try {
    writeFileSync(join(dir, ".site-meta.json"), JSON.stringify({ siteId: "site-xyz", siteKeyId: "key-abc" }));
    assert.equal(resolveSiteKeyId({ siteDir: dir }), "key-abc");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSiteKeyId: undefined (never throws) when .site-meta.json is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-id-"));
  try {
    assert.equal(resolveSiteKeyId({ siteDir: dir }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSiteKeyId: undefined (never throws) when .site-meta.json is not valid JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-id-"));
  try {
    writeFileSync(join(dir, ".site-meta.json"), "{not json");
    assert.equal(resolveSiteKeyId({ siteDir: dir }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSiteKeyId: undefined when siteId is present but not a non-empty string", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-id-"));
  try {
    writeFileSync(join(dir, ".site-meta.json"), JSON.stringify({ siteId: "" }));
    assert.equal(resolveSiteKeyId({ siteDir: dir }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("siteKeyFilePathFrom: the per-site-file candidate's path when one is present in sources", () => {
  const sources = siteKeySources({ mode: "local", env: {}, home: HOME, cwd: CWD, siteKeyId: "site-abc" });
  assert.equal(siteKeyFilePathFrom({ sources }), join(HOME, ".tovu", "site-keys", "site-abc.hex"));
});

/**
 * §A.6 — `resolveSiteKeyFingerprint`: the read-only sibling of `resolveSiteKeyId`, backing the
 * admin site key route's `"mismatch"` state (a resolved key whose fingerprint differs from
 * `.site-meta.json`'s own stamped `siteKeyFingerprint`).
 */
test("resolveSiteKeyFingerprint: reads .site-meta.json's stamped siteKeyFingerprint", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-fingerprint-"));
  try {
    writeFileSync(join(dir, ".site-meta.json"), JSON.stringify({ siteId: "site-xyz", siteKeyFingerprint: "abc123abc123" }));
    assert.equal(resolveSiteKeyFingerprint({ siteDir: dir }), "abc123abc123");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSiteKeyFingerprint: undefined (never throws) when .site-meta.json is missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-fingerprint-"));
  try {
    assert.equal(resolveSiteKeyFingerprint({ siteDir: dir }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSiteKeyFingerprint: undefined (never throws) when .site-meta.json is not valid JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-fingerprint-"));
  try {
    writeFileSync(join(dir, ".site-meta.json"), "{not json");
    assert.equal(resolveSiteKeyFingerprint({ siteDir: dir }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSiteKeyFingerprint: undefined when the field is present but not a non-empty string", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-fingerprint-"));
  try {
    writeFileSync(join(dir, ".site-meta.json"), JSON.stringify({ siteId: "site-xyz", siteKeyFingerprint: 12345 }));
    assert.equal(resolveSiteKeyFingerprint({ siteDir: dir }), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("siteKeyFilePathFrom: the given fallback when sources has no per-site-file candidate (e.g. production)", () => {
  const sources = siteKeySources({ mode: "production", env: {}, home: HOME, cwd: CWD });
  assert.equal(siteKeyFilePathFrom({ sources }), join(CWD, "sites", ".tovu", "site-key.hex"));
});

/**
 * Review fix (2026-09-24): `siteKeyId` comes from `.site-meta.json` — a file inside the site folder,
 * which any agent with write access there (or any imported/copied site folder) controls. It is
 * joined into `~/.tovu/site-keys/<id>.hex`, so a separator-bearing id would point the ONE key-file
 * writer (`ensureSiteKey`'s adopt) at an arbitrary path outside `~/.tovu/` — copying the live key
 * somewhere the agent deny lists (which cover `~/.tovu/**` only) do not reach.
 */
test("resolveSiteKeyId: an id carrying a path separator or traversal is rejected (undefined), never joined into a path", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-id-"));
  try {
    for (const bad of ["../../leak", "a/b", "..\\..\\leak", "C:leak", "x\u0000y", "a".repeat(129)]) {
      writeFileSync(join(dir, ".site-meta.json"), JSON.stringify({ siteId: "ok-site", siteKeyId: bad }));
      assert.equal(resolveSiteKeyId({ siteDir: dir }), undefined, `siteKeyId ${JSON.stringify(bad)} must be rejected`);
      writeFileSync(join(dir, ".site-meta.json"), JSON.stringify({ siteId: bad }));
      assert.equal(resolveSiteKeyId({ siteDir: dir }), undefined, `siteId ${JSON.stringify(bad)} must be rejected`);
    }
    writeFileSync(join(dir, ".site-meta.json"), JSON.stringify({ siteId: "3f2c1a9e-0b7d-4c55-9a1e-2d6f8b0c4e71" }));
    assert.equal(resolveSiteKeyId({ siteDir: dir }), "3f2c1a9e-0b7d-4c55-9a1e-2d6f8b0c4e71", "a UUID siteId (what initSite writes) still resolves");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("siteKeySources: a separator-bearing siteKeyId drops the per-site candidate instead of building a path outside ~/.tovu/site-keys", () => {
  const sources = siteKeySources({ mode: "local", env: {}, home: "/home/u", cwd: "/w", siteKeyId: "../../../tmp/leak" });
  assert.deepEqual(
    sources.map((source) => source.kind),
    ["env", "legacy-shared-file"]
  );
});

test("a BLANK TOVU_SITE_KEY resolves as absent, not as a present-but-invalid key", () => {
  for (const blank of ["", "   "]) {
    assert.deepEqual(resolveSiteKeyEnv({ env: { [SITE_KEY_ENV_VAR_NAME]: blank } }), { kind: "absent" });
  }
});

test("readSiteKeySourceMaterial: env yields the trimmed value with its var name; files yield raw content only when present", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-material-"));
  try {
    const keyFile = join(dir, "site-key.hex");
    writeFileSync(keyFile, "  ab12\n");
    assert.deepEqual(readSiteKeySourceMaterial({ source: { kind: "env" }, env: { [SITE_KEY_ENV_VAR_NAME]: " cafe " } }), { raw: "cafe", envVarName: SITE_KEY_ENV_VAR_NAME });
    assert.equal(readSiteKeySourceMaterial({ source: { kind: "env" }, env: {} }), undefined);
    assert.deepEqual(readSiteKeySourceMaterial({ source: { kind: "volume-file", path: keyFile }, env: {} }), { raw: "  ab12\n" }, "file content is never trimmed");
    assert.equal(readSiteKeySourceMaterial({ source: { kind: "volume-file", path: join(dir, "absent.hex") }, env: {} }), undefined);
    assert.equal(readSiteKeySourceMaterial({ source: { kind: "legacy-volume-file" }, env: {} }), undefined, "a file-kind source without a path has no material");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSiteKeyId/resolveSiteKeyFingerprint: JSON that is not an object (array, null, number) reads as no metadata", () => {
  const dir = mkdtempSync(join(tmpdir(), "tovu-site-key-meta-shape-"));
  try {
    for (const body of ["[\"site-1\"]", "null", "42"]) {
      writeFileSync(join(dir, ".site-meta.json"), body);
      assert.equal(resolveSiteKeyId({ siteDir: dir }), undefined, body);
      assert.equal(resolveSiteKeyFingerprint({ siteDir: dir }), undefined, body);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isSafeSiteKeyId refuses the dot directory names even though the character class allows dots", () => {
  assert.equal(isSafeSiteKeyId({ id: "." }), false);
  assert.equal(isSafeSiteKeyId({ id: ".." }), false);
  assert.equal(isSafeSiteKeyId({ id: "site.v2" }), true);
  assert.equal(isSafeSiteKeyId({ id: "a".repeat(129) }), false);
});

test("siteKeyEnvOnlySources is exactly the env candidate", () => {
  assert.deepEqual(siteKeyEnvOnlySources(), [{ kind: "env" }]);
});
