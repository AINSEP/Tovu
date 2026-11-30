# T55: desktop push checks must describe the pushed checkout

The desktop pre-push hook already refuses gated commits other than the checked-out `HEAD`.
That comparison alone does not prove that the files the gates read belong to that commit:
uncommitted changes to scripts, manifests, tests or shared website inputs can make a broken
commit appear green.

For pushes requiring desktop gates, the hook must:

1. Require the pushed gated commits to equal `HEAD`, as today.
2. Refuse staged, unstaged and non-ignored untracked files before invoking gates. Check the
   whole checkout because the desktop gates include shared dependencies and root e2e types.
3. After successful gates, require the same `HEAD` and a clean checkout again. A commit,
   checkout or edit during the run invalidates that run's evidence.
4. Fail closed if Git cannot inspect the checkout. Preserve the gate process's failure status.
5. Preserve skips for branch deletion and pushes without desktop changes. Those pushes do
   not claim to have passed desktop gates.

Use the existing Bash hook as Tovu's Git/npm adapter and its real temporary-repository tests.
No new reusable policy module, dependency, workflow, threshold or baseline is needed.
Ignored build output and installed dependencies remain outside Git's cleanliness check.
The before/after observations cannot detect a file changed and restored entirely between
observations; authoritative verification still requires CI on a fresh committed checkout.
