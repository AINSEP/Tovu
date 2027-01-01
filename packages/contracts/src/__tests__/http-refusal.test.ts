import assert from "node:assert/strict";
import test from "node:test";
import { createApiError } from "@jini-ai/protocol";
import { readHttpRefusal } from "../http-refusal.js";

test("a refused assistant start quotes its incident even when middleware assigns a request ID", async () => {
  const reportId = "ERR-1234-ABCD-5678-EF01";
  const error = createApiError(
    { code: "DAEMON_START_FAILED", message: `The assistant could not start. Reference ${reportId}.` },
    { requestId: "request-123", details: { reportId } },
  );
  const response = Response.json({ error }, { status: 502 });
  assert.equal((await readHttpRefusal({ response })).errorId, reportId);
});
