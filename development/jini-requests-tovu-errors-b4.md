# Jini requests from Tovu error-handling Batch 4

| Owner | Additive request | Acceptance proof |
| --- | --- | --- |
| Admin browser telemetry and CMS telemetry ingress | Carry an optional validated `incidentId` from the browser collector through to tracker attributes. Admit host-defined fixed operation and capability labels through a host policy. Keep existing session, rate-limit and redaction checks. | A browser render incident keeps the same ID across local record, telemetry wire and tracker context. An invalid ID or unapproved label cannot become an indexed attribute. Old error and pageview payloads still work. |
| UI `KitErrorBoundary` | Expose an optional fallback renderer or recovery-action override. Give the root a supported way to identify a boundary that already owns incident reporting. | A host can supply reload or dismissal for one failed surface, preserve local retry for existing callers and count exactly one incident with React's caught-error hook installed. |
| Core error reporter | Support optional occurrence identity on `record` for independent attempts that reject with the same object. | Two failed registrations with one shared rejection object get distinct references. Two owners explicitly reporting the same occurrence get one record and one delivery. |
