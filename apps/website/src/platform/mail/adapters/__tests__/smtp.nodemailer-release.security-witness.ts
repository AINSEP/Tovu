/** Explicit registry-connected cloud witness, outside ordinary test discovery until the update. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { inspectTovuSmtpRelease, TOVU_SMTP_RELEASE_CANDIDATE } from "./fixtures/nodemailer-release.js";

const root = new URL("../../../../../../../", import.meta.url);

test("Tovu SMTP pin, lock and installed vendor match the registry-verified aged candidate", async t => {
  const npmrc = await readFile(new URL(".npmrc", root), "utf8");
  assert.match(npmrc, /^min-release-age=14\s*$/m, "the evidence must use Tovu's committed fourteen-day policy");
  // This is independent timestamp evidence. It does not prove that this runner's npm honors .npmrc.
  const evidence = await inspectTovuSmtpRelease({ fetch: globalThis.fetch, now: new Date(), nodeVersion: process.versions.node });
  t.diagnostic(JSON.stringify(evidence));
  const manifest = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  const lock = JSON.parse(await readFile(new URL("package-lock.json", root), "utf8"));
  assert.equal(manifest.dependencies.nodemailer, TOVU_SMTP_RELEASE_CANDIDATE, "update the exact root pin after candidate review");
  assert.equal(lock.packages[""].dependencies.nodemailer, TOVU_SMTP_RELEASE_CANDIDATE, "root lock spec must match the manifest");
  const copies = Object.entries(lock.packages).filter(([path]) => path.endsWith("/node_modules/nodemailer") || path === "node_modules/nodemailer");
  assert.ok(copies.length > 0, "the lock must contain the SMTP vendor");
  for (const [path, entry] of copies) {
    const locked = entry as { version?: string; resolved?: string; integrity?: string };
    assert.equal(locked.version, evidence.candidate, `${path}: unreviewed Nodemailer version`);
    assert.equal(locked.resolved, evidence.tarball, `${path}: artifact URL differs from the registry witness`);
    assert.equal(locked.integrity, evidence.integrity, `${path}: integrity differs from the hashed artifact`);
  }
  const installed = createRequire(import.meta.url)("nodemailer/package.json") as { version: string };
  assert.equal(installed.version, evidence.candidate, "contracts must exercise the verified installed vendor");
});
