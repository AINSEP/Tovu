# Tovu audit Batch 1 Jini requests

- **Admin and UI.** Publish shared screen-context and editor bindings for live revision and bounded selection. The released interactive Page Editor exposes only `flush()`, which can change the working copy and schedule autosave. Provide a read-only snapshot of selection and unflushed canvas edits. Tovu currently reads HTML source selection and the last canvas content published to the controller.
- **Agentic.** Publish the watch runner and stable handle serializer contract. Bind the existing `post-autosave-restore` handle to the entry ID, exact draft revision, and saved version. Add the watched branch to Tovu’s working-copy browser fixture, including cancellation and stale handle coverage.
- **CMS.** Provide atomic conditional autosave discard against the exact draft and saved version in the memory and SQLite repositories. Preserve the existing post-save cleanup path. Tovu can bind agent-driven discard after publication.
- **Core and projections.** Publish action-variant registration metadata and projection support. Tovu’s `site_power` mapping and ESLint pilot depend on that release.
