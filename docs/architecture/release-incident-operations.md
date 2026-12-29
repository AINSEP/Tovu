# Release rollback and incident operations

At the start of an incident, assign a lead and a communications owner. Record the first affected UTC time, channels, versions and affected workflows. Pause promotion and retain the last known-good artifact and recovery evidence. Choose the recovery procedure by the part that changed.

| Release type | Recovery procedure | Verification |
| --- | --- | --- |
| Server or desktop binary | Check that the previous artifact supports the current store and configuration. If compatible, restore the previous artifact by digest through the approved release path. | Check version and readiness, then exercise the affected workflow with a representative account. |
| Database or persistent-state migration | Record the current migration head and stop affected writers before attempting recovery. Prefer a tested forward fix when the previous release cannot read the current state. To restore a snapshot, verify it on an isolated target and obtain explicit approval after accounting for writes made since capture. | Verify migration ledgers, representative content and write behavior before lifting the write pause. |
| Bundled plugin or theme | Identify the changed artifact and its active dependents. Restore the last reviewed compatible version only after checking data migrations and settings. If the approved fallback is a disabled or inactive extension, check which workflows depend on it before switching. | Verify representative published pages and affected admin workflows. |
| Configuration or routing | Restore the previous reviewed configuration. If the change concerns access or consent, verify the effective policy before restoring traffic. | Verify both expected access and expected refusals, plus readiness through the normal entry point. |

## Customer status page

Use an independently hosted page with component status for site delivery, administration, assistant execution, and updates. Report impact by channel when it differs. The incident lead owns the accuracy of each update. Publish the first update when customer impact is confirmed, post updates at least every 30 minutes during active impact, and retain resolved incidents in the history. If the status page is unavailable, use the established operator communication channel and copy updates into the incident history after recovery.

| State | Customer update |
| --- | --- |
| Investigating | “Since [UTC time], some users have experienced [observable impact] in [component or channel]. We are investigating. Next update by [UTC time].” |
| Identified | “We identified the cause of [impact]. We are [customer-safe mitigation]. [Workaround, if verified.] Next update by [UTC time].” |
| Monitoring | “We applied a mitigation at [UTC time]. [Workflow] is recovering. We are monitoring [observable signal]. Next update by [UTC time].” |
| Resolved | “We verified [workflow] at [UTC time]. Impact lasted from [UTC time] to [UTC time]. [Any action customers need to take.]” |

Use confirmed customer impact and verified workarounds. Keep logs, credentials, customer data and internal topology in the private incident record.

## First-response runbooks

- **Site unavailable.** Check readiness through the public endpoint and the origin, compare with the last healthy revision, then distinguish routing failures from process startup or storage failures. Roll back via the matching procedure and verify an expected public page through the public endpoint.
- **Upgrade or migration stalled.** Capture the failing step and current ledger, verify the pre-upgrade restore point and check whether writers are still active. Recover on a copy first. Escalate if replaying writes or restoring a snapshot requires a data-loss decision.
- **Assistant requests fail or stall.** Compare acceptance, execution and completion for a synthetic request. Verify provider availability and isolate failures by feature and execution mode. Confirm completion and cancellation before resolving.
- **Update artifact unavailable or invalid.** Suspend promotion for the affected channel and verify the manifest, artifact digest and platform. Restore a previously accepted artifact through the approved path and verify update discovery and installation in a clean test environment.

Close after customer-facing paths recover and the lead records the recovery revision, incident timeline and follow-up owner. Operating the status page requires a host, a public address and communications ownership.
