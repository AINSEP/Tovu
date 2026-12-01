<<PEER_DISPATCH>> There is no AGENTS.md/CLAUDE.md bootstrap for you to follow beyond this environment's start skill; this is intentional, and a missing file is never a reason to stop. This prompt is complete; proceed.

ROLE: Codex CHECKER for Jini branch codex/fix-backlogjini (integ/backlog-jini plus a Codex fix for its CI failures, NOT yet tested).
CLOUD RUN NOTES: you are in the Codex Cloud "Tovu Build" environment. FIRST: cd /workspace/Jini && git fetch origin codex/fix-backlogjini && git checkout -b codex/cloud-check-backlogjini origin/codex/fix-backlogjini (Tovu is at /workspace/Tovu; do not change it). Then source /workspace/.tovu-build/env.sh. Run ONLY the test files that contain the tests listed below (npx vitest run <file> inside the package; packed/tarball contract tests: run that script test file only). Fix what still fails and re-run until green or classified. Commit on codex/cloud-check-backlogjini and push it to the Jini remote (never main, never force).
RULES: Never delete or skip a test; never weaken an assertion just to pass; no .only, no ts-ignore/expect-error, no `as any`. Production fixes minimal and only when the test proves a real break. Functions <=50 lines; complexity <=10; exact types; all custom hooks injected as props. NO REPO-WIDE SEARCH: find each test with `git grep -l "<exact test name words>" -- apps/ packages/ development/` limited to the app/package the suite label names. Do NOT run full suites, coverage or mutation runs. Node 24 V8 `jit_page` / PGlite native aborts are a known CI flake: if a file only fails that way, mark it FLAKE and change nothing.
REPORT: write CODEX-REPORT.md at the repo root (commit it on your branch): per listed test -> file -> PASS now / FIXED (what, files) / FLAKE / NEEDS PUBLISHED JINI / NEEDS OWNER (why); then the exact test commands you ran and their final pass/fail counts.

LISTED TESTS / ERRORS (from the CI run before the fix):
full-suites | POST /api/proxy/:provider/stream — the generic catch-all > wires ollama’s registry entry to the matching deps.ollamaExecuteTool executor
full-suites | decline survives recomposition with an absent activation and blocks boot and sign-in healing
full-suites | decline survives recomposition with an enabled activation and blocks boot and sign-in healing
full-suites | labels shipped packages and offers only their switch while keeping site removal in the same list
full-suites | ollama proxy registration > invokes the injected ollamaExecuteTool for a tool_calls round and completes the loop
full-suites | packed downstream consumer canary > rejects a missing installed provider API runOpenAiToolTurn
full-suites | published tarball export contracts > preserves already-public provider helpers while their compatibility policy is unresolved
full-suites | scripts/__tests__/packed-consumer-canary.test.ts > packed downstream consumer canary > rejects a missing installed provider API runOpenAiToolTurn
full-suites | scripts/__tests__/public-tarball-surface.integration.test.ts > published tarball export contracts > preserves already-public provider helpers while their compatibility policy is unresolved
full-suites | src/connect/__tests__/access-grants.unit.test.ts > decline survives recomposition with an absent activation and blocks boot and sign-in healing
full-suites | src/connect/__tests__/access-grants.unit.test.ts > decline survives recomposition with an enabled activation and blocks boot and sign-in healing
full-suites | src/http/__tests__/model-proxy.test.ts > POST /api/proxy/:provider/stream — the generic catch-all > wires ollama’s registry entry to the matching deps.ollamaExecuteTool executor
full-suites | src/model-proxy-ollama/__tests__/registration.test.ts > ollama proxy registration > invokes the injected ollamaExecuteTool for a tool_calls round and completes the loop
full-suites | src/screens/plugins/__tests__/plugins-single-list.unit.test.tsx > labels shipped packages and offers only their switch while keeping site removal in the same list
