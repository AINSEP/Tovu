# Contributing

## Commits and pull requests

Use a short, imperative subject that describes the change. Keep each commit focused
on a single change. For a fix, add a `Root:` line to the commit body that identifies
the cause. In the pull request, describe the behavior that changes, list the checks
you ran with their results, and identify any verification that still needs a live app.
Use a draft while work or verification is in progress.

## Development environments

Use Node 24 and npm 11.10 or later. Install the root dependencies with `npm ci`.
The admin has its own lockfile, so also run `npm ci --prefix apps/admin` for admin work.

| Environment | Use | Entry point |
| --- | --- | --- |
| Local site | Edit and preview the website and admin against persistent site storage | `npm run dev` |
| Ephemeral server | Test HTTP routes against disposable in-memory data | Set `TOVU_DB=memory` for the direct server |
| Desktop | Develop the desktop shell and its site windows with Electron | `npm run desktop` |
| PostgreSQL integration | Check behavior that depends on PostgreSQL, including database concurrency | Follow the service configuration in [branch CI](.github/workflows/test-branch.yml) |

See [.env.example](.env.example) for environment variable defaults and scope.

## HTTP clients and OpenAPI

HTTP contracts live in [OpenAPI fragments](openapi/README.md). For an API change, update
the affected fragment from the route handler, validation and response shape. Run
`npm run check:openapi-contract` and `npm run check:openapi-secret-leaks`.
For an external generated client, point the generator at the individual YAML fragment
for the feature you need. The repository keeps independent fragments and has no
combined generator command. The plugin SDK is a separate TypeScript workspace.
Build its JavaScript and declarations with `npm run build --workspace=packages/sdk`.

## Dependency policy: minimum release age

New dependency versions must be **at least 14 days old** before an install picks them up
(supply-chain hardening: a freshly published, compromised release is usually caught within days).

- Enforced by `.npmrc` (`min-release-age=14`, in days; npm >= 11.10 — Node 24 ships a new enough npm).
  `@jini-ai/*` (our own packages) is exempt via `min-release-age-exclude`.
- Versions already in `package-lock.json` are unaffected; `npm ci` installs the lockfile as-is.
- Bump with `npm install <pkg>@<version>`; if the version is too young npm fails with `ETARGET ... with a date before <cutoff>`.
  Pick the newest release older than 14 days (`npm view <pkg> time --json`) and pin it.
- Do not override with `--min-release-age=0` / `--before` except for an audited security fix, and say so in the commit message.
