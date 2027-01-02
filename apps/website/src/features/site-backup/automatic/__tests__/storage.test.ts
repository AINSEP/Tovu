import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { mkdir, stat, writeFile, readFile, readdir } from "node:fs/promises";
import Database from "better-sqlite3";
import { resolveAgentPluginLayout } from "../../../agent-plugins/layout.js";
import { backupService } from "../storage.js";
import { temporary, verifyArchive } from "../archive.js";

test("real file plan and snapshot stream to recoverable encrypted object parts", async () => {
  await temporary(async siteDir => {
    const objects = new Map<string, Buffer>();
    const key = randomBytes(32);
    let activeKey = key;
    const db = new Database(":memory:");
    db.exec("CREATE TABLE posts(body); INSERT INTO posts VALUES (randomblob(4600000))");
    const bytes = db.serialize();
    db.close();
    await writeFile(join(siteDir, "content.db"), bytes);
    await writeFile(join(siteDir, "config.json"), JSON.stringify({ name: "private marker" }));
    const uploads = join(siteDir, "uploads");
    await mkdir(uploads);
    await writeFile(join(uploads, "remote.jpg"), randomBytes(1024 * 1024));
    const service = backupService({
      siteStoragePaths: { contentDbPath: join(siteDir, "content.db") },
      workspaceId: "ws",
      siteBackupSources: { siteDir, mediaUploadsDir: uploads, isMediaRemote: async () => true, themesDir: join(siteDir, "themes"), skillsDir: join(siteDir, "skills"),
        agentPlugins: resolveAgentPluginLayout({ siteDir }, { env: {} }), bundledPluginIds: new Set(), tovuVersion: "1.0.0" },
      siteAssistantSecretKeyring: { derive: async () => activeKey },
      dbOps: {
        getCapabilities: async () => ({ restorePoint: { kind: "file-snapshot", costClass: "cheap" } }),
        captureRestorePoint: async (_input: unknown, { directory }: { directory: string }) => {
          const artifactRef = join(directory, "content.db");
          await writeFile(artifactRef, bytes);
          return { artifactRef, watermarkAtCapture: 1 };
        },
      },
      blobStore: {
        putIfAbsent: async ({ bytes: part, sha256 }: { bytes: Buffer; sha256: string }) => {
          assert.ok(part.length <= 4 * 1024 * 1024, "No uploaded part may exceed the chunk size");
          objects.set(sha256, part);
          return { storageKey: sha256, written: true };
        },
        get: async ({ storageKey }: { storageKey: string }) => objects.get(storageKey),
        remove: async ({ storageKey }: { storageKey: string }) => objects.delete(storageKey),
      },
    } as unknown as Parameters<typeof backupService>[0]);
    assert.ok(service, "Backups must be available for this site");
    const rule = { frequency: "daily", hourly: 1, daily: 0, monthly: 0, secondCopy: true } as const;
    service.configure(rule);
    await service.tick();
    assert.equal((await service.verify()).state, "verified");
    activeKey = randomBytes(32);
    await service.verify();
    assert.match(service.status().verified?.reason ?? "", /key/i);
    activeKey = key;
    const latest = service.status().latest;
    assert.ok(latest, "The finished copy must be listed");
    const { id, remoteIndex } = latest;
    assert.ok(remoteIndex, "The second copy must name its index");
    function object(key: string) {
      const value = objects.get(key);
      assert.ok(value, "Every key in the index must resolve to an object");
      return value;
    }
    const index = JSON.parse(object(remoteIndex).toString()) as { parts: string[] };
    assert.ok(index.parts.length >= 2, "The archive must span several parts");
    const size = (await stat(join(siteDir, ".maintenance", "automatic", id + ".backup"))).size;
    assert.ok(size < bytes.length + 4096, "object storage media is excluded");
    const restored = join(siteDir, "remote");
    await writeFile(restored, Buffer.concat(index.parts.map(object)));
    assert.equal((await readFile(restored)).includes("private marker"), false);
    await verifyArchive(restored, { key, id });
    service.configure(rule);
    await service.tick();
    assert.equal(objects.has(remoteIndex), false);
    assert.equal(service.status().totalBytes, size);
    assert.equal((await readdir(join(siteDir, ".maintenance", "automatic"))).length, 1);
  });
});

test("low space stops before a database snapshot is requested", async t => {
  await temporary(async siteDir => {
    const database = join(siteDir, "content.db");
    await writeFile(database, Buffer.alloc(4096));
    await writeFile(join(siteDir, "config.json"), JSON.stringify({ name: "x".repeat(12000) }));
    const probe = t.mock.method(fs, "statfs", async () => ({ bavail: 10000, bsize: 1 }));
    syncBuiltinESMExports();
    t.after(() => { probe.mock.restore(); syncBuiltinESMExports(); });
    let captures = 0;
    const service = backupService({
      siteStoragePaths: { contentDbPath: database },
      siteBackupSources: { siteDir, mediaUploadsDir: null, themesDir: join(siteDir, "themes"), skillsDir: join(siteDir, "skills"),
        agentPlugins: resolveAgentPluginLayout({ siteDir }, { env: {} }), bundledPluginIds: new Set(), tovuVersion: "1" },
      siteAssistantSecretKeyring: { derive: async () => randomBytes(32) },
      dbOps: {
        getCapabilities: async () => ({ restorePoint: { kind: "file-snapshot", costClass: "cheap" } }),
        captureRestorePoint: async () => { captures++; throw new Error("unexpected capture"); },
      },
    } as unknown as Parameters<typeof backupService>[0]);
    assert.ok(service, "Backups must be available for this site");
    service.configure({ frequency: "daily", hourly: 1, daily: 0, monthly: 0, secondCopy: false });
    await service.tick();
    assert.equal(captures, 0);
    assert.match(service.status().notice?.message ?? "", /disk/i);
  });
});
