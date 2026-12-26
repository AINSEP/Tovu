# SDK build and release review

The SDK is a private workspace package. Its public entry point defines the
supported contract for plugins. The workspace's `npm run build` command
generates the JavaScript and declaration files together from TypeScript.
Regenerate both from a clean checkout with the lockfile installed whenever
reviewing an SDK release candidate.

1. Compare the root exports and generated declarations with the last supported
   SDK. Document any additions, deprecations, or breaking changes. Version the
   candidate according to the compatibility impact.
2. Run the SDK public contract test, including its consumer type checks, and
   type-check the workspace. Confirm that the package root resolves to both
   generated files and that a consumer can use the API through that entry.
3. Record the source revision, candidate version, compatible host versions,
   contract changes, and check results in the release review. The package is
   distributed with the host today. A standalone registry release requires a
   separate decision about distribution and support.

## Marketplace review record

For each submitted plugin or theme version, record the publisher, artifact
digest, source revision, license, dependencies, compatible host versions,
requested capabilities, and execution tier. Review the uploaded artifact along
with its source. Check how it handles site data and credentials, which external
hosts it contacts, what code executes in the browser or host, and how an
administrator can disable it or roll back an update.

Record the reviewer, tested host versions, and disposition against the
approved trust policy. Display the execution tier and requested capabilities to
the installer. Listing and installing an artifact leave enablement subject to
the host's consent policy. Review capability or execution-tier changes again
before making a new version available. Eligibility for each execution tier
requires an explicit marketplace policy decision.
