# V2 restoration log — integration CI repair

## `213ce060a3`: visitor admission engine extraction

RESTORED: needed by `REGRESSION: desktop source CLI creation ignores the parent production password and authenticates with the private create password`, `initSiteDir creates a complete blank site with the requested name through Tovu's actual CLI`, the root CLI init/serve/export checks, and the assistant/server composition tests listed in `CODEX-REPORT.md`.

The extraction imported `@jini-ai/chat/server/turn-dedupe`, which the unchanged lockfile's chat `0.7.3-next.4` does not export (CI: `ERR_PACKAGE_PATH_NOT_EXPORTED`). Restore main's bounded local engine until the Jini subpath is published and locked. Preserve V2's attempt-scoped admission, legacy namespace separation and explicit Retry behavior. Provider-start retention, pre-provider release, finish idempotence, TTL and capacity remain main's algorithm. All other cuts/features and owner-restored Jini capabilities remain intact.

Jini follow-up: publish the generic admission engine as a supported `@jini-ai/chat` public subpath, update every consuming manifest/lockfile to that release, then replace this temporary local implementation with its thin adapter. Also recorded in the required local extraction survey.

Validation: static diff inspection only; no tests, builds, tsc or installs run per dispatch.

## `11871588ae`: D2 desktop site-tool grants / unpublished daemon API

RESTORED: needed by `REGRESSION: desktop source CLI creation ignores the parent production password and authenticates with the private create password`, `initSiteDir creates a complete blank site with the requested name through Tovu's actual CLI`, the listed root init/serve/export contracts, admin approval/resume cases, and assistant/server composition suites in `CODEX-REPORT.md`.

Restore compatibility with main's published Jini dependency contract. D2 eagerly imported `createHostToolSessions`, `registerHostToolSessionRoutes`, and `HOST_TOOL_SESSIONS_PATH` from `@jini-ai/daemon/http`, but daemon `0.7.3-next.3` in the unchanged lockfile exports none of them. CI fails during ESM linking, before CLI validation or server boot. Keep the complete D2 feature: bind its site-local grants through a temporary compatibility module using the release's supported `toolExecutionRoutes`. The site retains owner-session authentication, origin checks, principal/workspace/run binding, bounded expiring grants, catalog snapshots, current-catalog checks, revocation/shutdown cancellation, and its existing executor's confirmation/audit/recovery behavior. Jini retains the execution wire protocol and stream handling. No Jini feature is removed and no tests, manifests, or baselines are weakened.

Jini follow-up: publish and lock the host-tool-session API, then replace the temporary site grant binding with that public API. This checkout cannot publish or modify the separately owned Jini package; the required extraction survey records the temporary exception. The existing V2 restoration above remains intact.

FLAKY: the Constitution Article VIII really-spawned serve span-export case reports a 20-second `waitForHttpReady` timeout (CI log line 73523); left to the separate readiness job. Other serve failures explicitly show process exit 1 with the missing export and are addressed by this repair.

Validation: CI assertion/stack inspection, comparison with `gh/main`, and static inspection of the locked package's public declarations/exports only. No tests, builds, tsc or installs run.
