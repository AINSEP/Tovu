import { parsePortValue } from "@jini-ai/cli";

import { ValidationError } from "../../platform/site-dir/index.js";

// Its own module so tests can check every bad and boundary value without loading or starting the server.
/** behavior.spec.md §4: `--port` must be an integer in 1..65535 — out-of-range/non-integer is VALIDATION, not a fall-through. */
export function parsePort({ raw }: { raw: string | number }, _options = {}): number {
  return parsePortValue({ raw }, { invalid: ({ reason, value }) => new ValidationError({ message: reason === "not-integer"
    ? `--port must be an integer between 1 and 65535 (got "${raw}")`
    : `--port must be between 1 and 65535 (got ${value})` }) });
}
