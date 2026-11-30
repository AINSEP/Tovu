# SDK runtime adoption witness

Run this from the checkout against the **Tovu resolver in the runtime being checked**. It uses
that resolver's default SDK path; it accepts no SDK path override. The required runtime root
bounds the real SDK path, so a payload inside a checkout cannot pass by falling back to the
checkout's SDK or by following a symlink out of the payload. It prints one JSON report on
success and exits 1 on failure. Temporary plugins and local shadow packages are removed before
the result is printed. No server or installed site plugin is needed.

For source (after cloud has installed dependencies and built `packages/sdk`):

```sh
node --import tsx packages/sdk/scripts/runtime-adoption-witness.mjs \
  --resolver apps/website/src/features/plugin-runtime/sdk-resolver.ts --runtime-root .
```

For a compiled runtime or desktop staging directory, keep the witness in the checkout and point
it at the staged resolver. Use a Node binary compatible with that runtime's dependencies:

```sh
node packages/sdk/scripts/runtime-adoption-witness.mjs \
  --resolver "$PAYLOAD_DIR/dist/src/features/plugin-runtime/sdk-resolver.js" --runtime-root "$PAYLOAD_DIR"
```

For the Docker image, make these witness scripts available read-only inside the container and
point `--resolver` at its `dist/src/features/plugin-runtime/sdk-resolver.js` and `--runtime-root`
at the image's runtime directory. Running against the
checkout's resolver would only prove the checkout. Preserve the JSON report with the artifact's
image digest or packaged-app version in the cloud evidence.

The witness checks both exact SDK aliases (`@jini-ai/plugin-sdk`, `@tovu/sdk`), equality with the
host SDK despite plugin-local shadow packages, blocked deep imports, package/host ABI `0.1.0`,
saved `sdkRange: ^0.1.0`, capability constants, the beforeSave hook catalog, definition identity,
deferred setup and filter attachment priority/payload/context.

This is an import/authoring-contract witness. It does not run install admission, integrity checks,
the capability-scoped SDK builder, the worker, or the full packaged Electron journey. It does not
prove TypeScript compatibility. Those checks remain separate cloud requirements for extraction.
