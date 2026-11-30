# T12 continuation: plan a Publish Content import from an exported folder

## Problem and contract

`content export` produces a portable folder, but moving it into another site previously required
hand-written blob uploads and bundle staging. Add:

```sh
tovu content import-plan --server http://127.0.0.1:3000 --workspace destination --from ./portable-content < /private/path/destination-auth.json
```

Stdin contains `{ "authorization": "Bearer …" }`. The source need not be running. The destination
must be running and grants the API key the same permissions required for ordinary Publish Content
uploads and import planning. This command uploads/stages and prints the destination's review plan.
Content application requires the destination's existing human confirmation and execution steps.

## Architecture

This is a CLI composition adapter: read the fixed layout round one writes, then call the existing
host-bound `pushBundleToPeer`. Jini retains capability negotiation, unsupported-type disclosure,
blob probing/upload, bundle staging and gated planning. Its existing bundle validator and blob hash
helpers validate inputs. The destination retains entity validation, authorization, baselines and
conflicts. The existing guarded client, origin parser and bounded stdin parser are shared with export.
There is no second content schema, conflict engine, secret transport or database-specific path.

## Acceptance

- Preserve entity IDs, slugs, hashes and reference metadata; deduplicate the blob manifest.
- Validate the origin and required flags before local reads, credentials or network requests.
- Require `bundle.json` and every manifest blob to be readable, bounded, regular files. Refuse linked
  files/directories below the chosen folder and any path outside it. Only the fixed
  `ws/content-export/blobs/<shard>/<sha>` layout is read; entity state supplies no filesystem paths.
- Use the shared envelope validator, reject malformed blob hashes and omitted required-blob entries,
  and verify all local blob hashes before reading credentials or contacting the destination.
- Recheck bytes before each actual upload. Retain the shared driver's refusal of a peer request for
  bytes outside the selected manifest. Upload only bytes the destination lacks.
- Refuse more than the shared probe limit (currently 2,000 unique blobs) before network I/O. Larger
  exports need batching in Jini's shared push driver before this command can consume them.
- Print the existing driver's `{bundleId, plan, blobsUploaded, blobsUnavailable, notSupportedByLive,
  liveCanOverwrite}` result. Unsupported types are disclosed and excluded by the shared driver.
- Never confirm or execute an import, force overwrites, or change the source export folder.
- Use bounded stdin authorization, HTTPS or explicit HTTP loopback-IP origins, guarded outbound
  requests and no redirects. Keys stay out of argv, local files and transport refusal diagnostics.

## Review and apply

Inspect `plan.details` and `notSupportedByLive` in stdout. Use the same destination, workspace and
authenticated principal for the existing `POST .../publish-content/import/confirm` request with
`{planId, planHash}`. Only after human review, pass its `confirmationToken` and the returned
`bundleId` to `POST .../publish-content/import/execute`. These remain the destination's normal
single-use, stale-plan and authorization gates. If planning expires or content changes, plan again.
There is no new CLI confirmation shortcut or overwrite option in this slice.

## Limits and validation

This is a content transfer into an existing workspace, not `.tovu.zip` site creation, credential
copy, plugin installation or a transactionally consistent whole-site snapshot. The existing export
endpoint does not serialize skipped source-tree units; this command cannot reconstruct that list.
Entity state is opaque locally; the server validates it with its registered handlers. A failed
request can leave verified blobs or an expiring staged bundle at the destination, under its existing
cleanup rules. It never leaves partially applied content because this command does not execute.

Keep the source folder unchanged while importing. Rechecking paths and bytes catches ordinary
changes, but the folder is not locked against an adversarial process replacing ancestor directories
between filesystem calls. Per-file memory is bounded; the whole metadata envelope remains in memory.

Tests use real export generation, real filesystem reads and Jini's real push transport, with an
injected HTTP fake; a loopback socket case exercises the actual guarded client. Cloud must run the
authored suites and validate real SQLite, PGlite and PostgreSQL destination plans and application.
