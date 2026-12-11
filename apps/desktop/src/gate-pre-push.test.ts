import test from "node:test";
import assert from "node:assert/strict";
import { isSkippedInPrePush, localPrePushProblems } from "./gate-pre-push.ts";

// 2026-12-10: the pre-push hook ran `tests` and `coverage` locally and pushed the machine load to
// ~236. The manifest's per-gate `localPrePush` field is how a gate says "CI runs me, not the hook".

test("only an explicit localPrePush:false skips a gate", () => {
  assert.equal(isSkippedInPrePush({ gate: { id: "tests", localPrePush: false } }), true);
  assert.equal(isSkippedInPrePush({ gate: { id: "typecheck" } }), false, "no field means it runs locally");
  assert.equal(isSkippedInPrePush({ gate: { id: "typecheck", localPrePush: true } }), false);
});

test("a DISABLED gate is never reported as skipped — its disablement stays the thing that is printed", () => {
  assert.equal(isSkippedInPrePush({ gate: { id: "parked", enabled: false, localPrePush: false } }), false);
});

test("a non-boolean localPrePush is a manifest problem that names the gate and the value", () => {
  for (const bad of ["false", "no", 0, null, []]) {
    const problems = localPrePushProblems({ gates: [{ id: "tests", localPrePush: bad }] });
    assert.equal(problems.length, 1, `${JSON.stringify(bad)} must be rejected`);
    assert.match(problems[0]!, /gate "tests"/);
    assert.match(problems[0]!, /localPrePush/);
    assert.match(problems[0]!, /true or false/);
    assert.ok(problems[0]!.includes(JSON.stringify(bad)), "the offending value is shown");
  }
});

test("true, false and an absent field are all valid", () => {
  assert.deepEqual(
    localPrePushProblems({ gates: [{ id: "a", localPrePush: true }, { id: "b", localPrePush: false }, { id: "c" }] }),
    []
  );
});
