# T23: full-site container persistence proof

This is an opt-in, code-only acceptance harness for the repository's existing Docker target.
A passing cloud run is still required. Fly account provisioning, packaged desktop entry,
multi-workspace hosting and combined Deploy + Publish are outside this slice.

## Acceptance contract and pattern

Use an already built Tovu runtime image, the compiled SQLite boot opener and synthetic content.
Create a stock seed in a disposable volume separate from a new, empty sites volume. Boot the
image's normal entrypoint in production mode, using the stock seed override already supported
by the composition root. Require a unique homepage marker over uncached HTTP 200 HTML and
the content-addressed seed upload's bytes in the mounted site's uploads directory.

Edit the persisted homepage and add a second upload using a fixture command against the live
SQLite database. Replace the container with the same image and sites volume, then replace it
again without another edit. Each replacement must have a different container ID. Both must
serve the edited marker without the seed marker, retain both uploads and pass SQLite
`quick_check`. The unchanged original stock seed must never overwrite the edits.

Pattern: a Tovu-specific proof orchestrator with injected container/HTTP/evidence ports;
the Docker adapter owns only UUID-prefixed containers and volumes allocated for this run.
The fixture uses the shipped compiled boot opener to generate the seed and native SQLite to
edit/read synthetic data. No provider implementation or Jini changes. Commands that mutate
the container or database run once; only public reads are polled. Capture phase evidence
before assertions so the fresh phase survives a later failure. Cleanup is attempted for
every owned resource, and cleanup failures fail the run.

The stock seed override isolates the test from committed owner site data. This proves the
normal runtime's hydration/persistence contract; it does not prove Dockerfile seed staging,
media rendition HTTP routes, a provider's volume mapping or a live Fly deployment.

Use the separate [seed packaging proof](seed-packaging-proof.md) to compare built-in image stock
with its build inputs, including visibility outside a mounted sites directory.

## Cloud execution

Run the new node:test contracts with the existing scripts test runner. After building the
repository's Dockerfile into `tovu:proof`, run:

```sh
node --import tsx development/scripts/prove-full-site-container.ts tovu:proof ./test-results/full-site-proof
```

The command creates disposable Docker containers and volumes, exposes only an ephemeral
loopback port and requires Docker plus the normal repository Node dependencies. It generates
temporary test-only credentials and never reads the owner's database or credentials. Do not
point it at a live site. Under a new run-ID subdirectory it writes `fresh.json`, `repeat.json`, `restart.json` and `result.json`;
partial phase evidence is retained on failure. Evidence contains verdicts, resource identities,
image identity and hashes, not page bodies, raw command errors, credentials or server logs.

VERIFY IN CLOUD: run contracts and the command; require three passing phase records, distinct
container IDs, the same sites volume and successful cleanup in result.json. Independently
check that all resource names in that report have been deleted, including on a failed run.
Live Fly/provider deployment remains a separate acceptance check.
