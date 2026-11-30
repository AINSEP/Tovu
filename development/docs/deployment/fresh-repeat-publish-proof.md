# T23: fresh and repeat publish proof

This slice extends the existing opt-in GitHub Pages journey. It does not establish that a
cloud run has passed. Multi-workspace hosting and combined Deploy + Publish remain parked.

Acceptance contract:

- Start with the journey fixture's fresh SQLite site and disposable public GitHub repository.
- Publish through the real assistant and its confirmation surface. Keep the existing account,
  outcome, chat attribution and history assertions.
- Observe the run's unique marker at its live page URL with HTTP 200 and HTML content.
- Change that same post's title and body, preserving its slug, and explicitly publish again.
- Require the same destination URL, a different commit SHA, and one new history row per publish.
- At the same live page URL, require the new marker and absence of the old marker. A successful
  HTTP response alone, a redirect or the first deployment's content cannot satisfy this check.
- Attach phase evidence without page bodies, credentials, cookies or chat transcripts.

Pattern decision: reuse the current isolated-site fixture, real assistant driver and teardown.
Keep the marker observer in E2E support with an injected HTTP reader and node:test contracts.
This is test instrumentation for Tovu's existing journey; no product runtime or Jini API changes.
Only public reads may be polled; a failed publish is never automatically retried.

Cloud execution (after the normal repository setup and admin/site-chat bundle preparation):

```sh
TOVU_E2E_REAL_SERVICES=1 npm run e2e:journeys -- deployment-live.pins.journey.ts --project=real-service
```

The runner needs `TOVU_E2E_GITHUB_TOKEN`, `TOVU_E2E_GITHUB_REPO` (a disposable name prefix),
working Claude Local CLI authentication and `sqlite3` on PATH. The existing fixture creates a
public repository and deletes it on teardown, including after failure. Supply a test account
token with the repository/Pages and deletion permissions required by that fixture. No owner
database or credential snapshot is used. Trace, screenshot and video capture stay off for
the real-service project; publish retries remain zero.

Review the two `publish-witness-*.json` attachments plus the normal Playwright result. A first
phase attachment followed by a failing repeat phase is partial evidence, never a passing run.
Unit contracts run under the existing `development/scripts/**/*.test.ts` node:test selection.

Follow-up slices: other installed static targets; Docker/Fly fresh-site seeding and repeat deploy
with persistent data; private repository backup, repeat backup and restore/import witnesses.
Those need their own disposable targets and real cloud evidence.

The Docker runtime now has a separate [full-site container proof harness](full-site-container-proof.md)
for synthetic seed hydration, repeat container deployment and persisted database/upload checks.
Its cloud run and live Fly acceptance remain outstanding.
