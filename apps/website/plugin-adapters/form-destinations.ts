/**
 * The Sheets adapter locates its plugin columns by header text. Sheets that already received
 * rows with the old Tovu names must keep writing to those columns, while new tabs use the
 * portable headers. The old names are persisted data.
 *
 * Moved here from `server/runtime/composition/form-delivery-deliverer.ts`, which still hands it to
 * the deliverer: per adapter plugin, the extras handed to its `deliver` (`adapterOptions`). The Google Workspace
 * Sheets adapter finds its two plugin columns by header text; a sheet that was already receiving
 * rows before the headers were renamed to `_jini_*` carries these old names, which it must keep
 * recognising (a new tab still gets the new names). The names are persisted data, so they are
 * recorded in `development/scripts/persisted-names.json` (whose owner entries still name the
 * deliverer's former `ADAPTER_OPTIONS_BY_PLUGIN`).
 */
const adapterOptionsByPlugin: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  "google-workspace": { legacyHeaders: { submissionId: ["_tovu_submission_id"], submittedAt: ["_tovu_submitted_at"] } },
};

export function formDestinationAdapterOptions({ pluginId }: { pluginId: string }, _options = {}): Readonly<Record<string, unknown>> {
  return adapterOptionsByPlugin[pluginId] ?? {};
}
