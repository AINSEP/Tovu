import type { TestContext } from "node:test";
import { bindProcessIncidentReporter } from "#src/platform/observability/process-incident-reporter";

/** A reporter that keeps the original errors it is handed, so a test can compare them by identity. */
export function recordingIncidents() {
  const recorded: unknown[] = [];
  const reporter = { record: ({ error }: { error: unknown }) => { recorded.push(error); return { errorId: "ERR-7E57-0000-0000-0001" }; } };
  return { reporter, recorded };
}

/** {@link recordingIncidents} bound as the process's reporter for one test. */
export function bindRecordingProcessReporter({ t }: { t: TestContext }, _optional = {}) {
  const incidents = recordingIncidents();
  const previous = bindProcessIncidentReporter({ reporter: incidents.reporter });
  t.after(() => { bindProcessIncidentReporter({ reporter: previous }); });
  return incidents;
}
