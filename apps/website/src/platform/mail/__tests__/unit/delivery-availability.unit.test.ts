import assert from "node:assert/strict";
import test from "node:test";
import type { PositionalMailer } from "@jini-ai/platform/mail";

import { isMailDeliveryAvailable } from "../../delivery-availability.js";

test("delivery availability follows driver swaps on each read without sending mail", () => {
  let driver = "console";
  let capabilityReads = 0;
  const sendAttempts: string[] = [];
  const mailer: PositionalMailer = {
    capabilities: () => {
      capabilityReads++;
      return { driver, supportsIdempotencyKey: false, supportsWebhookFeedback: false, maxBatchSize: 1, supportsAttachments: false };
    },
    send: async () => { sendAttempts.push("send"); throw new Error("availability checks must never send mail"); },
    sendBatch: async () => { sendAttempts.push("sendBatch"); throw new Error("availability checks must never send mail"); },
  };
  const outcomes: boolean[] = [];
  for (const nextDriver of ["console", "smtp", "future-provider", "console"]) {
    driver = nextDriver;
    outcomes.push(isMailDeliveryAvailable(mailer));
  }
  assert.deepEqual(outcomes, [false, true, true, false]);
  assert.equal(capabilityReads, 4);
  assert.deepEqual(sendAttempts, []);
});
