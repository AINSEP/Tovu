import assert from "node:assert/strict";
import test from "node:test";
import { childExitStatus, withExitStatus } from "./child-exit-status.ts";

test("a signal is named instead of the missing exit code, and a plain exit names its code", () => {
  assert.equal(childExitStatus({ code: null, signal: "SIGKILL" }), "stopped by signal SIGKILL");
  assert.equal(childExitStatus({ code: 3, signal: null }), "exit code 3");
  assert.equal(childExitStatus({ code: 0, signal: undefined }), "exit code 0");
});

test("the child's own words stand alone for a plain exit and gain the signal when it was killed", () => {
  assert.equal(withExitStatus({ detail: "INTERNAL: disk full", code: 1, signal: null }), "INTERNAL: disk full");
  assert.equal(withExitStatus({ detail: "out of memory", code: null, signal: "SIGKILL" }), "out of memory (stopped by signal SIGKILL)");
});

test("a silent child is described by how it ended", () => {
  assert.equal(withExitStatus({ detail: "", code: 2, signal: null }), "it printed nothing before it ended with exit code 2");
  assert.equal(withExitStatus({ detail: "", code: null, signal: "SIGTERM" }), "it printed nothing before it was stopped by signal SIGTERM");
});
