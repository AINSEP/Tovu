import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { availableParallelism, loadavg } from "node:os";
import { test } from "node:test";

import { createRouteDeps } from "../app.js";
import { createServingApp } from "../serving-app.js";

/**
 * @file `createServingApp` starts the webhook delivery loop and returns it, so both serving boot
 * paths can stop it at shutdown (`serving-app-boot-wiring.unit.test.ts` pins that they do). What a
 * tick does is `webhook-delivery-worker.test.ts`'s subject; here only that the serving composition
 * built a working loop over its own deps. The concurrent trash sweep reports its own failure.
 */

async function waitFor({ condition, timeoutMs }: { condition: () => boolean; timeoutMs: number }): Promise<void> {
  const loadFactor = Math.min(Math.max(loadavg()[0] / availableParallelism(), 1), 6);
  const deadline = performance.now() + timeoutMs * loadFactor;
  while (!condition() && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("createServingApp runs webhook delivery on its own interval while a failed trash sweep reports an incident", async (t) => {
  const deps = createRouteDeps();
  const errors = t.mock.method(console, "error", () => {});
  const incidents = t.mock.fn<typeof deps.tracker.error>(() => {});
  deps.tracker = { ...deps.tracker, error: incidents };
  let claims = 0;
  const claimPending = deps.webhookDeliveryRepo.claimPending.bind(deps.webhookDeliveryRepo);
  deps.webhookDeliveryRepo.claimPending = async (required) => {
    claims += 1;
    return claimPending(required);
  };
  const failure = new Error("sweep failed");
  deps.sweepTrash = async () => { throw failure; };
  const trashIncident = () => incidents.mock.calls.find(({ arguments: [, options] }) => options?.context?.operation === "trash.purge");

  const { webhookDeliveryWorker, outboxDrainer, trashSweeper } = createServingApp(deps, { webhookDeliveryIntervalMs: 10, trashSweepIntervalMs: 10 });
  try {
    await waitFor({ condition: () => claims >= 1 && trashIncident() !== undefined, timeoutMs: 2_000 });
    assert.ok(claims >= 1, "the loop never claimed: createServingApp did not start it on the injected interval");
    await webhookDeliveryWorker.tick();
    const reported = trashIncident();
    assert.ok(reported, "the failed sweep did not reach the site tracker");
    const [{ error }, options] = reported.arguments;
    assert.equal(error.message, failure.message);
    assert.match(String(options?.context?.attributes?.incidentId), /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    assert.ok(!errors.mock.calls.some((call) => String(call.arguments[0]).startsWith("[webhooks]")), "an empty queue logs nothing");
  } finally {
    await webhookDeliveryWorker.stop();
    await outboxDrainer.stop();
    await trashSweeper.stop({});
  }
  const afterStop = claims;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(claims, afterStop, "no tick after stop");
});
