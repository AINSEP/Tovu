/**
 * @file The boot-time table installer. Jini answers a failed install with a fixed sentence and hands
 * the database's own error only to `report`, whose default console line keeps the error's class
 * alone, so without this binding the cause is recorded nowhere.
 */
import { declareDataModule } from "@jini-ai/db/data-modules";
import { recordFailureCopy } from "@jini-ai/core/errors/reporter";
import type { Logger } from "@jini-ai/core/primitives";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";

type Declare = typeof declareDataModule;
type DeclareRequired = Parameters<Declare>[0];
type DeclareError = NonNullable<Awaited<ReturnType<Declare>>["error"]>;

/** The one refusal Jini words for developers; an owner reads this log line. */
function failureMessage({ error, pluginId }: { error: DeclareError; pluginId: string }): string {
  if (error.code !== "IDENTITY_ADOPTION_REQUIRES_CONSENT") return error.message;
  return `Plugin ${pluginId} has saved data from a different source, so its tables were not changed. Your consent is needed before it can reuse that data.`;
}

/**
 * `declareDataModule` with every failure recorded once as an incident; the log line carries its error id.
 * Jini hands only database failures to `report`: a refused declaration comes back in the result, and a
 * failed snapshot or journal is thrown. Both are recorded here, then passed on unchanged.
 */
export function recordedDataModuleInstaller(
  { logger }: { logger: Pick<Logger, "warn" | "error"> },
  _optional: Record<string, never> = {},
): (required: DeclareRequired) => ReturnType<Declare> {
  return async (required) => {
    // Per call, not a list of codes: a new Jini code can neither slip through nor be recorded twice.
    let recorded = false;
    const record = ({ error, message }: { error: unknown; message: string }) => {
      recorded = true;
      const copy = recordFailureCopy(
        { error, operation: "data-module.install", step: "data-module.install", message },
        { reporter: processIncidentReporter },
      );
      logger.error({ message: `[data-module] ${copy}` });
    };
    const report: Pick<Logger, "warn" | "error"> = {
      warn: ({ message }) => logger.warn({ message: `[data-module] ${message}` }),
      error: ({ message }, optional) => record({ error: optional?.error ?? message, message }),
    };
    const { pluginId } = required.decl;
    try {
      const result = await declareDataModule(required, { report });
      const { error } = result;
      if (error && !recorded) record({ error: new Error(`${error.code}: ${error.message}`), message: failureMessage({ error, pluginId }) });
      return result;
    } catch (error) {
      if (!recorded) record({ error, message: `The tables for plugin ${pluginId} could not be installed.` });
      throw error;
    }
  };
}
