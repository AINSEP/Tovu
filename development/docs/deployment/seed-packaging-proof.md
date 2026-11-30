# T23: Dockerfile seed packaging proof

## Acceptance contract

The runtime persistence proof supplies synthetic stock and therefore cannot detect a Dockerfile
that forgets to copy stock into the image. This separate, opt-in proof compares the build context's
`sites/*/content.seed.db` and each seeded site's `uploads/` with the built image's
`/workspace/Tovu/dist/content/seed-sites/`. It requires at least one nonempty seed, exact file
names, byte counts and SHA-256 hashes. Sites without a seed do not supply stock uploads.
Unexpected files, symlinks and special files in packaged stock fail the proof.

Inspect the image twice: first with its ordinary sites volume, then with an empty, read-only
tmpfs masking `/workspace/Tovu/sites`. Both observations must have an empty sites directory and
the same expected stock outside it. This catches missing uploads, stale stock, extra sites and
stock incorrectly stored under the directory hidden by hosting mounts.

## Pattern and limits

Use a Tovu-specific seed-tree reader shared by the checkout and an isolated image inspector.
Inject Docker commands and evidence writes into the proof for contract tests; use real temporary
file trees for inventory tests. Pin the image ID before either observation. Run only Node's
read-only inspector, overriding the server entrypoint, with networking disabled, a read-only
root and no host directories, credentials or ports supplied. Each container is uniquely named
and labelled. After either success or failure, list owned containers and attempt all removals;
cleanup failure fails the result. Do not retry an image inspection.

Record verdicts before asserting them, including failed observations. Save counts and aggregate
manifest hashes, never database bytes, upload bytes, paths from image output, raw Docker errors
or logs. This checks final image packaging, not historical build layers, seed sanitization,
SQLite integrity, hydration, HTTP rendering or a live provider. Run round 2's persistence proof
separately. No product runtime, Jini API or hosting plugin changes are needed.

## Cloud execution

Build the repository Dockerfile from the intended checkout with approved stock seeds, then run:

```sh
node --import tsx development/scripts/prove-seed-packaging.ts tovu:proof ./test-results/seed-packaging
```

An optional third positional argument selects the exact `sites/` directory used as build input;
the default is this checkout's `sites/`. It is read only. The command neither generates stock
nor accesses live `content.db`, and a checkout without stock fails explicitly rather than passing
an empty comparison. This lane's supplied checkout has no `content.seed.db`; cloud must supply
an approved seed build context before it can produce positive packaging evidence. Synthetic
stock is sufficient for packaging proof; do not copy an owner's live database into that role.

Evidence is placed under a new UUID directory: `image.json`, `masked.json` and `result.json`.
Require both phase records to pass and `passed: true` with `cleanupOk: true` in the result.
Earlier phase records survive a later failure. Resource names identify cleanup targets if the
outer process is killed. Docker must already have the image; the inspector uses `--pull never`.

VERIFY IN CLOUD: execute the node:test contracts and normal scripts/E2E typechecks. Build an
image with a synthetic seed and uploads, run this command, and independently confirm cleanup.
Repeat with an omitted/corrupted packaged seed or upload and require failure. Then perform the
runtime persistence and real Fly persistent-volume deployment checks separately.
