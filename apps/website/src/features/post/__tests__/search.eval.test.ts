import assert from "node:assert/strict";
import test from "node:test";

import { EVAL_POSTS, EVAL_QUERIES, evalGateFailures, SQLITE_BASELINE } from "./search.eval.js";

test("search eval fixtures have unique populated records and complete baselines referencing only fixture posts", () => {
  assert.notEqual(EVAL_POSTS.length, 0);
  assert.notEqual(EVAL_QUERIES.length, 0);
  const postIds = new Set(EVAL_POSTS.map((post) => post.id));
  assert.equal(postIds.size, EVAL_POSTS.length);
  const queryIds = EVAL_QUERIES.map((query) => query.id);
  assert.equal(new Set(queryIds).size, EVAL_QUERIES.length);
  assert.deepEqual(Object.keys(SQLITE_BASELINE).sort(), [...queryIds].sort());

  for (const post of EVAL_POSTS) {
    assert.notEqual(post.id.trim(), "");
    assert.notEqual(post.title.trim(), "");
    assert.notEqual(post.text.trim(), "");
  }
  for (const query of EVAL_QUERIES) {
    assert.notEqual(query.id.trim(), "");
    assert.notEqual(query.class.trim(), "");
    assert.notEqual(query.query.trim(), "");
  }
  for (const [queryId, hits] of Object.entries(SQLITE_BASELINE)) {
    assert.equal(new Set(hits).size, hits.length, `${queryId} has duplicate ranked hits`);
    for (const hit of hits) {
      assert.equal(postIds.has(hit), true, `${queryId} refers to missing post ${hit}`);
    }
  }
});

test("search eval gate accepts the exact baseline without reporting differences", () => {
  const results = new Map<string, readonly string[]>(Object.entries(SQLITE_BASELINE));
  const reports: string[] = [];

  assert.deepEqual(evalGateFailures(results, (line) => reports.push(line)), []);
  assert.deepEqual(reports, []);
});

test("search eval gate accepts the SQLite winner at rank three and reports the changed ranking", () => {
  const results = new Map<string, readonly string[]>(Object.entries(SQLITE_BASELINE));
  results.set("q01", ["p15", "p02", "p01", "p03"]);
  const reports: string[] = [];

  assert.deepEqual(evalGateFailures(results, (line) => reports.push(line)), []);
  assert.deepEqual(reports, [
    'differs q01 exact "pricing": sqlite=p01 pg=p15,p02,p01,p03',
  ]);
});

test("search eval gate rejects the SQLite winner at rank four", () => {
  const results = new Map<string, readonly string[]>(Object.entries(SQLITE_BASELINE));
  results.set("q01", ["p15", "p02", "p03", "p01"]);
  const reports: string[] = [];

  assert.deepEqual(evalGateFailures(results, (line) => reports.push(line)), ["q01"]);
  assert.deepEqual(reports, [
    'FAILS q01 exact "pricing": sqlite=p01 pg=p15,p02,p03,p01',
  ]);
});

test("search eval gate rejects a result containing only SQLite's runner-up", () => {
  const results = new Map<string, readonly string[]>(Object.entries(SQLITE_BASELINE));
  results.set("q02", ["p13"]);
  const reports: string[] = [];

  assert.deepEqual(evalGateFailures(results, (line) => reports.push(line)), ["q02"]);
  assert.deepEqual(reports, [
    'FAILS q02 exact "kubernetes": sqlite=p02,p13 pg=p13',
  ]);
});

test("search eval gate rejects unexpected hits where SQLite found nothing", () => {
  const results = new Map<string, readonly string[]>(Object.entries(SQLITE_BASELINE));
  results.set("q07", ["p02"]);
  const reports: string[] = [];

  assert.deepEqual(evalGateFailures(results, (line) => reports.push(line)), ["q07"]);
  assert.deepEqual(reports, [
    'FAILS q07 prefix "kube": sqlite= pg=p02',
  ]);
});

test("search eval gate treats missing results as empty for matching and no-match queries", () => {
  const results = new Map<string, readonly string[]>(Object.entries(SQLITE_BASELINE));
  results.delete("q01");
  results.delete("q07");
  const reports: string[] = [];

  assert.deepEqual(evalGateFailures(results, (line) => reports.push(line)), ["q01"]);
  assert.deepEqual(reports, [
    'FAILS q01 exact "pricing": sqlite=p01 pg=',
  ]);
});

test("search eval gate collects all failures and diagnostics in query order rather than map order", () => {
  const results = new Map<string, readonly string[]>(Object.entries(SQLITE_BASELINE));
  for (const id of ["q01", "q02", "q07"]) results.delete(id);
  results.set("q07", ["p02"]);
  results.set("q02", []);
  results.set("q01", []);
  const reports: string[] = [];

  assert.deepEqual(evalGateFailures(results, (line) => reports.push(line)), ["q01", "q02", "q07"]);
  assert.deepEqual(reports, [
    'FAILS q01 exact "pricing": sqlite=p01 pg=',
    'FAILS q02 exact "kubernetes": sqlite=p02,p13 pg=',
    'FAILS q07 prefix "kube": sqlite= pg=p02',
  ]);
});
