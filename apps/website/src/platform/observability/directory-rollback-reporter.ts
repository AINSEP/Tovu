import { createDirectoryRollbackReporter } from "@jini-ai/cms/trash/site/directory-rollback-log";
import { processIncidentReporter } from "#src/platform/observability/process-incident-reporter";

export const reportDirectoryRollbackFailure = createDirectoryRollbackReporter({ log: ({ message }) => console.error(message) }, { reporter: processIncidentReporter });
