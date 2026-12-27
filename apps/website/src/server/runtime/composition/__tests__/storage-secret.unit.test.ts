import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";

import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import {
  readSealedConnectionString,
  resolvePostgresConnectionString,
  STORAGE_SECRET_FILENAME,
  StorageSecretError,
  writeSealedConnectionString,
} from "../storage-secret.js";

/**
 * @file O3 — a Postgres site's connection string: sealed with the site key in the site folder, or
 * read from an environment variable; never in the clear on disk, never in an error message.
 *
 * Outcome Matrix:
 *   Given a sealed string                         -> it reads back; the file is 0600 and holds no plaintext
 *   Given another site key                        -> refused, the message names the file, not the value
 *   Given a tampered or malformed file             -> refused
 *   Given secretRef { env } set / unset            -> the value / a StorageSecretError naming the variable
 */

const URL = "postgresql://owner:PW-SENTINEL-51c3@db.example.test:5432/site";

test("new-site sealing prepares its identified key file and the default reader reopens it", (t) => {
  const dir = siteDir(t);
  const isolatedHome = path.join(dir, "isolated-home");
  const siteKeyId = "storage-secret-audit-site";
  fs.mkdirSync(isolatedHome);
  const script = `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import os from "node:os";
    import { mock } from "node:test";
    mock.module("node:os", { defaultExport: { ...os, homedir: () => ${JSON.stringify(isolatedHome)} },
      namedExports: { ...os, homedir: () => ${JSON.stringify(isolatedHome)} } });
    const { sealConnectionStringForNewSite, readSealedConnectionString } =
      await import(${JSON.stringify(new globalThis.URL("../storage-secret.ts", import.meta.url).href)});
    await sealConnectionStringForNewSite({ siteDir: ${JSON.stringify(dir)}, siteKeyId: ${JSON.stringify(siteKeyId)}, connectionString: ${JSON.stringify(URL)} });
    fs.writeFileSync(${JSON.stringify(path.join(dir, ".site-meta.json"))}, JSON.stringify({ siteKeyId: ${JSON.stringify(siteKeyId)} }));
    assert.equal(await readSealedConnectionString({ siteDir: ${JSON.stringify(dir)} }), ${JSON.stringify(URL)});
  `;
  // why: the sealer reads HOME/USERPROFILE before os.homedir(), and the isolated-catalog-home helper points
  // HOME at its own temp catalog, so the child's HOME must name the isolated home too.
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome, TOVU_RUNTIME_MODE: "local" };
  delete env.TOVU_SITE_KEY;
  const child = spawnSync(process.execPath, ["--import", "tsx", "--experimental-test-module-mocks", "--input-type=module", "--eval", script],
    { env, encoding: "utf8", timeout: 15_000 });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  const keyFile = path.join(isolatedHome, ".tovu/site-keys", `${siteKeyId}.hex`);
  assert.match(fs.readFileSync(keyFile, "utf8").trim(), /^[a-f0-9]{64}$/);
  assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
  const raw = fs.readFileSync(path.join(dir, STORAGE_SECRET_FILENAME), "utf8");
  assert.ok(!raw.includes("PW-SENTINEL-51c3") && !raw.includes("db.example.test"));
});

function siteDir(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-storage-secret-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sealerFor(keyring: InMemoryKeyring) {
  return { keyring, sealer: new AesGcmSecretSealer({ keyring }) };
}

test("a sealed connection string round-trips; the file is 0600 and never holds it in the clear", async (t) => {
  const dir = siteDir(t);
  const key = sealerFor(new InMemoryKeyring());
  await writeSealedConnectionString({ siteDir: dir, connectionString: URL }, key);
  const file = path.join(dir, STORAGE_SECRET_FILENAME);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const raw = fs.readFileSync(file, "utf8");
  assert.ok(!raw.includes("PW-SENTINEL-51c3") && !raw.includes("db.example.test"));
  assert.equal(await readSealedConnectionString({ siteDir: dir }, { sealer: key.sealer }), URL);
  assert.equal(await resolvePostgresConnectionString({ storage: { kind: "postgres", secretRef: "site" }, siteDir: dir }, { sealer: key.sealer }), URL);
  assert.deepEqual(fs.readdirSync(dir), [STORAGE_SECRET_FILENAME], "no temp file left behind");
});

test("another site key, a tampered file or a malformed one is refused without the value", async (t) => {
  const dir = siteDir(t);
  const mine = sealerFor(new InMemoryKeyring());
  await writeSealedConnectionString({ siteDir: dir, connectionString: URL }, mine);
  const refused = (pattern: RegExp) => (err: unknown) =>
    err instanceof StorageSecretError && pattern.test(err.message) && !err.message.includes("PW-SENTINEL");
  await assert.rejects(readSealedConnectionString({ siteDir: dir }, { sealer: sealerFor(new InMemoryKeyring()).sealer }), refused(/does not open with this site's key/));

  const file = path.join(dir, STORAGE_SECRET_FILENAME);
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  parsed.sealed.ciphertext = Buffer.from("tampered").toString("base64");
  fs.writeFileSync(file, JSON.stringify(parsed));
  await assert.rejects(readSealedConnectionString({ siteDir: dir }, { sealer: mine.sealer }), refused(/does not open with this site's key/));

  fs.writeFileSync(file, JSON.stringify({ version: 2 }));
  await assert.rejects(readSealedConnectionString({ siteDir: dir }, { sealer: mine.sealer }), refused(/is not a sealed connection string/));
  fs.writeFileSync(file, "{");
  await assert.rejects(readSealedConnectionString({ siteDir: dir }, { sealer: mine.sealer }), refused(/is not valid JSON/));
});

test("secretRef { env }: the variable's value, or an error naming the variable", async (t) => {
  const dir = siteDir(t);
  const storage = { kind: "postgres" as const, secretRef: { env: "SITE_PG_URL" } };
  assert.equal(await resolvePostgresConnectionString({ storage, siteDir: dir }, { env: { SITE_PG_URL: URL } }), URL);
  await assert.rejects(
    resolvePostgresConnectionString({ storage, siteDir: dir }, { env: { SITE_PG_URL: " " } }),
    (err: unknown) => err instanceof StorageSecretError && /environment variable SITE_PG_URL, which is not set/.test(err.message)
  );
});

for (const action of ["invalid", "refuse"] as const) {
  test(`new-site sealing refuses (${action} site key) before writing any sealed file`, async (t) => {
    const dir = siteDir(t);
    const asked: unknown[] = [];
    const { sealConnectionStringForNewSite } = await import("../storage-secret.js");
    await assert.rejects(
      sealConnectionStringForNewSite({ siteDir: dir, siteKeyId: "k1", connectionString: URL }, {
        ensure: async (input) => { asked.push({ siteDir: input.siteDir, siteKeyId: input.siteKeyId, dependent: await input.findSiteKeyDependentData!({ siteDir: input.siteDir }) }); return action === "invalid" ? { action, perSiteFilePath: "x", reason: "bad" } as never : { action, perSiteFilePath: "x" } as never; },
        sealerFor: () => { throw new Error("must not build a sealer after a refusal"); },
      }),
      (error: unknown) => error instanceof StorageSecretError && error.message === `could not prepare this site's key to seal its Postgres connection string (${action}); fix the site key, then retry`,
    );
    assert.deepEqual(asked, [{ siteDir: dir, siteKeyId: "k1", dependent: false }]);
    assert.equal(fs.existsSync(path.join(dir, STORAGE_SECRET_FILENAME)), false);
  });
}

test("new-site sealing seals with the sealer built for the new site's key id and returns it", async (t) => {
  const dir = siteDir(t);
  const sealing = sealerFor(new InMemoryKeyring());
  const keyIds: string[] = [];
  const { sealConnectionStringForNewSite } = await import("../storage-secret.js");
  const returned = await sealConnectionStringForNewSite({ siteDir: dir, siteKeyId: "k2", connectionString: URL }, {
    ensure: async () => ({ action: "mint" }) as never,
    sealerFor: (siteKeyId) => { keyIds.push(siteKeyId); return sealing; },
  });
  assert.equal(returned, sealing);
  assert.deepEqual(keyIds, ["k2"]);
  assert.equal(await readSealedConnectionString({ siteDir: dir }, { sealer: sealing.sealer }), URL);
});

test("the site key's sealer finds the key under USERPROFILE when HOME is unset, and only that key opens the file", async (t) => {
  const { siteSecretSealer } = await import("../storage-secret.js");
  const dir = siteDir(t);
  const homeWith = (name: string, hex: string) => {
    const home = path.join(dir, name);
    fs.mkdirSync(path.join(home, ".tovu/site-keys"), { recursive: true });
    fs.writeFileSync(path.join(home, ".tovu/site-keys/k-profile.hex"), hex, { mode: 0o600 });
    return home;
  };
  const profileHome = homeWith("profile-home", "a1".repeat(32));
  const otherHome = homeWith("other-home", "b2".repeat(32));
  const options = (env: NodeJS.ProcessEnv) => ({ env: { TOVU_RUNTIME_MODE: "local", TOVU_SITE_PROCESS_CWD: dir, ...env }, siteKeyId: "k-profile" });
  await writeSealedConnectionString({ siteDir: dir, connectionString: URL }, siteSecretSealer({ siteDir: dir }, options({ USERPROFILE: profileHome })));
  assert.equal(await readSealedConnectionString({ siteDir: dir }, { sealer: siteSecretSealer({ siteDir: dir }, options({ HOME: profileHome })).sealer }), URL);
  await assert.rejects(
    readSealedConnectionString({ siteDir: dir }, { sealer: siteSecretSealer({ siteDir: dir }, options({ HOME: otherHome })).sealer }),
    (err: unknown) => err instanceof StorageSecretError && /does not open with this site's key/.test(err.message),
  );
});

test("with neither HOME nor USERPROFILE in its environment, the site key's sealer looks in the OS home directory", async (t) => {
  const { siteSecretSealer } = await import("../storage-secret.js");
  const dir = siteDir(t);
  // The isolated-catalog-home import points the OS home at a throwaway temp folder.
  const keyFile = path.join(os.homedir(), ".tovu/site-keys/k-os-home.hex");
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, "c3".repeat(32), { mode: 0o600 });
  t.after(() => fs.rmSync(keyFile, { force: true }));
  const options = (env: NodeJS.ProcessEnv) => ({ env: { TOVU_RUNTIME_MODE: "local", TOVU_SITE_PROCESS_CWD: dir, ...env }, siteKeyId: "k-os-home" });
  await writeSealedConnectionString({ siteDir: dir, connectionString: URL }, siteSecretSealer({ siteDir: dir }, options({})));
  assert.equal(await readSealedConnectionString({ siteDir: dir }, { sealer: siteSecretSealer({ siteDir: dir }, options({ HOME: os.homedir() })).sealer }), URL);
});

test("secretRef { env } without an injected environment reads the process environment", async (t) => {
  const dir = siteDir(t);
  const name = "TOVU_STORAGE_SECRET_UNIT_PG_URL";
  process.env[name] = URL;
  t.after(() => { delete process.env[name]; });
  assert.equal(await resolvePostgresConnectionString({ storage: { kind: "postgres", secretRef: { env: name } }, siteDir: dir }), URL);
});

test("an unset Postgres variable refuses with its name and never falls back to the sealed site secret", async (t) => {
  const dir = siteDir(t);
  const sealing = sealerFor(new InMemoryKeyring());
  await writeSealedConnectionString({ siteDir: dir, connectionString: URL }, sealing);

  await assert.rejects(resolvePostgresConnectionString({
    siteDir: dir, storage: { kind: "postgres", secretRef: { env: "MISSING_SITE_PG_URL" } },
  }, { env: {}, sealer: sealing.sealer }), {
    name: "StorageSecretError",
    message: "this site reads its Postgres connection string from the environment variable MISSING_SITE_PG_URL, which is not set",
  });
  assert.equal(await readSealedConnectionString({ siteDir: dir }, { sealer: sealing.sealer }), URL);
});

test("new-site sealing saves the preferred form of the connection string", async (t) => {
  const dir = siteDir(t);
  const key = sealerFor(new InMemoryKeyring());
  const { sealConnectionStringForNewSite } = await import("../storage-secret.js");
  await sealConnectionStringForNewSite({ siteDir: dir, siteKeyId: "site", connectionString: URL }, {
    ensure: async () => ({ action: "ready" }) as never,
    sealerFor: () => key,
    prefer: async ({ connectionString }) => `${connectionString}?application_name=preferred`,
  });
  assert.equal(await readSealedConnectionString({ siteDir: dir }, { sealer: key.sealer }), `${URL}?application_name=preferred`);
});
