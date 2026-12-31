import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { readFile, writeFile, access } from "node:fs/promises";
import Database from "better-sqlite3";
import { temporary, verifyArchive, writeArchive } from "../archive.js";

test("encrypted multi-member restore verifies SQLite, empty files, authentication and cleanup", { timeout: 10000 }, async () => {
  let root = "";
  await temporary(async dir => {
    root = dir;
    const path = join(dir, "copy");
    const key = { id: "copy", key: randomBytes(32) };
    const db = new Database(":memory:");
    db.exec("create table posts(title text); insert into posts values ('private marker')");
    const data = db.serialize();
    db.close();
    async function* members() {
      yield { path: "database/content.db", bytes: data.length, content: [data] };
      yield { path: "media/a", bytes: 0, content: [] };
      yield { path: "media/b", bytes: 1048576, content: [randomBytes(1048576)] };
    }
    await writeArchive(path, key, members());
    const encrypted = await readFile(path);
    assert.equal(encrypted.includes("private marker"), false);
    await verifyArchive(path, key);
    await assert.rejects(verifyArchive(path, { ...key, id: "other" }));
    await writeFile(path, encrypted.subarray(0, -1));
    await assert.rejects(verifyArchive(path, key));
  });
  await assert.rejects(access(root));
});

test("restore rejects traversal and corrupt databases", async () => {
  await temporary(async dir => {
    for (const name of ["../outside", "database/content.db"]) {
      const key = { id: "copy", key: randomBytes(32) };
      const path = join(dir, key.key.toString("hex"));
      async function* members() { yield { path: name, bytes: 3, content: [Buffer.from("bad")] }; }
      await writeArchive(path, key, members());
      await assert.rejects(verifyArchive(path, key));
    }
  });
});
