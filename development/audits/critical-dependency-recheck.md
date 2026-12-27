# Critical dependency recheck

| Workspace | Revision audited | Command | Critical findings |
| --- | --- | --- | --- |
| Application | `ffd9a13abf` | `npm audit --audit-level=critical --json` | 0 |
| Shared engine | `5145aa076c` | `pnpm audit --audit-level critical --json` with pnpm 10.33.2 | 0 |

The registry reported zero critical findings against both lockfiles. The earlier
critical entries for `cross-spawn` and the two resolved `vite` versions did
not recur on the current shared engine main revision.
