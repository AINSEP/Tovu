import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describeRedactedError } from "./describe-redacted-error.ts";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";

type OpenFailureRecords = (required: {
  dataDir: string; enabled: boolean; env: NodeJS.ProcessEnv; warn: (message: string) => void;
}) => { port: ObservabilityPort; close: () => Promise<void> } | undefined;

export async function bootInstalledDesktopFailureRecords({ payloadRoot, dataDir, enabled }: {
  payloadRoot: string; dataDir: string; enabled: boolean;
}, { load = url => import(url), warn = console.warn }: {
  load?: (url: string) => Promise<{ openLocalFailureRecords: OpenFailureRecords }>;
  warn?: (message: string) => void;
} = {}) {
  try {
    // Load from the payload because its SQLite native library lives outside the app archive.
    const url = pathToFileURL(join(payloadRoot, "dist", "src", "server", "runtime", "composition", "local-failure-records.js"));
    const { openLocalFailureRecords } = await load(url.href);
    return openLocalFailureRecords({ dataDir, enabled, env: process.env, warn });
  } catch (err) {
    warn("Tovu could not start local failure recording. Check the installed application files. " + describeRedactedError({ err }));
  }
}
