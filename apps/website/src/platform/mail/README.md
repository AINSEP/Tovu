## Wiring

`index.ts` is the platform mail barrel for the host's local modules (sender identity, SMTP transport,
delivery availability). The purpose-gate probe, the positional-mailer purpose gate and the
`MailProviderControl` contract moved to `@jini-ai/platform/mail`; the composition root
(`server/runtime/composition/site-mailer.ts`, `site-deps/route-deps-members-mail.ts`) passes them
the runtime mode and the durable-outbox readiness predicate. Jini's mail contracts (`OutboundEmail`,
`MailerSendOptions`, `MailerSendResult`, `MailStatusReport`, `safeMailProviderText`, ...) are imported
from `@jini-ai/platform/mail` at the call site. `MailerPort` (Jini's `PositionalMailer`) and
`MailSenderIdentityPort` are still forwarded here only until the route files that import them
(`server/routes/types.ts`, `server/inbound/public-http/routes/**`) are repointed.

## SMTP dependency release witnesses

The SMTP factory accepts an optional `{ nodemailer }` vendor port, using the existing Jini
contract. The default still loads the installed vendor lazily. Injection lets the host adapter
exercise Nodemailer's real JSON transport without changing global module exports or sending mail.
The separate loopback integration test uses the default loader, real SMTP authentication and
delivery to a disposable in-process peer. It never delivers outside the test process.

From the repository root, the cloud runner can run the adapter contracts with:

```sh
node --import tsx --test apps/website/src/platform/mail/adapters/__tests__/smtp.nodemailer.unit.test.ts apps/website/src/platform/mail/adapters/__tests__/smtp.nodemailer-injection.unit.test.ts apps/website/src/platform/mail/adapters/__tests__/smtp.nodemailer.integration.test.ts
```

The explicit security witness below asserts the corrected recipient domains for
[CFWS around domain dots](https://github.com/nodemailer/nodemailer/security/advisories/GHSA-3q53-mvfw-q9v8)
and [UTS-46 mapping](https://github.com/nodemailer/nodemailer/security/advisories/GHSA-2g53-87p2-4qq8).
It uses the vendor's raw-string entry point for CFWS, and Tovu's object-address port for IDN,
plus an ASCII preservation control. The Unicode expectations use the running Node's
`domainToASCII`, because capital sharp-s mapping differs between Node/ICU versions; the Greek
sigma example detects the mismatch on all runtime versions named in the advisory.

```sh
node --import tsx --test apps/website/src/platform/mail/adapters/__tests__/smtp.nodemailer.security-witness.ts
```

This is an explicit diagnostic target, outside the ordinary `*.test.ts` discovery. The affected
10.3.1 pin is still present: the CFWS and sigma cases are expected to fail on that pin, not be
skipped or treated as passing. Registry publication time, manifest and tarball integrity for the
10.4.1 candidate could not be obtained in the local dispatch, so neither manifest nor lock was
changed. Cloud should capture the pre-update failures, verify the candidate against the repo's
14-day release policy, update pin and lock together, then require every witness to pass on the
supported Node versions. Move these cases into ordinary discovery with that verified update.
This harness alone does not close the dependency advisory.

### Registry evidence contract (T27 round 3)

The registry witness is specific to the advisory's candidate, Nodemailer 10.4.1; the
candidate has not yet passed registry verification. It fetches npm's publication timestamp
and manifest, requires more than fourteen days of age, checks the runner's Node version
against the candidate's engines, and hashes the downloaded registry tarball against its
SHA-512 integrity. Unexpected runtime dependencies require further review. Requests use
fixed public registry URLs, refuse redirects and carry no credentials. The witness then
compares the exact root pin, every locked Nodemailer copy and the installed root vendor
with that candidate. It never changes repository files or installs a package.

The evidence helper belongs to the SMTP test fixtures, with injected fetch and clock inputs.
Fixture contracts exercise missing/malformed metadata, the age boundary, incompatible engines,
unexpected artifact locations, tampered bytes and stream cancellation at the four-MiB artifact
limit. Metadata is bounded at sixteen MiB, and each request has a fifteen-second deadline.
These fixtures run in ordinary discovery without a network connection:

```sh
node --import tsx --test apps/website/src/platform/mail/adapters/__tests__/smtp.nodemailer-release-evidence.unit.test.ts
```

Run the live registry witness explicitly on a registry-connected cloud runner:

```sh
node --import tsx --test apps/website/src/platform/mail/adapters/__tests__/smtp.nodemailer-release.security-witness.ts
```

It prints a JSON evidence record (candidate, observation/publication times, policy, engines,
Node version, artifact URL, computed-and-matched integrity and byte count) before checking
the repository pins. On today's 10.3.1 tree, successful registry verification is followed
by an intentional pin assertion failure. Preserve that diagnostic with the pre-update
security witness results. On the verified updated tree, all assertions must pass; an
installed old vendor must not masquerade as a verified lock update.

This is a fixed SMTP evidence helper, not an application release gate. It verifies registry
metadata and checksum consistency; it does not review tarball contents, validate npm
provenance/signatures, enforce the cloud npm configuration, or prove the SMTP advisory fixes.
The runner's clock must be correct. npm's [release-age documentation](https://docs.npmjs.com/cli/v11/using-npm/config/#min-release-age)
defines an older-than cutoff; the fixture rejects equality as well as younger releases.
The cloud acceptance still includes capturing the runner's npm version/effective configuration
and demonstrating that npm itself rejects a too-young candidate in a disposable project.
