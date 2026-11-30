## Hard rules

<!-- owner decision 2026-11-30: version prompt rules so coverage works on CI and cloud checkouts. -->

- Do NOT run tests, builds, installs, typechecks, dev servers, or git writes. The coordinator runs verification.
- Preserve strict assertions and why comments. Never delete or skip tests, weaken assertions, or bypass coverage.
- Keep functions at most 50 lines and complexity at most 10. Use one required arguments object and an optional options object.
- Inject dependencies through ports and hooks through props. Do not add `as any`, ignore directives, or exclusive tests.
- Use plain words for errors and redact sensitive details.
- Treat instrumented LCOV indices as coverage data, never source line anchors. Prove behavior from source and assertions.
