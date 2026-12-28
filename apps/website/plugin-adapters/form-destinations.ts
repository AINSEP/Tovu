/**
 * The Sheets adapter locates its plugin columns by header text. Sheets that already received
 * rows with the old Tovu names must keep writing to those columns, while new tabs use the
 * portable headers. The old names are persisted data.
 */
const adapterOptionsByPlugin: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "google-workspace": { legacyHeaders: { submissionId: ["_tovu_submission_id"], submittedAt: ["_tovu_submitted_at"] } },
};

export function formDestinationAdapterOptions({ pluginId }: { pluginId: string }, _options = {}): Readonly<Record<string, unknown>> {
  return adapterOptionsByPlugin[pluginId] ?? {};
}
