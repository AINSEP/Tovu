import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { writeFile, readFile, readdir } from "node:fs/promises";
import Database from "better-sqlite3";
import { resolveAgentPluginLayout } from "../../agent-plugins/layout.js";
import { backupService } from "../storage.js";
import { temporary, verifyArchive } from "../archive.js";

test("real file plan and snapshot stream to recoverable encrypted object parts", async () => {
  await temporary(async siteDir => {
    const objects = new Map<string, Buffer>();
    const key = randomBytes(32);
    const db = new Database(":memory:");
    db.exec("CREATE TABLE posts(body); INSERT INTO posts VALUES (randomblob(4600000))");
    const bytes = db.serialize();
    db.close();
    await writeFile(join(siteDir, "config.json"), JSON.stringify({ name: "private marker" }));
    const service = backupService({
      workspaceId: "ws",
      siteBackupSources: { siteDir, mediaUploadsDir: null, themesDir: join(siteDir, "themes"), skillsDir: join(siteDir, "skills"),
        agentPlugins: resolveAgentPluginLayout({ siteDir }, { env: {} }), bundledPluginIds: new Set(), tovuVersion: "1.0.0" },
      siteAssistantSecretKeyring: { derive: async () => key },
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
          assert.ok(part.length <= 4 * 1024 * 1024);
          objects.set(sha256, part);
          return { storageKey: sha256, written: true };
        },
        get: async ({ storageKey }: { storageKey: string }) => objects.get(storageKey),
        remove: async ({ storageKey }: { storageKey: string }) => objects.delete(storageKey),
      },
    } as unknown as Parameters<typeof backupService>[0]);
    assert.ok(service);
    const rule = { frequency: "daily", hourly: 1, daily: 0, monthly: 0, secondCopy: true } as const;
    service.configure(rule);
    await service.tick();
    assert.equal((await service.verify()).state, "verified");
    const latest = service.status().latest;
    assert.ok(latest);
    const { id, remoteIndex } = latest;
    assert.ok(remoteIndex);
    function object(key: string) {
      const value = objects.get(key);
      assert.ok(value);
      return value;
    }
    const index = JSON.parse(object(remoteIndex).toString()) as { parts: string[] };
    assert.ok(index.parts.length >= 2);
    const restored = join(siteDir, "remote");
    await writeFile(restored, Buffer.concat(index.parts.map(object)));
    assert.equal((await readFile(restored)).includes("private marker"), false);
    await verifyArchive(restored, { key, id });
    service.configure(rule);
    await service.tick();
    assert.equal(objects.has(remoteIndex), false);
    assert.equal((await readdir(join(siteDir, ".maintenance", "automatic"))).length, 1);
  });
});
