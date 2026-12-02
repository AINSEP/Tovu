# V2 restoration log — integration CI repair

## `213ce060a3`: visitor admission engine extraction

RESTORED: needed by `REGRESSION: desktop source CLI creation ignores the parent production password and authenticates with the private create password`, `initSiteDir creates a complete blank site with the requested name through Tovu's actual CLI`, the root CLI init/serve/export checks, and the assistant/server composition tests listed in `CODEX-REPORT.md`.

The extraction imported `@jini-ai/chat/server/turn-dedupe`, which the unchanged lockfile's chat `0.7.3-next.4` does not export (CI: `ERR_PACKAGE_PATH_NOT_EXPORTED`). Restore main's bounded local engine until the Jini subpath is published and locked. Preserve V2's attempt-scoped admission, legacy namespace separation and explicit Retry behavior. Provider-start retention, pre-provider release, finish idempotence, TTL and capacity remain main's algorithm. All other cuts/features and owner-restored Jini capabilities remain intact.

Jini follow-up: publish the generic admission engine as a supported `@jini-ai/chat` public subpath, update every consuming manifest/lockfile to that release, then replace this temporary local implementation with its thin adapter. Also recorded in the required local extraction survey.

Validation: static diff inspection only; no tests, builds, tsc or installs run per dispatch.
