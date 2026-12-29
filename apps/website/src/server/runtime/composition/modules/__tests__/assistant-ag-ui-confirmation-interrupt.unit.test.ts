import assert from "node:assert/strict";
import test from "node:test";
import { confirmationChoiceInterrupt, createConfirmationDelivery } from "@jini-ai/chat/server/ag-ui";

/** @file The approval interrupt and card delivery Tovu's AG-UI routes take from the engine
 *  (`@jini-ai/chat/server/ag-ui`). These pin the exact value the admin and visitor approval cards
 *  read, so an engine upgrade cannot change what an allow or deny answer means. */

test("a confirmation is answerable using only the standard interrupt", () => {
  assert.deepEqual(confirmationChoiceInterrupt({ id: "approval-1", message: "Delete?" }, { exchangeId: "exchange-1" }), {
    id: "approval-1", reason: "confirmation", message: "Delete?",
    responseSchema: { type: "string", enum: ["allow", "deny"] }, metadata: { exchangeId: "exchange-1" },
  });
});

test("an interrupt without an exchange or display carries no metadata", () => {
  assert.deepEqual(confirmationChoiceInterrupt({ id: "approval-2", message: "Delete?" }), {
    id: "approval-2", reason: "confirmation", message: "Delete?",
    responseSchema: { type: "string", enum: ["allow", "deny"] },
  });
});

test("visitor title and summary retain punctuation without a delimiter protocol", () => {
  const interrupt = confirmationChoiceInterrupt({ id: "challenge-1", message: "Send: now: To: owner" },
    { display: { title: "Send: now", summary: "To: owner" } });
  assert.deepEqual(interrupt.metadata, { confirmation: { title: "Send: now", summary: "To: owner" } });
  assert.deepEqual(interrupt.responseSchema, { type: "string", enum: ["allow", "deny"] });
});

test("native confirmation delivery suppresses only successfully parked approvals in either hook order", () => {
  for (const parkFirst of [true, false]) for (const parked of [true, false]) {
    const approval = { approval: true };
    const ordinary = { approval: false };
    const written: object[] = [];
    const delivery = createConfirmationDelivery({
      write: ({ event }: { event: typeof approval }) => { written.push(event); },
      isConfirmation: ({ event }: { event: typeof approval }) => event.approval,
      pauseOn: (_frame: { event: typeof approval }) => parked ? { id: "interrupt-1" } : undefined,
    });
    const pause = () => delivery.pauseOn({ event: approval });
    if (parkFirst) pause();
    delivery.write({ event: approval });
    if (!parkFirst) pause();
    delivery.write({ event: ordinary });
    assert.deepEqual(written, parked ? [ordinary] : [approval, ordinary]);
  }
});
