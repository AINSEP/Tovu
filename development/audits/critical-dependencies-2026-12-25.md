# Critical dependency audit, December 25, 2026

The npm lockfile audit reported zero critical findings. The shared workspace's
pnpm lockfile audit reported three critical findings across two advisories.

| Dependency | Locked version | First patched version reported | Disposition |
| --- | --- | --- | --- |
| cross-spawn | 7.0.6 | 7.1.0 | Update the shared workspace lockfile and verify the resolved version. |
| vite | 6.4.5 | 6.4.6 | Update the shared workspace's 6.x resolution. |
| vite | 8.1.6 | 8.1.7 | Update the shared workspace's 8.x resolution. |

These entries document pending updates. The shared workspace lockfile was
audited with pnpm 10.33.2 and needs a fresh audit after the updates.
