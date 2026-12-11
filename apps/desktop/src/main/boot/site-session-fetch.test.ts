import assert from "node:assert/strict";
import test from "node:test";
import { declineBackgroundClientCertificate } from "./site-session-fetch.ts";

test("background requests continue without a client certificate, leaving renderer selection alone", () => {
  const calls: unknown[] = [];
  const event = { preventDefault: () => calls.push("preventDefault") };
  const callback = (...args: unknown[]) => calls.push(args);

  declineBackgroundClientCertificate({ event, contents: {}, callback });
  assert.deepEqual(calls, []);

  declineBackgroundClientCertificate({ event, contents: null, callback });
  assert.deepEqual(calls, ["preventDefault", []]);
});
