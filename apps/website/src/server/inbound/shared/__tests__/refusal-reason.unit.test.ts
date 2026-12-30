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

test("the reply's error or request ID follows the message, and only an ID-shaped value is kept", () => {
  const daemon = { error: "The component catalog is unavailable.", code: "COMPONENT_CATALOG_UNAVAILABLE", errorId: "ERR-1111-2222-3333-4444" };
  assert.equal(refusalReason({ text: JSON.stringify(daemon) }),
    ": COMPONENT_CATALOG_UNAVAILABLE: The component catalog is unavailable. (ID ERR-1111-2222-3333-4444)");
  const envelope = { error: { code: "INTERNAL_ERROR", message: "failed", requestId: "4094d70c-bfc6-48d9-ae99-58b4581c1796" } };
  assert.equal(refusalReason({ text: JSON.stringify(envelope) }), ": INTERNAL_ERROR: failed (ID 4094d70c-bfc6-48d9-ae99-58b4581c1796)");
  for (const errorId of ["see /home/someone/log", "two\nlines", "x".repeat(129), 7, null]) {
    assert.equal(refusalReason({ text: JSON.stringify({ message: "failed", errorId }) }), ": failed", String(errorId));
  }
  assert.equal(refusalReason({ text: JSON.stringify({ message: "failed", errorId: "session-token-1" }) }, { exactSecrets: ["session-token-1"] })
    .includes("session-token-1"), false);
});
