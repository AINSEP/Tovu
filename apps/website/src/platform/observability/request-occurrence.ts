import { AsyncLocalStorage } from "node:async_hooks";

/**
 * @file Names the HTTP request that is being served, so an error reported by two layers of one
 * request is one incident with one ID.
 *
 * Why: Jini's HTTP adapters record an error before handing it back to Express, and Tovu's closing
 * handler records it again. Neither layer can see the other's receipt. The reporter remembers an
 * error per occurrence token, so both reports need the same token. The token must be per request:
 * a process-wide one would hide every later failure of an error object that is thrown again.
 */
const occurrences = new AsyncLocalStorage<object>();

/** Runs `work`, and everything it starts, as one occurrence. */
export function runWithRequestOccurrence<Result>({ occurrence, work }: { occurrence: object; work: () => Result }, _optional = {}): Result {
  return occurrences.run(occurrence, work);
}

/** The current request's token, or `undefined` outside a tracked request. */
export function currentRequestOccurrence(_required = {}, _optional = {}): object | undefined {
  return occurrences.getStore();
}
