# Updating a deployed design

The Deployment screen shows **Push update** for a verified deployment. A saved
hosting credential only proves a connection exists. Read the provider's live
target and compare it with the saved deployment receipt before offering an
update. The receipt identifies the site, provider target, serving URL, active
artifact and last verified revision. On older deployments without a receipt,
ask the owner to select and verify the existing target before recording one.

## Review and apply

1. The deployment plugin prepares an immutable candidate and shows the target
   URL, the live and candidate revisions, the changed files or routes, and any
   data migrations. Default to updating the recorded target. The preview also
   identifies who must apply the change and how recovery works on that host.
2. Bind approval to the target, live revision and candidate digest. Recheck
   them before applying. If another update wins, refresh the preview and ask
   for approval again. Retries of an approved attempt reuse its operation ID
   and inspect provider state before taking another action.
3. On static hosting, switch to the prepared artifact using the provider's
   existing publish operation. Retain the prior artifact for rollback. If a
   provider cannot switch artifacts as a unit, disclose the interruption risk
   and require a verified recovery plan before offering the update.
4. For a container deployment, prepare commands for the verified service and
   immutable candidate image. The operator runs those commands. Keep the
   existing volume and environment, including the site key. For a schema
   change, require a verified backup and show whether the previous image can
   read the migrated store. An incompatible change needs a recovery plan that
   accounts for writes between the backup and a possible restore.
5. Verify the serving URL and revision after the change. For a server, also
   verify its readiness and the existing volume attachment. A provider timeout
   leaves the operation pending verification. Record the new active revision
   only after these checks succeed. Keep the previous verified revision and
   report the failed check if verification fails.

This flow changes the design on an existing deployment. The site's own runtime
update mechanism remains responsible for software releases.

## One-time site key handoff

Place **Save your site key** in the first server deployment setup, under
**Deployment → Full Site**, immediately after the provider confirms that the
initial environment is configured. Link there from chat with progress status
and a record identifier. The operator reveals the value on that screen in an
authenticated browser session with site-key management permission. The
Security screen remains the place for ordinary site-key status and recovery.

Create one pending handoff for the generated key and deployment target. Make the
claim a session-authenticated POST with CSRF protection. Atomically consume the
claim before returning the value, send the response with cache disabled, and
keep the value only in memory while the screen is open. Reloading, navigating
away or a concurrent tab cannot reveal the same handoff. Keep the value out of
URLs, logs, chat, telemetry and deployment receipts. Persist only the handoff
state and fingerprint after the claim.

The owner selects **I saved the key** on the same screen. The server records
that acknowledgement before making first-deployment commands available. If a
claim is lost before acknowledgement, stop setup and point to the existing
owner recovery flow for the configured key. If recovery is unavailable, show
the blocked state. Updates use the existing environment and do not start a new
handoff.

## Acceptance checks

- A connected account without a verified deployment cannot update a target.
- A changed target or revision invalidates an earlier approval.
- An update retry preserves the existing volume, environment and site key.
- A failed verification leaves the last verified revision visible with its
  recovery instructions.
- Two simultaneous reveal requests produce at most one key response. Reload,
  direct API requests without permission and chat can only see safe status.
- First-deployment commands remain unavailable until the authorized owner
  acknowledges the handoff.

This design needs provider implementation and a disposable hosted deployment
to verify the update and recovery paths.
