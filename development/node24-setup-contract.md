# T55 round 2: portable Node 24 setup

The root engine already permits Node >=24, but the local gate runner can currently
approve a checkout on Node 22 or 25 while CI selects Node 24. There is no tracked
version selector for a fresh host or cloud checkout.

Use `.node-version` as the setup/gate major-version source, with `.nvmrc` carrying
the same value for nvm users. Both select the latest available stable Node 24
release; the runtime engine range remains unchanged. No absolute host paths or
automatic Node downloads belong in these checks.

This is Tovu's existing npm/Bash setup wiring, not a new reusable runtime module.
A dependency-free Bash preflight checks the repository selectors and the active
`node --version`. Both `npm run setup` and `ci-local.sh` call it before installing,
building, or gating anything. Help remains available without Node. The setup
adapter preserves the existing root install, admin install, admin build sequence
and stops at the first failure with its exit status.

Acceptance witnesses use the real shell scripts in temporary checkouts, with
executable Node/npm fakes injected through PATH. They must prove:

- Missing, failing, malformed, prerelease, older or newer Node cannot run a gate
  or setup command; the error explains how to select Node 24.
- Missing or inconsistent selectors fail closed before running npm.
- Stable Node 24 runs the existing gates, even when invoked outside the checkout.
- A failing gate still runs later gates and makes the runner fail.
- Setup preserves its command order and propagates failures without later work.
- The version check does not execute file contents or echo untrusted probe output.

Workflow consumers cannot be changed in this dispatch. They already select Node
24 in the inspected jobs, but changing them to `node-version-file: .node-version`
is a follow-up. Clean registry-install closure and broader local/CI gate parity
are separate slices; this change does not claim either.

## Host and cloud usage

From the repository root, nvm users run `nvm install && nvm use`, then
`npm run setup`. Other version managers can read `.node-version` to select stable
Node 24 before running the same setup command. Cloud environment provisioning
must select Node 24 first, then invoke the tracked setup entrypoint; the script
does not download or silently switch runtimes. The existing setup installs the
root workspaces (including desktop) and installs/builds admin; it does not install
the independent site-chat project or provision Postgres/browser dependencies.

`bash development/scripts/check-node-version.sh` checks the active runtime without
installing anything. `npm run ci:local` calls that same check automatically.
