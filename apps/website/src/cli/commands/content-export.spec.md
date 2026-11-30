# T12 slice: logical Publish Content export

Expose `tovu content export --server <origin> --workspace <id> --out <new-dir>`.
Read `{ "authorization": "Bearer …" }` from bounded stdin, following `tovu import`.
The running source's existing Publish Content authorization and type allowlist determine the
export; no database file or credentials are copied. This works independently of its DB dialect.

The command is a Tovu CLI composition adapter over Jini's existing peer envelope reader,
verified blob downloader, guarded HTTP client and filesystem blob store. No second packing,
hashing, importing or conflict engine is introduced. `bundle.json` is the existing envelope;
`ws/content-export/blobs/<shard>/<sha256>` is the existing blob-store layout, with a fixed
export workspace so an untrusted remote workspace cannot become a filesystem path.

Acceptance:

- Preserve entity IDs, slugs, hashes and the blob manifest; download shared bytes once.
- Never put authorization in argv, output metadata or diagnostics.
- Allow HTTPS origins and explicit HTTP loopback IP origins; refuse URL credentials/paths.
- Use guarded HTTP with no redirects and the existing Publish Content response limits.
- Create a new output directory exclusively. Never overwrite or clean an existing directory.
- Write `bundle.json` only after all required blobs have been verified. A missing/corrupt blob
  or request failure removes the directory created by this invocation and fails the command.
- Continue beyond the downloader's per-call blob cap with subsequent bounded batches.

Tests use the real transport and filesystem store, with an injected HTTP client and stdin reader.
Cloud runs tests, including actual SQLite/PGlite/Postgres exports; no local execution is authorized.

Example (the private stdin file contains the authorization object):

```sh
tovu content export --server http://127.0.0.1:3000 --workspace workspace-local --out ./portable-content < /private/path/export-auth.json
```

The parent directory must exist. A successful command prints only
`{outputDir,entityCount,blobCount}`. To transfer the result with existing APIs, upload each blob
from `ws/content-export/blobs/<shard>/<sha256>` to the destination's Publish Content blob route,
stage `bundle.json` through its bundles route, then use the existing plan/confirm/execute ceremony.
This directory is not a `.tovu.zip` whole-site archive and is not input to `tovu import-local`.

This slice is an export facility, not a transactional whole-site backup. A write fence, offline
content import, local-project picker, credential re-sealing and plugin/skill publishers remain
separate slices. Concurrent source edits retain the existing export endpoint's semantics.
