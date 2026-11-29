/**
 * @file `scripts/check-single-jini.ts` — the gate around `duplicate-package-instances.ts` — over a
 * fake duplicate finder, plus the real repo install once.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { repoDuplicates, runSingleJiniCheck } from "../scripts/check-single-jini.ts";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) } };
}

test("one copy of every package passes", () => {
  const io = capture();
  assert.equal(runSingleJiniCheck({ findDuplicates: () => [], root: "/repo", ...io.io }), 0);
  assert.deepEqual(io.out, ["check-single-jini: OK — one copy of every @jini-ai/* package\n"]);
  assert.deepEqual(io.err, []);
});

test("a duplicate is named with every repo-relative path and the cleanup", () => {
  const io = capture();
  const duplicates = [{ name: "@jini-ai/core", paths: ["/repo/apps/desktop/node_modules/@jini-ai/core", "/repo/node_modules/@jini-ai/core"] }];
  assert.equal(runSingleJiniCheck({ findDuplicates: () => duplicates, root: "/repo", ...io.io }), 1);
  assert.match(io.err[0]!, /installed more than once/);
  assert.equal(io.err[1], "  - @jini-ai/core\n      apps/desktop/node_modules/@jini-ai/core\n      node_modules/@jini-ai/core\n");
  assert.match(io.err[2]!, /rm -rf apps\/desktop\/node_modules/);
  assert.deepEqual(io.out, []);
});

test("a failure to read the install fails the gate with the reason", () => {
  const io = capture();
  const findDuplicates = () => { throw new Error("EACCES: node_modules"); };
  assert.equal(runSingleJiniCheck({ findDuplicates, root: "/repo", ...io.io }), 1);
  assert.deepEqual(io.err, ["check-single-jini: could not read the install: EACCES: node_modules\n"]);
  const thrown = () => { throw "plain"; };
  runSingleJiniCheck({ findDuplicates: thrown, root: "/repo", ...io.io });
  assert.equal(io.err[1], "check-single-jini: could not read the install: plain\n");
});

test("this checkout's single install has one copy of every @jini-ai/* package", () => {
  assert.deepEqual(repoDuplicates(), []);
});
