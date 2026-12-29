import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

/** @file A default path into one person's home folder works on one machine only, and this repo is public. */
const SCRIPTS = path.resolve(import.meta.dirname, "..");

test("no script under development/scripts has a path into someone's home folder", () => {
  const found = fs.readdirSync(SCRIPTS, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(mjs|cjs|js|ts|sh)$/.test(file) && !file.split(path.sep).includes("__tests__"))
    .filter((file) => /(?<![\w.])\/(Users|home)\/[a-z]/.test(fs.readFileSync(path.join(SCRIPTS, file), "utf8")));
  assert.deepEqual(found, []);
});
