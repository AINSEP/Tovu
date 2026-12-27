/**
 * @file Native crash dumps kept on this computer, for launches whose crash sharing does not start a
 * reporter of its own (sharing off, or no telemetry config). Electron writes them under
 * `app.getPath("crashDumps")`; nothing is sent.
 */
import { formatErrorForLog } from '@jini-ai/core';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';
import type { bootDesktopProductTelemetry } from './product-telemetry.ts';

export type CrashReporter = Parameters<typeof bootDesktopProductTelemetry>[0]['crashReporter'];

/** The address is never contacted and can never resolve. It has to be there: without one Crashpad
 *  keeps each dump queued, and a later launch that shares crashes would send the old ones. With one
 *  and uploads off, it marks each dump as not to be sent. */
const LOCAL_ONLY = { submitURL: 'https://local-only.invalid/', globalExtra: {}, uploadToServer: false, compress: true };

/**
 * Run `boot` (which may start the sharing reporter), then start a local-only one if it did not.
 * The order matters: Electron ignores every `start` after the first, so starting locally first
 * would silently turn sharing off. A `boot` that throws still leaves local dumps on.
 * @complexity O(1) beyond `boot`.
 */
export async function keepCrashDumpsLocally(
  { crashReporter, boot }: { crashReporter: CrashReporter; boot: (required: { crashReporter: CrashReporter }) => Promise<void> },
  { warn = console.warn }: { warn?: (message: string) => void } = {},
): Promise<void> {
  let started = false;
  try {
    await boot({ crashReporter: {
      start: (options) => { crashReporter.start(options); started = true; },
      setUploadToServer: (enabled) => crashReporter.setUploadToServer(enabled),
    } });
  } finally {
    if (!started) startLocalOnly({ crashReporter, warn });
  }
}

function startLocalOnly({ crashReporter, warn }: { crashReporter: CrashReporter; warn: (message: string) => void }, _optional = {}): void {
  try { crashReporter.start(LOCAL_ONLY); }
  catch (error) { warn(`[tovu-desktop] local crash dumps are unavailable Cause: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`); }
}
