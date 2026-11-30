import { runTeardownSteps } from "#src/__tests__/fixtures/teardown";

/** Tovu composition starts detached app passes; every one must settle before its store closes. */
async function settleAppBootWork({ work }: { work: readonly Promise<void>[] }, _optional = {}): Promise<void> {
  const results = await Promise.allSettled(work);
  const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Site background boot passes failed", { cause: errors[0] });
}

/** One shutdown promise for explicit reboot and test teardown; retain failures for both callers. */
export function createSiteShutdown(
  { appBootWork, closeStore }: { appBootWork: readonly Promise<void>[]; closeStore: () => Promise<void> },
  { closeHttp = async () => {}, drainReadiness = async () => {} }: {
    closeHttp?: () => Promise<void>; drainReadiness?: () => Promise<void>;
  } = {},
): () => Promise<void> {
  let stopping: Promise<void> | undefined;
  // The shared Jini queue runs in reverse order and attempts every step even after a failure.
  // Settle readiness AND detached app work before the store, including when HTTP close rejects.
  return () => stopping ??= runTeardownSteps({ steps: [
    closeStore, () => settleAppBootWork({ work: appBootWork }), drainReadiness, closeHttp,
  ] });
}
