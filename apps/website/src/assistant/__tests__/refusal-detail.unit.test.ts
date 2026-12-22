import assert from "node:assert/strict";
import test from "node:test";
import { refusalDetail } from "../daemon-core-protocol.js";

test("a refusal without a readable reason still names its status", () => {
  for (const text of ["", "{}", "<html>bad gateway</html>", "null", '{"error":7}']) assert.equal(refusalDetail({ status: 502, text }), "(502)");
});

test("a refusal reports only the error fields, with secret shapes removed", () => {
  const secret = `ghp_${"a1B2".repeat(9)}`;
  const detail = refusalDetail({ status: 403, text: JSON.stringify({ error: `token ${secret} was refused`, prompt: "owner text" }) });
  assert.match(detail, /^\(403: token .* was refused\)$/);
  assert.equal(detail.includes(secret), false);
  assert.equal(detail.includes("owner text"), false);
});
