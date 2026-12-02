/** HTTP preparation shared by the CLI and the default website serving entry. */
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { prepareThemeRenderWorkers } from "../../inbound/public-http/http/site/worker-sandbox.js";
import { SITE_BOOT_READINESS_KEYS } from "./site-boot-readiness.js";

type HttpReadinessDeps = { readonly [K in (typeof SITE_BOOT_READINESS_KEYS)[number]]: Promise<unknown> };

/**
 * Finish cold rendering setup and settle request seeders before serving the app or printing its
 * ready line. Critical settings/SEO failures remain governed by runBootLifecycle. By default,
 * report other seeder failures here; the CLI defers reporting to the daemon demand instead.
 * An identity re-seed conflict must still allow public content, while its original rejected
 * promise continues to refuse daemon startup. allSettled waits for the other seeds
 * even if that identity promise has already rejected; Promise.all would short-circuit this gate.
 *
 * This gate runs once per serving boot, never inside middleware. Exporter/loopback apps keep the
 * renderer's existing lazy preparation, and compiled distributions do no source compilation.
 * @complexity O(k) fixed readiness promises plus the one source-host worker build.
 */
export async function prepareSiteHttpServing(
  { deps }: { deps: HttpReadinessDeps },
  { prepareThemeRenderWorkers: prepareWorkers = prepareThemeRenderWorkers,
    reportSeederFailure = ({ key, error }) => {
      console.error(`[boot] ${key} failed; continuing to serve public content:`,
        formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS));
    },
  }: {
    prepareThemeRenderWorkers?: typeof prepareThemeRenderWorkers;
    reportSeederFailure?: (input: { key: (typeof SITE_BOOT_READINESS_KEYS)[number]; error: unknown }) => void;
  } = {},
): Promise<void> {
  await Promise.all([
    prepareWorkers({}, {}),
    Promise.allSettled(SITE_BOOT_READINESS_KEYS.map(async key => {
      try { await deps[key]; }
      catch (error) {
        reportSeederFailure({ key, error });
      }
    })),
  ]);
}
