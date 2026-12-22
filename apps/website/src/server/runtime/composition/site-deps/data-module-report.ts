/**
 * @file The boot-time table installer. Jini answers a failed install with a fixed sentence and hands
 * the database's own error only to `report`, whose default console line keeps the error's class
 * alone, so without this binding the cause is recorded nowhere.
 */
import { declareDataModule } from "@jini-ai/db/data-modules";
import { recordFailureCopy } from "@jini-ai/core/errors/reporter";
import type { Logger } from "@jini-ai/core/primitives";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";

/** `declareDataModule` with a failure recorded as an incident; the log line carries its error id. */
export function recordedDataModuleInstaller(
  { logger }: { logger: Pick<Logger, "warn" | "error"> },
  _optional: Record<string, never> = {},
): (required: Parameters<typeof declareDataModule>[0]) => ReturnType<typeof declareDataModule> {
  const report: Pick<Logger, "warn" | "error"> = {
    warn: ({ message }) => logger.warn({ message: `[data-module] ${message}` }),
    error: ({ message }, optional) => {
      const copy = recordFailureCopy(
        { error: optional?.error ?? message, operation: "data-module.install", step: "data-module.install", message },
        { reporter: processIncidentReporter },
      );
      logger.error({ message: `[data-module] ${copy}` });
    },
  };
  return (required) => declareDataModule(required, { report });
}
