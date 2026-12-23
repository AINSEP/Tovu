import assert from "node:assert/strict";
import test from "node:test";

import { refusalReason, responseRefusalReason } from "../refusal-reason.js";

test("a refused reply yields its code and message with local paths masked", () => {
  const reason = refusalReason({ text: JSON.stringify({ error: { code: "E_READ", message: "cannot open /home/someone/site/data.db" } }) });
  assert.match(reason, /^: E_READ: cannot open /);
  assert.doesNotMatch(reason, /home\/someone/);
  assert.equal(refusalReason({ text: "<html></html>" }), "");
});

test("an unread reply is read to a bound, and an unreadable or oversized one yields no reason", async () => {
  assert.equal(await responseRefusalReason({ response: Response.json({ message: "not ready" }) }), ": not ready");
  assert.equal(await responseRefusalReason({ response: new Response("x".repeat(10_000)) }), "");
  assert.equal(await responseRefusalReason({ response: new Response(null, { status: 500 }) }), "");
});
