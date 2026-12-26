# Release channels

| Channel | Audience | Admission |
| --- | --- | --- |
| Canary | Maintainers and explicitly enrolled test environments | Reproducible artifact, required tests pass, and smoke checks cover boot, readiness and the changed workflows |
| Beta | Operators who opt in to preview releases | Canary checks pass and the release owner reviews regressions, migration compatibility and rollback evidence |
| Stable | Operators on the default update channel | Beta validation passes, release notes describe upgrade impact, and the release owner approves promotion |

Promote the same artifact by digest. Record its source revision, version, digest, target platform, test evidence and the last known good release. A code or packaging change produces a new candidate that starts at canary. For each candidate, the release owner records the representative workloads and observation window before enrollment. A release with a confirmed regression affecting data integrity, availability, upgrade or an essential workflow stays in its current channel until the issue is resolved and verified.

Before promoting a release with migrations, test an upgrade from the previous stable release using a representative backup. Record whether the previous binary can read the migrated store and verify the recovery path. Roll back to the previous known-good artifact only when it is compatible with the current store. For incompatible migrations, use the verified recovery plan and account for writes since the backup before restoring.

During an incident, stop promotion and record affected channels, versions, symptoms, start time and the incident owner. Post confirmed impact and recovery progress through the existing operator communications channel. Close the incident after readiness and the affected workflows are verified. Record the recovery revision and any promotion checks that need updating.
