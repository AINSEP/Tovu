import { ValidationError } from "../../platform/site-dir/errors.js";
import type { ConfigJson } from "../../platform/site-dir/types.js";

interface ServePortRequired {
  input: { port?: string };
  config: Pick<ConfigJson, "port">;
  /** Already validated by readServeBootEnv before folder boot. */
  envPort: number | undefined;
}

type PortSelection = { port: number; source: "flag" | "config" | "environment" | "default" };
type PortWarning = (required: { message: string }, optional?: Record<string, never>) => void;

const DEFAULT_PORT = 3000;

/** behavior.spec.md §4: `--port` must be an integer in 1..65535 — out-of-range/non-integer is VALIDATION, not a fall-through. */
function parsePort({ raw }: { raw: string | number }, _options = {}): number {
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new ValidationError({ message: `--port must be an integer between 1 and 65535 (got "${raw}")` });
  }
  const value = Number(str);
  if (value < 1 || value > 65535) {
    throw new ValidationError({ message: `--port must be between 1 and 65535 (got ${value})` });
  }
  return value;
}

/** BR-02: `--port` flag, then `config.json.port`, then `PORT` env, then 3000 — first PRESENT value wins; a present-but-invalid value at any tier is VALIDATION, never a fall-through to the next tier. */
function selectServePort({ input, config, envPort }: ServePortRequired, _optional = {}): PortSelection {
  if (input.port !== undefined) return { port: parsePort({ raw: input.port }), source: "flag" };
  if (config.port !== null && config.port !== undefined) return { port: parsePort({ raw: config.port }), source: "config" };
  // Already validated by `readServeBootEnv` before `bootSiteDir` opened anything.
  if (envPort !== undefined) return { port: envPort, source: "environment" };
  return { port: DEFAULT_PORT, source: "default" };
}

/** SEC-003-06: file selection and privileged ports must be visible before attempting to listen. */
export function resolveServePort(required: ServePortRequired,
  { warn = writePortWarning }: { warn?: PortWarning } = {},
): number {
  const { port, source } = selectServePort(required);
  // Report only the validated number, never file content or a path supplied by the site.
  if (source === "config") warn({ message: `port ${port} was selected by config.json.port; use --port to choose a different port for this run` });
  if (port < 1024) warn({ message: `port ${port} is privileged on some systems; choose a port of at least 1024 if binding is denied` });
  return port;
}

function writePortWarning({ message }: { message: string }, _optional = {}): void {
  process.stderr.write(`tovu: warning: ${message}\n`);
}
