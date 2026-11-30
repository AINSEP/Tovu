import assert from "node:assert/strict";
import test from "node:test";
import type { PositionalMailer } from "@jini-ai/core/contracts/mail";
import { isMailDeliveryAvailable } from "../../index.js";

function fixture({ readDriver }: { readDriver: () => string }, _options = {}) {
  let reads = 0;
  const sends: string[] = [];
  const mailer: PositionalMailer = {
    capabilities: () => {
      reads += 1;
      return { driver: readDriver(), supportsIdempotencyKey: false, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false };
    },
    send: async () => { sends.push("send"); throw new Error("availability must not send mail"); },
    sendBatch: async () => { sends.push("sendBatch"); throw new Error("availability must not send a batch"); },
  };
  return { mailer, sends, reads: () => reads };
}

for (const [driver, available] of [["console", false], ["smtp", true], ["hosted-plugin", true]] as const) {
  test(`mail delivery availability for ${driver} reads capabilities without sending`, () => {
    const f = fixture({ readDriver: () => driver });
    assert.equal(isMailDeliveryAvailable(f.mailer), available);
    assert.equal(f.reads(), 1);
    assert.deepEqual(f.sends, []);
  });
}

test("mail delivery availability follows a hydrated mailer's current driver on every read", () => {
  let driver = "console";
  const f = fixture({ readDriver: () => driver });
  assert.equal(isMailDeliveryAvailable(f.mailer), false);
  driver = "smtp";
  assert.equal(isMailDeliveryAvailable(f.mailer), true);
  driver = "console";
  assert.equal(isMailDeliveryAvailable(f.mailer), false);
  assert.equal(f.reads(), 3);
  assert.deepEqual(f.sends, []);
});

test("mail delivery availability propagates a capability failure and can be read again after recovery", () => {
  const failure = new Error("mail capabilities unavailable");
  let failing = true;
  const f = fixture({ readDriver: () => { if (failing) throw failure; return "smtp"; } });
  assert.throws(() => isMailDeliveryAvailable(f.mailer), error => error === failure);
  failing = false;
  assert.equal(isMailDeliveryAvailable(f.mailer), true);
  assert.equal(f.reads(), 2);
  assert.deepEqual(f.sends, []);
});
