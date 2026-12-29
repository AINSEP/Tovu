# Dependency maintenance

Renovate is staged with `enabled: false`. The OSV-Scanner workflow is callable and has no callers yet.

At rollout, connect Renovate and set `enabled` to `true`. The configured window is Monday from 00:00 to 06:00 UTC. Renovate batches updates into two groups, one for shared engine packages and one for other dependencies, with a maximum of two open update PRs. Review and merge each batch manually.

Call the dependency vulnerability report from CI at rollout. OSV-Scanner reports findings in the Actions job log. Use Dependabot alerts for GitHub advisory notifications and leave Dependabot update PRs disabled.
