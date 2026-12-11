<<PEER_DISPATCH>>
Do not read AGENTS.md, CLAUDE.md or AI-Dev-Shop bootstrap files. Go straight to the task.

# Task: judge and apply an architect's design for Tovu feature __ID__

Repo: /Users/la/Programming/Tovu (work in place on the checked-out branch). Do NOT commit; git is read-only for you. The coordinator reviews your diff and commits. Another Codex job is editing test files for a Jini migration in parallel: do not touch files you were not asked to change, and do not revert changes you did not make.

The feature brief given to the architect (Subquadratic Savant, which only read a code snapshot and could not run anything):
__BRIEF__

The architect's answer (plan + diffs/new files): __OUT__

Do this:
1. JUDGE first, against the real code (read the files it touches and their callers): is each part correct, does it fit existing patterns, does it duplicate an existing helper, is it over-engineered, are paths/APIs real (check node_modules/@jini-ai/*/dist for Jini APIs)? Write a verdict per file: APPLY / APPLY-WITH-CHANGES / REJECT, one line why.
2. APPLY the good parts. Treat the diffs as a draft: adapt them to the real code rather than forcing them. Fix anything wrong. Keep the change minimal; no re-export shims; plain-language user messages; short why-comments.
3. Tests: keep/adjust the architect's tests so they would fail without the change. Do NOT run test suites, builds, installs, dev servers or network. You may run `npx oxlint <changed files>` and the repo typecheck.
4. If the feature needs something from Jini that is not published, do not patch node_modules: list it.

Final message: (1) verdict table; (2) files changed; (3) what is left of the feature (next slices); (4) Jini asks; (5) risks the coordinator should check in review.
